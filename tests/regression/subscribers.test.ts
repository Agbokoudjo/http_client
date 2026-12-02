// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { FetchRequest, ScopingSubscriber, AuthSubscriber, LoggerSubscriber } from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let origin: string;
let seen: { url?: string; headers: http.IncomingHttpHeaders } = { headers: {} };
let status = 200;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        seen = { url: req.url, headers: req.headers };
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
beforeEach(() => { seen = { headers: {} }; status = 200; });

const run = (url: string, subscribers: any[], options: Record<string, unknown> = {}) => {
    const dispatcher = new NodeEventDispatcher();
    subscribers.forEach((s) => dispatcher.addSubscriber(s));
    return new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url, ...options } as any).handle();
};

describe('ScopingSubscriber', () => {
    it('resolves a relative URL against baseUri and adds default headers', async () => {
        await run('users', [new ScopingSubscriber({ baseUri: `${origin}/v1/`, headers: { 'x-client': 'web' } })]);
        expect(seen.url).toBe('/v1/users');
        expect(seen.headers['x-client']).toBe('web');
        expect(seen.headers.accept).toMatch(/application\/json/); // defaults survive
    });

    it('a header set on the request is not overridden', async () => {
        await run('users', [new ScopingSubscriber({ baseUri: `${origin}/v1/`, headers: { 'x-client': 'web' } })],
            { headers: { 'x-client': 'mine' } });
        expect(seen.headers['x-client']).toBe('mine');
    });

    it('an absolute URL on another origin is untouched and gets no default headers', async () => {
        await run(`${origin}/abs`, [new ScopingSubscriber({ baseUri: 'http://example.invalid/', headers: { 'x-client': 'web' } })]);
        expect(seen.url).toBe('/abs');
        expect(seen.headers['x-client']).toBeUndefined();
    });
});

describe('AuthSubscriber', () => {
    it('adds a Bearer token from an async provider', async () => {
        await run(`${origin}/x`, [new AuthSubscriber({ token: async () => 'abc' })]);
        expect(seen.headers.authorization).toBe('Bearer abc');
    });

    it('never sends the token to an origin that is not listed', async () => {
        await run(`${origin}/x`, [new AuthSubscriber({ token: 'abc', origins: ['https://api.other.com'] })]);
        expect(seen.headers.authorization).toBeUndefined();
    });

    it('keeps an Authorization header already on the request; raw API key with scheme ""', async () => {
        await run(`${origin}/x`, [new AuthSubscriber({ token: 'abc' })], { headers: { Authorization: 'Basic zzz' } });
        expect(seen.headers.authorization).toBe('Basic zzz');
        await run(`${origin}/x`, [new AuthSubscriber({ token: 'k', header: 'X-Api-Key', scheme: '' })]);
        expect(seen.headers['x-api-key']).toBe('k');
    });

    it('a missing token adds nothing', async () => {
        await run(`${origin}/x`, [new AuthSubscriber({ token: () => null })]);
        expect(seen.headers.authorization).toBeUndefined();
    });
});

describe('LoggerSubscriber', () => {
    const logger = () => {
        const lines: string[] = [];
        return { lines, info: (m: string) => lines.push(m), error: (m: string) => lines.push(`E ${m}`) };
    };

    it('logs one line out and one line back, without headers', async () => {
        const l = logger();
        await run(`${origin}/x`, [new LoggerSubscriber(l), new AuthSubscriber({ token: 'secret' })]);
        expect(l.lines).toEqual([`→ GET ${origin}/x`, `← 200 GET ${origin}/x`]);
        expect(l.lines.join()).not.toContain('secret');
    });

    it('logs the error line when the request fails', async () => {
        const l = logger();
        const dispatcher = new NodeEventDispatcher();
        dispatcher.addSubscriber(new LoggerSubscriber(l));
        dispatcher.addListener('http_client.before_send', () => { throw new Error('boom'); });
        await expect(new FetchRequest(new MockFetchDelegate(), dispatcher as any, { url: `${origin}/x` } as any).handle())
            .rejects.toThrow('boom');
        expect(l.lines.at(-1)).toMatch(/^E ✗ GET .* — boom$/);
    });
});
