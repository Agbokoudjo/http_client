import { Fragment, useState } from 'react';
import { scenarios, runScenario } from '../scenarios';

type Status = { state: 'idle' | 'running' | 'ok' | 'ko'; ms?: number; error?: string };

export function ScenarioRunner() {
    const [status, setStatus] = useState<Record<string, Status>>({});
    const [running, setRunning] = useState(false);
    const set = (id: string, s: Status) => setStatus((prev) => ({ ...prev, [id]: s }));

    async function runOne(id: string) {
        const scenario = scenarios.find((s) => s.id === id)!;
        set(id, { state: 'running' });
        const result = await runScenario(scenario);
        set(id, { state: result.ok ? 'ok' : 'ko', ms: result.ms, error: result.error });
        return result.ok;
    }
    async function runAll() {
        setRunning(true); setStatus({});
        for (const s of scenarios) await runOne(s.id);   // sequential: they share ONE server state
        setRunning(false);
    }

    const done = Object.values(status);
    const passed = done.filter((s) => s.state === 'ok').length;
    const failed = done.filter((s) => s.state === 'ko').length;
    const finished = !running && done.length === scenarios.length;
    let group = '';

    return (
        <section>
            <h2>Subscriber scenarios</h2>
            <p>
                <button data-testid="run-all" disabled={running} onClick={runAll}>Run all ({scenarios.length})</button>{' '}
                <strong data-testid="summary" data-finished={finished} className={finished ? (failed ? 'ko' : 'ok') : ''}>
                    {finished ? `${passed} passed, ${failed} failed` : running ? 'Running…' : 'Not run yet'}
                </strong>
            </p>
            <ul className="scenarios">
                {scenarios.map((s) => {
                    const st = status[s.id] ?? { state: 'idle' as const };
                    const header = s.group !== group ? (group = s.group, <li className="group">{s.group}</li>) : null;
                    return (
                        <Fragment key={s.id}>
                            {header}
                            <li data-testid={`scenario-${s.id}`} data-status={st.state} className={st.state}>
                                <button disabled={running} onClick={() => runOne(s.id)}>Run</button> {s.title}
                                {st.ms !== undefined && <span className="ms"> {st.ms} ms</span>}
                                {st.error && <pre>{st.error}</pre>}
                            </li>
                        </Fragment>
                    );
                })}
            </ul>
        </section>
    );
}
