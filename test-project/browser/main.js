// browser/main.js  —  runs the shared checks in the browser, then shows the result on the page.
import * as lib from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { defineSuite } from '../shared/suite.mjs';

// The page comes from "localhost", the API is on "127.0.0.1": two different origins -> real CORS.
const base = `http://127.0.0.1:${location.port || 3100}`;
document.getElementById('api').textContent = base;

const results = document.getElementById('results');
const summary = document.getElementById('summary');
const only = new URLSearchParams(location.search).get('only')?.toLowerCase();

async function runAll() {
    results.innerHTML = '';
    summary.className = ''; summary.textContent = 'Running…';
    const tests = defineSuite({ lib, Dispatcher: BrowserEventDispatcher, base });
    let passed = 0, failed = 0, section = '', list;
    window.__results = [];

    for (const t of tests) {
        if (only && !`${t.section} ${t.name}`.toLowerCase().includes(only)) continue;
        if (t.section !== section) {
            section = t.section;
            const h = document.createElement('h2'); h.textContent = section; results.appendChild(h);
            list = document.createElement('ul'); results.appendChild(list);
        }
        await fetch(`${base}/__reset`);
        const started = performance.now();
        const li = document.createElement('li');
        try {
            await t.fn();
            passed++; li.className = 'ok';
            li.innerHTML = `${escapeHtml(t.name)} <span class="ms">${Math.round(performance.now() - started)} ms</span>`;
            window.__results.push({ name: t.name, ok: true });
        } catch (error) {
            failed++; li.className = 'ko';
            li.innerHTML = `${escapeHtml(t.name)}<pre>${escapeHtml(String(error?.message ?? error))}</pre>`;
            window.__results.push({ name: t.name, ok: false, error: String(error?.message ?? error) });
        }
        list.appendChild(li);
    }
    summary.className = failed ? 'fail' : 'pass';
    summary.textContent = `Browser: ${passed} passed, ${failed} failed`;
    document.title = `${failed ? 'FAIL' : 'PASS'} ${passed}/${passed + failed}`;
    window.__done = { passed, failed };
}
const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

document.getElementById('run').addEventListener('click', runAll);
runAll();
