// One example = one question about CircuitBreakerSubscriber. `code` is shown on the page and is what `run` does.
// Each example prints the STATE of the circuit and the number of calls the SERVER really received.
import { FetchRequest, CircuitBreakerSubscriber, CircuitOpenError, CacheSubscriber, GenericRetryStrategy, HttpFetchError } from '@wlindabla/http_client';
import type { CircuitState, FetchRequestOptions } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { API, api, serverCalls } from './env';
import { note, result, outputStore } from './outputStore';

export interface Example {
    id: string; title: string; question: string; code: string; look: string;
    /** The example is a live React panel (see CircuitPanel.tsx): no Run button. */
    react?: boolean;
    run: () => Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watch = (key: string, from: CircuitState, to: CircuitState) => outputStore.push('info', `circuit ${key.replace(/^https?:\/\//, '')}:  ${from} → ${to}`);

/** A fresh dispatcher with its own circuit breaker (its own memory), so examples never influence each other. */
function make(options: ConstructorParameters<typeof CircuitBreakerSubscriber>[0], ...more: object[]) {
    const breaker = new CircuitBreakerSubscriber(options, undefined, undefined, watch);
    const dispatcher = new BrowserEventDispatcher();
    more.forEach((s) => dispatcher.addSubscriber(s as never));
    dispatcher.addSubscriber(breaker);
    return { breaker, dispatcher };
}
const send = (d: BrowserEventDispatcher, path: string, options: Partial<FetchRequestOptions> = {}) =>
    new FetchRequest(undefined, d, { url: api(path), retryCount: 1, ...options }).handle();
/** What a call gave: the HTTP status, or the name of the error. Never throws. */
const outcome = async (p: Promise<{ statusCode: number }>) => {
    try { return String((await p).statusCode); } catch (e) {
        if (e instanceof CircuitOpenError) return 'REFUSED (CircuitOpenError)';
        return e instanceof HttpFetchError ? 'HttpFetchError (timeout or network)' : `error: ${(e as Error).message}`;
    }
};
const state = (b: CircuitBreakerSubscriber) => b.getState(API);

export const examples: Example[] = [
    {
        id: 'open',
        title: '1. The circuit opens',
        question: 'The server is down. After how many failures does the client stop calling it?',
        code: `const breaker = new CircuitBreakerSubscriber({ failureThreshold: 3 });
dispatcher.addSubscriber(breaker);

breaker.getState(origin);                  // 'closed'
await send('/api/down');                   // 500
await send('/api/down');                   // 500
await send('/api/down');                   // 500  -> the 3rd failure opens the circuit
breaker.getState(origin);                  // 'open'
await send('/api/down');                   // refused, nothing sent`,
        look: 'The first three calls reach the server (500 each). The third one opens the circuit ("closed → open" in the panel). The fourth is REFUSED with CircuitOpenError without any network call: the server received only 3 calls. That is the point: a dying server is not hammered, and the user gets an immediate answer instead of waiting for a timeout. reset() closes it by hand.',
        run: async () => {
            note('--- example 1');
            const { breaker, dispatcher } = make({ failureThreshold: 3 });
            result(`state at the start: ${state(breaker)}`);
            for (let i = 1; i <= 3; i++) result(`call ${i}: ${await outcome(send(dispatcher, '/api/down'))}`);
            result(`state: ${state(breaker)}`);
            result(`call 4: ${await outcome(send(dispatcher, '/api/down'))}`);
            result(`the server received ${await serverCalls('/api/down')} calls`);
            breaker.reset(API);
            result(`after breaker.reset(): ${state(breaker)}`);
        },
    },
    {
        id: 'consecutive',
        title: '2. Only CONSECUTIVE failures count',
        question: 'Two failures, one success, two failures: does the circuit open (threshold 3)?',
        code: `// failureThreshold: 3
await send('/api/down');    // failure 1
await send('/api/down');    // failure 2
await send('/api/hello');   // success -> the counter goes back to 0
await send('/api/down');    // failure 1 again
await send('/api/down');    // failure 2 again`,
        look: 'It stays closed: 4 failures in total, but never 3 in a row. A success resets the count. An isolated 500 on an otherwise healthy server does not trip anything.',
        run: async () => {
            note('--- example 2');
            const { breaker, dispatcher } = make({ failureThreshold: 3 });
            for (const p of ['/api/down', '/api/down', '/api/hello', '/api/down', '/api/down']) result(`${p}: ${await outcome(send(dispatcher, p))}`);
            result(`state: ${state(breaker)}`);
        },
    },
    {
        id: 'client-errors',
        title: '3. Do 404 errors count?',
        question: 'Five 404 in a row: is the server considered down?',
        code: `// failureThreshold: 3
for (let i = 0; i < 5; i++) await send('/api/users/9');   // 404 each time`,
        look: 'Still closed. A 4xx says the REQUEST was wrong (unknown id, forbidden, invalid data), not that the server is sick. By default only status 500 and above are failures. Example 9 shows how to change that rule.',
        run: async () => {
            note('--- example 3');
            const { breaker, dispatcher } = make({ failureThreshold: 3 });
            for (let i = 0; i < 5; i++) await outcome(send(dispatcher, '/api/users/9'));
            result(`5 calls answered 404, state: ${state(breaker)}`);
        },
    },
    {
        id: 'timeout',
        title: '4. Timeouts and network errors count',
        question: 'The server does not answer in time. Does that open the circuit?',
        code: `// failureThreshold: 3
for (let i = 0; i < 3; i++) await send('/api/slow?ms=1500', { timeout: 200 });
await send('/api/slow?ms=1500', { timeout: 200 });   // ?`,
        look: 'Yes: three timeouts open it, and the fourth call is refused instantly instead of making the user wait 200 ms more. Timeouts and network errors are the failures that say the most about a server. A cancellation made by YOUR code (cancel() or your own signal) is never counted: it says nothing about the server.',
        run: async () => {
            note('--- example 4');
            const { breaker, dispatcher } = make({ failureThreshold: 3 });
            for (let i = 1; i <= 3; i++) result(`call ${i}: ${await outcome(send(dispatcher, '/api/slow?ms=1500', { timeout: 200 }))}`);
            result(`state: ${state(breaker)}`);
            result(`call 4: ${await outcome(send(dispatcher, '/api/slow?ms=1500', { timeout: 200 }))}`);
        },
    },
    {
        id: 'retry',
        title: '5. Retries and the circuit',
        question: 'A request retried 3 times that still fails: is it ONE failure or three?',
        code: `// failureThreshold: 3
await send('/api/down', { retryCount: 3, retryOnStatusCode: true });
await send('/api/down', { retryCount: 3, retryOnStatusCode: true });`,
        look: 'The server received 6 calls (2 requests x 3 attempts) but the circuit is still closed: the retries happen INSIDE one request, so each request counts once. Two failed requests are below the threshold of 3.',
        run: async () => {
            note('--- example 5');
            const { breaker, dispatcher } = make({ failureThreshold: 3 });
            const options = { retryCount: 3, retryOnStatusCode: true, retryStrategy: new GenericRetryStrategy({ delayMs: 20, jitter: 0 }) };
            await outcome(send(dispatcher, '/api/down', options)); await outcome(send(dispatcher, '/api/down', options));
            result(`2 requests, the server received ${await serverCalls('/api/down')} calls`);
            result(`state: ${state(breaker)}`);
        },
    },
    {
        id: 'recover',
        title: '6. The server comes back: half-open',
        question: 'After the pause, how does the client find out the server is healthy again?',
        code: `const breaker = new CircuitBreakerSubscriber({ failureThreshold: 3, resetTimeoutMs: 500 });
// /api/flaky answers 503 three times, then 200
await send('/api/flaky?key=k&fail=3');  // x3  -> open
await send('/api/hello');               // refused (pause not over)
await sleep(600);                       // the pause is over
await send('/api/flaky?key=k&fail=3');  // ONE trial call goes through -> 200 -> closed`,
        look: 'open → half-open → closed, shown in the panel. When the pause (resetTimeoutMs) is over, ONE trial call is allowed. It succeeds, so the circuit closes and traffic resumes. During the pause everything was refused without touching the server.',
        run: async () => {
            note('--- example 6');
            const { breaker, dispatcher } = make({ failureThreshold: 3, resetTimeoutMs: 500 });
            const key = `rc-${Date.now()}`;
            for (let i = 1; i <= 3; i++) await outcome(send(dispatcher, `/api/flaky?key=${key}&fail=3`));
            result(`state after 3 failures: ${state(breaker)}`);
            result(`call during the pause: ${await outcome(send(dispatcher, '/api/hello'))}`);
            await sleep(600);
            result(`the trial call: ${await outcome(send(dispatcher, `/api/flaky?key=${key}&fail=3`))}`);
            result(`state: ${state(breaker)}`);
        },
    },
    {
        id: 'probe-fails',
        title: '7. The trial call fails',
        question: 'The pause is over but the server is still broken: what happens?',
        code: `// failureThreshold: 3, resetTimeoutMs: 500, three failures on /api/down -> open
await sleep(600);
await send('/api/down');   // the trial call
await send('/api/down');   // right after`,
        look: 'half-open → open: ONE failed trial call is enough to open the circuit again, for a new pause. The call right after is refused. So a broken server receives one call per pause, not a flood.',
        run: async () => {
            note('--- example 7');
            const { breaker, dispatcher } = make({ failureThreshold: 3, resetTimeoutMs: 500 });
            for (let i = 0; i < 3; i++) await outcome(send(dispatcher, '/api/down'));
            await sleep(600);
            result(`the trial call: ${await outcome(send(dispatcher, '/api/down'))}`);
            result(`state: ${state(breaker)}`);
            result(`the call right after: ${await outcome(send(dispatcher, '/api/down'))}`);
            result(`the server received ${await serverCalls('/api/down')} calls (3 + 1 trial)`);
        },
    },
    {
        id: 'one-probe',
        title: '8. Only ONE trial call at a time',
        question: 'While the trial call is still running, what happens to the other requests?',
        code: `// open circuit, pause over. The trial call is slow (300 ms):
const trial = send('/api/slow?ms=300');
const other = send('/api/hello');         // arrives while the trial is running
await Promise.all([trial, other]);`,
        look: 'The trial call goes through (200). The other request is REFUSED: during half-open only one call is a test, so a server that is just waking up is not hit by everybody at once. Once the trial succeeds, the circuit is closed.',
        run: async () => {
            note('--- example 8');
            const { breaker, dispatcher } = make({ failureThreshold: 3, resetTimeoutMs: 400 });
            for (let i = 0; i < 3; i++) await outcome(send(dispatcher, '/api/down'));
            await sleep(500);
            const trial = outcome(send(dispatcher, '/api/slow?ms=300'));
            await sleep(50);
            const other = outcome(send(dispatcher, '/api/hello'));
            result(`other request, during the trial: ${await other}`);
            result(`trial call: ${await trial}`);
            result(`state: ${state(breaker)}`);
        },
    },
    {
        id: 'custom-status',
        title: '9. Choose what counts as a failure',
        question: 'My API answers 429 (too many requests) when it is overloaded. Can that open the circuit?',
        code: `// 3rd constructor argument: which statuses are failures
new CircuitBreakerSubscriber(
  { failureThreshold: 3 },
  undefined,                              // key generator: default
  (status) => status >= 500 || status === 429,
);`,
        look: 'Default rule: 429 does not count, the circuit stays closed after three 429. With your own rule, the same three 429 open it. The rule is a function, so it is the 3rd constructor argument, not an option (your golden rule).',
        run: async () => {
            note('--- example 9');
            const run = async (label: string, isFailure?: (s: number) => boolean) => {
                const breaker = new CircuitBreakerSubscriber({ failureThreshold: 3 }, undefined, isFailure);
                const d = new BrowserEventDispatcher(); d.addSubscriber(breaker);
                for (let i = 0; i < 3; i++) await outcome(send(d, '/api/status/429'));
                result(`${label} three 429 -> ${state(breaker)}`);
            };
            await run('default rule:      ');
            await run('429 counts as well:', (s) => s >= 500 || s === 429);
        },
    },
    {
        id: 'key',
        title: '10. One circuit per host, or per endpoint?',
        question: 'One broken endpoint on my server: should the others be blocked too?',
        code: `// default key = the origin: ONE circuit for the whole host
new CircuitBreakerSubscriber({ failureThreshold: 3 });

// key = the path: one circuit per endpoint
new CircuitBreakerSubscriber({ failureThreshold: 3 },
  (url) => new URL(url).pathname);`,
        look: 'With the default key, /api/down failing blocks /api/hello too (same host: "the server is down"). With a key per path, only /api/down is cut and /api/hello keeps working. Pick the key that matches what can really fail: a whole host (default), or one microservice behind one path.',
        run: async () => {
            note('--- example 10');
            const run = async (label: string, keyGenerator?: (url: string) => string) => {
                const breaker = new CircuitBreakerSubscriber({ failureThreshold: 3 }, keyGenerator);
                const d = new BrowserEventDispatcher(); d.addSubscriber(breaker);
                for (let i = 0; i < 3; i++) await outcome(send(d, '/api/down'));
                result(`${label} /api/hello is now: ${await outcome(send(d, '/api/hello'))}`);
            };
            await run('one circuit per host:  ');
            await run('one circuit per path:  ', (url) => new URL(url).pathname);
        },
    },
    {
        id: 'cache',
        title: '11. Circuit open, but the answer is in the cache',
        question: 'With the circuit open, is a cached GET still served?',
        code: `dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));     // priority 10
dispatcher.addSubscriber(new CircuitBreakerSubscriber({ failureThreshold: 3 })); // priority 5

await send('/api/users');                    // 200, stored in the cache
// ... 3 failures on /api/down: the circuit is open ...
await send('/api/users');                    // ?
await send('/api/hello');                    // ?`,
        look: 'The cached /api/users is still served (200): the cache is asked first (priority 10 before 5). /api/hello, not cached, is REFUSED. This is why the order of priorities matters: the cache keeps your app usable while the server is down.',
        run: async () => {
            note('--- example 11');
            const { breaker, dispatcher } = make({ failureThreshold: 3 }, new CacheSubscriber({ ttlMs: 10_000 }));
            await send(dispatcher, '/api/users');
            for (let i = 0; i < 3; i++) await outcome(send(dispatcher, '/api/down'));
            result(`state: ${state(breaker)}`);
            result(`/api/users (cached):    ${await outcome(send(dispatcher, '/api/users'))}`);
            result(`/api/hello (not cached): ${await outcome(send(dispatcher, '/api/hello'))}`);
        },
    },
    {
        id: 'react',
        react: true,
        title: '12. Live, in React',
        question: 'What does it look like in a real screen? Break the server, watch the badge, wait, recover.',
        code: `// src/CircuitPanel.tsx. The client is created at MODULE level, and the 4th constructor
// argument (onStateChange) feeds a small store that React reads:
const breaker = new CircuitBreakerSubscriber(
  { failureThreshold: 3, resetTimeoutMs: 3000 },
  undefined, undefined,
  (key, from, to) => circuitStore.set(to),
);
function Badge() {
  const state = useSyncExternalStore(circuitStore.subscribe, circuitStore.get);
  return <span className={'badge ' + state}>{state}</span>;
}`,
        look: 'Click "Call the broken endpoint" three times: the badge turns red (open). Click "Call a healthy endpoint": REFUSED, with the time left. Wait 3 seconds, click it again: the badge goes orange then green. This is the pattern for a "service unavailable" banner in a real app: the state comes from onStateChange, not from guessing.',
        run: async () => { /* live panel */ },
    },
];
