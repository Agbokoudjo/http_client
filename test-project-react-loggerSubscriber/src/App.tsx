import { examples } from './examples';
import { LogPanel } from './LogPanel';
import { resetServer } from './env';
import { API } from './env';

export function App() {
    return (
        <main>
            <h1>LoggerSubscriber in React</h1>
            <p>
                One example per question. Press <b>Run</b>, read the lines in the panel on the right, then compare with
                <i> What to look at</i>. Page: <code>{location.origin}</code> · API: <code>{API}</code>.
            </p>
            <div className="layout">
                <div>
                    {examples.map((e) => (
                        <section key={e.id} data-testid={`example-${e.id}`}>
                            <h3>{e.title}</h3>
                            <p className="q">{e.question}</p>
                            <pre className="code">{e.code}</pre>
                            <button data-testid={`run-${e.id}`} onClick={async () => { await resetServer(); await e.run(); }}>Run</button>
                            <p className="look"><b>What to look at.</b> {e.look}</p>
                        </section>
                    ))}
                </div>
                <LogPanel />
            </div>
        </main>
    );
}
