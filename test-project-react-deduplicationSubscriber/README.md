# test-project-react-deduplicationSubscriber

A small React page to **learn `DeduplicationSubscriber`** by trying it: 11 examples, each with the question it answers,
the code, a **Run** button, and what to look at in the panel. Every example ends with the number of calls the
**server really received**, so you see the effect with numbers, not with words. Same layout as
`test-project-react-loggerSubscriber`.

## Run it

Build the library once (`yarn build` at its root), then, from this folder:

```bash
npm run setup          # packs the library like npm would, installs React and Vite
npm run server         # terminal 1: the test API (port 3100)
npm run dev            # terminal 2: the page, open http://localhost:5173
```

`npm run test:e2e` checks automatically that every example gives the numbers written here (needs Chromium:
`npx playwright install chromium`, or `CHROMIUM_PATH=$(which chromium) npm run test:e2e`).

## What DeduplicationSubscriber does, in short

When several identical requests are **in flight at the same time**, only the first one (the *leader*) goes to the
network. The others (the *followers*) wait and receive the leader's outcome: the response, or the error.

| Event | Priority | What it does |
|---|---|---|
| `REQUEST` | 8 | the first request becomes the leader; a later identical one waits for it |
| `TERMINATE` | 100 | the leader ends: followers are released, the request is forgotten |

Priority 8 puts it after `CacheSubscriber` (10: a hit costs nothing) and before `RateLimitSubscriber` (6: a merged
request must not use up the quota).

## What the examples teach

| # | Lesson |
|---|---|
| 1 | Without it, 3 identical requests make 3 server calls (the control) |
| 2 | With it: 1 call, 3 answers; the logger shows one `→` and three `←`; `pending` goes 1 then 0 |
| 3 | Nothing is kept afterwards: a later call goes to the server again |
| 4 | "Same request" = same method + same URL, query string included |
| 5 | POST (and any unsafe method) is never merged by default |
| 6 | Followers receive the very same response object: treat `data` as read-only |
| 7 | When the leader fails, followers get the same error: one call, not three timeouts in a row |
| 8 | Cancelling the leader does not cancel the followers: one of them takes over |
| 9 | If the answer depends on the user, put the user in the key (`keyGenerator`), or answers leak between users |
| 10 | Two React components in StrictMode: 1 call. Create the client at module level |
| 11 | With `CacheSubscriber`: merges overlapping calls, then the cache answers later ones |

## Files

- `src/examples.ts`: the 11 examples (code shown on the page = code executed).
- `src/ReactDemo.tsx`: the two components of example 10.
- `src/outputStore.ts` and `src/OutputPanel.tsx`: the black panel (a store read with `useSyncExternalStore`).
