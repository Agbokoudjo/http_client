// Scenarios: one or more per subscriber. Each one builds its OWN dispatcher (like a small app would),
// calls the real API and throws when the behaviour is wrong. They run in the browser, inside the React app.
import { FetchRequest, GenericRetryStrategy, HttpFetchError, CircuitOpenError, RateLimitError, ScopingSubscriber,
         AuthSubscriber, LoggerSubscriber, CacheSubscriber, DeduplicationSubscriber, RateLimitSubscriber,
         CircuitBreakerSubscriber, IdempotencyKeySubscriber, AuthRefreshSubscriber, MockResponseSubscriber } from '@wlindabla/http_client';
import type { FetchRequestOptions } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { api, API, hitsOn, resetServer, serverState } from './http/env';

export interface Scenario { id: string; group: string; title: string; run: () => Promise<string | void> }

const ok = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const eq = (actual: unknown, expected: unknown, message = 'values differ') => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error; } throw new Error('expected a throw, but the call succeeded'); };

/** A fresh dispatcher with `subscribers`, and a `send` function using it. */
function make(...subscribers: object[]) {
    const dispatcher = new BrowserEventDispatcher();
    subscribers.forEach((s) => dispatcher.addSubscriber(s as never));
    const send = (path: string, options: Partial<FetchRequestOptions> = {}) =>
        new FetchRequest(undefined, dispatcher, { url: api(path), retryCount: 1, ...options }).handle();
    return { dispatcher, send };
}
const data = (r: { data: unknown }) => r.data as any;

