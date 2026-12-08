import { useSyncExternalStore } from 'react';
import { logStore } from './logStore';

/** Shows what the logger wrote. Re-renders whenever the store changes. */
export function LogPanel() {
    const lines = useSyncExternalStore(logStore.subscribe, logStore.getSnapshot);
    return (
        <aside>
            <h2>Logger output <button data-testid="clear" onClick={logStore.clear}>Clear</button></h2>
            <ol data-testid="log" className="log">
                {lines.length === 0 && <li className="note">Nothing yet: press a "Run" button.</li>}
                {lines.map((l) => (
                    <li key={l.id} className={l.kind} data-kind={l.kind}>
                        {l.message}
                        {l.context && <span className="ctx"> {JSON.stringify(l.context)}</span>}
                    </li>
                ))}
            </ol>
        </aside>
    );
}
