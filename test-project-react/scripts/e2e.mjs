// scripts/e2e.mjs  —  starts the API and the React app, drives the page with Chromium, checks what React really did.
//   npm run test:e2e              development mode  (StrictMode double-mounts every component)
//   npm run test:e2e -- --prod    production build  (vite build + vite preview, no double mount)
//   npm run test:e2e -- --headed  watch the browser
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prod = process.argv.includes('--prod');
const headed = process.argv.includes('--headed');
const API_PORT = process.env.PORT ?? '3200';
const APP_PORT = prod ? '4173' : '5173';
const api = `http://127.0.0.1:${API_PORT}`;
const app = `http://localhost:${APP_PORT}`;
const bin = (name) => path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name);
const up = async (url) => { try { await fetch(url); return true; } catch { return false; } };
const waitFor = async (url) => { for (let i = 0; i < 100; i++) { if (await up(url)) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error(`${url} did not start`); };

if (await up(`${api}/__state`)) { console.error(`Port ${API_PORT} is already used. Stop that server or use PORT=3200 npm run test:e2e`); process.exit(2); }
if (await up(app)) { console.error(`Port ${APP_PORT} is already used. Stop the dev server first.`); process.exit(2); }

const children = [];
const start = (cmd, args, env = {}) => { const c = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'ignore', shell: process.platform === 'win32' }); children.push(c); return c; };
const stopAll = () => children.forEach((c) => c.kill());

start(process.execPath, ['server/server.mjs'], { PORT: API_PORT });
if (prod) {
    console.log('> vite build');
    if (spawnSync(bin('vite'), ['build'], { cwd: root, stdio: 'inherit', env: { ...process.env, VITE_API_URL: api }, shell: process.platform === 'win32' }).status !== 0) { stopAll(); process.exit(1); }
    start(bin('vite'), ['preview', '--port', APP_PORT, '--strictPort']);
} else {
    start(bin('vite'), ['--port', APP_PORT, '--strictPort'], { VITE_API_URL: api });
}
await waitFor(`${api}/__state`); await waitFor(app);

/* ---------------------------------------------------------------- checks */
const results = [];
const check = async (name, fn) => {
    try { const detail = await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}${detail ? `  (${detail})` : ''}`); }
    catch (e) { results.push({ name, ok: false }); console.log(`  ✗ ${name}\n      ${String(e.message ?? e).replaceAll('\n', '\n      ')}`); }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ headless: !headed, executablePath: process.env.CHROMIUM_PATH || undefined }).catch((e) => { stopAll(); throw e; });
const page = await browser.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
// "Failed to load resource" is the browser logging the 401/404/429 answers that these tests provoke on purpose.
page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(`console.error: ${m.text()}`); });
const state = () => page.evaluate(async (u) => (await fetch(`${u}/__state`)).json(), api);

console.log(`\nReact app in ${prod ? 'PRODUCTION' : 'DEVELOPMENT (StrictMode double mount)'} mode: ${app}  ·  API: ${api}\n`);
await page.goto(app);

console.log('Subscriber scenarios');
await page.getByTestId('run-all').click();
await page.waitForSelector('[data-testid="summary"][data-finished="true"]', { timeout: 90_000 });
const scenarioIds = await page.$$eval('[data-testid^="scenario-"]', (els) => els.map((e) => [e.getAttribute('data-testid'), e.getAttribute('data-status'), e.textContent]));
for (const [id, status, text] of scenarioIds) await check(String(text).replace(/Run /, '').slice(0, 100), async () => { expect(status === 'ok', `${id} is "${status}": ${text}`); });

console.log('\nReact behaviour');
await check('StrictMode: UsersList loads, and the server sees at most ONE request', async () => {
    await page.getByTestId('mount-users').click();
    await page.getByTestId('users').waitFor();
    await page.waitForTimeout(300);
    await page.getByText('refresh', { exact: true }).click();
    const sent = Number(await page.getByTestId('effects').textContent());
    const hits = (await state()).hits.filter((h) => h.path === '/api/users').length;
    expect(hits === 1, `the server received ${hits} requests for ${sent} effect runs`);
    return `effect runs: ${sent}, server hits: ${hits}${prod ? '' : ' - the cleanup cancelled the first request before it left'}`;
});
await check('two components asking for the same URL at once: ONE server request (DeduplicationSubscriber)', async () => {
    await page.getByTestId('unmount-users').click();
    await page.getByTestId('mount-pair').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="users"]').length === 2, null, { timeout: 10_000 });
    const hits = (await state()).hits.filter((h) => h.path === '/api/users').length;
    expect(hits === 1, `the server received ${hits} requests for 2 components`);
});
await check('unmounting cancels the request in flight (no state update, no error)', async () => {
    await page.getByTestId('unmount-users').click();
    await page.waitForTimeout(200);
});
await check('five widgets with an expired token: all 200, ONE refresh', async () => {
    await page.getByTestId('expired-ok').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="widget-"][data-status="200"]').length === 5, null, { timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="refreshes"]')?.textContent !== '…', null, { timeout: 5000 });
    const refreshes = await page.getByTestId('refreshes').textContent();
    expect(refreshes === '1', `refresh calls: ${refreshes}`);
});
await check('dead refresh token: widgets stay 401 and the app is told to log out', async () => {
    await page.getByTestId('expired-broken').click();
    await page.getByTestId('logged-out').waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="widget-"][data-status="401"]').length === 5, null, { timeout: 10_000 });
});
await check('lost response on a payment: ONE order thanks to the Idempotency-Key', async () => {
    await page.getByTestId('pay').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="orders"]')?.textContent !== '…', null, { timeout: 10_000 });
    const orders = await page.getByTestId('orders').textContent();
    expect(orders === '1', `orders created: ${orders}`);
});
await check('no React warning and no uncaught error in the console', async () => { expect(problems.length === 0, problems.join('\n')); });

await browser.close(); stopAll();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n==== ${results.length - failed} passed, ${failed} failed ====`);
process.exit(failed ? 1 : 0);
