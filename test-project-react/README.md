# test-project-react

A real **React 19** application (Vite) that uses your local build of `@wlindabla/http_client` against a real Node API.
It runs in **StrictMode** and on **two origins** (page on `localhost:5173`, API on `127.0.0.1:3100`), so React's
double mounting and real CORS are part of the test.

## Run it

From the library root, build it once (`yarn build`), then:

```bash
cd test-project-react
npm run setup        # packs the library like npm would, installs React, Vite, Playwright and Chromium
npm run test:e2e     # starts the API and the app, drives Chromium, prints the result
```

Other commands:

| Command | What it does |
|---|---|
| `npm run test:e2e -- --prod` | same checks on the production build (`vite build` + `vite preview`, no double mount) |
| `npm run test:e2e -- --headed` | shows the browser while it runs |
| `npm run server` then `npm run dev` | use the page by hand on http://localhost:5173 |
| `npm run typecheck` | TypeScript check of the app against the library types |

After a change in the library: `yarn build` in the root, then `npm run setup` here again.

## What is tested

**Subscriber scenarios** (button "Run all", 16 scenarios, one dispatcher each): Core, Retry, Scoping, Auth, Logger,
Cache, Deduplication, RateLimit (wait, refuse, 429 with `Retry-After` read through CORS), CircuitBreaker, Idempotency,
AuthRefresh (shared refresh, failing refresh), Mock.

**React behaviour** (components in `src/components`):

| Component | What it proves |
|---|---|
| `StrictModeDemo` | in development the effect runs twice and the cleanup cancels the first request before it leaves: the server sees ONE request; two components asking for the same URL give ONE request thanks to `DeduplicationSubscriber` |
| `SecureWidgets` | five components get a 401 at once: ONE refresh, all five replayed with 200; with a dead refresh token the widgets keep the 401 and `onRefreshFailed` logs the user out of the React state |
| `OrderDemo` | the first response of a payment is lost and the POST is retried: ONE order thanks to `IdempotencyKeySubscriber` |

The e2e script also fails on any React warning or uncaught error in the browser console.

## How to build the client in a React app (see `src/http/client.ts`)

- Create the dispatcher and the subscribers at **module level**. Inside a component (`useState`, `useRef`) StrictMode
  builds them twice, which splits the cache, the quota and the circuit breaker in two.
- Keep the `FetchRequest` returned by `createRequest` and call `cancel()` in the effect cleanup (`src/http/useRequest.ts`).

## Notes

- `CHROMIUM_PATH=/path/to/chrome npm run test:e2e` uses an already installed Chromium instead of the Playwright one.
- The API is the same one as `../test-project/server/server.mjs`; this folder has its own copy so it stands alone.
