# Changelog

All notable changes to `@wlindabla/http_client` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/).

## [3.0.0] - Unreleased

This release fixes a series of defects found by a systematic review, now covered by regression tests, and adds retry strategies and opt-in subscribers.
Several fixes **change observable behavior**, which is why this is a major version: read the breaking changes first.

### Breaking changes and migration

| What you may rely on | Before (2.x) | Now (3.0.0) | To get the old behavior |
|---|---|---|---|
| `retryCount: 0` or `1` | Silently raised to **3** attempts | Exactly **1** attempt | `retryCount: 3` |
| Retrying `POST` / `PATCH` (5xx, timeout, network error) | Replayed up to `retryCount` times | **Single attempt** (replaying may duplicate side effects) | `retryMethods: ['GET', 'POST', …]` |
| A listener that throws (or rejects) | Error logged and ignored, request continues | The **request fails** through the `ERROR` phase | Catch inside the listener |
| `async` listeners | Not awaited (they ran too late) | **Awaited**, one after the other | — |
| `event.resolve(response)` / `event.reject(error)` in `REQUEST` | No effect on `handle()` | **Short-circuits** the fetch, as documented | — |
| Default delegate | Printed every request to the console | **Silent** | Extend `DefaultFetchDelegate` and log in your hooks |
| `retryCount` meaning | Unclear in the docs | Documented: maximum number of attempts, **including the first one** | — |
| CommonJS | `require()` threw `module is not defined` | Works (`.cjs` files) | — |
| Deep imports of `dist/*.js` (CommonJS) | — | Files are now `dist/*.cjs` | Import through the package `exports` |
| `HttpMethod` | Included `'TRACE'` and `'CONNECT'` | Removed: `fetch` rejects them | — |

### Added

- `retryMethods` option (`FetchRequestOptions` / `safeFetch`): HTTP methods allowed to be retried. Defaults to `GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`.
- `retryStrategy` option and `GenericRetryStrategy` (Symfony-style): exponential back-off with jitter, `Retry-After` support, configurable status codes (429 included), `maxDelayMs`. Without a strategy the previous behavior is unchanged.
- `onRetry` option: callback called before each new attempt (attempt, reason, delay).
- `RetryStrategyInterface`, `RetryContext`, `RetryReason` types, and `parseRetryAfter()` helper.
- Opt-in ready-made subscribers, never instantiated by the library:  `ScopingSubscriber` (base URI + default headers), `AuthSubscriber` (token header, optional origin allow-list),  `LoggerSubscriber`, `CacheSubscriber` (GET cache, TTL, `Cache-Control`, invalidation on writes, pluggable `CacheStorageInterface`, `MemoryCacheStorage`), `CircuitBreakerSubscriber` (per-host circuit with closed/open/half-open states, `CircuitOpenError`), `MockResponseSubscriber` (canned responses without network, to test code that uses the library), `DeduplicationSubscriber` (identical concurrent GETs share one network call), `RateLimitSubscriber` (sliding-window quota per host: waits for a free slot or refuses with `RateLimitError`, chosen with `maxWaitMs`; pauses the host on a 429 with `Retry-After`), `IdempotencyKeySubscriber` (same `Idempotency-Key` on every retry of a POST), `AuthRefreshSubscriber` (on 401, one shared token refresh, then the request is replayed once through all subscribers). `DeduplicationSubscriber` never shares sub requests (`RequestType.SUB`). See `docs/SUBSCRIBERS.md`.

- Subscriber constructor convention: the `options` argument holds plain values only; callbacks and class instances are separate constructor arguments, after `options` (`new CacheSubscriber(options?, storage?, keyGenerator?)`, `new CircuitBreakerSubscriber(options?, keyGenerator?, isFailureStatus?, onStateChange?)`, `new RateLimitSubscriber(options?, keyGenerator?, onThrottle?)`, `new DeduplicationSubscriber(options?, keyGenerator?)`, `new IdempotencyKeySubscriber(options?, generator?)`, `new AuthRefreshSubscriber(options, dispatcher, refresh, delegate?, onRefreshFailed?)`). See `docs/SUBSCRIBERS.md`.
- `DefaultFetchDelegate`: silent no-op delegate, now exported from the package entry point.
- `EventEmitterLike`: small structural type replacing the `node:events` import in `EventTargetRequest.instance`.
- Regression test suite (`tests/regression`), a `mock-fetch` test helper, and package hygiene tests.
- `CHANGELOG.md` is now shipped with the package.

### Fixed