export const scenarios: Scenario[] = [
    /* ------------------------------------------------------------ core */
    { id: 'core-json', group: 'Core', title: 'GET returns parsed JSON; 404 and 500 are returned, not thrown', run: async () => {
        const { send } = make();
        eq(data(await send('/api/hello')).message, 'hello');
        eq((await send('/api/users/9')).statusCode, 404);
        eq((await send('/api/down')).statusCode, 500);
    } },
    { id: 'core-cancel', group: 'Core', title: 'cancel() throws a cancelled HttpFetchError and is never retried', run: async () => {
        const { dispatcher } = make();
        const request = new FetchRequest(undefined, dispatcher, { url: api('/api/slow?ms=2000'), retryCount: 3 });
        const pending = request.handle();
        await sleep(100); request.cancel();
        const error = await rejects(pending);
        ok(error instanceof HttpFetchError, `got ${error.constructor.name}`);
        await sleep(200);
        eq((await hitsOn('/api/slow')).length, 1, 'a cancelled request must not be retried');
    } },
    /* --------------------------------------------------------- retry */
    { id: 'retry-strategy', group: 'Retry', title: 'GenericRetryStrategy recovers from 503s', run: async () => {
        const { send } = make();
        const r = await send('/api/flaky?key=r1&fail=2', { retryCount: 4, retryStrategy: new GenericRetryStrategy({ delayMs: 20, jitter: 0 }) });
        eq(r.statusCode, 200); eq(data(r).attempt, 3);
    } },
    /* ----------------------------------------------------- subscribers */
    { id: 'scoping-auth', group: 'ScopingSubscriber + AuthSubscriber', title: 'base URL, default header and token on a relative URL', run: async () => {
        const { dispatcher } = make(new ScopingSubscriber({ baseUri: `${API}/api/`, headers: { 'X-Client': 'react-test' } }), new AuthSubscriber({ token: () => 'abc', origins: [API] }));
        const r = await new FetchRequest(undefined, dispatcher, { url: 'echo-headers', retryCount: 1 }).handle(); // relative URL
        eq(data(r)['x-client'], 'react-test'); eq(data(r).authorization, 'Bearer abc');
    } },
    { id: 'auth-origin', group: 'ScopingSubscriber + AuthSubscriber', title: 'the token is never sent to an origin that is not listed', run: async () => {
        const { send } = make(new AuthSubscriber({ token: () => 'abc', origins: ['https://other.example'] }));
        eq(data(await send('/api/echo-headers')).authorization, undefined);
    } },
    { id: 'logger', group: 'LoggerSubscriber', title: 'logs start and end, never the token', run: async () => {
        const lines: string[] = [];
        const { send } = make(new LoggerSubscriber({ info: (m: string) => lines.push(m), error: (m: string) => lines.push(m) } as never), new AuthSubscriber({ token: () => 'SECRET-TOKEN' }));
        await send('/api/hello');
        eq(lines.length, 2); ok(!lines.join('').includes('SECRET-TOKEN'), 'the token appeared in the logs');
    } },
    { id: 'cache', group: 'CacheSubscriber', title: 'second GET stays in the browser; a POST invalidates', run: async () => {
        const { send } = make(new CacheSubscriber({ ttlMs: 10_000 }));
        await send('/api/users'); await send('/api/users');
        eq((await hitsOn('/api/users')).length, 1, 'the second GET must come from the cache');
        await send('/api/users', { methodSend: 'POST', data: { name: 'N' } });
        await send('/api/users');
        eq((await hitsOn('/api/users')).filter((h) => h.method === 'GET').length, 2, 'a POST must invalidate the cached GET');
    } },
    { id: 'dedup', group: 'DeduplicationSubscriber', title: 'three identical concurrent GET make one server call', run: async () => {
        const { send } = make(new DeduplicationSubscriber());
        const rs = await Promise.all([send('/api/slow?ms=250'), send('/api/slow?ms=250'), send('/api/slow?ms=250')]);
        ok(rs.every((r) => r.statusCode === 200), 'all three must succeed');
        eq((await hitsOn('/api/slow')).length, 1);
    } },
    { id: 'rate-wait', group: 'RateLimitSubscriber', title: 'waits for a free slot instead of failing', run: async () => {
        const { send } = make(new RateLimitSubscriber({ limit: 2, intervalMs: 300 }));
        const t = Date.now();
        const rs = await Promise.all([1, 2, 3, 4].map((i) => send(`/api/users/${1 + (i % 2)}`)));
        ok(rs.every((r) => r.statusCode === 200), 'all four must succeed');
        ok(Date.now() - t >= 250, `finished in ${Date.now() - t} ms, the quota did not space the calls`);
    } },
    { id: 'rate-refuse', group: 'RateLimitSubscriber', title: 'maxWaitMs 0 refuses with RateLimitError, nothing is sent', run: async () => {
        const { send } = make(new RateLimitSubscriber({ limit: 1, intervalMs: 5000, maxWaitMs: 0 }));
        await send('/api/hello');
        const error = await rejects(send('/api/hello'));
        ok(error instanceof RateLimitError, `got ${error.constructor.name}`);
        eq((await hitsOn('/api/hello')).length, 1);
    } },
    { id: 'rate-429', group: 'RateLimitSubscriber', title: 'pauses after a 429 with Retry-After (header readable through CORS)', run: async () => {
        const { send } = make(new RateLimitSubscriber({ limit: 100, intervalMs: 1000, maxWaitMs: 5000 }));
        eq((await send('/api/rate-limited?key=k1')).statusCode, 429);
        const t = Date.now();
        eq((await send('/api/rate-limited?key=k1')).statusCode, 200);
        ok(Date.now() - t >= 800, `left after ${Date.now() - t} ms, the pause was not respected`);
    } },
    { id: 'circuit', group: 'CircuitBreakerSubscriber', title: 'opens after 3 failures, then lets one probe through', run: async () => {
        const { send } = make(new CircuitBreakerSubscriber({ failureThreshold: 3, resetTimeoutMs: 400 }));
        for (let i = 0; i < 3; i++) eq((await send('/api/down')).statusCode, 500);
        const error = await rejects(send('/api/down'));
        ok(error instanceof CircuitOpenError, `got ${error.constructor.name}`);
        eq((await hitsOn('/api/down')).length, 3);
        await sleep(450);
        eq((await send('/api/down')).statusCode, 500);
        eq((await hitsOn('/api/down')).length, 4);
    } },
    { id: 'idempotency', group: 'IdempotencyKeySubscriber', title: 'a retried POST creates ONE order, not two', run: async () => {
        const post = (...subs: object[]) => make(...subs).send('/api/orders?lostResponse=1', { methodSend: 'POST', data: { item: 7 }, retryCount: 3, retryMethods: ['POST'], retryStrategy: new GenericRetryStrategy({ delayMs: 20, jitter: 0 }) });
        await post();
        eq((await serverState()).orders.length, 2, 'WITHOUT a key the retry duplicates the order');
        await resetServer();
        await post(new IdempotencyKeySubscriber());
        eq((await serverState()).orders.length, 1, 'WITH a key the server recognises the replay');
    } },
    { id: 'auth-refresh', group: 'AuthRefreshSubscriber', title: 'five requests with an expired token share ONE refresh', run: async () => {
        let token = (await (await fetch(api('/auth/login'), { method: 'POST' })).json()).accessToken as string;
        await fetch(api('/__expire'));
        const holder: { dispatcher?: BrowserEventDispatcher } = {};
        const { dispatcher, send } = make(new AuthSubscriber({ token: () => token }));
        holder.dispatcher = dispatcher;
        dispatcher.addSubscriber(new AuthRefreshSubscriber({}, dispatcher, async () => { token = (await (await fetch(api('/auth/refresh'), { method: 'POST' })).json()).accessToken; }) as never);
        const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => send(`/api/secure?i=${i}`)));
        ok(rs.every((r) => r.statusCode === 200), `statuses: ${rs.map((r) => r.statusCode)}`);
        eq((await hitsOn('/auth/refresh')).length, 1, 'only one refresh call expected');
    } },
    { id: 'auth-refresh-fail', group: 'AuthRefreshSubscriber', title: 'a failing refresh calls onRefreshFailed and returns the 401', run: async () => {
        let failed = 0;
        const { dispatcher, send } = make(new AuthSubscriber({ token: () => 'wrong' }));
        dispatcher.addSubscriber(new AuthRefreshSubscriber({}, dispatcher, async () => { throw new Error('refresh token expired'); }, undefined, () => { failed++; }) as never);
        eq((await send('/api/secure')).statusCode, 401); eq(failed, 1);
        eq((await hitsOn('/api/secure')).length, 1, 'nothing must be replayed');
    } },
    { id: 'mock', group: 'MockResponseSubscriber', title: 'answers without touching the server', run: async () => {
        const { send } = make(new MockResponseSubscriber([{ method: 'GET', url: api('/api/hello'), response: { status: 200, body: { message: 'mocked' } } }] as never));
        eq(data(await send('/api/hello')).message, 'mocked');
        eq((await serverState()).hits.length, 0);
    } },
];

/** Runs one scenario on a clean server and reports the outcome. */
export async function runScenario(s: Scenario): Promise<{ ok: boolean; ms: number; error?: string }> {
    await resetServer();
    const t = performance.now();
    try { await s.run(); return { ok: true, ms: Math.round(performance.now() - t) }; }
    catch (e) { return { ok: false, ms: Math.round(performance.now() - t), error: String((e as Error)?.message ?? e) }; }
}
