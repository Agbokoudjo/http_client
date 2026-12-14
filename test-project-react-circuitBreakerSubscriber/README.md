# test-project-react-circuitBreakerSubscriber

A small React page to **learn `CircuitBreakerSubscriber`** by trying it: 12 examples, each with the question it answers,
the code, a **Run** button, and what to look at in the panel. The panel shows every change of state of the circuit
and the number of calls the **server really received**. The last example is a live React panel: break the server,
watch the badge, wait, recover. Same layout as the other `test-project-react-*` folders.

## Run it

Build the library once (`yarn build` at its root), then, from this folder:

```bash
npm run setup          # packs the library like npm would, installs React and Vite
npm run server         # terminal 1: the test API (port 3100)
npm run dev            # terminal 2: the page, open http://localhost:5173
```

`npm run test:e2e` checks automatically that every example gives what is written here (needs Chromium:
`npx playwright install chromium`, or `CHROMIUM_PATH=$(which chromium) npm run test:e2e`).

## What CircuitBreakerSubscriber does, in short

It protects your app from a server that is failing. After `failureThreshold` failures **in a row** (default 5) the
circuit **opens**: calls are refused at once with `CircuitOpenError`, without any network call. After
`resetTimeoutMs` (default 30 s) it goes **half-open**: ONE trial call is allowed. If it succeeds the circuit
**closes**, if it fails the circuit opens again.

```
closed --(N failures in a row)--> open --(after resetTimeoutMs)--> half-open
   ^                                ^                                  |
   |                                +------ the trial call fails ------+
   +------------- the trial call succeeds -----------------------------+
```

| Event | Priority | What it does |
|---|---|---|
| `REQUEST` | 5 | refuses the call if the circuit is open, or lets ONE trial call through when half-open |
| `RESPONSE` | default | counts a failure (status >= 500 by default) or a success |
| `ERROR` | default | counts a timeout or network error as a failure (a cancellation is never counted) |
| `TERMINATE` | default | frees a trial call that ended without a verdict |

Priority 5 puts it after `CacheSubscriber` (10): with the circuit open, a cached answer is still served.

Its constructor: `new CircuitBreakerSubscriber(options, keyGenerator?, isFailureStatus?, onStateChange?)`.
Options: `failureThreshold`, `resetTimeoutMs`, `priority`. The three functions are arguments, not options.

## What the examples teach

| # | Lesson |
|---|---|
| 1 | N failures open the circuit; the next call is refused with no network call; `reset()` closes it by hand |
| 2 | Only CONSECUTIVE failures count: a success resets the count |
| 3 | 4xx answers are not failures (the request was wrong, not the server) |
| 4 | Timeouts and network errors are failures |
| 5 | Retries happen inside one request: 3 attempts count as ONE failure |
| 6 | Recovery: open → half-open → closed through one trial call |
| 7 | A failed trial call opens the circuit again: one call per pause reaches a broken server |
| 8 | Only ONE trial call at a time; the others are refused |
| 9 | `isFailureStatus` (3rd argument): choose what counts, for example 429 |
| 10 | `keyGenerator` (2nd argument): one circuit per host (default) or per path |
| 11 | With `CacheSubscriber`, a cached GET is still served while the circuit is open |
| 12 | Live React panel: `onStateChange` (4th argument) feeds a store, the badge follows the state |

## Files

- `src/examples.ts`: the 11 examples that run on a button (code shown on the page = code executed).
- `src/CircuitPanel.tsx`: example 12, the live panel and its store (client created at module level).
- `src/outputStore.ts` and `src/OutputPanel.tsx`: the black panel (a store read with `useSyncExternalStore`).
