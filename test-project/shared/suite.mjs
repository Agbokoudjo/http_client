// shared/suite.mjs
// ONE list of checks, run twice: by Node (node/run.mjs) and by the browser page (browser/main.js).
// Each check talks to the real server of server/server.mjs.
//
// defineSuite({ lib, Dispatcher, base }) returns [{ section, name, fn }]
//   lib        : the module '@wlindabla/http_client'
//   Dispatcher : NodeEventDispatcher (Node) or BrowserEventDispatcher (browser)
//   base       : origin of the test API, e.g. http://localhost:3100

export function defineSuite({ lib, Dispatcher, base }) {
    const {
        FetchRequest, safeFetch, HttpClientEvents, HttpResponse, HttpFetchError, CircuitOpenError, RateLimitError,
        GenericRetryStrategy, ScopingSubscriber, AuthSubscriber, LoggerSubscriber, CacheSubscriber,
        DeduplicationSubscriber, RateLimitSubscriber, CircuitBreakerSubscriber, IdempotencyKeySubscriber,
        AuthRefreshSubscriber, MockResponseSubscriber,
    } = lib;

    /* ------------------------------------------------------------- helpers */
    const fail = (message) => { throw new Error(message); };
    const ok = (condition, message) => { if (!condition) fail(message); };
    const eq = (actual, expected, message) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            fail(`${message ?? 'values differ'}\n      expected: ${JSON.stringify(expected)}\n      received: ${JSON.stringify(actual)}`);
        }
    };
    const between = (value, min, max, message) => ok(value >= min && value <= max, `${message}: ${value} is not between ${min} and ${max}`);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const rejects = async (promise) => { try { await promise; } catch (error) { return error; } return fail('expected the call to throw, but it succeeded'); };

    const api = (path) => `${base}${path}`;
    const state = async () => (await fetch(api('/__state'))).json();
    const reset = async () => { await fetch(api('/__reset')); };
    const hitsOn = async (prefix) => (await state()).hits.filter((h) => h.path.startsWith(prefix));

    /** One request through a fresh dispatcher holding `subscribers`. */
    const call = (subscribers, path, options = {}) => {
        const dispatcher = new Dispatcher();
        subscribers.forEach((s) => dispatcher.addSubscriber(s));
        return new FetchRequest(undefined, dispatcher, { url: path.startsWith('http') ? path : api(path), retryCount: 1, ...options }).handle();
    };
    const get = (path, options) => call([], path, options);

    const tests = [];
    let section = '';
    const group = (title) => { section = title; };
    const test = (name, fn) => tests.push({ section, name, fn });

    /* ---------------------------------------------------------------- CORE */
    group('Core: requests and responses');

    test('GET returns the parsed JSON body', async () => {
        const r = await get('/api/hello');
        eq(r.statusCode, 200); eq(r.data.message, 'hello');
    });

    test('4xx and 5xx statuses are returned as responses, not thrown', async () => {
        eq((await get('/api/users/9')).statusCode, 404);
        eq((await get('/api/down')).statusCode, 500);
        eq((await get('/api/secure')).statusCode, 401);
        eq((await get('/api/users/9')).data.error, 'User not found');
    });

    test('POST, PUT, PATCH and DELETE with a JSON body', async () => {
        const created = await get('/api/users', { methodSend: 'POST', data: { name: 'Zed' } });
        eq(created.statusCode, 201); eq(created.data, { id: 3, name: 'Zed' });
        eq((await get('/api/users/1', { methodSend: 'PUT', data: { name: 'A' } })).data.method, 'PUT');
        eq((await get('/api/users/1', { methodSend: 'PATCH', data: { name: 'A' } })).data.method, 'PATCH');
        eq((await get('/api/users/1', { methodSend: 'DELETE' })).data.method, 'DELETE');
    });

    test('a 200 JSON answer with an EMPTY chunked body gives an empty value (R25)', async () => {
        const r = await get('/api/empty-json');
        eq(r.statusCode, 200); eq(r.data, '');
    });

    test('204 No Content', async () => {
        eq((await get('/api/no-content')).statusCode, 204);
    });

    test('FormData upload (multipart)', async () => {
        const form = new FormData();
        form.append('title', 'hello');
        form.append('file', new Blob(['0123456789'], { type: 'text/plain' }), 'ten.txt');
        const r = await get('/api/upload', { methodSend: 'POST', data: form });
        eq(r.statusCode, 200);
        ok(r.data.bytes > 10, `the server received ${r.data.bytes} bytes`);
        ok(String(r.data.contentType).startsWith('multipart/form-data'), `content type was ${r.data.contentType}`);
    });

    test('timeout throws an HttpFetchError', async () => {
        const started = Date.now();
        const error = await rejects(get('/api/slow?ms=1500', { timeout: 200 }));
        ok(error instanceof HttpFetchError, `got ${error?.constructor?.name}: ${error?.message}`);
        ok(/timed out/i.test(error.message), error.message);
        ok(Date.now() - started < 1200, 'the timeout did not cut the wait');
    });

    test('cancel() throws an HttpFetchError and nothing is retried', async () => {
        const dispatcher = new Dispatcher();
        const request = new FetchRequest(undefined, dispatcher, { url: api('/api/slow?ms=1500'), retryCount: 3 });
        const pending = request.handle();
        setTimeout(() => request.cancel(), 100);
        const error = await rejects(pending);
        ok(error instanceof HttpFetchError, `got ${error?.constructor?.name}`);
        ok(/cancel/i.test(error.message), error.message);
        await sleep(100);
        eq((await hitsOn('/api/slow')).length, 1, 'a cancelled request must not be retried');
    });

    test('an unreachable server is a network HttpFetchError', async () => {
        const error = await rejects(call([], 'http://127.0.0.1:9/nothing', { retryCount: 1 }));
        ok(error instanceof HttpFetchError, `got ${error?.constructor?.name}`);
        ok(/network/i.test(error.message), error.message);
    });

    test('safeFetch can be called directly', async () => {
        const r = await safeFetch({ url: api('/api/hello') });
        eq(r.statusCode, 200);
    });

    /* -------------------------------------------------------------- EVENTS */
    group('Events');

    test('lifecycle order: REQUEST, BEFORE_SEND, RESPONSE, TERMINATE', async () => {
        const seen = [];
        const d = new Dispatcher();
        for (const name of ['REQUEST', 'BEFORE_SEND', 'RESPONSE', 'ERROR', 'TERMINATE']) {
            d.addListener(HttpClientEvents[name], () => { seen.push(name); });
        }
        await new FetchRequest(undefined, d, { url: api('/api/hello'), retryCount: 1 }).handle();
        eq(seen, ['REQUEST', 'BEFORE_SEND', 'RESPONSE', 'TERMINATE']);
    });

    test('a network failure fires ERROR then TERMINATE', async () => {
        const seen = [];
        const d = new Dispatcher();
        for (const name of ['RESPONSE', 'ERROR', 'TERMINATE']) d.addListener(HttpClientEvents[name], () => { seen.push(name); });
        await rejects(new FetchRequest(undefined, d, { url: 'http://127.0.0.1:9/x', retryCount: 1 }).handle());
        ok(seen.includes('ERROR') && seen.at(-1) === 'TERMINATE' && !seen.includes('RESPONSE'), `events: ${seen.join(', ')}`);
    });

    test('event.resolve() in REQUEST answers without any network call', async () => {
        const d = new Dispatcher();
        d.addListener(HttpClientEvents.REQUEST, (event) => {
            event.resolve(new HttpResponse(new Response('{}', { status: 200 }), { fake: true }));
        });
        const r = await new FetchRequest(undefined, d, { url: api('/api/hello'), retryCount: 1 }).handle();
        eq(r.data, { fake: true });
        eq((await state()).hits.length, 0, 'the server must not have been called');
    });

    test('BEFORE_SEND can change the URL (setUrl)', async () => {
        const d = new Dispatcher();
        d.addListener(HttpClientEvents.BEFORE_SEND, (event) => { event.setUrl(api('/api/users')); });
        const r = await new FetchRequest(undefined, d, { url: api('/api/hello'), retryCount: 1 }).handle();
        ok(Array.isArray(r.data), 'the answer must come from /api/users');
    });

    test('an async listener is awaited before the request leaves', async () => {
        const d = new Dispatcher();
        d.addListener(HttpClientEvents.BEFORE_SEND, async (event) => {
            await sleep(80);
            event.mergeFetchOptions({ headers: { 'X-Late': 'yes' } });
        });
        const r = await new FetchRequest(undefined, d, { url: api('/api/echo-headers'), retryCount: 1 }).handle();
        eq(r.data['x-late'], 'yes');
    });

    /* --------------------------------------------------------------- RETRY */
    group('Retry');

    test('GET retried on 503 until it works, with GenericRetryStrategy and onRetry', async () => {
        const retries = [];
        const r = await get('/api/flaky?key=a&fail=2&status=503', {
            retryCount: 4,
            retryStrategy: new GenericRetryStrategy({ delayMs: 30, jitter: 0 }),
            onRetry: (info) => retries.push(info.attempt),
        });
        eq(r.statusCode, 200); eq(r.data.attempt, 3);
        eq(retries, [1, 2]);
    });

    test('classic retry (no strategy, retryOnStatusCode) recovers from a 503 after a delay', async () => {
        const started = Date.now();
        const r = await get('/api/flaky?key=b&fail=1&status=503', { retryCount: 3, retryOnStatusCode: true });
        eq(r.statusCode, 200); eq(r.data.attempt, 2);
        ok(Date.now() - started >= 300, 'a delay was expected before the retry');
    });

    test('POST is NOT retried by default', async () => {
        const r = await get('/api/flaky?key=c&fail=1&status=503', { methodSend: 'POST', data: {}, retryCount: 3 });
        eq(r.statusCode, 503);
        eq((await hitsOn('/api/flaky')).length, 1);
    });

    test('POST is retried when retryMethods allows it', async () => {
        const r = await get('/api/flaky?key=d&fail=1&status=503', {
            methodSend: 'POST', data: {}, retryCount: 3, retryMethods: ['POST'],
            retryStrategy: new GenericRetryStrategy({ delayMs: 30, jitter: 0 }),
        });
        eq(r.statusCode, 200);
        eq((await hitsOn('/api/flaky')).length, 2);
    });

    test('Retry-After of the server sets the delay of the retry', async () => {
        const started = Date.now();
        const r = await get('/api/flaky?key=e&fail=1&status=429&retryAfter=1', {
            retryCount: 3, retryStrategy: new GenericRetryStrategy({ delayMs: 10, jitter: 0 }),
        });
        eq(r.statusCode, 200);
        ok(Date.now() - started >= 900, `waited only ${Date.now() - started} ms for a Retry-After of 1 s`);
    });

    test('when every attempt fails, the last answer is returned', async () => {
        const r = await get('/api/flaky?key=f&fail=99&status=503', {
            retryCount: 3, retryStrategy: new GenericRetryStrategy({ delayMs: 10, jitter: 0 }),
        });
        eq(r.statusCode, 503);
        eq((await hitsOn('/api/flaky')).length, 3);
    });

    /* --------------------------------------------------------- SUBSCRIBERS */
    group('Subscribers');

    test('ScopingSubscriber + AuthSubscriber: base URL, default header, token', async () => {
        const d = new Dispatcher();
        d.addSubscriber(new ScopingSubscriber({ baseUri: `${base}/api/`, headers: { 'X-Client': 'real-test' } }));
        d.addSubscriber(new AuthSubscriber({ token: () => 'abc', origins: [base] }));
        const r = await new FetchRequest(undefined, d, { url: 'echo-headers', retryCount: 1 }).handle(); // relative URL
        eq(r.data['x-client'], 'real-test'); eq(r.data.authorization, 'Bearer abc');
    });

    test('AuthSubscriber never sends the token to an origin that is not listed', async () => {
        const r = await call([new AuthSubscriber({ token: () => 'abc', origins: ['https://other.example'] })], '/api/echo-headers');
        eq(r.data.authorization, undefined);
    });

    test('LoggerSubscriber logs start and end, never the token', async () => {
        const lines = [];
        const logger = { info: (m) => lines.push(m), error: (m) => lines.push(m) };
        await call([new LoggerSubscriber(logger), new AuthSubscriber({ token: () => 'SECRET-TOKEN' })], '/api/hello');
        eq(lines.length, 2);
        ok(lines[0].includes('/api/hello'), lines[0]);
        ok(!lines.join('').includes('SECRET-TOKEN'), 'the token appeared in the logs');
    });

    test('CacheSubscriber: the second GET does not reach the server; a POST invalidates', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));
        const run = (path, o = {}) => new FetchRequest(undefined, dispatcher, { url: api(path), retryCount: 1, ...o }).handle();
        const a = await run('/api/cacheable'); const b = await run('/api/cacheable');
        eq(a.data.n, 1); eq(b.data.n, 1, 'the second answer must come from the cache');
        eq((await hitsOn('/api/cacheable')).length, 1);
        await run('/api/users'); await run('/api/users');
        eq((await hitsOn('/api/users')).length, 1);
        await run('/api/users', { methodSend: 'POST', data: { name: 'N' } });
        await run('/api/users');
        eq((await hitsOn('/api/users')).filter((h) => h.method === 'GET').length, 2, 'a POST must invalidate the cached GET');
    });

    test('DeduplicationSubscriber: three identical concurrent GET make one server call', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new DeduplicationSubscriber());
        const run = () => new FetchRequest(undefined, dispatcher, { url: api('/api/slow?ms=250'), retryCount: 1 }).handle();
        const results = await Promise.all([run(), run(), run()]);
        ok(results.every((r) => r.statusCode === 200), 'all three must succeed');
        eq((await hitsOn('/api/slow')).length, 1);
    });

    test('RateLimitSubscriber waits for a free slot instead of failing', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new RateLimitSubscriber({ limit: 2, intervalMs: 300 }));
        const started = Date.now();
        const results = await Promise.all([1, 2, 3, 4].map((i) =>
            new FetchRequest(undefined, dispatcher, { url: api(`/api/users/${1 + (i % 2)}`), retryCount: 1 }).handle()));
        ok(results.every((r) => r.statusCode === 200), 'all four must succeed');
        ok(Date.now() - started >= 250, `finished in ${Date.now() - started} ms: the quota did not space the calls`);
    });

    test('RateLimitSubscriber with maxWaitMs 0 refuses with RateLimitError, nothing sent', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 0 }));
        const run = () => new FetchRequest(undefined, dispatcher, { url: api('/api/hello'), retryCount: 1 }).handle();
        await run();
        const error = await rejects(run());
        ok(error instanceof RateLimitError, `got ${error?.constructor?.name}`);
        ok(error.retryAfterMs > 0, 'retryAfterMs must tell when to try again');
        eq((await hitsOn('/api/hello')).length, 1);
    });

    test('RateLimitSubscriber pauses the host after a 429 with Retry-After', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new RateLimitSubscriber({ limit: 100, intervalMs: 1000, maxWaitMs: 5000 }));
        const run = () => new FetchRequest(undefined, dispatcher, { url: api('/api/rate-limited?key=k1'), retryCount: 1 }).handle();
        eq((await run()).statusCode, 429);
        const started = Date.now();
        eq((await run()).statusCode, 200);
        ok(Date.now() - started >= 800, `the second call left after ${Date.now() - started} ms, the pause was not respected`);
    });

    test('CircuitBreakerSubscriber opens after repeated failures, then lets one probe through', async () => {
        const dispatcher = new Dispatcher(); dispatcher.addSubscriber(new CircuitBreakerSubscriber({ failureThreshold: 3, resetTimeoutMs: 400 }));
        const run = () => new FetchRequest(undefined, dispatcher, { url: api('/api/down'), retryCount: 1 }).handle();
        for (let i = 0; i < 3; i++) eq((await run()).statusCode, 500);
        const error = await rejects(run());
        ok(error instanceof CircuitOpenError, `got ${error?.constructor?.name}`);
        eq((await hitsOn('/api/down')).length, 3, 'the open circuit must not reach the server');
        await sleep(450);
        eq((await run()).statusCode, 500);
        eq((await hitsOn('/api/down')).length, 4, 'after the reset delay one probe goes through');
    });

    test('IdempotencyKeySubscriber: a replayed POST creates ONE order instead of two', async () => {
        const post = (subscribers) => call(subscribers, '/api/orders?lostResponse=1', {
            methodSend: 'POST', data: { item: 7 }, retryCount: 3, retryMethods: ['POST'],
            retryStrategy: new GenericRetryStrategy({ delayMs: 20, jitter: 0 }),
        });
        await post([]);
        eq((await state()).orders.length, 2, 'WITHOUT a key, the retry creates a duplicate order');
        await reset();
        await post([new IdempotencyKeySubscriber()]);
        const s = await state();
        eq(s.orders.length, 1, 'WITH a key, the server recognises the replay');
        const keys = s.hits.filter((h) => h.path.startsWith('/api/orders')).map((h) => h.idempotencyKey);
        ok(keys.length === 2 && keys[0] && keys[0] === keys[1], `keys sent: ${JSON.stringify(keys)}`);
    });

    test('AuthRefreshSubscriber: five requests with an expired token share ONE refresh', async () => {
        let token = (await (await fetch(api('/auth/login'), { method: 'POST' })).json()).accessToken;
        await fetch(api('/__expire'));
        const dispatcher = new Dispatcher();
        dispatcher.addSubscriber(new AuthSubscriber({ token: () => token }));
        dispatcher.addSubscriber(new AuthRefreshSubscriber(
            {},
            dispatcher,
            async () => { token = (await (await fetch(api('/auth/refresh'), { method: 'POST' })).json()).accessToken; },
        ));
        const run = (i) => new FetchRequest(undefined, dispatcher, { url: api(`/api/secure?i=${i}`), retryCount: 1 }).handle();
        const results = await Promise.all([1, 2, 3, 4, 5].map(run));
        ok(results.every((r) => r.statusCode === 200), `statuses: ${results.map((r) => r.statusCode)}`);
        eq((await hitsOn('/auth/refresh')).length, 1, 'only one refresh call expected');
    });

    test('AuthRefreshSubscriber: a failing refresh calls onRefreshFailed and returns the 401', async () => {
        let failed = 0;
        const dispatcher = new Dispatcher();
        dispatcher.addSubscriber(new AuthSubscriber({ token: () => 'wrong' }));
        dispatcher.addSubscriber(new AuthRefreshSubscriber(
            {},
            dispatcher,
            async () => { throw new Error('refresh token expired'); },
            undefined,
            () => { failed++; },
        ));
        const r = await new FetchRequest(undefined, dispatcher, { url: api('/api/secure'), retryCount: 1 }).handle();
        eq(r.statusCode, 401); eq(failed, 1);
        eq((await hitsOn('/api/secure')).length, 1, 'nothing must be replayed');
    });

    test('MockResponseSubscriber answers without touching the server', async () => {
        const mock = new MockResponseSubscriber([{ method: 'GET', url: api('/api/hello'), response: { status: 200, body: { message: 'mocked' } } }]);
        const r = await call([mock], '/api/hello');
        eq(r.data.message, 'mocked');
        eq((await state()).hits.length, 0);
    });

    /* ----------------------------------------------------- ALL TOGETHER */
    group('All subscribers together');

    test('expired token + cache + shared calls + quota + circuit + idempotency in one client', async () => {
        let token = 'stale';
        const dispatcher = new Dispatcher();
        const lines = [];
        dispatcher.addSubscriber(new LoggerSubscriber({ info: (m) => lines.push(m), error: (m) => lines.push(m) }));
        dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: `${base}/`, headers: { 'X-Client': 'web' } }));
        dispatcher.addSubscriber(new AuthSubscriber({ token: () => token, origins: [base] }));
        dispatcher.addSubscriber(new AuthRefreshSubscriber(
            { origins: [base] },
            dispatcher,
            async () => { token = (await (await fetch(api('/auth/refresh'), { method: 'POST' })).json()).accessToken; },
        ));
        dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));
        dispatcher.addSubscriber(new DeduplicationSubscriber());
        dispatcher.addSubscriber(new RateLimitSubscriber({ limit: 20, intervalMs: 1000, maxWaitMs: 3000 }));
        dispatcher.addSubscriber(new CircuitBreakerSubscriber({ failureThreshold: 5 }));
        dispatcher.addSubscriber(new IdempotencyKeySubscriber());
        const run = (path, o = {}) => new FetchRequest(undefined, dispatcher, { url: path, retryCount: 1, ...o }).handle();

        const secure = await run('api/secure');            // 401 -> refresh -> replay -> 200
        eq(secure.statusCode, 200);
        await run('api/secure');                            // from the cache
        eq((await hitsOn('/api/secure')).length, 2, 'one 401 + one replay, then the cache answers');
        eq((await hitsOn('/auth/refresh')).length, 1);
        const order = await run('api/orders', { methodSend: 'POST', data: { item: 1 } });
        eq(order.statusCode, 201);
        ok((await hitsOn('/api/orders'))[0].idempotencyKey, 'the POST must carry an Idempotency-Key');
        ok(!lines.join('').includes(token), 'the token appeared in the logs');
    });

    return tests;
}
