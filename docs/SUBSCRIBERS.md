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
| `storage` | `CacheStorageInterface` | `MemoryCacheStorage(100)` | Where entries are kept |
| `ttlMs` | `number` | `60000` | Lifetime when the server gives none |
| `methods` | `string[]` | `['GET']` | Methods whose responses are cached |
| `respectCacheControl` | `boolean` | `true` | `no-store`, `no-cache`, `private` → not cached; `max-age=N` replaces `ttlMs` |
| `invalidateOnUnsafe` | `boolean` | `true` | A successful `POST`/`PUT`/`PATCH`/`DELETE` on a URL deletes its cached `GET` |
| `keyGenerator` | `(ctx) => string` | `"METHOD url"` | Cache key (`ctx` = `{ method, url, headers }`) |
| `priority` | `number` | `10` | `REQUEST` priority (`RESPONSE` uses `-priority`) |

What is cached: successful responses (2xx) with a replayable body. Error responses and `responseType: 'stream'` are never cached.

**Different users: set `keyGenerator`.** The default key ignores who is asking. If the response depends on the user or language, add it, or one user's data can be served to another:

```typescript
new CacheSubscriber({
  keyGenerator: ({ method, url, headers }) => `${headers.get('X-User-Id')} ${method} ${url}`,
});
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

A storage that throws never breaks a request: the error is ignored and the request goes to the network.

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
| `AuthSubscriber` | `BEFORE_SEND` | 50 |
| `LoggerSubscriber` | `BEFORE_SEND`, `TERMINATE` | −1000 (last: logs the final URL) |
