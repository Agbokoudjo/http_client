// scripts/test-all.mjs  —  starts the server, builds the browser bundle, runs every Node check, stops the server.
//   npm run test:all
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT ?? '3100';
const base = `http://localhost:${PORT}`;
const run = (file, env = {}) => spawnSync(process.execPath, [path.join(root, file)], { cwd: root, stdio: 'inherit', env: { ...process.env, API_URL: base, ...env } }).status === 0;

try { await fetch(`${base}/__state`); console.error(`Port ${PORT} is already used by a server. Stop it, or run with another port (PORT=3200 npm run test:all).`); process.exit(2); } catch { /* free */ }

console.log('> building the browser bundle');
if (!run('scripts/build-browser.mjs')) process.exit(1);

console.log('> starting the test server');
const server = spawn(process.execPath, [path.join(root, 'server/server.mjs')], { cwd: root, env: { ...process.env, PORT }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { await fetch(`${base}/__state`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const results = {
    'Node (ESM) checks': run('node/run.mjs'),
    'ESM entry points': run('node/exports-check.mjs'),
    'CommonJS': run('node/cjs-check.cjs'),
};
server.kill();

console.log('\n==== Summary ====');
for (const [name, passed] of Object.entries(results)) console.log(`${passed ? '✓' : '✗'} ${name}`);
console.log(`\nBrowser checks: start the server (npm run server) and open http://localhost:${PORT}`);
process.exit(Object.values(results).every(Boolean) ? 0 : 1);
