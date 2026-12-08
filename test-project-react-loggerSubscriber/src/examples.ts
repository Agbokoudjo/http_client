// One example = one question about LoggerSubscriber. `code` is shown on the page and is exactly what `run` does.
import { FetchRequest, GenericRetryStrategy, LoggerSubscriber, AuthSubscriber, CacheSubscriber,
         ScopingSubscriber } from '@wlindabla/http_client';
import type { LoggerLike } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { api, API } from './env';
import { logStore, reactLogger } from './logStore';

export interface Example { id: string; title: string; question: string; code: string; look: string; run: () => Promise<void> }

const note = (text: string) => logStore.push('note', text);
/** Never throws: an example shows what the logger printed, including for failures. */
const attempt = async (promise: Promise<unknown>) => { try { await promise; } catch { /* the logger already printed it */ } };

export const examples: Example[] = [
    {
        id: 'basic',
        title: '1. The simplest use',
        question: 'What does LoggerSubscriber print for one successful request?',
        code: `const dispatcher = new BrowserEventDispatcher();
dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));

await new FetchRequest(undefined, dispatcher, {
  url: 'http://127.0.0.1:3100/api/hello',
}).handle();`,
        look: 'Two lines: "→" when the request leaves, "←" with the status when it ends. The context {ms} is the duration.',
        run: async () => {
            note('--- example 1');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            await new FetchRequest(undefined, dispatcher, { url: api('/api/hello') }).handle();
        },
    },
    {
        id: 'console',
        title: '2. Logging to the browser console',
        question: 'Can I give it console instead of my own logger?',
        code: `dispatcher.addSubscriber(new LoggerSubscriber(console));
// LoggerSubscriber() with no argument does the same: console is the default.`,
        look: 'Nothing new appears in the panel on the right: open DevTools (F12), tab Console. Same two lines there.',
        run: async () => {
            note('--- example 2: look in the DevTools Console');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(console));
            await new FetchRequest(undefined, dispatcher, { url: api('/api/hello') }).handle();
        },
    },
    {
        id: 'status',
        title: '3. A 404 or a 500',
        question: 'Is a server error logged as an error?',
        code: `await new FetchRequest(undefined, dispatcher, { url: api('/api/users/9') }).handle(); // 404
await new FetchRequest(undefined, dispatcher, { url: api('/api/down') }).handle();    // 500`,
        look: 'Both end with "←" and go through info(), not error(). A 404 or 500 is an ANSWER of the server, the request itself worked. The status is in the line.',
        run: async () => {
            note('--- example 3');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            await new FetchRequest(undefined, dispatcher, { url: api('/api/users/9') }).handle();
            await new FetchRequest(undefined, dispatcher, { url: api('/api/down') }).handle();
        },
    },
    {
        id: 'network',
        title: '4. The server cannot be reached',
        question: 'What is logged when there is no answer at all?',
        code: `await new FetchRequest(undefined, dispatcher, {
  url: 'http://127.0.0.1:9/api/hello', // nothing listens on port 9
  retryCount: 1,
}).handle();`,
        look: 'A "✗" line through error(), with the reason and the duration. This is the only case (with a timeout or a cancel) that goes to error().',
        run: async () => {
            note('--- example 4');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            await attempt(new FetchRequest(undefined, dispatcher, { url: 'http://127.0.0.1:9/api/hello', retryCount: 1 }).handle());
        },
    },
    {
        id: 'timeout',
        title: '5. A timeout',
        question: 'And when the server is too slow?',
        code: `await new FetchRequest(undefined, dispatcher, {
  url: api('/api/slow?ms=2000'),
  timeout: 300,
  retryCount: 1,
}).handle();`,
        look: 'A "✗" line after about 300 ms: the duration in the context proves the timeout did its job.',
        run: async () => {
            note('--- example 5');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            await attempt(new FetchRequest(undefined, dispatcher, { url: api('/api/slow?ms=2000'), timeout: 300, retryCount: 1 }).handle());
        },
    }, 
    {
        id: 'retry',
        title: '6. A request that is retried',
        question: 'If a request is retried 3 times, do I get 3 lines?',
        code: `await new FetchRequest(undefined, dispatcher, {
  url: api('/api/flaky?key=demo&fail=2'),   // 503, 503, then 200
  retryCount: 4,
  retryStrategy: new GenericRetryStrategy({ delayMs: 100, jitter: 0 }),
}).handle();`,
        look: 'ONE "→" and ONE "←", not three. Retries happen inside the request: the subscribers see the request once. The duration includes the waiting between attempts. The last line of the panel counts what the server really received.',
        run: async () => {
            note('--- example 6');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            const key = `demo-${Date.now()}`;
            await new FetchRequest(undefined, dispatcher, {
                url: api(`/api/flaky?key=${key}&fail=2`), retryCount: 4,
                retryStrategy: new GenericRetryStrategy({ delayMs: 100, jitter: 0 }),
            }).handle();
            const state = await (await fetch(api('/__state'))).json();
            note(`the server received ${state.hits.filter((h: { path: string }) => h.path.includes(key)).length} calls for this one request`);
        },
    },
    {
        id: 'secret',
        title: '7. Does it leak my token?',
        question: 'With AuthSubscriber adding a token, does the token end up in the logs?',
        code: `dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
dispatcher.addSubscriber(new AuthSubscriber({ token: () => 'SECRET-TOKEN-123', origins: [API] }));
await new FetchRequest(undefined, dispatcher, { url: api('/api/echo-headers') }).handle();`,
        look: 'The logs never contain SECRET-TOKEN-123: LoggerSubscriber prints only method, URL, status, duration. Yet the server did receive it: the response (last line of the panel) shows the Authorization header it got.',
        run: async () => {
            note('--- example 7');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            dispatcher.addSubscriber(new AuthSubscriber({ token: () => 'SECRET-TOKEN-123', origins: [API] }));
            const response = await new FetchRequest(undefined, dispatcher, { url: api('/api/echo-headers') }).handle();
            note(`the server received: Authorization = ${(response.data as { authorization?: string }).authorization}`);
        },
    },
    {
        id: 'shortcircuit',
        title: '8. A request that never leaves',
        question: 'What happens when the cache (or a mock) answers by itself?',
        code: `dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));
await send(); // goes to the server
await send(); // answered by the cache`,
        look: 'First call: "→" then "←". Second call: ONLY "←", with a duration of about 0 ms. "→" is written just before the network, so a request answered earlier has no arrow. This is how you recognise a cache hit in the logs.',
        run: async () => {
            note('--- example 8');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));
            const send = () => new FetchRequest(undefined, dispatcher, { url: api('/api/users') }).handle();
            note('first call');  await send();
            note('second call'); await send();
        },
    },
    {
        id: 'scoping',
        title: '9. Logger and Scoping together',
        question: 'Which URL does it print: the short one I wrote or the full one?',
        code: `dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: api('/api/') }));
await new FetchRequest(undefined, dispatcher, { url: 'hello' }).handle();`,
        look: 'Both lines show the FULL URL, not "hello": ScopingSubscriber completes it first, so your logs are always readable and searchable, whatever short form your code uses.',
        run: async () => {
            note('--- example 9');
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
            dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: api('/api/') }));
            await new FetchRequest(undefined, dispatcher, { url: 'hello' }).handle();
        },
    },
    {
        id: 'custom',
        title: '10. Write my own logger',
        question: 'What must my logger look like? Can I keep only the errors?',
        code: `// A logger is any object with info() and error():
const errorsOnly: LoggerLike = {
  info: () => {},                                   // ignore the normal lines
  error: (message, context) => report(message, context),  // keep the failures
};
dispatcher.addSubscriber(new LoggerSubscriber(errorsOnly));`,
        look: 'Two calls are made (one success, one network failure) but only the failure appears. Replace report() by Sentry, pino, winston, an HTTP call to your monitoring: LoggerSubscriber does not care.',
        run: async () => {
            note('--- example 10: a success and a failure, only the failure is kept');
            const errorsOnly: LoggerLike = {
                info: () => { /* ignored */ },
                error: (message, context) => logStore.push('error', `[monitoring] ${message}`, context),
            };
            const dispatcher = new BrowserEventDispatcher();
            dispatcher.addSubscriber(new LoggerSubscriber(errorsOnly));
            await new FetchRequest(undefined, dispatcher, { url: api('/api/hello') }).handle();
            await attempt(new FetchRequest(undefined, dispatcher, { url: 'http://127.0.0.1:9/x', retryCount: 1 }).handle());
        },
    },
];
