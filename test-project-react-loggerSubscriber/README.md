# test-project-react-loggerSubscriber

A small React page to **learn `LoggerSubscriber`** by trying it: 10 examples, each with the question it answers, the
code, a **Run** button, and what to look at in the output panel. It uses your local build of `@wlindabla/http_client`.

This is the first of a series (one folder per subscriber): the same layout will be reused for `AuthSubscriber`,
`CacheSubscriber`, and so on.

## Run it

Build the library once (`yarn build` at its root), then, from this folder:

```bash
npm run setup          # packs the library like npm would, installs React and Vite
npm run server         # terminal 1: the test API (port 3100)
npm run dev            # terminal 2: the page, open http://localhost:5173
```

`npm run test:e2e` checks automatically that every example prints what this README says (needs Chromium:
`npx playwright install chromium`, or `CHROMIUM_PATH=$(which chromium) npm run test:e2e`).

## What LoggerSubscriber does, in short

It writes **one line when a request is about to leave** (`→ GET url`) and **one when it ends** (`← 200 GET url {ms}`, or
`✗ GET url — reason {ms}`). It never prints headers or bodies. You give it any object with `info()` and `error()`.

It listens to three events:

| Event | Priority | What it does |
|---|---|---|
| `REQUEST` | 1000 (first) | notes the start time |
| `BEFORE_SEND` | -1000 (last) | prints `→`, so the URL is final and every header is set |
| `TERMINATE` | -1000 (last) | prints `←` or `✗` with the duration |

## What the examples teach

| # | Lesson |
|---|---|
| 1 | The basic pair of lines |
| 2 | `console` is the default logger |
| 3 | A 404 or 500 is an answer: logged with `info()` as `←`, not as an error |
| 4 | An unreachable server is logged with `error()` as `✗` |
| 5 | A timeout is logged as `✗`, the duration proves it |
| 6 | Retries happen inside one request: ONE `→` and ONE `←`, even if the server got 3 calls |
| 7 | The token is never printed, although the server received it |
| 8 | A request answered by the cache has a `←` but **no `→`**: that is how you spot a cache hit |
| 9 | With `ScopingSubscriber`, the full URL is logged |
| 10 | Your own logger: keep only the errors, send them to your monitoring |

## Files

- `src/examples.ts`: the 10 examples (code shown on the page = code executed).
- `src/logStore.ts`: the logger of this project, a store React reads with `useSyncExternalStore`.
- `src/LogPanel.tsx`: the black panel. `src/App.tsx`: the page.
