// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CircuitOpenError, RateLimitError } from '../../src';
import { createApiClient, type Tokens } from '../helpers/createApiClient';

type Hit = { method?: string; path: string; auth?: string; client?: string; key?: string | string[] };
let server: http.Server;
let api: string;
let hits: Hit[] = [];
let postFailures = 0;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const path = req.url ?? '';
        hits.push({
            method: req.method, path, auth: req.headers.authorization,
            client: req.headers['x-client'] as string, key: req.headers['idempotency-key'],
        });
        req.resume();
        req.on('end', () => {
            const send = (status: number, body = '{"ok":true}', extra: Record<string, string> = {}) => {
                res.statusCode = status;
                res.setHeader('content-type', 'application/json');
                Object.entries(extra).forEach(([k, v]) => res.setHeader(k, v));
                res.end(body);
            };
            if (req.headers.authorization !== 'Bearer good') return send(401, '{"error":"expired"}');
            if (path.startsWith('/v1/down')) return send(500, '{"error":"down"}');
            if (req.method === 'POST' && postFailures > 0) { postFailures--; return send(503, '{"error":"busy"}'); }
            if (path.startsWith('/v1/slow')) return void setTimeout(() => send(200), 100);
            send(200);
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});

let token = 'expired';
let refreshCalls = 0;
let loggedOut = false;
const tokens: Tokens = {
    getAccessToken: () => token,
    refresh: async () => { refreshCalls++; await new Promise((r) => setTimeout(r, 20)); token = 'good'; },
    userId: () => 'u1',
    logout: () => { loggedOut = true; },
};
let lines: string[] = [];
const logger = { info: (m: string) => lines.push(m), error: (m: string) => lines.push(`E ${m}`) };

beforeEach(() => { hits = []; token = 'expired'; refreshCalls = 0; loggedOut = false; lines = []; postFailures = 0; });

describe('createApiClient (the example of docs/EXAMPLES.md)', () => {
    it('resolves the URL, adds the default header and the token', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger });
        const response = await request('users');
        expect(response.statusCode).toBe(200);
        expect(hits).toEqual([expect.objectContaining({ path: '/v1/users', auth: 'Bearer good', client: 'web' })]);
    });

    it('expired token: one refresh for several requests, every one is replayed and succeeds', async () => {
        const request = createApiClient({ api, tokens, logger });
        const responses = await Promise.all(['a', 'b', 'c', 'd'].map((p) => request(`users/${p}`)));
        expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
        expect(refreshCalls).toBe(1);
        expect(hits.filter((h) => h.auth === 'Bearer good')).toHaveLength(4);
    });

    it('the cache serves the second identical GET, and a POST on the same URL invalidates it', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger });
        await request('users'); await request('users');
        expect(hits).toHaveLength(1);
        await request('users', { methodSend: 'POST', data: { name: 'Alice' } });
        await request('users');
        expect(hits.map((h) => h.method)).toEqual(['GET', 'POST', 'GET']);
    });

    it('three identical concurrent GET share one network call', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger });
        const responses = await Promise.all([request('slow'), request('slow'), request('slow')]);
        expect(responses.every((r) => r.statusCode === 200)).toBe(true);
        expect(hits).toHaveLength(1);
    });

    it('a POST retried after a 503 carries the same Idempotency-Key', async () => {
        token = 'good'; postFailures = 1;
        const request = createApiClient({ api, tokens, logger });
        const response = await request('orders', { methodSend: 'POST', data: { item: 1 }, retryMethods: ['POST'] });
        expect(response.statusCode).toBe(200);
        expect(hits).toHaveLength(2);
        expect(hits[0]!.key).toBeDefined();
        expect(hits[1]!.key).toBe(hits[0]!.key);
    });

    it('the rate limit spaces calls out instead of failing', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger, rateLimit: { limit: 2, intervalMs: 200 } });
        const t0 = Date.now();
        await Promise.all(['1', '2', '3', '4'].map((p) => request(`users/${p}`)));
        expect(hits).toHaveLength(4);
        expect(Date.now() - t0).toBeGreaterThanOrEqual(170);
    });

    it('the circuit opens after 5 failures and the 6th call sends nothing', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger, rateLimit: { limit: 100, intervalMs: 1000 } });
        for (let i = 0; i < 5; i++) await request(`down/${i}`, { retryCount: 1 });
        expect(hits).toHaveLength(5);
        const error = await request('down/6', { retryCount: 1 }).catch((e) => e);
        expect(error).toBeInstanceOf(CircuitOpenError);
        expect(hits).toHaveLength(5);
    });

    it('refresh failure: the caller gets the 401 and the user is logged out', async () => {
        const failing: Tokens = { ...tokens, refresh: async () => { throw new Error('refresh token expired'); } };
        const request = createApiClient({ api, tokens: failing, logger: logger });
        const response = await request('users');
        expect(response.statusCode).toBe(401);
        expect(loggedOut).toBe(true);
        expect(hits).toHaveLength(1); // nothing was replayed
    });

    it('never logs the token', async () => {
        token = 'good';
        await createApiClient({ api, tokens, logger })('users');
        expect(lines.join('\n')).not.toContain('good');
        expect(lines[0]).toContain('/v1/users');
    });

    it('a refused call (rate limit with maxWaitMs) is a RateLimitError, not a server failure', async () => {
        token = 'good';
        const request = createApiClient({ api, tokens, logger, rateLimit: { limit: 1, intervalMs: 60_000 } });
        await request('users/1');
        const error = await request('users/2').catch((e) => e);
        expect(error).toBeInstanceOf(RateLimitError);
    });
});