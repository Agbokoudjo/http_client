// node/run.mjs  —  runs the shared checks from Node against the real test server.
//   1) start the server:   npm run server      2) in another terminal:   npm run check
import * as lib from '@wlindabla/http_client';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';
import { defineSuite } from '../shared/suite.mjs';

const base = process.env.API_URL ?? 'http://localhost:3100';

try { await fetch(`${base}/__state`); } catch {
    console.error(`\nCannot reach the test server at ${base}.\nStart it first:  npm run server   (or use: npm run test:all)\n`);
    process.exit(2);
}

const tests = defineSuite({ lib, Dispatcher: NodeEventDispatcher, base });
const only = process.argv[2];
let passed = 0; const failures = []; let current = '';

for (const t of tests) {
    if (only && !`${t.section} ${t.name}`.toLowerCase().includes(only.toLowerCase())) continue;
    if (t.section !== current) { current = t.section; console.log(`\n${current}`); }
    await fetch(`${base}/__reset`);
    const started = Date.now();
    try {
        await t.fn();
        passed++;
        console.log(`  ✓ ${t.name} (${Date.now() - started} ms)`);
    } catch (error) {
        failures.push({ t, error });
        console.log(`  ✗ ${t.name}\n      ${String(error?.message ?? error).replace(/\n/g, '\n      ')}`);
    }
}

console.log(`\nNode: ${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
