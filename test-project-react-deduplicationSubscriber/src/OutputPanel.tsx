import { useSyncExternalStore } from 'react';
import { outputStore } from './outputStore';

export function OutputPanel() {
    const lines = useSyncExternalStore(outputStore.subscribe, outputStore.getSnapshot);
    return (
        <aside>
            <h2>What happened <button data-testid="clear" onClick={outputStore.clear}>Clear</button></h2>
            <ol data-testid="log" className="log">
                {lines.length === 0 && <li className="note">Nothing yet: press a "Run" button.</li>}
                {lines.map((l) => <li key={l.id} className={l.kind} data-kind={l.kind}>{l.message}</li>)}
            </ol>
        </aside>
    );
}
