// @vitest-environment node
/**
 * Regression tests – each test pins ONE defect observed on 2.0.0.
 * They are expected to FAIL until the matching fix lands (phase 2/3).
 *
 * Uses a real local HTTP server (no fetch stubbing) so that retry counts,
 * aborts and headers are observed from the server side, not guessed.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import * as api from '../../src';
import {
    FetchRequest,
    HttpClientEvents,
    HttpResponse,
    DefaultFetchDelegate,
    DefaulFetchDelegate,
    safeFetch,
    HttpFetchError,
} from '../../src';
import { MockFetchDelegate } from '../mocks';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

let server: http.Server;
let baseUrl: string;
let hits = 0;
let lastHeaders: http.IncomingHttpHeaders = {};
let clientAborted = 0;
let handler: Handler;

const json = (res: http.ServerResponse, status: number, body: unknown = {}) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
};

beforeAll(async () => {
    server = http.createServer((req, res) => {
        hits++;
        lastHeaders = req.headers;
        res.on('close', () => { if (!res.writableEnded) clientAborted++; });
        handler(req, res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
    hits = 0;
    clientAborted = 0;
    lastHeaders = {};
    handler = (_req, res) => json(res, 200);
});

const newRequest = (options: Record<string, unknown>, dispatcher = new NodeEventDispatcher()) =>
    ({
        dispatcher,
        request: new FetchRequest(new MockFetchDelegate(), dispatcher as any, {
            url: `${baseUrl}/x`,
            ...options,
        } as any),
    });

describe('R1 – retryCount must be honoured (was forced to 3 when < 2)', () => {
    it.each([0, 1])('retryCount=%i → exactly 1 attempt on a 500', async (retryCount) => {
        handler = (_q, res) => json(res, 500);
        await safeFetch({ url: `${baseUrl}/x`, retryCount, retryOnStatusCode: true });
        expect(hits).toBe(1);
    });

    it('guard: retryCount=2 → 2 attempts', async () => {
        handler = (_q, res) => json(res, 500);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 2, retryOnStatusCode: true });
        expect(hits).toBe(2);
    });
});

describe('R2 – cancellation must abort the in-flight request', () => {
    it('FetchRequest.cancel() aborts the socket quickly', async () => {
        handler = () => { /* never answers */ };
        const { request } = newRequest({ retryCount: 2 });
        const started = Date.now();
        const p = request.handle();
        const outcome = p.then(() => 'resolved', () => 'rejected');
        setTimeout(() => request.cancel(), 100);

        const result = await Promise.race([
            outcome,
            new Promise((r) => setTimeout(() => r('still-pending'), 1500)),
        ]);

        expect(result).toBe('rejected');
        expect(Date.now() - started).toBeLessThan(1500);
        await new Promise((r) => setTimeout(r, 100));
        expect(clientAborted).toBeGreaterThan(0);
    }, 10000);

    it('a user-provided AbortSignal is honoured by safeFetch', async () => {
        handler = () => { /* never answers */ };
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 100);
        const result = await Promise.race([
            safeFetch({ url: `${baseUrl}/x`, signal: ac.signal, retryCount: 2 }).then(
                () => 'resolved', () => 'rejected'),
            new Promise((r) => setTimeout(() => r('still-pending'), 1500)),
        ]);
        expect(result).toBe('rejected');
    }, 10000);
});

describe('R3 – non-idempotent methods must not be retried by default', () => {
    it('POST on 503 → 1 attempt', async () => {
        handler = (_q, res) => json(res, 503);
        await safeFetch({
            url: `${baseUrl}/x`, methodSend: 'POST', data: { a: 1 },
            retryCount: 3, retryOnStatusCode: true,
        });
        expect(hits).toBe(1);
    });

    it('guard: GET on 503 is still retried', async () => {
        handler = (_q, res) => json(res, 503);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 3, retryOnStatusCode: true });
        expect(hits).toBe(3);
    }, 10000);
});

describe('R4 – Node/undici network errors are classified as network errors', () => {
    it('connection refused → message says "Network error"', async () => {
        const dead = http.createServer();
        await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
        const port = (dead.address() as AddressInfo).port;
        await new Promise<void>((r) => dead.close(() => r()));

        const err = await safeFetch({ url: `http://127.0.0.1:${port}/x`, retryCount: 2 })
            .then(() => null, (e) => e);

        expect(err).toBeInstanceOf(HttpFetchError);
        expect(err.message).toMatch(/Network error/i);
    }, 15000);
});

describe('R5 – listeners may be async and are awaited; their errors reach ERROR phase', () => {
    it('async BEFORE_SEND listener can add a header before the request leaves', async () => {
        const { dispatcher, request } = newRequest({});
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, async (event: any) => {
            await new Promise((r) => setTimeout(r, 50));
            event.mergeFetchOptions({ headers: { 'x-token': 'late-token' } });
        });
        await request.handle();
        expect(lastHeaders['x-token']).toBe('late-token');
    });

    it('async listener that throws makes handle() reject (not swallowed)', async () => {
        const { dispatcher, request } = newRequest({});
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, async () => {
            throw new Error('listener-boom');
        });
        await expect(request.handle()).rejects.toThrow('listener-boom');
        expect(hits).toBe(0);
    });
});

