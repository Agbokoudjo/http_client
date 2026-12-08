// scripts/e2e.mjs  —  runs every example in Chromium and checks what LoggerSubscriber printed.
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

const run = async (id, wait = 600) => {
    await page.getByTestId('clear').click();
    await page.getByTestId(`run-${id}`).click();
    await page.waitForTimeout(wait);
    return page.$$eval('[data-testid=log] li', (els) => els.map((e) => e.textContent ?? '').filter((t) => !t.startsWith('---')));
};
const arrows = (lines) => lines.filter((l) => l.startsWith('→')).length;
const ends = (lines) => lines.filter((l) => l.startsWith('←')).length;

let passed = 0, failed = 0;
const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${String(e.message).replaceAll('\n', '\n      ')}`); }
};
const ok = (c, m) => { if (!c) throw new Error(m); };

console.log('\nLoggerSubscriber examples\n');
await check('1 basic: one "→" then one "←" 200 with a duration', async () => {
    const l = await run('basic'); ok(arrows(l) === 1 && ends(l) === 1, l.join(' | ')); ok(l[1].startsWith('← 200') && /"ms":\d+/.test(l[1]), l[1]);
});
await check('3 status: 404 and 500 are info lines, not errors', async () => {
    const l = await run('status'); ok(l.some((x) => x.startsWith('← 404')) && l.some((x) => x.startsWith('← 500')), l.join(' | '));
    ok(await page.$$eval('[data-kind=error]', (e) => e.length) === 0, 'a status was logged as an error');
});
await check('4 network failure: a "✗" error line', async () => {
    const l = await run('network'); ok(l.some((x) => x.startsWith('✗')) && await page.$$eval('[data-kind=error]', (e) => e.length) === 1, l.join(' | '));
});
await check('5 timeout: a "✗" line after about 300 ms', async () => {
    const l = await run('timeout', 1200); const ms = Number(/"ms":(\d+)/.exec(l.find((x) => x.startsWith('✗')) ?? '')?.[1]);
    ok(ms >= 250 && ms < 900, `duration ${ms}: ${l.join(' | ')}`);
});
await check('6 retry: ONE "→" and ONE "←" while the server received 3 calls', async () => {
    const l = await run('retry', 1500); ok(arrows(l) === 1 && ends(l) === 1, l.join(' | '));
    ok(l.some((x) => x.includes('3 calls')), l.join(' | '));
});
await check('7 secret: the token is not in the log lines, but the server received it', async () => {
    const l = await run('secret'); const logged = l.filter((x) => x.startsWith('→') || x.startsWith('←')).join('');
    ok(!logged.includes('SECRET-TOKEN-123'), 'the token appeared in a log line'); ok(l.some((x) => x.includes('Bearer SECRET-TOKEN-123')), l.join(' | '));
});
await check('8 cache: the second call has a "←" and NO "→"', async () => {
    const l = await run('shortcircuit'); ok(arrows(l) === 1 && ends(l) === 2, l.join(' | '));
});
await check('9 scoping: both lines show the full URL', async () => {
    const l = await run('scoping'); ok(l.every((x) => x.includes('http://127.0.0.1:3100/api/hello')), l.join(' | '));
});
await check('10 custom logger: only the failure is kept', async () => {
    const l = await run('custom'); ok(l.length === 1 && l[0].startsWith('[monitoring] ✗'), l.join(' | '));
});
await check('2 console: nothing in the panel (the lines go to the DevTools console)', async () => {
    const l = await run('console'); ok(l.length === 0, l.join(' | '));
});
await check('no React warning and no uncaught error', async () => { ok(problems.length === 0, problems.join('\n')); });

await browser.close(); stop();
console.log(`\n==== ${passed} passed, ${failed} failed ====`);
process.exit(failed ? 1 : 0);
