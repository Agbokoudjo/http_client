// scripts/setup.mjs
// Installs YOUR local build of the library (packed like npm would publish it), not the source files.
// Run from test-project/:   npm run setup
// Prerequisite: the library is built (yarn build in the parent folder).
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = path.resolve(here, '..');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

for (const f of readdirSync(here)) if (/^wlindabla-http_client-.*\.tgz$/.test(f)) rmSync(path.join(here, f));

console.log('> packing the library (npm pack, scripts skipped)');
run('npm', ['pack', lib, '--pack-destination', here, '--ignore-scripts'], here);

const tgz = readdirSync(here).find((f) => /^wlindabla-http_client-.*\.tgz$/.test(f));
if (!tgz) throw new Error('npm pack did not produce a .tgz');

console.log(`> installing ${tgz} and the other dependencies`);
run('npm', ['install', '--no-audit', '--no-fund', `./${tgz}`], here);
console.log('\nDone. Next: npm run test:all');
