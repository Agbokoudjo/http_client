// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import {
    FetchRequest, CircuitBreakerSubscriber, CircuitOpenError, HttpFetchError, CacheSubscriber,
} from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits = 0;
let status = 200;
let hold = false;

beforeAll(async () => {
    server = http.createServer((_q, res) => {
        hits++;
        if (hold) return; // never answers
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = 0; status = 200; hold = false; });

const setup = (breaker: CircuitBreakerSubscriber, extra: any[] = []) => {
    const dispatcher = new NodeEventDispatcher();
    extra.forEach((s) => dispatcher.addSubscriber(s));
    dispatcher.addSubscriber(breaker);
    return (path = '/x', options: Record<string, unknown> = {}): Promise<any> =>
        new FetchRequest(new MockFetchDelegate(), dispatcher as any,
            { url: `${origin}${path}`, retryCount: 1, ...options } as any).handle();
};
const outcome = (p: Promise<any>) => p.then((r) => `status:${r.statusCode}`, (e) => e);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('CircuitBreakerSubscriber', () => {
    it('opens after N consecutive 5xx and then refuses calls without any network hit', async () => {
        status = 500;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 3, resetTimeoutMs: 5000 });
        const call = setup(b);
        for (let i = 0; i < 3; i++) await call();
        expect(hits).toBe(3);
        expect(b.getState(origin)).toBe('open');

        const err = await outcome(call());
        expect(err).toBeInstanceOf(CircuitOpenError);
        expect(err).toBeInstanceOf(HttpFetchError);
        expect(err.retryAfterMs).toBeGreaterThan(0);
        expect(hits).toBe(3);
    });

    it('4xx never counts; a success resets the counter', async () => {
        const b = new CircuitBreakerSubscriber({ failureThreshold: 2 });
        const call = setup(b);
        status = 404; await call(); await call(); await call();
        status = 500; await call();
        status = 200; await call();          // resets
        status = 500; await call();
        expect(b.getState(origin)).toBe('closed');
    });

    it('half-open: after the timeout ONE trial call goes out; success closes the circuit', async () => {
        status = 500;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 1, resetTimeoutMs: 60 });
        const call = setup(b);
        await call();
        expect(b.getState(origin)).toBe('open');
        await sleep(90);
        status = 200;
        expect(await outcome(call())).toBe('status:200');
        expect(b.getState(origin)).toBe('closed');
        await call();
        expect(hits).toBe(3);
    });

    it('a failed trial call reopens the circuit', async () => {
        status = 500;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 1, resetTimeoutMs: 60 });
        const call = setup(b);
        await call();
        await sleep(90);
        await call(); // trial, fails
        expect(b.getState(origin)).toBe('open');
        expect(await outcome(call())).toBeInstanceOf(CircuitOpenError);
    });

    it('only one trial call at a time while half-open', async () => {
        status = 500;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 1, resetTimeoutMs: 60 });
        const call = setup(b);
        await call();
        await sleep(90);
        hold = true;
        const trial = outcome(call('/x', { timeout: 300 }));
        await sleep(40);
        expect(await outcome(call())).toBeInstanceOf(CircuitOpenError);
        await trial;
    }, 10000);

    it('timeouts count as failures', async () => {
        hold = true;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 2, resetTimeoutMs: 5000 });
        const call = setup(b);
        await outcome(call('/x', { timeout: 60 }));
        await outcome(call('/x', { timeout: 60 }));
        expect(b.getState(origin)).toBe('open');
    }, 10000);

    it('a cancellation by the caller is not a failure', async () => {
        hold = true;
        const b = new CircuitBreakerSubscriber({ failureThreshold: 1 });
        const dispatcher = new NodeEventDispatcher();
        dispatcher.addSubscriber(b);
        for (let i = 0; i < 3; i++) {
            const req = new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url: `${origin}/x`, retryCount: 1 } as any);
            const p = outcome(req.handle());
            setTimeout(() => req.cancel(), 40);
            await p;
        }
        expect(b.getState(origin)).toBe('closed');
    }, 10000);

    it('circuits are independent per key', async () => {
        status = 500;
        const b = new CircuitBreakerSubscriber({
            failureThreshold: 1, keyGenerator: (u) => new URL(u).pathname.split('/')[1],
        });
        const call = setup(b);
        await call('/a/1');
        expect(b.getState('a')).toBe('open');
        status = 200;
        expect(await outcome(call('/b/1'))).toBe('status:200');
    });

    it('onStateChange reports the transitions; reset() closes', async () => {
        status = 500;
        const seen: string[] = [];
        const b = new CircuitBreakerSubscriber({
            failureThreshold: 1, resetTimeoutMs: 60,
            onStateChange: (_k, from, to) => { seen.push(`${from}>${to}`); throw new Error('ignored'); },
        });
        const call = setup(b);
        await call();
        await sleep(90);
        status = 200;
        await call();
        expect(seen).toEqual(['closed>open', 'open>half-open', 'half-open>closed']);
        status = 500; await call();
        b.reset(origin);
        expect(b.getState(origin)).toBe('closed');
    });

    it('a cache hit is still served while the circuit is open', async () => {
        const b = new CircuitBreakerSubscriber({ failureThreshold: 1, resetTimeoutMs: 5000 });
        const call = setup(b, [new CacheSubscriber()]);
        await call('/cached');                 // 200, cached
        status = 500;
        await call('/other');                  // opens the circuit
        expect(b.getState(origin)).toBe('open');
        expect(await outcome(call('/cached'))).toBe('status:200');
        expect(await outcome(call('/other'))).toBeInstanceOf(CircuitOpenError);
    });
});
