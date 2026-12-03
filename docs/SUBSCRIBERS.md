# Ready-made subscribers

`@wlindabla/http_client` ships small **event subscribers** for common needs. They are plain classes built on the [lifecycle events](./EVENTS.md):

- **Opt-in.** The library never instantiates or registers them. Nothing happens until *you* call `dispatcher.addSubscriber(...)`.
- **Replaceable.** Each one is a few dozen lines; copy it, or write your own with `EventSubscriberInterface`.
- **Combinable.** Priorities are chosen so they work together (see the table at the end).

```typescript
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node'; // or the browser entry
import { FetchRequest, ScopingSubscriber, AuthSubscriber, LoggerSubscriber, CacheSubscriber } from '@wlindabla/http_client';

const dispatcher = new NodeEventDispatcher();
dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: 'https://api.example.com/v1/' }));
dispatcher.addSubscriber(new AuthSubscriber({ token: () => store.getToken(), origins: ['https://api.example.com'] }));
dispatcher.addSubscriber(new LoggerSubscriber(console));

const response = await new FetchRequest(undefined, dispatcher, { url: 'users' }).handle();
```

To remove one: `dispatcher.removeSubscriber(subscriber)` (keep the instance).

### Constructor convention: values in `options`, functions and instances as arguments

The first argument, `options`, holds **plain values only**: numbers, strings, booleans, arrays, plain objects. A **callback** or an **instance of a class** is never put in `options`: it is a **separate constructor argument**, after `options`. To skip an argument and set a later one, pass `undefined`.

| Subscriber | Constructor |
|---|---|
| `ScopingSubscriber` | `(options)` |
| `AuthSubscriber` | `(options)` |
| `LoggerSubscriber` | `(logger?)` |
| `CacheSubscriber` | `(options?, storage?, keyGenerator?)` |
| `DeduplicationSubscriber` | `(options?, keyGenerator?)` |
| `RateLimitSubscriber` | `(options?, keyGenerator?, onThrottle?)` |
| `CircuitBreakerSubscriber` | `(options?, keyGenerator?, isFailureStatus?, onStateChange?)` |
| `IdempotencyKeySubscriber` | `(options?, generator?)` |
| `AuthRefreshSubscriber` | `(options, dispatcher, refresh, delegate?, onRefreshFailed?)` |
| `MockResponseSubscriber` | `(routes?, options?)` |

```typescript
// options first, then the function that builds the cache key; storage is left to its default
new CacheSubscriber({ ttlMs: 30_000 }, undefined, ({ method, url }) => `${userId()} ${method} ${url}`);
```

---

## `ScopingSubscriber` — base URI and default headers

Equivalent of Symfony's `ScopingHttpClient`.

| Option | Type | Description |
|---|---|---|
| `baseUri` | `string \| URL` | Base used to resolve relative URLs |
| `headers` | `Record<string,string>` | Added to requests sent to the base origin; a header already set on the request wins |
| `priority` | `number` | Default `100` |

```typescript
dispatcher.addSubscriber(new ScopingSubscriber({
  baseUri: 'https://api.example.com/v1/',
  headers: { 'X-Client': 'web' },
}));

url: 'users'                 // → https://api.example.com/v1/users
url: '/users'                // → https://api.example.com/users   (leading slash replaces the base path)
url: 'https://other.com/x'   // unchanged, and receives NO default header
```

Default headers are only sent to the base URI's origin, so an absolute URL to another host never receives them.

---

## `AuthSubscriber` — authentication header

| Option | Type | Default | Description |
|---|---|---|---|
| `token` | `string \| () => string \| null \| Promise<…>` | — | The token, or a function (may be async: store, refresh…) |
| `header` | `string` | `"Authorization"` | Header name |
| `scheme` | `string` | `"Bearer"` | Prefix; use `""` for a raw API key |
| `origins` | `string[]` | all | Origins allowed to receive the token |
| `priority` | `number` | `50` | |

