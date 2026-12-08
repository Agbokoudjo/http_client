// server/server.mjs
// A small API written with Node only (no dependency) to exercise every feature of
// @wlindabla/http_client against a REAL server: errors, retries, 429, tokens, ETag...
//
//   node server/server.mjs          (default port 3100, PORT=4000 to change it)
//
// Useful endpoints for you:  GET /__state  (what the server received)   POST /__reset
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PORT = Number(process.env.PORT ?? 3100);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------------------------------------------ state */
let hits, counters, orders, ordersByKey, tokenSeq, rateGate, etagVersion;
const reset = () => {
    hits = []; counters = new Map(); orders = []; ordersByKey = new Map();
    tokenSeq = 1; rateGate = new Map(); etagVersion = 1;
};
reset();
const currentToken = () => `tok-${tokenSeq}`;
const count = (key) => { const n = (counters.get(key) ?? 0) + 1; counters.set(key, n); return n; };

/* ---------------------------------------------------------------- helpers */
const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD',
    'access-control-allow-headers': 'content-type,authorization,idempotency-key,x-client,x-requested-with,if-none-match',
    'access-control-expose-headers': 'retry-after,etag,x-served-by',
};
const send = (res, status, body, headers = {}) => {
    const isString = typeof body === 'string';
    res.writeHead(status, { ...CORS, 'content-type': isString ? 'text/plain' : 'application/json', ...headers });
    res.end(status === 204 || body === undefined ? undefined : isString ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
});
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ----------------------------------------------------------------- routes */
const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const route = `${req.method} ${url.pathname}`;
    const q = url.searchParams;

    // CORS preflight: accept the headers the browser asks for (any custom header of your tests).
    if (req.method === 'OPTIONS') {
        const asked = req.headers['access-control-request-headers'];
        return send(res, 204, undefined, asked ? { 'access-control-allow-headers': asked } : {});
    }

    // Internal endpoints (never recorded as hits)
    if (url.pathname === '/__state') return send(res, 200, { hits, orders, counters: Object.fromEntries(counters), token: currentToken() });
    if (url.pathname === '/__reset') { reset(); return send(res, 200, { reset: true }); }
    if (url.pathname === '/__expire') { tokenSeq++; return send(res, 200, { expired: true }); }

    // Static files for the browser page
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname.startsWith('/browser/'))) {
        const file = url.pathname === '/' ? 'browser/index.html' : url.pathname.slice(1);
        const full = path.resolve(root, file);
        if (!full.startsWith(path.join(root, 'browser'))) return send(res, 403, 'forbidden');
        try {
            const type = full.endsWith('.html') ? 'text/html' : full.endsWith('.js') ? 'text/javascript' : 'text/plain';
            res.writeHead(200, { 'content-type': type });
            return res.end(await readFile(full));
        } catch { return send(res, 404, 'not found'); }
    }

    const body = await readBody(req);
    hits.push({
        n: hits.length + 1, method: req.method, path: url.pathname + url.search,
        authorization: req.headers.authorization, idempotencyKey: req.headers['idempotency-key'],
        client: req.headers['x-client'], bytes: body.length,
    });

    const json = () => { try { return JSON.parse(body.toString() || 'null'); } catch { return null; } };
    const id = Number(url.pathname.split('/')[3]);

    switch (true) {
        case route === 'GET /api/hello':
            return send(res, 200, { message: 'hello', servedAt: new Date().toISOString() }, { 'x-served-by': 'test-server' });

        case route === 'GET /api/users':
            return send(res, 200, [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]);
        case req.method === 'GET' && /^\/api\/users\/\d+$/.test(url.pathname):
            return id <= 2 ? send(res, 200, { id, name: id === 1 ? 'Alice' : 'Bob' }) : send(res, 404, { error: 'User not found', id });
        case route === 'POST /api/users':
            return send(res, 201, { id: 3, ...json() });
        case /^\/api\/users\/\d+$/.test(url.pathname) && ['PUT', 'PATCH', 'DELETE'].includes(req.method ?? ''):
            return send(res, 200, { id, method: req.method, ...(json() ?? {}) });

        case route === 'GET /api/echo-headers':
            return send(res, 200, req.headers);

        // Status 200 + JSON content type + an EMPTY chunked body (regression R25)
        case route === 'GET /api/empty-json':
            res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
            res.flushHeaders();
            return res.end();
        case route === 'GET /api/no-content':
            return send(res, 204, undefined);
        case req.method === 'GET' && url.pathname.startsWith('/api/status/'):
            return send(res, Number(url.pathname.split('/')[3]), { status: Number(url.pathname.split('/')[3]) });
        case route === 'GET /api/down':
            return send(res, 500, { error: 'Internal error' });
        case route === 'GET /api/slow':
            await delay(Number(q.get('ms') ?? 300));
            return send(res, 200, { slow: true });

        // Fails `fail` times with `status`, then succeeds. One counter per `key`.
        case url.pathname === '/api/flaky': {
            const attempt = count(`flaky:${q.get('key')}`);
            if (attempt <= Number(q.get('fail') ?? 2)) {
                return send(res, Number(q.get('status') ?? 503), { error: 'temporary failure', attempt }, q.get('retryAfter') ? { 'retry-after': q.get('retryAfter') } : {});
            }
            return send(res, 200, { ok: true, attempt });
        }

        // 429 with Retry-After: 1 for the first second after the first call of a key
        case route === 'GET /api/rate-limited': {
            const key = q.get('key') ?? 'default';
            const now = Date.now();
            if (!rateGate.has(key)) rateGate.set(key, now + 1000);
            if (now < rateGate.get(key)) {
                return send(res, 429, { error: 'Too many requests' }, { 'retry-after': String(Math.max(1, Math.ceil((rateGate.get(key) - now) / 1000))) });
            }
            return send(res, 200, { ok: true });
        }

        // Token endpoints
        case route === 'POST /auth/login':
            return send(res, 200, { accessToken: currentToken() });
        case route === 'POST /auth/refresh':
            tokenSeq++;
            return send(res, 200, { accessToken: currentToken() });
        case route === 'GET /api/secure':
            if (req.headers.authorization !== `Bearer ${currentToken()}`) return send(res, 401, { error: 'token expired or missing' });
            return send(res, 200, { secret: 'ok', token: currentToken() });

        // Orders: the order is CREATED on every attempt, unless the same Idempotency-Key is replayed.
        // ?lostResponse=1 : the first attempt creates the order but answers 503 (the response is "lost").
        case route === 'POST /api/orders': {
            const key = req.headers['idempotency-key'];
            if (key && ordersByKey.has(key)) return send(res, 200, { ...ordersByKey.get(key), replayed: true });
            const order = { id: orders.length + 1, ...json() };
            orders.push(order);
            if (key) ordersByKey.set(key, order);
            if (q.get('lostResponse') === '1' && orders.length === 1) {
                return send(res, 503, { error: 'response lost' });
            }
            return send(res, 201, order);
        }

        // Cache tests
        case route === 'GET /api/cacheable':
            return send(res, 200, { n: count('cacheable') }, { 'cache-control': 'max-age=3' });
        case route === 'GET /api/etag': {
            const etag = `"v${etagVersion}"`;
            if (q.get('bump') === '1') etagVersion++;
            if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...CORS, etag }); return res.end(); }
            return send(res, 200, { version: etagVersion }, { etag });
        }

        case route === 'POST /api/upload':
            return send(res, 200, { bytes: body.length, contentType: req.headers['content-type'] });

        default:
            return send(res, 404, { error: 'Unknown route', route });
    }
});

server.listen(PORT, () => console.log(`Test API listening on http://localhost:${PORT}  (state: /__state, reset: /__reset)`));
export { server };
