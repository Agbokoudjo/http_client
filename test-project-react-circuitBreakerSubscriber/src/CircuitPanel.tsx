import { useState, useSyncExternalStore } from 'react';
import { FetchRequest, CircuitBreakerSubscriber, CircuitOpenError } from '@wlindabla/http_client';
import type { CircuitState } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { api } from './env';
import { outputStore } from './outputStore';

// A tiny store: onStateChange writes the state, React components read it.
let current: CircuitState = 'closed';
const listeners = new Set<() => void>();
const circuitStore = {
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    get: () => current,
    set(s: CircuitState) { current = s; listeners.forEach((l) => l()); },
};

// The client lives at MODULE level (StrictMode would build two circuits otherwise).
const breaker = new CircuitBreakerSubscriber(
    { failureThreshold: 3, resetTimeoutMs: 3000 },
    undefined, undefined,
    (key, from, to) => { circuitStore.set(to); outputStore.push('info', `circuit ${key.replace(/^https?:\/\//, '')}:  ${from} → ${to}`); },
);
const dispatcher = new BrowserEventDispatcher();
dispatcher.addSubscriber(breaker);

function Badge() {
    const state = useSyncExternalStore(circuitStore.subscribe, circuitStore.get);
    return <span data-testid="badge" data-state={state} className={`badge ${state}`}>{state}</span>;
}

export function CircuitPanel() {
    const [last, setLast] = useState('no call yet');

    async function call(path: string) {
        try {
            const r = await new FetchRequest(undefined, dispatcher, { url: api(path), retryCount: 1 }).handle();
            setLast(`${path} → HTTP ${r.statusCode}`);
        } catch (e) {
            setLast(e instanceof CircuitOpenError
                ? `${path} → REFUSED, nothing sent (retry in ${Math.ceil(e.retryAfterMs / 1000)} s)`
                : `${path} → error: ${(e as Error).message}`);
        }
    }

    return (
        <div className="panel">
            <p>Circuit: <Badge /> &nbsp; (3 failures open it, 3 s pause)</p>
            <button data-testid="call-down" onClick={() => call('/api/down')}>Call the broken endpoint</button>
            <button data-testid="call-hello" onClick={() => call('/api/hello')}>Call a healthy endpoint</button>
            <button data-testid="reset" onClick={() => { breaker.reset(new URL(api('/')).origin); setLast('reset by hand'); }}>Reset</button>
            <p>Last call: <strong data-testid="last">{last}</strong></p>
        </div>
    );
}