```typescript
// Bearer token read at each request
new AuthSubscriber({ token: () => localStorage.getItem('jwt'), origins: ['https://api.example.com'] });

// API key in a custom header
new AuthSubscriber({ token: 'k-123', header: 'X-Api-Key', scheme: '' });
```

- **Always set `origins`.** Without it, the token is sent to every host you call.
- A header already present on the request is kept. When the provider returns nothing, no header is added.
- It adds a header only; it does not refresh an expired token or replay a `401`.

---

## `LoggerSubscriber` — one line in, one line out

```typescript
new LoggerSubscriber(console);
// → GET https://api.example.com/v1/users
// ← 200 GET https://api.example.com/v1/users   { ms: 42 }
// ✗ GET https://api.example.com/v1/users — Network error …   { ms: 12 }
```

Any object with `info(message, context?)` and `error(message, context?)` works (`console`, pino, winston…). Headers and bodies are never logged.

---

## `CacheSubscriber` — response cache

A cache hit short-circuits the request: no network call, `RESPONSE` and `TERMINATE` still fire.

```typescript
import { CacheSubscriber } from '@wlindabla/http_client';

dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 30_000 }));

await new FetchRequest(undefined, dispatcher, { url: '/api/countries' }).handle(); // network
await new FetchRequest(undefined, dispatcher, { url: '/api/countries' }).handle(); // from the cache
```

| Option | Type | Default | Description |
|---|---|---|---|
| `ttlMs` | `number` | `60000` | Lifetime when the server gives none |
| `methods` | `string[]` | `['GET']` | Methods whose responses are cached |
| `respectCacheControl` | `boolean` | `true` | `no-store`, `no-cache`, `private` → not cached; `max-age=N` replaces `ttlMs` |
| `invalidateOnUnsafe` | `boolean` | `true` | A successful `POST`/`PUT`/`PATCH`/`DELETE` on a URL deletes its cached `GET` |
| `priority` | `number` | `10` | `REQUEST` priority (`RESPONSE` uses `-priority`) |

| Constructor argument | Type | Default | Description |
|---|---|---|---|
| `storage` (2nd) | `CacheStorageInterface` | `MemoryCacheStorage(100)` | Where entries are kept |
| `keyGenerator` (3rd) | `(ctx) => string` | `"METHOD url"` | Cache key (`ctx` = `{ method, url, headers }`) |

What is cached: successful responses (2xx) with a replayable body. Error responses and `responseType: 'stream'` are never cached.

**Different users: set `keyGenerator`** (third argument). The default key ignores who is asking. If the response depends on the user or language, add it, or one user's data can be served to another:

```typescript
new CacheSubscriber(
  { ttlMs: 30_000 },
  undefined,                                   // storage: default
  ({ method, url, headers }) => `${headers.get('X-User-Id')} ${method} ${url}`,
);
```
(Read a header you set on the request itself: headers added later on `BEFORE_SEND`, such as by `AuthSubscriber`, are not visible when the key is computed.)

The cached value is the same response object for every hit: treat `response.data` as read-only.

### Your own storage

Implement three methods (each may be sync or `async`). An entry is `{ value, expiresAt }`; `value` is a response object, so an external store (Redis, IndexedDB…) must serialize it, and rebuild it on `get`.

```typescript
import type { CacheStorageInterface, CacheEntry } from '@wlindabla/http_client';

class SessionStorageCache implements CacheStorageInterface {
  private mem = new Map<string, CacheEntry>();      // objects stay in memory…
  get(key: string) { return this.mem.get(key); }
  set(key: string, entry: CacheEntry) { this.mem.set(key, entry); }
  delete(key: string) { this.mem.delete(key); }
}
```

Give it as the second argument:

```typescript
dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 30_000 }, new SessionStorageCache()));
```

A storage that throws never breaks a request: the error is ignored and the request goes to the network.

---

## `CircuitBreakerSubscriber` — stop calling a server that is down

After several failures on a host, calls to it are refused **immediately** (no network, no waiting for a timeout) for a while, then one trial call checks whether it is back. Like Symfony's circuit-breaker components, it protects both your users (fast failure) and the struggling server (no extra load).

