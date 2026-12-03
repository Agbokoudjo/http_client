// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { FetchRequest, CacheSubscriber, MemoryCacheStorage } from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits = 0;
let reply: (req: http.IncomingMessage, res: http.ServerResponse) => void;
const ok = (res: http.ServerResponse, extra: Record<string, string> = {}, status = 200) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
    res.end(JSON.stringify({ n: hits }));
};

beforeAll(async () => {
    server = http.createServer((req, res) => { hits++; reply(req, res); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = 0; reply = (_q, res) => ok(res); });

const client = (cache: CacheSubscriber) => {
    const dispatcher = new NodeEventDispatcher();
    dispatcher.addSubscriber(cache);
    return (path: string, options: Record<string, unknown> = {}): Promise<any> =>
        new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url: `${origin}${path}`, ...options } as any).handle();
};

describe('CacheSubscriber', () => {
    it('second GET is served from the cache (no network)', async () => {
        const get = client(new CacheSubscriber());
        const a = await get('/x');
        const b = await get('/x');
        expect(hits).toBe(1);
        expect(b.data).toEqual(a.data);
    });

    it('different URLs are cached separately', async () => {
        const get = client(new CacheSubscriber());
        await get('/a'); await get('/b'); await get('/a');
        expect(hits).toBe(2);
    });

    it('an entry expires after ttlMs', async () => {
        const get = client(new CacheSubscriber({ ttlMs: 50 }));
        await get('/x');
        await new Promise((r) => setTimeout(r, 90));
        await get('/x');
        expect(hits).toBe(2);
    });

    it('POST is never cached', async () => {
        const get = client(new CacheSubscriber());
        await get('/x', { methodSend: 'POST', data: { a: 1 } });
        await get('/x', { methodSend: 'POST', data: { a: 1 } });
        expect(hits).toBe(2);
    });

    it('error responses are not cached', async () => {
        reply = (_q, res) => ok(res, {}, 500);
        const get = client(new CacheSubscriber());
        await get('/x'); await get('/x');
        expect(hits).toBe(2);
    });

    it('Cache-Control: no-store is respected; ignored when respectCacheControl=false', async () => {
        reply = (_q, res) => ok(res, { 'cache-control': 'no-store' });
        let get = client(new CacheSubscriber());
        await get('/x'); await get('/x');
        expect(hits).toBe(2);

        hits = 0;
        get = client(new CacheSubscriber({ respectCacheControl: false }));
        await get('/x'); await get('/x');
        expect(hits).toBe(1);
    });

    it('Cache-Control: max-age overrides ttlMs', async () => {
        reply = (_q, res) => ok(res, { 'cache-control': 'max-age=3600' });
        const get = client(new CacheSubscriber({ ttlMs: 10 }));
        await get('/x');
        await new Promise((r) => setTimeout(r, 40));
        await get('/x');
        expect(hits).toBe(1);
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('a successful %s invalidates the cached GET of that URL', async (m) => {
        const get = client(new CacheSubscriber());
        await get('/x'); await get('/x');
        expect(hits).toBe(1);
        await get('/x', { methodSend: m, data: { a: 1 } });
        await get('/x');
        expect(hits).toBe(3);
    });

    it('keyGenerator separates users', async () => {
        const get = client(new CacheSubscriber(undefined,undefined,(c) => `${c.headers.get('x-user')} ${c.url}`));
        await get('/x', { headers: { 'x-user': 'a' } });
        await get('/x', { headers: { 'x-user': 'b' } });
        await get('/x', { headers: { 'x-user': 'a' } });
        expect(hits).toBe(2);
    });

    it('a failing storage never breaks the request', async () => {
        const boom = () => { throw new Error('storage down'); };
        const get = client(new CacheSubscriber(undefined,{ get: boom, set: boom, delete: boom }));
        await expect(get('/x')).resolves.toBeDefined();
        await expect(get('/x')).resolves.toBeDefined();
        expect(hits).toBe(2);
    });

    it('MemoryCacheStorage evicts the oldest entry', async () => {
        const storage = new MemoryCacheStorage(2);
        const get = client(new CacheSubscriber(undefined, storage));
        await get('/a'); await get('/b'); await get('/c');
        expect(storage.size).toBe(2);
        await get('/a'); // evicted → network again
        expect(hits).toBe(4);
    });

    it('a stream response is not cached', async () => {
        const get = client(new CacheSubscriber());
        await get('/x', { responseType: 'stream' });
        await get('/x', { responseType: 'stream' });
        expect(hits).toBe(2);
    });
});