- **Retry**
  - `retryCount` of `0` or `1` was forced to `3`, so retrying could not be disabled.
  - Non-idempotent methods were replayed on 5xx, timeout and network errors.
  - Network failures under Node (`TypeError: fetch failed`, `error.cause.code` such as `ECONNREFUSED`) were reported as "Unexpected error". They are now classified as network errors.
- **Cancellation**
  - `FetchRequest.cancel()` and a caller-supplied `signal` did not abort the in-flight request: `safeFetch` replaced the signal with its own timeout controller. All signals are now combined on every attempt, with no dependency on `AbortSignal.any`.
  - Cancelling during the wait between two attempts now wakes up at once instead of finishing the sleep.
  - A cancellation is never retried and throws `HttpFetchError("Request was cancelled by user")`.
  - `cancel()` could raise an `unhandledRejection` when no `REQUEST` listener had called `preventDefault()`.
- **Events**
  - `async` listeners were not awaited and their errors were swallowed see breaking changes.
  - Errors thrown in a `REQUEST` listener now go through `ERROR` and `TERMINATE` like every other phase.
  - `TerminateEvent#getResponse()` returned `undefined` instead of `null` when there was no response.
  - `FetchRequest#url`, `FetchRequest#method` and the `headers` setter threw because they read an options object that had no getter. Any listener calling `event.getRequest().url` failed silently.
  - `event.resolve()` / `event.reject()` did not short-circuit as documented in `EVENTS.md` and `ARCHITECTURE.md`.
- **BEFORE_SEND**
  - `event.setUrl()` had no effect: the request was still sent to the original URL.
  - Adding any header with `mergeFetchOptions({ headers })` dropped the default headers, so a `POST` with `data` was sent as `text/plain` instead of `application/json`. Listeners now start from the headers that will really be sent.
  - `mergeFetchOptions` lost headers given as a `Headers` instance or as tuples.
- **Responses**
  - An empty `200` body with a JSON content type but no `Content-Length` (chunked transfer, proxies) made `safeFetch` fail with `Unexpected end of JSON input`. It now returns an empty `data`, like the `Content-Length: 0` and `204` cases. A non-empty invalid JSON body still fails.
- **Packaging**
  - `RequestType` and `EventTargetType` were not exported at runtime from the main entry (`export type *` hid them).
  - The CommonJS build was unusable: `"type": "module"` made Node read the CJS `.js` files as ESM.
  - Each entry point bundled its own copy of the error classes, so `instanceof` failed across `@wlindabla/http_client` and `@wlindabla/http_client/exceptions`. Entries now share chunks.
  - Published typings imported `node:events`, which required `@types/node` in consumer projects.
  - `files` listed `LICENSE` while the file is `LICENCE`.
  - `prepare` rebuilt the package on every install, and `build` ran `yarn cache clean`.
  - `prepublishOnly` ran `yarn lint` although no linter is installed.
  - `test:integration` pointed to a path that does not exist.
  - The `package.json` description claimed "zero dependencies", interceptors, circuit breaker and caching.
- **Logging**
  - `DefaultFetchDelegate` printed every request, including headers, to the console.
  - `safeFetch` wrote a console line for every attempt and response.
  - A leftover debug `console.log` in `FetchErrorTranslator.clearCache()` (and the write-only `isInitialized` field it existed for) was removed.
  - `DefaultFetchDelegate` was documented but not exported.
- **Documentation** (`README.md`, `docs/API.md`, `docs/safeFetch.md`, `docs/EVENTS.md`)
  - Clarified that `retryCount` is a number of attempts, not of retries.
  - 4xx responses are never retried; the back-off is linear, not exponential.
  - Documented `retryMethods`, cancellation, and how listeners are executed.

### Changed

- A retried response now has its body cancelled, which frees the connection while waiting.
- `TERMINATE` listeners are awaited, but their errors are ignored: the outcome is already settled and must not be replaced.
- The `@wlindabla/event_dispatcher` dependency range stays `^1.2.2` (`dispatchAsync` has been available since 1.2.2).

### Deprecated

- `DefaulFetchDelegate` (misspelled). It remains as a subclass of `DefaultFetchDelegate`; use the correctly spelled name.

### Removed

- `'TRACE'` and `'CONNECT'` from `HttpMethod`: `fetch` throws `TypeError` for both.
- The `prepare`, `build:types` and `type-check` scripts (duplicates or unused).

## [2.0.0] - 2026-07-26

Baseline of this changelog. Changes of the 1.x releases (1.0.0 to 1.2.4) are not documented here.