```
closed ──N consecutive failures──▶ open ──resetTimeoutMs──▶ half-open ──trial OK──▶ closed
                                     ▲                          │
                                     └──────trial fails─────────┘
```

```typescript
import { CircuitBreakerSubscriber, CircuitOpenError } from '@wlindabla/http_client';

const breaker = new CircuitBreakerSubscriber(
  {
    failureThreshold: 5,      // 5 failures in a row open the circuit
    resetTimeoutMs: 30_000,   // then wait 30 s before one trial call
  },
  undefined,                  // keyGenerator: default (one circuit per host)
  undefined,                  // isFailureStatus: default (status >= 500)
  (key, from, to) => console.warn(`circuit ${key}: ${from} → ${to}`),   // onStateChange
);
dispatcher.addSubscriber(breaker);

try {
  await new FetchRequest(undefined, dispatcher, { url: 'https://api.example.com/users' }).handle();
} catch (error) {
  if (error instanceof CircuitOpenError) {
    showOfflineBanner(error.retryAfterMs);   // nothing was sent
  }
}
```

| Option | Type | Default | Description |
|---|---|---|---|
| `failureThreshold` | `number` | `5` | Consecutive failures that open the circuit |
| `resetTimeoutMs` | `number` | `30000` | Time spent open before the trial call |
| `priority` | `number` | `5` | `REQUEST` priority |

| Constructor argument | Type | Default | Description |
|---|---|---|---|
| `keyGenerator` (2nd) | `(url) => string` | URL origin | Circuit identity (default: one per host) |
| `isFailureStatus` (3rd) | `(status) => boolean` | `status >= 500` | Which responses count as failures |
| `onStateChange` (4th) | `(key, from, to) => void` | — | Observer for logs and metrics; its errors are ignored |

- **Counted as failures:** responses matching `isFailureStatus` (5xx by default), timeouts and network errors.
- **Not counted:** 4xx responses, a cancellation by the caller, errors raised by other listeners.
- **A success resets the counter**, so only *consecutive* failures open the circuit.
- **Retries happen inside one call** (`retryCount`): the breaker sees the final result of the call, not each attempt.
- **Cache first:** with `CacheSubscriber` (priority 10) a cached response is still served while the circuit is open.
- `CircuitOpenError` extends `HttpFetchError` (`circuitKey`, `retryAfterMs`), so existing `catch` blocks keep working.
- `breaker.getState(key)` returns `'closed' | 'open' | 'half-open'`; `breaker.reset(key)` closes a circuit by hand.
- The state lives in the subscriber instance, in memory: one instance per client, shared between its requests.

---

## `MockResponseSubscriber` — canned responses for your tests

Equivalent of Symfony's `MockHttpClient`: it answers requests with responses you prepared, **without any network call**. Use it to test the code of *your* application that uses the library.

```typescript
import { MockResponseSubscriber, FetchRequest } from '@wlindabla/http_client';

const mock = new MockResponseSubscriber([
  { method: 'GET',  url: 'https://api.test/users', response: { body: [{ id: 1, name: 'Alice' }] } },
  { method: 'POST', url: /\/users$/,               response: { status: 422, body: { error: 'invalid' } } },
]);
dispatcher.addSubscriber(mock);

const res = await new FetchRequest(undefined, dispatcher, { url: 'https://api.test/users' }).handle();
res.data;        // [{ id: 1, name: 'Alice' }]
mock.getCalls(); // [{ method: 'GET', url: 'https://api.test/users', headers, data }]
```

A route is `{ method?, url, response, times? }`:

| Field | Description |
|---|---|
| `method` | Method to match (case-insensitive). Default: any |
| `url` | Exact full URL, a `RegExp`, or a predicate `(url) => boolean` |
| `response` | A `MockResponse`, a function `(call) => MockResponse`, or an `Error` |
| `times` | How many times the route answers before it is exhausted. Default: unlimited |

`MockResponse` is `{ status?, body?, headers?, delayMs? }`. `status` defaults to 200. An object `body` is sent as JSON, a string as text. `delayMs` simulates latency.

