// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import {
    FetchRequest, MockResponseSubscriber, ScopingSubscriber, CacheSubscriber,
    CircuitBreakerSubscriber, CircuitOpenError, HttpFetchError,
} from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits = 0;

beforeAll(async () => {
    server = http.createServer((_q, res) => {
        hits++;
        res.setHeader('content-type', 'application/json');
        res.end('{"from":"network"}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = 0; });

const client = (subscribers: any[]) => {
    const dispatcher = new NodeEventDispatcher();
    subscribers.forEach((s) => dispatcher.addSubscriber(s));
    return (url: string, options: Record<string, unknown> = {}): Promise<any> =>
        new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url, ...options } as any).handle();
};

describe('MockResponseSubscriber', () => {
    it('answers with a JSON body, no network call', async () => {
        const call = client([new MockResponseSubscriber([
            { method: 'GET', url: 'https://api.test/users', response: { body: [{ id: 1 }] } },
        ])]);
        const res = await call('https://api.test/users');
        expect(res.data).toEqual([{ id: 1 }]);
        expect(res.statusCode).toBe(200);
        expect(res.succeeded).toBe(true);
    });

    it('an error status gives an error response, like a real server', async () => {
        const call = client([new MockResponseSubscriber([
            { url: /\/users$/, response: { status: 422, body: { error: 'invalid' } } },
        ])]);
        const res = await call('https://api.test/users', { methodSend: 'POST', data: { a: 1 } });
        expect(res.statusCode).toBe(422);
        expect(res.succeeded).toBe(false);
    });

    it('string bodies, custom headers and responseType text', async () => {
        const call = client([new MockResponseSubscriber([
            { url: 'https://api.test/t', response: { body: 'hello', headers: { 'content-type': 'text/plain' } } },
        ])]);
        const res = await call('https://api.test/t', { responseType: 'text' });
        expect(res.data).toBe('hello');
    });

    it('a responder function sees the call (method, url, headers, data)', async () => {
        const call = client([new MockResponseSubscriber([
            { url: /echo/, response: ({ method, data, headers }) => ({ body: { method, data, auth: headers.get('authorization') } }) },
        ])]);
        const res = await call('https://api.test/echo', {
            methodSend: 'POST', data: { n: 1 }, headers: { Authorization: 'Bearer t' },
        });
        expect(res.data).toEqual({ method: 'POST', data: { n: 1 }, auth: 'Bearer t' });
    });

    it('times: routes answer in sequence', async () => {
        const call = client([new MockResponseSubscriber([
            { url: 'https://api.test/x', times: 1, response: { status: 503 } },
            { url: 'https://api.test/x', response: { body: { ok: true } } },
        ])]);
        expect((await call('https://api.test/x')).statusCode).toBe(503);
        expect((await call('https://api.test/x')).data).toEqual({ ok: true });
        expect((await call('https://api.test/x')).data).toEqual({ ok: true });
    });

    it('an Error as response rejects the request', async () => {
        const call = client([new MockResponseSubscriber([
            { url: 'https://api.test/down', response: new HttpFetchError('network down', 'https://api.test/down') },
        ])]);
        await expect(call('https://api.test/down')).rejects.toThrow('network down');
    });

    it('a request that matches nothing is rejected by default (never reaches the network)', async () => {
        const call = client([new MockResponseSubscriber([])]);
        await expect(call(`${origin}/x`)).rejects.toThrow(/no mock for GET/);
        expect(hits).toBe(0);
    });

    it("onUnmatched: 'passthrough' lets it go to the network", async () => {
        const call = client([new MockResponseSubscriber([], { onUnmatched: 'passthrough' })]);
        const res = await call(`${origin}/x`);
        expect(res.data).toEqual({ from: 'network' });
        expect(hits).toBe(1);
    });

    it('records the calls; getUnusedRoutes() reports mocks that never fired', async () => {
        const mock = new MockResponseSubscriber([
            { url: 'https://api.test/a', response: {} },
            { url: 'https://api.test/never', response: {} },
        ]);
        const call = client([mock]);
        await call('https://api.test/a');
        expect(mock.getCalls().map((c) => `${c.method} ${c.url}`)).toEqual(['GET https://api.test/a']);
        expect(mock.getUnusedRoutes().map((r) => r.url)).toEqual(['https://api.test/never']);
        mock.reset();
        expect(mock.getCalls()).toEqual([]);
    });

    it('delayMs simulates latency', async () => {
        const call = client([new MockResponseSubscriber([{ url: 'https://api.test/slow', response: { delayMs: 80 } }])]);
        const t = Date.now();
        await call('https://api.test/slow');
        expect(Date.now() - t).toBeGreaterThanOrEqual(70);
    });

    it('works with ScopingSubscriber: the mock sees the final URL', async () => {
        const call = client([
            new ScopingSubscriber({ baseUri: 'https://api.test/v1/' }),
            new MockResponseSubscriber([{ url: 'https://api.test/v1/users', response: { body: { ok: 1 } } }]),
        ]);
        expect((await call('users')).data).toEqual({ ok: 1 });
    });

    it('works with CacheSubscriber: a mocked response is cached, the second call does not reach the mock', async () => {
        const mock = new MockResponseSubscriber([{ url: 'https://api.test/c', response: { body: { n: 1 } } }]);
        const call = client([new CacheSubscriber(), mock]);
        await call('https://api.test/c');
        await call('https://api.test/c');
        expect(mock.getCalls()).toHaveLength(1);
    });

    it('works with CircuitBreakerSubscriber: mocked 5xx open the circuit', async () => {
        const breaker = new CircuitBreakerSubscriber({ failureThreshold: 2, resetTimeoutMs: 5000 });
        const call = client([breaker, new MockResponseSubscriber([{ url: /api\.test/, response: { status: 500 } }])]);
        await call('https://api.test/x');
        await call('https://api.test/x');
        await expect(call('https://api.test/x')).rejects.toBeInstanceOf(CircuitOpenError);
    });
});
