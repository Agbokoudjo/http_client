# test-project

Real-world checks of `@wlindabla/http_client`. Nothing here imports the source code: the library is
**packed like npm would publish it and installed**, then used from a Node server, a Node client (ESM and
CommonJS) and a browser page. If something is wrong with the published package (exports, typings,
bundling, CORS...), this is where it shows.

```
test-project/
  server/server.mjs        A small API written with Node only: errors, retries, 429, tokens, ETag...
  shared/suite.mjs         The checks, written once, run in Node AND in the browser
  node/run.mjs             Runs the shared checks from Node
  node/exports-check.mjs   Imports every entry point of the package (ESM)
  node/cjs-check.cjs       Same package from a CommonJS project, plus a real request
  node/public.mjs          Optional: the same library against a public API (needs Internet)
  browser/                 The page that runs the shared checks in the browser (real CORS)
  scripts/                 setup, build-browser, test-all
```

## Use

From the folder of the library (the parent of `test-project/`), build it, then:

```bash
yarn build                 # the parent folder: produces dist/
cd test-project
npm run setup              # packs the library and installs it here
npm run test:all           # server + Node (ESM) + entry points + CommonJS
```

Browser checks: keep the server running and open the page.

```bash
npm run build:browser      # bundles browser/main.js with the installed library
npm run server             # http://localhost:3100
```

Open <http://localhost:3100>. The page is served by `localhost` and calls the API on `127.0.0.1`: two
different origins, so the browser applies real CORS. Add `?only=retry` to run only one part.

After every change of the library: `yarn build`, then `npm run setup` again, then the checks.

## What is checked

| Part | Checks |
|---|---|
| Core | JSON GET, 4xx/5xx returned as responses, POST/PUT/PATCH/DELETE, empty chunked JSON body, 204, FormData upload, timeout, cancellation, network error, `safeFetch` |
| Events | lifecycle order, `ERROR` then `TERMINATE`, `resolve()` short-circuit, `setUrl`, async listeners awaited |
| Retry | transient 503, `onRetry`, classic retry, POST not retried by default, `retryMethods`, `Retry-After`, last answer when every attempt fails |
| Subscribers | Scoping, Auth (origins), Logger (no token), Cache (+ invalidation), Deduplication, RateLimit (wait, refuse, 429 pause), CircuitBreaker (open, probe), Idempotency (one order instead of two), AuthRefresh (one refresh for five requests, failure), Mock |
| Together | expired token + cache + shared calls + quota + circuit + idempotency in one client |
| Package | every entry point loads in ESM and CommonJS, a request works from CommonJS |

The server keeps a record of what it received: open <http://localhost:3100/__state> after a run. `/__reset`
clears it, `/__expire` makes the current token invalid.

## Public API (optional)

```bash
npm run check:public       # needs Internet: https://jsonplaceholder.typicode.com
```

## Adding your own check

Add a `test('name', async () => { ... })` in `shared/suite.mjs`: it runs in Node and in the browser. A new
endpoint goes in the `switch` of `server/server.mjs`.