```typescript
// Answer depending on the request
{ url: /echo/, response: ({ method, data, headers }) => ({ body: { method, data } }) }

// Simulate a network failure: the request is rejected with this error
{ url: 'https://api.test/down', response: new HttpFetchError('network down', 'https://api.test/down') }

// A sequence: 503 once, then 200
{ url: 'https://api.test/x', times: 1, response: { status: 503 } },
{ url: 'https://api.test/x',            response: { body: { ok: true } } },
```

| Option | Type | Default | Description |
|---|---|---|---|
| `onUnmatched` | `'error' \| 'passthrough'` | `'error'` | A request matching no route is rejected, so a forgotten mock never reaches the network. `'passthrough'` lets it go out |
| `priority` | `number` | `0` | `REQUEST` priority |

Helpers: `getCalls()` (every request seen, in order), `getUnusedRoutes()` (mocks the test never triggered), `reset()`, `addRoute(route)`.

- The real pipeline still runs around the mock: `RESPONSE` and `TERMINATE` are dispatched, and subscribers with a higher priority (scoping, cache, circuit breaker) see the request first, so you can test them together with the mock.
- The mock replaces the fetch itself: `retryCount` and `retryStrategy` do not apply. To test your retry settings, use a real local server.
- **Register it only in tests.** Nothing prevents you from adding it in production code, but then your requests never leave.

---

## `DeduplicationSubscriber` — one network call for identical concurrent requests

While a `GET` is in flight, an identical request does not go to the network: it waits for the first one and receives the same result. This is typical in React, when several components load the same data at the same moment.

```typescript
import { DeduplicationSubscriber } from '@wlindabla/http_client';

dispatcher.addSubscriber(new DeduplicationSubscriber());

// Three components ask for the same URL at the same time → ONE call on the network
const [a, b, c] = await Promise.all([
  new FetchRequest(undefined, dispatcher, { url: '/api/countries' }).handle(),
  new FetchRequest(undefined, dispatcher, { url: '/api/countries' }).handle(),
  new FetchRequest(undefined, dispatcher, { url: '/api/countries' }).handle(),
]);
```

| Option | Type | Default | Description |
|---|---|---|---|
| `methods` | `string[]` | `['GET', 'HEAD']` | Methods that are merged (safe methods only) |
| `priority` | `number` | `8` | `REQUEST` priority |

| Constructor argument | Type | Default | Description |
|---|---|---|---|
| `keyGenerator` (2nd) | `(ctx) => string` | `"METHOD url"` | Identity of a request (`ctx` = `{ method, url, headers }`) |

- **Nothing is kept afterwards.** Once the call ends, the next one goes to the network again. Keeping a response for later is the job of `CacheSubscriber`; the two work together (cache first, then deduplication).
- **The first request is the leader, the others are followers.** Followers share the leader's outcome: the response, or the error.
- **Cancelling the leader does not cancel the followers**: one of them takes over and makes the call.
- **A follower cancelled while waiting** is rejected as cancelled when the leader ends. A `signal` you pass explicitly interrupts the wait at once.
- **Followers receive the same response object**: treat `response.data` as read-only.
- **Different users: set `keyGenerator`** (second argument: `new DeduplicationSubscriber({}, myKeyGenerator)`). As with the cache, the default key ignores who is asking. If the response depends on the user or language, include it, or a response can be shared between users.
- `subscriber.pending` gives the number of distinct requests currently in flight.

- **Sub requests are never shared.** A request of type `RequestType.SUB`, such as the replay made by `AuthRefreshSubscriber`, always goes to the network.

---

## `RateLimitSubscriber` — stay under an API quota

Limits how many requests leave your app per time window (sliding window, one budget per host). When the budget is used up, the request **waits** for the next free slot, or is **refused** with `RateLimitError` if that wait would be too long. Both behaviours come from one option, `maxWaitMs`.