describe('R6 – cancel() must not create an unhandled rejection', () => {
    it('no unhandledRejection after cancel() when REQUEST was not prevented', async () => {
        handler = () => { /* never answers */ };
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            const { request } = newRequest({});
            const settled = request.handle().then(() => 0, () => 0);
            setTimeout(() => request.cancel(), 50);
            await Promise.race([settled, new Promise((r) => setTimeout(r, 1000))]);
            await new Promise((r) => setTimeout(r, 100));
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
        expect(unhandled).toEqual([]);
    }, 10000);
});

describe('R7 – public runtime exports', () => {
    it('RequestType and EventTargetType enums are exported at runtime from the main entry', () => {
        expect((api as any).RequestType).toBeDefined();
        expect((api as any).RequestType?.MAIN).toBe(1);
        expect((api as any).EventTargetType).toBeDefined();
    });
});

describe('R10 – FetchRequest public accessors work inside listeners', () => {
    it('event.getRequest().url / .method are readable; headers setter works', async () => {
        const { dispatcher, request } = newRequest({ methodSend: 'GET' });
        let seen: { url?: unknown; method?: unknown } = {};
        dispatcher.addListener(HttpClientEvents.REQUEST, (event: any) => {
            const r = event.getRequest();
            seen = { url: String(r.url), method: r.method };
            r.headers = { 'x-from-setter': '1' };
        });
        await request.handle();
        expect(seen.url).toBe(`${baseUrl}/x`);
        expect(seen.method).toBe('GET');
        expect(lastHeaders['x-from-setter']).toBe('1');
    });
});

describe('R11 – REQUEST event resolve()/reject() short-circuit as documented', () => {
    it('resolve(response) returns that response without any HTTP call', async () => {
        const { dispatcher, request } = newRequest({});
        const cached = new HttpResponse(new Response('{}'), { cached: true });
        dispatcher.addListener(HttpClientEvents.REQUEST, (event: any) => event.resolve(cached));
        const response: any = await request.handle();
        expect(response.data).toEqual({ cached: true });
        expect(hits).toBe(0);
    });

    it('reject(error) makes handle() reject without any HTTP call', async () => {
        const { dispatcher, request } = newRequest({});
        dispatcher.addListener(HttpClientEvents.REQUEST, (event: any) =>
            event.reject(new Error('gate-closed')));
        await expect(request.handle()).rejects.toThrow('gate-closed');
        expect(hits).toBe(0);
    });
});

describe('R12 – TERMINATE receives null (not undefined) when there is no response', () => {
    it('getResponse() === null on error', async () => {
        const { dispatcher, request } = newRequest({});
        let seen: unknown = 'unset';
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, () => { throw new Error('boom'); });
        dispatcher.addListener(HttpClientEvents.TERMINATE, (event: any) => { seen = event.getResponse(); });
        await expect(request.handle()).rejects.toThrow('boom');
        expect(seen).toBeNull();
    });
});

describe('R13 – the library is silent by default (no console output)', () => {
    const consoleSpies = () => (['log', 'info', 'warn', 'error', 'debug'] as const)
        .map((m) => vi.spyOn(console, m).mockImplementation(() => { }));

    it('default delegate + retried 503 write nothing to the console', async () => {
        const spies = consoleSpies();
        handler = (_q, res) => json(res, 503);
        const dispatcher = new NodeEventDispatcher();
        const request = new FetchRequest(undefined as any, dispatcher as any, {
            url: `${baseUrl}/x`, retryCount: 2, retryOnStatusCode: true,
        } as any);
        await request.handle();
        expect(hits).toBe(2);
        spies.forEach((s) => expect(s).not.toHaveBeenCalled());
        spies.forEach((s) => s.mockRestore());
    }, 10000);

    it('deprecated misspelled alias still works and is a DefaultFetchDelegate', () => {
        expect(new DefaulFetchDelegate()).toBeInstanceOf(DefaultFetchDelegate);
    });
});

describe('R21 – retryMethods opt-in (documented in API.md / safeFetch.md)', () => {
    it('POST is retried when explicitly listed in retryMethods', async () => {
        handler = (_q, res) => json(res, 503);
        await safeFetch({
            url: `${baseUrl}/x`, methodSend: 'POST', data: { a: 1 },
            retryCount: 2, retryOnStatusCode: true, retryMethods: ['POST'],
        });
        expect(hits).toBe(2);
    }, 10000);

    it('a method left out of a custom retryMethods list is not retried', async () => {
        handler = (_q, res) => json(res, 503);
        await safeFetch({
            url: `${baseUrl}/x`, methodSend: 'GET',
            retryCount: 3, retryOnStatusCode: true, retryMethods: ['PUT'],
        });
        expect(hits).toBe(1);
    });

    it('4xx is never retried even with retryOnStatusCode', async () => {
        handler = (_q, res) => json(res, 404);
        await safeFetch({ url: `${baseUrl}/x`, retryCount: 3, retryOnStatusCode: true });
        expect(hits).toBe(1);
    });
});
