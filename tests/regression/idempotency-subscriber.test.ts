// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { FetchRequest, IdempotencyKeySubscriber } from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let seen: Array<{ method?: string; key?: string | string[] }> = [];
let failFirst = 0;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        seen.push({ method: req.method, key: req.headers['idempotency-key'] });
        res.setHeader('content-type', 'application/json');
        if (failFirst > 0) { failFirst--; res.statusCode = 503; }
        res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { seen = []; failFirst = 0; });

const run = (subscribers: any[], options: Record<string, unknown> = {}) => {
    const dispatcher = new NodeEventDispatcher();
    subscribers.forEach((s) => dispatcher.addSubscriber(s));
    return new FetchRequest(new MockFetchDelegate(), dispatcher as any,
        { url: `${origin}/x`, ...options } as any).handle();
};

describe('IdempotencyKeySubscriber', () => {
    it('adds a UUID key on POST', async () => {
        await run([new IdempotencyKeySubscriber()], { methodSend: 'POST', data: { a: 1 } });
        expect(String(seen[0]!.key)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('adds nothing on GET, PUT and DELETE by default, and a key on PATCH', async () => {
        const sub = new IdempotencyKeySubscriber();
        await run([sub]); await run([sub], { methodSend: 'PUT', data: {} }); await run([sub], { methodSend: 'DELETE' });
        await run([sub], { methodSend: 'PATCH', data: {} });
        expect(seen.map((s) => [s.method, s.key !== undefined])).toEqual([
            ['GET', false], ['PUT', false], ['DELETE', false], ['PATCH', true],
        ]);
    });

    it('every retry attempt carries the SAME key', async () => {
        failFirst = 2;
        await run([new IdempotencyKeySubscriber()], {
            methodSend: 'POST', data: { a: 1 }, retryCount: 3, retryOnStatusCode: true, retryMethods: ['POST'],
            retryStrategy: { shouldRetry: () => true, getDelay: () => 0 },
        });
        expect(seen).toHaveLength(3);
        expect(new Set(seen.map((s) => s.key)).size).toBe(1);
        expect(seen[0]!.key).toBeDefined();
    });

    it('two separate requests get two different keys', async () => {
        const sub = new IdempotencyKeySubscriber();
        await run([sub], { methodSend: 'POST', data: {} });
        await run([sub], { methodSend: 'POST', data: {} });
        expect(seen[0]!.key).not.toBe(seen[1]!.key);
    });

    it('keeps a key set by the caller', async () => {
        await run([new IdempotencyKeySubscriber()], { methodSend: 'POST', data: {}, headers: { 'Idempotency-Key': 'mine' } });
        expect(seen[0]!.key).toBe('mine');
    });

    it('supports a custom header, generator, method list and origin allow-list', async () => {
        await run([new IdempotencyKeySubscriber({ header: 'X-Request-Id', generator: () => 'fixed', methods: ['PUT'] })],
            { methodSend: 'PUT', data: {} });
        await run([new IdempotencyKeySubscriber({ origins: ['https://api.other.com'] })], { methodSend: 'POST', data: {} });
        expect(seen[1]!.key).toBeUndefined(); // origin not listed
    });

    it('custom header name reaches the server', async () => {
        let got: any;
        const s2 = http.createServer((req, res) => { got = req.headers['x-request-id']; res.end('{}'); });
        await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
        const url = `http://127.0.0.1:${(s2.address() as AddressInfo).port}/`;
        const d = new NodeEventDispatcher();
        d.addSubscriber(new IdempotencyKeySubscriber({ header: 'X-Request-Id', generator: () => 'fixed', methods: ['PUT'] }));
        await new FetchRequest(new MockFetchDelegate(), d as any, { url, methodSend: 'PUT', data: {} } as any).handle();
        s2.closeAllConnections?.(); s2.close();
        expect(got).toBe('fixed');
    });
});