```typescript
import { RateLimitSubscriber, RateLimitError } from '@wlindabla/http_client';

dispatcher.addSubscriber(new RateLimitSubscriber(
  {
    limit: 5,          // 5 requests ...
    intervalMs: 1000,  // ... per second
    maxWaitMs: 2000,   // wait up to 2 s for a slot, refuse beyond that
  },
  undefined,           // keyGenerator: default (one budget per host)
  (key, delayMs) => console.warn(`${key}: waiting ${delayMs} ms`),   // onThrottle
));

try {
  await new FetchRequest(undefined, dispatcher, { url: 'https://api.example.com/search' }).handle();
} catch (error) {
  if (error instanceof RateLimitError) {
    // nothing was sent; error.retryAfterMs tells when a slot is free
  }
}
```

| `maxWaitMs` | Behaviour |
|---|---|
| `0` | Never wait: refuse at once when the budget is used up |
| `30000` (default) | Wait when the delay is 30 s or less, otherwise refuse |
| `Infinity` | Always wait, never refuse |

How it behaves:

- **Arrival order.** Waiting requests leave in the order they were made.
- **A refusal costs nothing.** A refused request reserves no slot.
- **Cancellation.** `request.cancel()` or an aborted `signal` ends the wait at once; nothing is sent.
- **Cache hits, shared calls and mock responses.** Placed after `CacheSubscriber` and `DeduplicationSubscriber`: a response served from the cache, or shared with an identical in-flight request, does not use the budget.
- **Retries are not counted.** The limit counts requests, not the retry attempts of one request.
- **Circuit breaker.** Registered before `CircuitBreakerSubscriber` (priority 6 against 5): a refused call never counts as a server failure.
- **Several hosts.** Each origin has its own budget. Give a `keyGenerator` (second argument, `(url) => string`) for another grouping, for example one budget per API key. The third argument, `onThrottle(key, delayMs)`, is called when a request has to wait (logs, metrics).
- **Server 429.** When the server answers `429` with a `Retry-After` header (seconds or an HTTP date), the budget of that host is paused until then: later calls wait, or are refused with `RateLimitError` if the pause is longer than `maxWaitMs`. Turn it off with `respectRetryAfter: false`. The 429 answers that your `retryStrategy` retries inside one request are handled by that strategy.
- `limiter.reset()` gives the budget back and lifts a pause (all keys, or `reset(key)` for one).

---

## `IdempotencyKeySubscriber` — replay a POST without doing it twice

Adds an `Idempotency-Key` header to `POST` and `PATCH` requests. A server that supports the header (Stripe style) recognises a replay of the same key and does not run the action twice. This is what makes it safe to retry a `POST`.

```typescript
import { IdempotencyKeySubscriber } from '@wlindabla/http_client';

dispatcher.addSubscriber(new IdempotencyKeySubscriber());

await new FetchRequest(undefined, dispatcher, {
  url: 'https://api.example.com/orders',
  methodSend: 'POST',
  data: { item: 42 },
  retryCount: 3,
  retryMethods: ['POST'],          // opt in: retries are now safe, the key is the same each time
}).handle();
```

- **One key per request.** The key is created once, before the retry loop: every attempt of the same request carries the **same** key. Two separate requests get two different keys.
- **Your own key wins.** A header already on the request is kept: `headers: { 'Idempotency-Key': orderId }`.
- Options: `methods` (default `['POST', 'PATCH']`), `header` (default `Idempotency-Key`), `origins` (default: every origin), `priority`.
- Second constructor argument, `generator: () => string` (default `crypto.randomUUID()`): `new IdempotencyKeySubscriber({}, () => myId())`.

---

## `AuthRefreshSubscriber` — refresh an expired token and replay the request

When the server answers `401`, the subscriber calls your `refresh()` function, then replays the request **once** through the same dispatcher, and the replayed response replaces the 401 for the caller.

