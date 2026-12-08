// One example = one question about DeduplicationSubscriber. `code` is shown on the page and is what `run` does.
// Every example ends with a "result" line: the number of calls the SERVER really received.
import { FetchRequest, DeduplicationSubscriber, CacheSubscriber, LoggerSubscriber, HttpFetchError } from '@wlindabla/http_client';
import type { FetchRequestOptions } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { api, serverCalls } from './env';
import { note, result, reactLogger } from './outputStore';

export interface Example {
    id: string; title: string; question: string; code: string; look: string;
    /** An example with a React component: the page mounts it (see ReactDemo.tsx) instead of calling run(). */
    react?: boolean;
    run: () => Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const make = (...subs: object[]) => {
    const dispatcher = new BrowserEventDispatcher();
    subs.forEach((s) => dispatcher.addSubscriber(s as never));
    return dispatcher;
};
const request = (dispatcher: BrowserEventDispatcher, path: string, options: Partial<FetchRequestOptions> = {}) =>
    new FetchRequest(undefined, dispatcher, { url: api(path), retryCount: 1, ...options });
const send = (dispatcher: BrowserEventDispatcher, path: string, options: Partial<FetchRequestOptions> = {}) =>
    request(dispatcher, path, options).handle();
const statuses = (rs: PromiseSettledResult<{ statusCode: number }>[]) =>
    rs.map((r) => (r.status === 'fulfilled' ? String(r.value.statusCode) : `error (${(r.reason instanceof HttpFetchError ? 'HttpFetchError' : (r.reason as Error).constructor.name)})`)).join(', ');

export const examples: Example[] = [
    {
        id: 'without',
        title: '1. The problem: three identical requests at once',
        question: 'What happens WITHOUT DeduplicationSubscriber when three parts of my app ask for the same URL at the same time?',
        code: `const dispatcher = new BrowserEventDispatcher();   // no subscriber

await Promise.all([
  send('/api/slow?ms=300'),
  send('/api/slow?ms=300'),
  send('/api/slow?ms=300'),
]);`,
        look: 'The server received 3 calls for exactly the same thing. In a real app these are three components that mount together and each load the same list.',
        run: async () => {
            note('--- example 1');
            const d = make();
            await Promise.all([send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300')]);
            result(`the server received ${await serverCalls('/api/slow')} calls`);
        },
    },
    {
        id: 'with',
        title: '2. The same, with DeduplicationSubscriber',
        question: 'What changes when I add it? And what does LoggerSubscriber show?',
        code: `const dedup = new DeduplicationSubscriber();
dispatcher.addSubscriber(new LoggerSubscriber(reactLogger));
dispatcher.addSubscriber(dedup);

const calls = Promise.all([ send(...), send(...), send(...) ]);
dedup.pending;      // 1 while they are in flight
await calls;
dedup.pending;      // 0 afterwards`,
        look: 'ONE server call. The three callers all get a 200. The logger shows one "→" (only the leader really leaves) and three "←" (everybody gets an answer). "pending" counts the distinct requests in flight: 1, then 0.',
        run: async () => {
            note('--- example 2');
            const dedup = new DeduplicationSubscriber();
            const d = make(new LoggerSubscriber(reactLogger), dedup);
            const calls = Promise.allSettled([send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300')]);
            await sleep(100);
            result(`pending while in flight: ${dedup.pending}`);
            const rs = await calls;
            result(`pending afterwards: ${dedup.pending}`);
            result(`statuses received: ${statuses(rs as never)}`);
            result(`the server received ${await serverCalls('/api/slow')} call`);
        },
    },
    {
        id: 'after',
        title: '3. Is the answer kept for later?',
        question: 'If I ask again after the first call is finished, is it still shared?',
        code: `await Promise.all([ send(...), send(...), send(...) ]);   // merged: 1 call
await send('/api/slow?ms=300');                             // later: ?`,
        look: 'The later call goes to the server again: 2 calls in total. DeduplicationSubscriber keeps NOTHING once the call ends. It only merges requests that overlap in time. Keeping an answer is the job of CacheSubscriber (example 11).',
        run: async () => {
            note('--- example 3');
            const d = make(new DeduplicationSubscriber());
            await Promise.all([send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300')]);
            result(`after the merged batch: ${await serverCalls('/api/slow')} call`);
            await send(d, '/api/slow?ms=300');
            result(`after a later call: ${await serverCalls('/api/slow')} calls`);
        },
    },
    {
        id: 'different',
        title: '4. Which requests are "the same"?',
        question: 'Are /users/1, /users/2 and /users/1?lang=fr merged?',
        code: `await Promise.all([
  send('/api/users/1'),
  send('/api/users/1'),          // same as the first: merged
  send('/api/users/2'),          // other URL
  send('/api/users/1?lang=fr'),  // other query string
]);`,
        look: 'Three calls for four requests: only the two identical ones are merged. The default identity of a request is "METHOD url" (query string included). Example 9 shows how to change it.',
        run: async () => {
            note('--- example 4');
            const d = make(new DeduplicationSubscriber());
            await Promise.all([send(d, '/api/users/1'), send(d, '/api/users/1'), send(d, '/api/users/2'), send(d, '/api/users/1?lang=fr')]);
            result(`4 requests, the server received ${await serverCalls('/api/users')} calls`);
        },
    },
    {
        id: 'post',
        title: '5. A POST is never merged',
        question: 'Two identical POST at once: one call or two?',
        code: `await Promise.all([
  send('/api/users', { methodSend: 'POST', data: { name: 'Ada' } }),
  send('/api/users', { methodSend: 'POST', data: { name: 'Ada' } }),
]);`,
        look: 'Two calls, as it must be: merging two POST would silently lose one creation. By default only GET and HEAD (safe methods) are merged. The "methods" option can change that, but you take the risk.',
        run: async () => {
            note('--- example 5');
            const d = make(new DeduplicationSubscriber());
            await Promise.all([
                send(d, '/api/users', { methodSend: 'POST', data: { name: 'Ada' } }),
                send(d, '/api/users', { methodSend: 'POST', data: { name: 'Ada' } }),
            ]);
            result(`2 POST, the server received ${await serverCalls('/api/users')} calls`);
        },
    },
    {
        id: 'sameobject',
        title: '6. What do the followers receive?',
        question: 'Do the three callers get three copies of the answer, or the same one?',
        code: `const [a, b, c] = await Promise.all([ send('/api/down'), send('/api/down'), send('/api/down') ]);
a === b && b === c;`,
        look: 'The very same response object, and the same status (a 500 here: a server error is an answer, so it is shared too). Treat response.data as read-only: if one component changes it, the others see the change.',
        run: async () => {
            note('--- example 6');
            const d = make(new DeduplicationSubscriber());
            const [a, b, c] = await Promise.all([send(d, '/api/down'), send(d, '/api/down'), send(d, '/api/down')]);
            result(`status of each: ${a.statusCode}, ${b.statusCode}, ${c.statusCode}`);
            result(`same object for all three: ${a === b && b === c}`);
            result(`the server received ${await serverCalls('/api/down')} call`);
        },
    },
    {
        id: 'error',
        title: '7. When the leader fails',
        question: 'The call times out: do the followers also fail, or do they retry?',
        code: `await Promise.allSettled([
  send('/api/slow?ms=1500', { timeout: 300 }),
  send('/api/slow?ms=1500', { timeout: 300 }),
  send('/api/slow?ms=1500', { timeout: 300 }),
]);`,
        look: 'All three get the same HttpFetchError, and the server received ONE call (not three timeouts one after the other). The followers share the failure of the leader.',
        run: async () => {
            note('--- example 7');
            const d = make(new DeduplicationSubscriber());
            const rs = await Promise.allSettled([
                send(d, '/api/slow?ms=1500', { timeout: 300 }), send(d, '/api/slow?ms=1500', { timeout: 300 }), send(d, '/api/slow?ms=1500', { timeout: 300 }),
            ]);
            result(`outcome of each: ${statuses(rs as never)}`);
            result(`all are HttpFetchError: ${rs.every((r) => r.status === 'rejected' && r.reason instanceof HttpFetchError)}`);
            result(`the server received ${await serverCalls('/api/slow')} call`);
        },
    },
    {
        id: 'cancel',
        title: '8. Cancelling the first request',
        question: 'Component A asked first and is removed (cancel). Component B waits for the same data: does B fail?',
        code: `const a = request('/api/slow?ms=600');   const b = request('/api/slow?ms=600');
const pa = a.handle();  const pb = b.handle();
await sleep(150);
a.cancel();                      // A leaves the page
await pb;                        // B is still waiting`,
        look: 'A is rejected as cancelled, but B is NOT cancelled with it: B takes over and makes its own call, then receives a 200. The server saw 2 calls (the aborted one of A, and the one of B).',
        run: async () => {
            note('--- example 8');
            const d = make(new DeduplicationSubscriber());
            const a = request(d, '/api/slow?ms=600'), b = request(d, '/api/slow?ms=600');
            const pa = a.handle().then(() => 'answered', (e) => `rejected (${e instanceof HttpFetchError ? 'HttpFetchError' : (e as Error).constructor.name})`);
            const pb = b.handle().then((r) => `answered ${r.statusCode}`, (e) => `rejected (${e instanceof HttpFetchError ? 'HttpFetchError' : (e as Error).constructor.name})`);
            await sleep(150); a.cancel();
            result(`A: ${await pa}`); result(`B: ${await pb}`);
            result(`the server received ${await serverCalls('/api/slow')} calls`);
        },
    },
    {
        id: 'users',
        title: '9. Two users, one answer? (keyGenerator)',
        question: 'Alice and Bob ask the same URL at once, with their own X-Client header. Does Bob get Alice\'s answer?',
        code: `// default identity: "METHOD url"  -> the header is ignored
const d1 = make(new DeduplicationSubscriber());

// identity that includes who is asking (2nd constructor argument)
const d2 = make(new DeduplicationSubscriber({}, ({ method, url, headers }) =>
  \`\${headers.get('X-Client')} \${method} \${url}\`));`,
        look: 'With the default key, Bob receives "alice": the answer built for Alice was shared. This is a real data leak if the answer depends on the user. With the keyGenerator, each gets his own. Rule: if the answer depends on the user, language or tenant, put it in the key.',
        run: async () => {
            note('--- example 9');
            const who = async (d: BrowserEventDispatcher) => {
                const [x, y] = await Promise.all([
                    send(d, '/api/echo-headers', { headers: { 'X-Client': 'alice' } }),
                    send(d, '/api/echo-headers', { headers: { 'X-Client': 'bob' } }),
                ]);
                return `Alice gets "${(x.data as Record<string, string>)['x-client']}", Bob gets "${(y.data as Record<string, string>)['x-client']}"`;
            };
            result(`default key:  ${await who(make(new DeduplicationSubscriber()))}`);
            result(`custom key:   ${await who(make(new DeduplicationSubscriber({}, ({ method, url, headers }) => `${headers.get('X-Client')} ${method} ${url}`)))}`);
        },
    },
    {
        id: 'react',
        react: true,
        title: '10. Two React components',
        question: 'Two components, mounted together, load the same list: how many calls? (React StrictMode is on)',
        code: `// src/ReactDemo.tsx (the client is created at MODULE level)
function UserList() {
  const [state, setState] = useState('loading');
  useEffect(() => {
    const req = createRequest('/api/slow?ms=300');
    req.handle().then(r => setState('200'), ...);
    return () => req.cancel();          // cleanup
  }, []);
  ...
}
<UserList /> <UserList />               // mounted at the same time`,
        look: 'Look at the two cards under the button, then at the result line: ONE server call for two components, even though StrictMode runs every effect twice in development. The cleanup of the first effect cancels a request before it leaves; the two real requests are merged.',
        run: async () => { /* mounted by the page */ },
    },
    {
        id: 'cache',
        title: '11. Deduplication and cache together',
        question: 'How do the two subscribers complement each other?',
        code: `dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 10_000 }));  // priority 10: first
dispatcher.addSubscriber(new DeduplicationSubscriber());            // priority 8:  second

await Promise.all([ send(...), send(...), send(...) ]);   // overlapping
await send(...);                                           // later`,
        look: 'The three overlapping calls are merged by the deduplication: 1 call. The later call is answered by the cache: still 1 call. Alone, the deduplication would give 2 (example 3). Order of priority: the cache is asked first (a hit costs nothing), then the deduplication.',
        run: async () => {
            note('--- example 11');
            const d = make(new CacheSubscriber({ ttlMs: 10_000 }), new DeduplicationSubscriber());
            await Promise.all([send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300'), send(d, '/api/slow?ms=300')]);
            result(`after the overlapping batch: ${await serverCalls('/api/slow')} call`);
            await send(d, '/api/slow?ms=300');
            result(`after a later call: ${await serverCalls('/api/slow')} call (answered by the cache)`);
        },
    },
];
