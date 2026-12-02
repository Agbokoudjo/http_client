// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { safeFetch, GenericRetryStrategy, parseRetryAfter, HttpFetchError } from '../../src';

let server: http.Server;
let baseUrl: string;
let hits = 0;
let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
const json = (res: http.ServerResponse, status: number, headers: Record<string, string> = {}) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end('{}');
};

beforeAll(async () => {
    server = http.createServer((req, res) => { hits++; handler(req, res); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = 0; handler = (_q, res) => json(res, 200); });

const fast = (o: ConstructorParameters<typeof GenericRetryStrategy>[0] = {}) =>
    new GenericRetryStrategy({ delayMs: 10, jitter: 0, ...o });

describe('GenericRetryStrategy (unit)', () => {
    it('exponential delay: 10, 20, 40 and capped by maxDelayMs', () => {
        const s = fast({ maxDelayMs: 30 });
        const d = (attempt: number) => s.getDelay({ attempt, maxAttempts: 9, reason: 'error', url: 'x', method: 'GET' });
        expect([d(1), d(2), d(3), d(4)]).toEqual([10, 20, 30, 30]);
    });

    it('jitter stays within ±jitter and uses the injected random source', () => {
        const lo = new GenericRetryStrategy({ delayMs: 100, jitter: 0.5, random: () => 0 });
        const hi = new GenericRetryStrategy({ delayMs: 100, jitter: 0.5, random: () => 0.999999 });
        const ctx = { attempt: 1, maxAttempts: 3, reason: 'error' as const, url: 'x', method: 'GET' };
        expect(lo.getDelay(ctx)).toBe(50);
        expect(hi.getDelay(ctx)).toBeGreaterThanOrEqual(149);
    });

    it('parseRetryAfter: seconds, HTTP date, garbage', () => {
        const r = (v: string) => new Response('', { headers: { 'retry-after': v } });
        expect(parseRetryAfter(r('2'))).toBe(2000);
        expect(parseRetryAfter(r(new Date(10_000).toUTCString()), 4000)).toBe(6000);
        expect(parseRetryAfter(r('soon'))).toBeNull();
        expect(parseRetryAfter(new Response(''))).toBeNull();
    });

    it('Retry-After wins over the computed delay, still capped by maxDelayMs', () => {
        const res = new Response('', { status: 429, headers: { 'retry-after': '5' } });
        const ctx = { attempt: 1, maxAttempts: 3, reason: 'status' as const, url: 'x', method: 'GET', response: res };
        expect(fast().getDelay(ctx)).toBe(5000);
        expect(fast({ maxDelayMs: 100 }).getDelay(ctx)).toBe(100);
    });
});

describe('retryStrategy in safeFetch', () => {
    it('429 is retried with the strategy (never with the built-in rules)', async () => {
        let n = 0;
        handler = (_q, res) => (++n < 3 ? json(res, 429) : json(res, 200));
        const response: any = await safeFetch({ url: `${baseUrl}/x`, retryCount: 5, retryStrategy: fast() });
        expect(hits).toBe(3);
        expect(response.succeeded).toBe(true);
    });

    it('guard: without strategy 429 stays a single attempt', async () => {
        handler = (_q, res) => json(res, 429);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 5, retryOnStatusCode: true });
        expect(hits).toBe(1);
    });

    it('status not listed in statusCodes is not retried; last attempt returns the error response', async () => {
        handler = (_q, res) => json(res, 404);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 5, retryStrategy: fast() });
        expect(hits).toBe(1);
        hits = 0;
        handler = (_q, res) => json(res, 503);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 3, retryStrategy: fast() });
        expect(hits).toBe(3);
    });

    it('retryCount and retryMethods still apply (POST single attempt)', async () => {
        handler = (_q, res) => json(res, 503);
        await safeFetch({ url: `${baseUrl}/x`, methodSend: 'POST', data: { a: 1 }, retryCount: 4, retryStrategy: fast() });
        expect(hits).toBe(1);
    });

    it('retryOnError:false → a timeout is not retried', async () => {
        handler = () => { /* never answers */ };
        const err = await safeFetch({
            url: `${baseUrl}/x`, timeout: 100, retryCount: 3,
            retryStrategy: fast({ retryOnError: false }),
        }).then(() => null, (e) => e);
        expect(err).toBeInstanceOf(HttpFetchError);
        expect(hits).toBe(1);
    }, 10000);

    it('onRetry is called with attempt, reason and delay; its errors are ignored', async () => {
        handler = (_q, res) => json(res, 503);
        const seen: Array<[number, string, number]> = [];
        await safeFetch({
            url: `${baseUrl}/x`, retryCount: 3, retryStrategy: fast(),
            onRetry: (c) => { seen.push([c.attempt, c.reason, c.delay]); throw new Error('ignored'); },
        });
        expect(seen).toEqual([[1, 'status', 10], [2, 'status', 20]]);
    });

    it('Retry-After header delays the next attempt', async () => {
        let n = 0;
        handler = (_q, res) => (++n < 2 ? json(res, 503, { 'retry-after': '1' }) : json(res, 200));
        const t = Date.now();
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 2, retryStrategy: fast() });
        expect(Date.now() - t).toBeGreaterThanOrEqual(950);
        expect(hits).toBe(2);
    }, 10000);

    it('cancelling during the wait aborts immediately and is not retried', async () => {
        handler = (_q, res) => json(res, 503, { 'retry-after': '30' });
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 150);
        const t = Date.now();
        const err = await safeFetch({
            url: `${baseUrl}/x`, retryCount: 3, signal: ac.signal, retryStrategy: fast(),
        }).then(() => null, (e) => e);
        expect(Date.now() - t).toBeLessThan(3000);
        expect(err).toBeInstanceOf(HttpFetchError);
        expect(err.message).toMatch(/cancelled/i);
        expect(hits).toBe(1);
    }, 10000);
});
