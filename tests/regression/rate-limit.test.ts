// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import {
    FetchRequest, RateLimitSubscriber, RateLimitError, HttpFetchError,
    CircuitBreakerSubscriber, CacheSubscriber,
} from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits: Array<{ path: string; at: number }> = [];

beforeAll(async () => {
    server = http.createServer((q, res) => {
        hits.push({ path: q.url ?? '', at: Date.now() });
        res.setHeader('content-type', 'application/json');
        if ((q.url ?? '').startsWith('/limited')) {
            res.statusCode = 429;
            res.setHeader('retry-after', '1');
            return res.end('{}');
        }
        res.setHeader('cache-control', 'max-age=60');
        res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = []; });

const build = (subscribers: any[], path: string, options: Record<string, unknown> = {}) => {
    const dispatcher = new NodeEventDispatcher();
    subscribers.forEach((s) => dispatcher.addSubscriber(s));
    return new FetchRequest(new MockFetchDelegate(), dispatcher as any,
        { url: `${origin}${path}`, retryCount: 1, ...options } as any);
};
const caller = (subscribers: any[]) => (path = '/x', options: Record<string, unknown> = {}): Promise<any> =>
    build(subscribers, path, options).handle();

describe('RateLimitSubscriber', () => {
    it('lets requests through without delay while the budget lasts', async () => {
        const call = caller([new RateLimitSubscriber({ limit: 3, intervalMs: 1000 })]);
        const t0 = Date.now();
        await Promise.all([call('/a'), call('/b'), call('/c')]);
        expect(Date.now() - t0).toBeLessThan(500);
        expect(hits).toHaveLength(3);
    });

    it('waits for the next slot instead of failing (default mode)', async () => {
        const call = caller([new RateLimitSubscriber({ limit: 2, intervalMs: 300 })]);
        await Promise.all([call('/1'), call('/2'), call('/3'), call('/4')]);
        expect(hits).toHaveLength(4);
        const first = hits[0]!.at;
        const third = hits.find((h) => h.path === '/3')!.at;
        const fourth = hits.find((h) => h.path === '/4')!.at;
        expect(third - first).toBeGreaterThanOrEqual(270);
        expect(fourth - first).toBeGreaterThanOrEqual(270);
    });

    it('serves waiting requests in arrival order', async () => {
        const call = caller([new RateLimitSubscriber({ limit: 1, intervalMs: 80 })]);
        await Promise.all([call('/1'), call('/2'), call('/3'), call('/4')]);
        expect(hits.map((h) => h.path)).toEqual(['/1', '/2', '/3', '/4']);
    });

    it('maxWaitMs 0 refuses at once with RateLimitError and sends nothing', async () => {
        const call = caller([new RateLimitSubscriber({ limit: 2, intervalMs: 1000, maxWaitMs: 0 })]);
        await call('/1'); await call('/2');
        const error = await call('/3').catch((e) => e);
        expect(error).toBeInstanceOf(RateLimitError);
        expect(error).toBeInstanceOf(HttpFetchError);
        expect(error.rateLimitKey).toBe(origin);
        expect(error.retryAfterMs).toBeGreaterThan(0);
        expect(error.retryAfterMs).toBeLessThanOrEqual(1000);
        expect(hits).toHaveLength(2);
    });

    it('both modes together: waits when the delay fits, refuses when it does not', async () => {
        const limiter = new RateLimitSubscriber({ limit: 1, intervalMs: 400, maxWaitMs: 150 });
        const call = caller([limiter]);
        await call('/1');
        // next slot is ~400 ms away > 150 ms: refused
        expect(await call('/2').catch((e) => e)).toBeInstanceOf(RateLimitError);
        // after enough time the remaining delay fits in maxWaitMs: the call waits and succeeds
        await new Promise((r) => setTimeout(r, 300));
        const t0 = Date.now();
        await call('/3');
        expect(Date.now() - t0).toBeGreaterThanOrEqual(60);
        expect(hits.map((h) => h.path)).toEqual(['/1', '/3']);
    });

    it('a refused request reserves nothing', async () => {
        const call = caller([new RateLimitSubscriber({ limit: 1, intervalMs: 250, maxWaitMs: 0 })]);
        await call('/1');
        await call('/2').catch(() => { });
        await call('/2').catch(() => { });
        await new Promise((r) => setTimeout(r, 270));
        await call('/3'); // would still be refused if refusals had consumed slots
        expect(hits.map((h) => h.path)).toEqual(['/1', '/3']);
    });

    it('keeps one budget per key (default key: the host)', async () => {
        const limiter = new RateLimitSubscriber({
            limit: 1, intervalMs: 1000, maxWaitMs: 0, keyGenerator: (url) => new URL(url).pathname.split('/')[1]!,
        });
        const call = caller([limiter]);
        await call('/a/1');
        await call('/b/1'); // other key: own budget
        expect(await call('/a/2').catch((e) => e)).toBeInstanceOf(RateLimitError);
    });

    it('cache hits do not use the budget', async () => {
        const call = caller([new CacheSubscriber(), new RateLimitSubscriber({ limit: 1, intervalMs: 1000, maxWaitMs: 0 })]);
        await call('/cached', { methodSend: 'GET' });
        await call('/cached', { methodSend: 'GET' }); // served from cache, not counted
        await call('/cached', { methodSend: 'GET' });
        expect(hits).toHaveLength(1);
    });

    it('a refusal is not a server failure for the circuit breaker', async () => {
        const breaker = new CircuitBreakerSubscriber({ failureThreshold: 1 });
        const call = caller([new RateLimitSubscriber({ limit: 1, intervalMs: 1000, maxWaitMs: 0 }), breaker]);
        await call('/1');
        await call('/2').catch(() => { });
        expect(breaker.getState(origin)).toBe('closed');
    });

    it('calls onThrottle with the key and the delay when a request waits', async () => {
        const seen: Array<[string, number]> = [];
        const call = caller([new RateLimitSubscriber({
            limit: 1, intervalMs: 150, onThrottle: (k, d) => { seen.push([k, d]); },
        })]);
        await Promise.all([call('/1'), call('/2')]);
        expect(seen).toHaveLength(1);
        expect(seen[0]![0]).toBe(origin);
        expect(seen[0]![1]).toBeGreaterThan(0);
    });

    it('cancelling a waiting request ends it at once', async () => {
        const limiter = new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 10_000 });
        await caller([limiter])('/1');
        const waiting = build([limiter], '/2');
        const outcome = waiting.handle().catch((e) => e);
        await new Promise((r) => setTimeout(r, 100));
        const t0 = Date.now();
        waiting.cancel();
        const error = await outcome;
        expect(error).toBeInstanceOf(Error);
        expect(Date.now() - t0).toBeLessThan(500);
        expect(hits).toHaveLength(1);
    });

    it('an aborted caller signal ends the wait and nothing is sent', async () => {
        const limiter = new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 10_000 });
        await caller([limiter])('/1');
        const controller = new AbortController();
        const outcome = caller([limiter])('/2', { signal: controller.signal }).catch((e) => e);
        await new Promise((r) => setTimeout(r, 100));
        controller.abort();
        const error = await outcome;
        expect(error).toBeInstanceOf(HttpFetchError);
        expect(hits).toHaveLength(1);
    });

    it('reset() gives the budget back', async () => {
        const limiter = new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 0 });
        const call = caller([limiter]);
        await call('/1');
        expect(await call('/2').catch((e) => e)).toBeInstanceOf(RateLimitError);
        limiter.reset();
        await call('/3');
        expect(hits.map((h) => h.path)).toEqual(['/1', '/3']);
    });

    describe('429 Retry-After', () => {
        it('pauses the budget of the host after a 429 with Retry-After', async () => {
            const call = caller([new RateLimitSubscriber({ limit: 100, intervalMs: 1000 })]);
            await call('/limited'); // 429, Retry-After: 1 second
            const t0 = Date.now();
            await call('/after');
            expect(Date.now() - t0).toBeGreaterThanOrEqual(850);
            expect(hits.map((h) => h.path)).toEqual(['/limited', '/after']);
        });

        it('refuses with RateLimitError when the pause is longer than maxWaitMs', async () => {
            const call = caller([new RateLimitSubscriber({ limit: 100, intervalMs: 1000, maxWaitMs: 200 })]);
            await call('/limited');
            const error = await call('/after').catch((e) => e);
            expect(error).toBeInstanceOf(RateLimitError);
            expect(error.retryAfterMs).toBeGreaterThan(500);
            expect(error.retryAfterMs).toBeLessThanOrEqual(1000);
            expect(hits).toHaveLength(1);
        });

        it('does nothing when respectRetryAfter is false', async () => {
            const call = caller([new RateLimitSubscriber({ limit: 100, intervalMs: 1000, respectRetryAfter: false })]);
            await call('/limited');
            const t0 = Date.now();
            await call('/after');
            expect(Date.now() - t0).toBeLessThan(400);
        });

        it('only pauses the key that received the 429', async () => {
            const limiter = new RateLimitSubscriber({
                limit: 100, intervalMs: 1000, maxWaitMs: 0, keyGenerator: (url) => new URL(url).pathname.split('/')[1]!,
            });
            const call = caller([limiter]);
            await call('/limited/1');
            await call('/other/1'); // another key: not paused
            expect(await call('/limited/2').catch((e) => e)).toBeInstanceOf(RateLimitError);
        });

        it('reset() lifts the pause', async () => {
            const limiter = new RateLimitSubscriber({ limit: 100, intervalMs: 1000, maxWaitMs: 0 });
            const call = caller([limiter]);
            await call('/limited');
            expect(await call('/after').catch((e) => e)).toBeInstanceOf(RateLimitError);
            limiter.reset();
            await call('/after');
        });
    });
});
