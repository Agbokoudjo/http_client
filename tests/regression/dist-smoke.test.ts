// @vitest-environment node
/**
 * Smoke test on the BUILT package (run `npx tsup` first).
 * Skipped automatically when dist/ is absent.
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(__dirname, '../../dist');
const built = existsSync(path.join(dist, 'index.mjs'));
const ctx = {
    statusCode: 302, wasAutoFollowed: false, expectedResponseType: 'json',
};

describe.skipIf(!built)('dist smoke', () => {
    it('R8 – ESM: error classes are identical across entry points (instanceof)', async () => {
        const main: any = await import(pathToFileURL(path.join(dist, 'index.mjs')).href);
        const exc: any = await import(pathToFileURL(path.join(dist, 'exceptions.mjs')).href);
        const err = new main.HttpRedirectResponseError('x', ctx);
        expect(err instanceof exc.HttpRedirectResponseError).toBe(true);
    });

    it('R9 – CJS: require() of the main entry works ("type":"module" + .js output)', () => {
        const req = createRequire(import.meta.url);
        expect(() => req(path.join(dist, 'index.cjs'))).not.toThrow();
    });

    it('R8 – CJS: error classes are identical across entry points (instanceof)', () => {
        const req = createRequire(import.meta.url);
        const main = req(path.join(dist, 'index.cjs'));
        const exc = req(path.join(dist, 'exceptions.cjs'));
        const err = new main.HttpRedirectResponseError('x', ctx);
        expect(err instanceof exc.HttpRedirectResponseError).toBe(true);
    });

    it('R7 – built main entry exposes RequestType at runtime', async () => {
        const main: any = await import(pathToFileURL(path.join(dist, 'index.mjs')).href);
        expect(main.RequestType?.MAIN).toBe(1);
    });
});
