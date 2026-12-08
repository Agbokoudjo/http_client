// scripts/e2e.mjs  —  runs every example in Chromium and checks the numbers shown on the page.
//   npm run test:e2e        (CHROMIUM_PATH=/path/to/chrome to use your own browser, --headed to watch)
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_PORT = process.env.PORT ?? '3100';
const api = `http://127.0.0.1:${API_PORT}`;
const app = 'http://localhost:5173';
const up = async (url) => { try { await fetch(url); return true; } catch { return false; } };
if (await up(`${api}/__state`) || await up(app)) { console.error('Port 3100 or 5173 is already used: stop the server or the dev server first.'); process.exit(2); }

const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
const kids = [
    spawn(process.execPath, ['server/server.mjs'], { cwd: root, env: { ...process.env, PORT: API_PORT }, stdio: 'ignore' }),
    spawn(bin, ['--port', '5173', '--strictPort'], { cwd: root, env: { ...process.env, VITE_API_URL: api }, stdio: 'ignore', shell: process.platform === 'win32' }),
];
const stop = () => kids.forEach((k) => k.kill());
for (let i = 0; i < 100 && !(await up(app) && await up(`${api}/__state`)); i++) await new Promise((r) => setTimeout(r, 150));

const browser = await chromium.launch({ headless: !process.argv.includes('--headed'), executablePath: process.env.CHROMIUM_PATH || undefined }).catch((e) => { stop(); throw e; });
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(m.text()); });
await page.goto(app);

/** Presses Run, waits until a line matching `until` shows up (or 8 s), returns every line of the panel. */
const run = async (id, until) => {
    await page.getByTestId('clear').click();
    await page.getByTestId(`run-${id}`).click();
    await page.waitForFunction((re) => [...document.querySelectorAll('[data-testid=log] li')].some((l) => new RegExp(re).test(l.textContent ?? '')), until, { timeout: 8000 }).catch(() => {});
    return page.$$eval('[data-testid=log] li', (els) => els.map((e) => e.textContent ?? '').filter((t) => !t.startsWith('---')));
};

let passed = 0, failed = 0;
const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${String(e.message).replaceAll('\n', '\n      ')}`); }
};
const ok = (c, m) => { if (!c) throw new Error(m); };
const has = (lines, text) => ok(lines.some((l) => l.includes(text)), `"${text}" not found in: ${lines.join(' | ')}`);

console.log('\nDeduplicationSubscriber examples\n');
await check('1 without: 3 identical requests make 3 server calls', async () => has(await run('without', 'received'), 'received 3 calls'));
await check('2 with: ONE call, 3 answers, pending 1 then 0, one "→" and three "←"', async () => {
    const l = await run('with', 'received 1 call');
    has(l, 'pending while in flight: 1'); has(l, 'pending afterwards: 0'); has(l, 'statuses received: 200, 200, 200'); has(l, 'received 1 call');
    ok(l.filter((x) => x.startsWith('→')).length === 1 && l.filter((x) => x.startsWith('←')).length === 3, l.join(' | '));
});
await check('3 after: nothing is kept, a later call reaches the server (2 in total)', async () => has(await run('after', 'later call'), 'after a later call: 2 calls'));
await check('4 different: 4 requests, 3 calls (URL and query string count)', async () => has(await run('different', 'received'), 'received 3 calls'));
await check('5 post: two POST are never merged', async () => has(await run('post', 'received'), 'received 2 calls'));
await check('6 same object: 500 for all, same object, one call', async () => {
    const l = await run('sameobject', 'received'); has(l, 'status of each: 500, 500, 500'); has(l, 'same object for all three: true'); has(l, 'received 1 call');
});
await check('7 error: the three get the HttpFetchError of the leader, one call', async () => {
    const l = await run('error', 'received'); has(l, 'all are HttpFetchError: true'); has(l, 'received 1 call');
});
await check('8 cancel: A is rejected, B takes over and gets 200, two server calls', async () => {
    const l = await run('cancel', 'received'); has(l, 'A: rejected (HttpFetchError)'); has(l, 'B: answered 200'); has(l, 'received 2 calls');
});
await check('9 users: default key shares the answer, custom key does not', async () => {
    const l = await run('users', 'custom key');
    has(l, 'default key:  Alice gets "alice", Bob gets "alice"'); has(l, 'custom key:   Alice gets "alice", Bob gets "bob"');
});
await check('10 react: two components (StrictMode), ONE server call', async () => {
    const l = await run('react', '2 components');
    has(l, '2 components, the server received 1 call');
    ok(await page.$$eval('[data-state^="answered"]', (e) => e.length) === 2, 'both cards must show "answered 200"');
});
await check('11 cache + deduplication: still one call after a later request', async () => {
    const l = await run('cache', 'later call'); has(l, 'after the overlapping batch: 1 call'); has(l, 'after a later call: 1 call');
});
await check('no React warning and no uncaught error', async () => ok(problems.length === 0, problems.join('\n')));

await browser.close(); stop();
console.log(`\n==== ${passed} passed, ${failed} failed ====`);
process.exit(failed ? 1 : 0);
