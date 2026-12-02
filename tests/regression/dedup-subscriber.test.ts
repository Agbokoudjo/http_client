// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { FetchRequest, DeduplicationSubscriber, CacheSubscriber } from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let hits = 0;
let delayMs = 120;
let mode: 'ok' | 'destroy' = 'ok';

beforeAll(async () => {
    server = http.createServer((req, res) => {
        hits++;
        const n = hits;
        setTimeout(() => {
            if (mode === 'destroy') return req.socket.destroy();
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ n }));
        }, delayMs);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { hits = 0; delayMs = 120; mode = 'ok'; });

const setup = (dedup: DeduplicationSubscriber, extra: any[] = []) => {
    const dispatcher = new NodeEventDispatcher();
    extra.forEach((s) => dispatcher.addSubscriber(s));
    dispatcher.addSubscriber(dedup);
    const make = (path: string, options: Record<string, unknown> = {}) =>
        new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url: `${origin}${path}`, retryCount: 1, ...options } as any);
    return { make, call: (path: string, options: Record<string, unknown> = {}): Promise<any> => make(path, options).handle() };
};
const settle = (p: Promise<any>) => p.then((r) => r, (e) => e);

describe('DeduplicationSubscriber', () => {
    it('concurrent identical GETs make ONE network call and share the response', async () => {
        const dedup = new DeduplicationSubscriber();
        const { call } = setup(dedup);
        const [a, b, c] = await Promise.all([call('/x'), call('/x'), call('/x')]);
        expect(hits).toBe(1);
        expect([a.data, b.data, c.data]).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
        expect(dedup.pending).toBe(0);
    });

    it('different URLs are not merged', async () => {
        const { call } = setup(new DeduplicationSubscriber());
        await Promise.all([call('/a'), call('/b')]);
        expect(hits).toBe(2);
    });

    it('POST is never merged', async () => {
        const { call } = setup(new DeduplicationSubscriber());
        await Promise.all([call('/x', { methodSend: 'POST', data: { a: 1 } }), call('/x', { methodSend: 'POST', data: { a: 1 } })]);
        expect(hits).toBe(2);
    });

    it('nothing is kept afterwards: sequential calls both go out (that is the cache\'s job)', async () => {
        const { call } = setup(new DeduplicationSubscriber());
        await call('/x');
        await call('/x');
        expect(hits).toBe(2);
    });

    it('a network failure of the leader is shared; the next call starts clean', async () => {
        mode = 'destroy';
        const dedup = new DeduplicationSubscriber();
        const { call } = setup(dedup);
        const [a, b] = await Promise.all([settle(call('/x')), settle(call('/x'))]);
        expect(a).toBeInstanceOf(Error);
        expect(b).toBeInstanceOf(Error);
        expect(hits).toBe(1);
        expect(dedup.pending).toBe(0);
        mode = 'ok';
        expect((await call('/x')).data).toEqual({ n: 2 });
    }, 15000);

    it('cancelling the LEADER does not cancel the followers: one takes over', async () => {
        const { make } = setup(new DeduplicationSubscriber());
        const leader = make('/x');
        const follower = make('/x');
        const leaderResult = settle(leader.handle());
        await new Promise((r) => setTimeout(r, 30));
        const followerResult = settle(follower.handle());
        await new Promise((r) => setTimeout(r, 30));
        leader.cancel();

        expect(await leaderResult).toBeInstanceOf(Error);
        const res = await followerResult;
        expect(res.succeeded).toBe(true);
        expect(hits).toBe(2); // the aborted one + the follower that took over
    }, 15000);

    it('a follower cancelled while waiting is rejected as cancelled; the leader is not affected', async () => {
        const { make } = setup(new DeduplicationSubscriber());
        const leader = make('/x');
        const follower = make('/x');
        const leaderResult = settle(leader.handle());
        await new Promise((r) => setTimeout(r, 30));
        const followerResult = settle(follower.handle());
        await new Promise((r) => setTimeout(r, 20));
        follower.cancel();

        const f = await followerResult;
        expect(f).toBeInstanceOf(Error);
        expect(f.message).toMatch(/cancelled/i);
        expect((await leaderResult).succeeded).toBe(true);
        expect(hits).toBe(1);
    }, 15000);

    it('an explicit signal interrupts a follower\'s wait at once', async () => {
        delayMs = 600;
        const { call } = setup(new DeduplicationSubscriber());
        const leader = settle(call('/x'));
        await new Promise((r) => setTimeout(r, 30));
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 50);
        const t = Date.now();
        const f = await settle(call('/x', { signal: ac.signal }));
        expect(Date.now() - t).toBeLessThan(400);
        expect(f).toBeInstanceOf(Error);
        await leader;
    }, 15000);

    it('keyGenerator separates users', async () => {
        const { call } = setup(new DeduplicationSubscriber({ keyGenerator: (c) => `${c.headers.get('x-user')} ${c.url}` }));
        await Promise.all([
            call('/x', { headers: { 'x-user': 'a' } }),
            call('/x', { headers: { 'x-user': 'b' } }),
            call('/x', { headers: { 'x-user': 'a' } }),
        ]);
        expect(hits).toBe(2);
    });

    it('works with CacheSubscriber: one call, the result is cached for later', async () => {
        const { call } = setup(new DeduplicationSubscriber(), [new CacheSubscriber()]);
        await Promise.all([call('/x'), call('/x')]);
        await call('/x');
        expect(hits).toBe(1);
    });
});
