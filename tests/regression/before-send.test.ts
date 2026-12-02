// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { FetchRequest, HttpClientEvents } from '../../src';
import { MockFetchDelegate } from '../mocks';

let server: http.Server;
let baseUrl: string;
let seen: { url?: string; headers: http.IncomingHttpHeaders; body: string } = { headers: {}, body: '' };

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            seen = { url: req.url, headers: req.headers, body };
            res.setHeader('content-type', 'application/json');
            res.end('{}');
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { seen = { headers: {}, body: '' }; });

const make = (options: Record<string, unknown>) => {
    const dispatcher = new NodeEventDispatcher();
    const request = new FetchRequest(new MockFetchDelegate(), dispatcher as any,
        { url: `${baseUrl}/original`, ...options } as any);
    return { dispatcher, request };
};

describe('R22 – setUrl() in BEFORE_SEND is honoured', () => {
    it('the request goes to the URL set by the listener', async () => {
        const { dispatcher, request } = make({});
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, (e: any) => e.setUrl(`${baseUrl}/rewritten`));
        await request.handle();
        expect(seen.url).toBe('/rewritten');
    });
});

describe('R23 – adding a header in BEFORE_SEND keeps the default headers', () => {
    it('Accept / Content-Type survive mergeFetchOptions({headers})', async () => {
        const { dispatcher, request } = make({ methodSend: 'POST', data: { a: 1 } });
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, (e: any) =>
            e.mergeFetchOptions({ headers: { Authorization: 'Bearer t' } }));
        await request.handle();
        expect(seen.headers.authorization).toBe('Bearer t');
        expect(seen.headers['content-type']).toMatch(/application\/json/);
        expect(seen.headers.accept).toMatch(/application\/json/);
    });
});

describe('R24 – mergeFetchOptions keeps headers given as a Headers instance', () => {
    it('existing Headers entries are not lost', async () => {
        const { dispatcher, request } = make({ headers: new Headers({ 'x-keep': '1' }) });
        dispatcher.addListener(HttpClientEvents.BEFORE_SEND, (e: any) =>
            e.mergeFetchOptions({ headers: { 'x-add': '2' } }));
        await request.handle();
        expect(seen.headers['x-keep']).toBe('1');
        expect(seen.headers['x-add']).toBe('2');
    });
});
