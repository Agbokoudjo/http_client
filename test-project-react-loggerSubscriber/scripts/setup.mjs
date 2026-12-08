// scripts/setup.mjs  —  packs YOUR local build of the library (as npm would publish it) and installs everything.
// Run from test-project-react/ :   npm run setup
// Prerequisite: the library is built (yarn build in the parent folder).
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = path.resolve(here, '..');
const run = (cmd, args, cwd = here) => execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
const isTgz = (f) => /^wlindabla-http_client-.*\.tgz$/.test(f);

for (const f of readdirSync(here)) if (isTgz(f)) rmSync(path.join(here, f));
console.log('> npm pack of the library (scripts skipped)');
run('npm', ['pack', lib, '--pack-destination', here, '--ignore-scripts']);
const tgz = readdirSync(here).find(isTgz);
if (!tgz) throw new Error('npm pack did not produce a .tgz');

console.log(`> installing ${tgz} and the React toolchain`);
run('npm', ['install', '--no-audit', '--no-fund', `./${tgz}`]);
console.log('> installing Chromium for the e2e test (for npm run test:e2e)');
try { run('npx', ['playwright', 'install', 'chromium']); }
catch { console.warn('! Chromium could not be installed here: run  npx playwright install chromium  yourself before npm run test:e2e.'); }
console.log('\nDone. Next: npm run server (terminal 1), npm run dev (terminal 2), then open http://localhost:5173');
