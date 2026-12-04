import { useRef, useState } from 'react';
import { useRequest } from '../http/useRequest';
import { resetServer } from '../http/env';

function UsersList({ onSend }: { onSend: () => void }) {
    const { loading, data, status, error } = useRequest<{ id: number; name: string }[]>('users', onSend);
    if (loading) return <p>Loading…</p>;
    if (error) return <p data-testid="users-error">Error: {error}</p>;
    return <ul data-testid="users" data-status={status}>{data?.map((u) => <li key={u.id}>{u.name}</li>)}</ul>;
}

/**
 * React 19 in development mounts the component, runs the cleanup, then runs the effect again.
 * The effect therefore runs twice and the cleanup cancels the first request (before it has left the browser).
 * Two components asking for the same URL at the same time is the case the DeduplicationSubscriber is for.
 */
export function StrictModeDemo() {
    const [mounted, setMounted] = useState(0);
    const effects = useRef(0);
    const [, force] = useState(0);
    return (
        <section>
            <h2>StrictMode and the cancelled first request</h2>
            <button data-testid="mount-users" onClick={async () => { await resetServer(); effects.current = 0; setMounted(1); }}>Mount UsersList</button>{' '}
            <button data-testid="mount-pair" onClick={async () => { await resetServer(); effects.current = 0; setMounted(2); }}>Mount two UsersList side by side</button>{' '}
            <button data-testid="unmount-users" onClick={() => setMounted(0)}>Unmount</button>
            <p>Requests sent by the effect: <strong data-testid="effects">{effects.current}</strong>{' '}
                <button onClick={() => force((n) => n + 1)}>refresh</button></p>
            {Array.from({ length: mounted }, (_, i) => <UsersList key={`${mounted}-${i}`} onSend={() => { effects.current++; }} />)}
        </section>
    );
}
