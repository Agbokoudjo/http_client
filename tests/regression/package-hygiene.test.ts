// @vitest-environment node
/**
 * Publishing hygiene: things that broke or misled consumers on 2.0.0.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const dist = path.join(root, 'dist');

describe('package.json', () => {
    it('R14 – every entry of "files" exists in the repository', () => {
        for (const entry of pkg.files as string[]) {
            expect(existsSync(path.join(root, entry)), `missing: ${entry}`).toBe(true);
        }
    });

    it('R26 – "exports" lets tools read package.json (bundlers, analysers and require() need it)', () => {
        expect(pkg.exports['./package.json']).toBe('./package.json');
    });
    it('R15 – script paths point to existing test locations', () => {
        const m = /vitest run (tests\/\S+)/.exec(pkg.scripts['test:integration']);
        expect(m).not.toBeNull();
        expect(existsSync(path.join(root, m![1]!))).toBe(true);
    });

    it('R16 – prepublishOnly only uses tooling that is installed', () => {
        const dev = { ...pkg.devDependencies, ...pkg.dependencies };
        const chain = pkg.scripts.prepublishOnly as string;
        for (const tool of ['eslint', 'prettier', 'changeset']) {
            if (chain.includes(tool)) expect(dev[tool], `${tool} not in dependencies`).toBeDefined();
        }
        expect(chain).not.toMatch(/yarn lint/);
    });

    it('R17 – the "prepare" hook does not rebuild on every install', () => {
        expect(pkg.scripts.prepare).toBeUndefined();
        expect(pkg.scripts.build).not.toMatch(/cache clean/);
    });

    it('R18 – description makes no false claims', () => {
        const hasDeps = Object.keys(pkg.dependencies ?? {}).length > 0;
        if (hasDeps) expect(pkg.description).not.toMatch(/zero dependencies/i);
        expect(pkg.description).not.toMatch(/circuit breaker|interceptors|caching/i);
        expect(new Set(pkg.keywords).size).toBe(pkg.keywords.length);
    });
});

describe.skipIf(!existsSync(path.join(dist, 'index.mjs')))('built package', () => {
    it('R19 – published typings do not import node:events', () => {
        const dts = readdirSync(dist).filter((f) => /\.d\.c?ts$/.test(f));
        expect(dts.length).toBeGreaterThan(0);
        for (const f of dts) {
            // match real import statements only (a comment may legitimately mention the name)
            expect(readFileSync(path.join(dist, f), 'utf8'), f)
                .not.toMatch(/(?:from|import\()\s*['"]node:events['"]/);
        }
    });

    it('R20 – every target of "exports" exists in dist', () => {
        const targets: string[] = [];
        const walk = (v: unknown) => {
            if (typeof v === 'string') targets.push(v);
            else if (v && typeof v === 'object') Object.values(v).forEach(walk);
        };
        walk(pkg.exports);
        for (const t of targets) expect(existsSync(path.join(root, t)), t).toBe(true);
    });
});
