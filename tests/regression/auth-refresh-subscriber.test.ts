// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import {
    FetchRequest, AuthSubscriber, AuthRefreshSubscriber, DeduplicationSubscriber, CacheSubscriber,
    RateLimitSubscriber, RateLimitError, IdempotencyKeySubscriber,
} from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits: Array<{ method?: string; path: string; auth?: string; key?: string | string[]; body: string }> = [];
let validToken = 'good';
let alwaysReject = false;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            hits.push({ method: req.method, path: req.url ?? '', auth: req.headers.authorization, key: req.headers['idempotency-key'], body });
            const respond = () => {
                const ok = !alwaysReject && req.headers.authorization === `Bearer ${validToken}`;
                res.statusCode = ok ? 200 : 401;
                res.setHeader('content-type', 'application/json');
                if (ok) res.setHeader('cache-control', 'max-age=60');
                res.end(ok ? '{"ok":true}' : '{"error":"expired"}');
            };
            if ((req.url ?? '').startsWith('/slow')) setTimeout(respond, 150); else respond();
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});

let store = { token: 'expired' };
let refreshCalls = 0;
beforeEach(() => { hits = []; validToken = 'good'; alwaysReject = false; store = { token: 'expired' }; refreshCalls = 0; });

const setup = (extra: any[] = [], refreshOptions: Record<string, unknown> = {}) => {
    const dispatcher = new NodeEventDispatcher();
    dispatcher.addSubscriber(new AuthSubscriber({ token: () => store.token }));
    extra.forEach((s) => dispatcher.addSubscriber(s));
    dispatcher.addSubscriber(new AuthRefreshSubscriber({
        dispatcher: dispatcher as any,
        refresh: async () => { refreshCalls++; await new Promise((r) => setTimeout(r, 30)); store.token = 'good'; },
        ...refreshOptions,
    }));
    return (path = '/x', options: Record<string, unknown> = {}): Promise<any> =>
        new FetchRequest(new MockFetchDelegate(), dispatcher as any,
            { url: `${origin}${path}`, retryCount: 1, ...options } as any).handle();
};

describe('AuthRefreshSubscriber', () => {
    it('refreshes on 401 and replays the request with the new token', async () => {
        const call = setup();
        const response = await call('/x');
        expect(response.statusCode).toBe(200);
        expect(response.data).toEqual({ ok: true });
        expect(refreshCalls).toBe(1);
        expect(hits.map((h) => h.auth)).toEqual(['Bearer expired', 'Bearer good']);
    });

    it('uses the token returned by refresh() when there is no AuthSubscriber', async () => {
        const dispatcher = new NodeEventDispatcher();
        dispatcher.addSubscriber(new AuthRefreshSubscriber({
            dispatcher: dispatcher as any, refresh: () => 'good',
        }));
        const response = await new FetchRequest(new MockFetchDelegate(), dispatcher as any,
            { url: `${origin}/x`, headers: { Authorization: 'Bearer expired' } } as any).handle();
        expect(response.statusCode).toBe(200);
        expect(hits.map((h) => h.auth)).toEqual(['Bearer expired', 'Bearer good']);
    });

    it('five requests that fail together share ONE refresh', async () => {
        const call = setup();
        const responses = await Promise.all([1, 2, 3, 4, 5].map((i) => call(`/r${i}`)));
        expect(responses.every((r) => r.statusCode === 200)).toBe(true);
        expect(refreshCalls).toBe(1);
        expect(hits).toHaveLength(10);
    });

    it('a request started before the refresh finished is replayed without a second refresh', async () => {
        const call = setup();
        const slow = call('/slow');                       // started with the old token, answers 401 after 150 ms
        await new Promise((r) => setTimeout(r, 10));
        const fast = await call('/fast');                 // 401 → refresh (30 ms) → replay
        const late = await slow;                          // 401 arrives after the refresh was done
        expect(fast.statusCode).toBe(200);
        expect(late.statusCode).toBe(200);
        expect(refreshCalls).toBe(1);
    });

    it('never loops: a server that keeps answering 401 gets exactly one replay', async () => {
        alwaysReject = true;
        const call = setup();
        const response = await call('/x');
        expect(response.statusCode).toBe(401);
        expect(refreshCalls).toBe(1);
        expect(hits).toHaveLength(2);
    });

    it('when refresh fails the caller gets the 401 and onRefreshFailed is called', async () => {
        const failures: unknown[] = [];
        const call = setup([], {
            refresh: async () => { refreshCalls++; throw new Error('refresh token expired'); },
            onRefreshFailed: (e: unknown) => failures.push(e),
        });
        const response = await call('/x');
        expect(response.statusCode).toBe(401);
        expect(failures).toHaveLength(1);
        expect((failures[0] as Error).message).toBe('refresh token expired');
        expect(hits).toHaveLength(1);
    });

    it('does nothing on other statuses', async () => {
        store.token = 'good';
        const call = setup();
        await call('/x');
        expect(refreshCalls).toBe(0);
        expect(hits).toHaveLength(1);
    });

    it('ignores origins that are not listed', async () => {
        const call = setup([], { origins: ['https://api.other.com'] });
        const response = await call('/x');
        expect(response.statusCode).toBe(401);
        expect(refreshCalls).toBe(0);
    });

    it('a replayed GET does not wait for the original one (no deadlock with DeduplicationSubscriber)', async () => {
        const call = setup([new DeduplicationSubscriber()]);
        const response = await Promise.race([
            call('/x'),
            new Promise<any>((_, reject) => setTimeout(() => reject(new Error('deadlock')), 3000)),
        ]);
        expect(response.statusCode).toBe(200);
    }, 6000);

    it('replays a POST with its body and the same Idempotency-Key', async () => {
        const call = setup([new IdempotencyKeySubscriber()]);
        const response = await call('/orders', { methodSend: 'POST', data: { item: 1 } });
        expect(response.statusCode).toBe(200);
        expect(hits).toHaveLength(2);
        expect(hits[1]!.body).toBe(hits[0]!.body);
        expect(hits[0]!.body).toContain('"item":1');
        expect(hits[1]!.key).toBeDefined();
        expect(hits[1]!.key).toBe(hits[0]!.key);
    });

    it('the replay goes through the other subscribers: the rate limit sees it', async () => {
        const call = setup([new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 0 })]);
        const error = await call('/x').catch((e) => e);
        expect(error).toBeInstanceOf(RateLimitError); // the replay was refused by the limiter
        expect(hits).toHaveLength(1);
    });

    it('the cache keeps the replayed response, never the 401', async () => {
        const call = setup([new CacheSubscriber()]);
        await call('/cached', { methodSend: 'GET' });
        const second = await call('/cached', { methodSend: 'GET' });
        expect(second.statusCode).toBe(200);
        expect(hits).toHaveLength(2); // 401 + replay; the second call came from the cache
    });
});
