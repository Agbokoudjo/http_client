// scripts/build-browser.mjs  —  bundles browser/main.js (with the installed library) into browser/dist/bundle.js
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
    entryPoints: [path.join(root, 'browser/main.js')],
    outfile: path.join(root, 'browser/dist/bundle.js'),
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', sourcemap: true, logLevel: 'info',
});
