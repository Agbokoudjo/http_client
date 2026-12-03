// node/exports-check.mjs
// Imports EVERY entry point that the installed package declares in its "exports" field (ESM side).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkgPath = require.resolve('@wlindabla/http_client/package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
let failed = 0;

console.log(`\nESM entry points of ${pkg.name}@${pkg.version}`);
for (const key of Object.keys(pkg.exports)) {
    if (key.endsWith('package.json')) continue;
    const specifier = key === '.' ? pkg.name : `${pkg.name}/${key.slice(2)}`;
    try {
        const mod = await import(specifier);
        const names = Object.keys(mod).length;
        if (names === 0 && !key.includes('types') && !key.includes('contracts')) throw new Error('module is empty');
        console.log(`  ✓ ${specifier} (${names} exports)`);
    } catch (error) {
        failed++;
        console.log(`  ✗ ${specifier}: ${error.message}`);
    }
}
console.log(`\nESM exports: ${failed ? failed + ' failed' : 'all entry points load'}`);
process.exit(failed ? 1 : 0);
