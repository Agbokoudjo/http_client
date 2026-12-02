// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { safeFetch } from '../../src';

let server: http.Server;
let origin: string;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        res.statusCode = 200;
        if (req.url === '/chunked-empty') {
            // no Content-Length: the usual shape behind proxies / chunked servers
            res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
            return res.end();
        }
        res.setHeader('content-type', 'application/json');
        if (req.url === '/invalid') return res.end('{not json');
        res.end('{"ok":true}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
});

describe('R25 – an empty JSON body without Content-Length does not crash safeFetch', () => {
    it('chunked empty body → success with empty data', async () => {
        const res: any = await safeFetch({ url: `${origin}/chunked-empty`, retryCount: 1 });
        expect(res.succeeded).toBe(true);
        expect(res.data).toBe('');
    });

    it('guard: a non-empty invalid JSON body still fails', async () => {
        await expect(safeFetch({ url: `${origin}/invalid`, retryCount: 1 })).rejects.toThrow();
    });

    it('guard: a valid JSON body is parsed', async () => {
        const res: any = await safeFetch({ url: `${origin}/ok`, retryCount: 1 });
        expect(res.data).toEqual({ ok: true });
    });
});
