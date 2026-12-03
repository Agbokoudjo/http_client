// node/public.mjs  —  OPTIONAL: the same library against a PUBLIC API (https://jsonplaceholder.typicode.com).
//   npm run check:public
// It needs Internet access. Nothing is really created on that service: POST answers are simulated.
import { FetchRequest, HttpFetchError, GenericRetryStrategy, ScopingSubscriber } from '@wlindabla/http_client';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';

const dispatcher = new NodeEventDispatcher();
dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: 'https://jsonplaceholder.typicode.com/', headers: { 'X-Client': 'test-project' } }));
const call = (url, options = {}) => new FetchRequest(undefined, dispatcher, { url, retryCount: 3, retryStrategy: new GenericRetryStrategy({ delayMs: 500 }), timeout: 10_000, ...options }).handle();

let failed = 0;
const check = async (name, fn) => {
    try { await fn(); console.log(`  ✓ ${name}`); }
    catch (error) { failed++; console.log(`  ✗ ${name}: ${error.message}${error instanceof HttpFetchError ? ' (HttpFetchError)' : ''}`); }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

console.log('\nPublic API: jsonplaceholder.typicode.com');
await check('GET one post', async () => { const r = await call('posts/1'); expect(r.statusCode === 200 && r.data.id === 1, `status ${r.statusCode}`); });
await check('GET a list with a query string', async () => { const r = await call('posts?_limit=3'); expect(Array.isArray(r.data) && r.data.length === 3, 'expected 3 posts'); });
await check('POST creates a resource (simulated)', async () => { const r = await call('posts', { methodSend: 'POST', data: { title: 'hello', body: 'world', userId: 1 } }); expect(r.statusCode === 201 && r.data.id === 101, `status ${r.statusCode}`); });
await check('PUT updates a resource (simulated)', async () => { const r = await call('posts/1', { methodSend: 'PUT', data: { id: 1, title: 'changed', body: 'x', userId: 1 } }); expect(r.statusCode === 200 && r.data.title === 'changed', `status ${r.statusCode}`); });
await check('DELETE (simulated)', async () => { const r = await call('posts/1', { methodSend: 'DELETE' }); expect(r.statusCode === 200, `status ${r.statusCode}`); });
await check('a missing resource is a 404 response, not an exception', async () => { const r = await call('posts/999999'); expect(r.statusCode === 404, `status ${r.statusCode}`); });

console.log(`\nPublic API: ${failed ? failed + ' failed' : 'ok'}`);
process.exit(failed ? 1 : 0);
