import { useEffect, useState } from 'react';
import { FetchRequest, DeduplicationSubscriber } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { api, serverCalls } from './env';
import { result } from './outputStore';

// The client lives at MODULE level. Created inside a component (useState, useRef), StrictMode would build it
// twice and the two copies would not know about each other's requests: nothing would be merged.
const dispatcher = new BrowserEventDispatcher();
dispatcher.addSubscriber(new DeduplicationSubscriber());

function UserList({ name, onDone }: { name: string; onDone: () => void }) {
    const [state, setState] = useState('loading…');
    useEffect(() => {
        const req = new FetchRequest(undefined, dispatcher, { url: api('/api/slow?ms=300'), retryCount: 1 });
        let active = true;
        req.handle().then(
            (r) => { if (active) { setState(`answered ${r.statusCode}`); onDone(); } },
            (e) => { if (active && !req.isCancelled) setState(`error: ${e.message}`); },
        );
        return () => { active = false; req.cancel(); };   // the cleanup React asks for
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <div data-testid={`card-${name}`} data-state={state} className="card">{name}: {state}</div>;
}

/** Mounts two UserList side by side (the page resets the server first), then reports how many calls reached it. */
export function ReactDemo() {
    const [done, setDone] = useState(0);
    useEffect(() => {
        if (done < 2) return;
        serverCalls('/api/slow').then((n) => result(`2 components, the server received ${n} call${n > 1 ? 's' : ''}`));
    }, [done]);

    return (
        <div className="cards">
            <UserList name="Component A" onDone={() => setDone((d) => d + 1)} />
            <UserList name="Component B" onDone={() => setDone((d) => d + 1)} />
        </div>
    );
}
