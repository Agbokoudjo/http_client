// scripts/e2e.mjs  —  runs every example in Chromium and checks the states and numbers shown on the page.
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

console.log('\nCircuitBreakerSubscriber examples\n');
await check('1 open: 3 failures open it, the 4th call is refused, the server got 3 calls, reset() closes', async () => {
    const l = await run('open', 'after breaker.reset');
    has(l, 'state at the start: closed'); has(l, 'closed → open'); has(l, 'state: open'); has(l, 'call 4: REFUSED (CircuitOpenError)');
    has(l, 'the server received 3 calls'); has(l, 'after breaker.reset(): closed');
});
await check('2 consecutive: failures separated by a success never open it', async () => has(await run('consecutive', 'state:'), 'state: closed'));
await check('3 client errors: five 404 leave it closed', async () => has(await run('client-errors', 'state:'), 'state: closed'));
await check('4 timeouts open it and the next call is refused', async () => {
    const l = await run('timeout', 'call 4'); has(l, 'state: open'); has(l, 'call 4: REFUSED (CircuitOpenError)');
});
await check('5 retry: 2 requests x 3 attempts = 6 server calls, still closed', async () => {
    const l = await run('retry', 'state:'); has(l, 'the server received 6 calls'); has(l, 'state: closed');
});
await check('6 recover: open → half-open → closed through one trial call', async () => {
    const l = await run('recover', 'state: closed');
    has(l, 'call during the pause: REFUSED (CircuitOpenError)'); has(l, 'open → half-open'); has(l, 'half-open → closed'); has(l, 'the trial call: 200');
});
await check('7 probe fails: half-open → open, one extra server call only', async () => {
    const l = await run('probe-fails', 'received'); has(l, 'half-open → open'); has(l, 'the trial call: 500'); has(l, 'the call right after: REFUSED (CircuitOpenError)'); has(l, 'received 4 calls');
});
await check('8 one probe: a request during the trial call is refused', async () => {
    const l = await run('one-probe', 'state:'); has(l, 'other request, during the trial: REFUSED (CircuitOpenError)'); has(l, 'trial call: 200'); has(l, 'state: closed');
});
await check('9 custom status rule: 429 opens it only with your own function', async () => {
    const l = await run('custom-status', '429 counts'); has(l, 'default rule:       three 429 -> closed'); has(l, '429 counts as well: three 429 -> open');
});
await check('10 key: per host blocks /api/hello, per path does not', async () => {
    const l = await run('key', 'per path'); has(l, 'one circuit per host:   /api/hello is now: REFUSED (CircuitOpenError)'); has(l, 'one circuit per path:   /api/hello is now: 200');
});
await check('11 cache: cached GET still served with the circuit open, uncached refused', async () => {
    const l = await run('cache', 'not cached'); has(l, '/api/users (cached):    200'); has(l, '/api/hello (not cached): REFUSED (CircuitOpenError)');
});
await check('12 react: badge closed → open → closed, refused with the time left', async () => {
    const badge = () => page.getByTestId('badge').getAttribute('data-state');
    const last = () => page.getByTestId('last').textContent();
    if (await badge() !== 'closed') throw new Error(`badge starts "${await badge()}"`);
    for (let i = 0; i < 3; i++) { await page.getByTestId('call-down').click(); await page.waitForTimeout(150); }
    if (await badge() !== 'open') throw new Error(`badge is "${await badge()}" after 3 failures`);
    await page.getByTestId('call-hello').click(); await page.waitForTimeout(150);
    const refused = await last(); if (!/REFUSED, nothing sent \(retry in \d s\)/.test(refused ?? '')) throw new Error(`last call: ${refused}`);
    await page.waitForTimeout(3200);
    await page.getByTestId('call-hello').click(); await page.waitForTimeout(300);
    if (await badge() !== 'closed') throw new Error(`badge is "${await badge()}" after the trial call`);
    if (!/HTTP 200/.test((await last()) ?? '')) throw new Error(`last call: ${await last()}`);
});
await check('no React warning and no uncaught error', async () => ok(problems.length === 0, problems.join('\n')));

await browser.close(); stop();
console.log(`\n==== ${passed} passed, ${failed} failed ====`);
process.exit(failed ? 1 : 0);