```typescript
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { AuthSubscriber, AuthRefreshSubscriber } from '@wlindabla/http_client';

const dispatcher = new NodeEventDispatcher();
dispatcher.addSubscriber(new AuthSubscriber({ token: () => store.accessToken }));
dispatcher.addSubscriber(new AuthRefreshSubscriber(
  { origins: ['https://api.example.com'] },     // options: plain values only
  dispatcher,                                   // the replay goes through this same dispatcher
  async () => {                                 // refresh: gets a new token
    const { accessToken } = await api.post('/token/refresh', { refreshToken: store.refreshToken });
    store.accessToken = accessToken;            // AuthSubscriber reads the new token from the store
  },
  undefined,                                    // delegate of the replayed request: default
  () => router.navigate('/login'),              // onRefreshFailed
));
```

Constructor: `new AuthRefreshSubscriber(options, dispatcher, refresh, delegate?, onRefreshFailed?)`.

If `refresh()` **returns** the new token, the subscriber puts it on the replayed request itself, so you do not need `AuthSubscriber`:

```typescript
new AuthRefreshSubscriber({}, dispatcher, async () => (await api.refresh()).accessToken);
```

How it behaves:

- **One refresh at a time.** Ten requests that receive a 401 together share a single `refresh()` call. A request that started before the refresh finished is replayed with the new token, without a second refresh.
- **No loop.** A replayed request is never replayed again: a server that keeps answering 401 gets exactly one replay, and the caller receives that second 401.
- **Refresh failure.** If `refresh()` throws, `onRefreshFailed(error)` is called and the caller receives the original 401 response. Nothing is replayed.
- **The replay passes through every subscriber** (scoping, auth, quota, circuit, logger, idempotency). A `POST` is replayed with its body and **the same** `Idempotency-Key`. A replayed request has `RequestType.SUB`.
- **Cache.** The cache sees the replayed response, never the 401.
- **Deduplication.** `DeduplicationSubscriber` ignores sub requests, so a replayed `GET` never waits for the original one.
- **Body.** The body is sent again: a one-shot stream body cannot be replayed.
- Options: `statusCodes` (default `[401]`), `header` (default `Authorization`, removed from the replay), `scheme` (default `Bearer`), `origins`, `priority`.
- Constructor arguments: `dispatcher` (required, the one the subscriber is added to), `refresh` (required), `delegate` (default: the silent `DefaultFetchDelegate`), `onRefreshFailed`.

---

## Writing your own

```typescript
import type { EventSubscriberInterface } from '@wlindabla/event_dispatcher';
import { HttpClientEvents, FetchBeforeSendEvent } from '@wlindabla/http_client';

class CsrfSubscriber implements EventSubscriberInterface {
  getSubscribedEvents() {
    return { [HttpClientEvents.BEFORE_SEND]: { listener: 'onBeforeSend', priority: 10 } };
  }
  onBeforeSend(event: FetchBeforeSendEvent) {
    event.mergeFetchOptions({ headers: { 'X-CSRF-Token': readCsrfToken() } });
  }
}
```

Listeners may be `async` and are awaited; a throwing listener fails the request (see [EVENTS.md](./EVENTS.md#listener-execution--async-and-errors)).

## Priorities

Higher runs first.

| Subscriber | Event | Priority |
|---|---|---|
| `LoggerSubscriber` | `REQUEST` (start timer) | 1000 |
| `ScopingSubscriber` | `REQUEST`, `BEFORE_SEND` | 100 |
| `CacheSubscriber` | `REQUEST` / `RESPONSE` | 10 / −10 |
| `DeduplicationSubscriber` | `REQUEST` / `TERMINATE` | 8 / 100 |
| `RateLimitSubscriber` | `REQUEST` (+ `RESPONSE` for 429) | 6 |
| `CircuitBreakerSubscriber` | `REQUEST` (+ `RESPONSE`, `ERROR`, `TERMINATE`) | 5 |
| `MockResponseSubscriber` | `REQUEST` | 0 (after all the others, so they see the request first) |
| `AuthSubscriber` | `BEFORE_SEND` | 50 |
| `IdempotencyKeySubscriber` | `BEFORE_SEND` | 40 |
| `AuthRefreshSubscriber` | `REQUEST` / `RESPONSE` | 1000 / −5 (after the circuit breaker, before the cache) |
| `LoggerSubscriber` | `BEFORE_SEND`, `TERMINATE` | −1000 (last: logs the final URL) |