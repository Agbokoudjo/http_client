import { useState } from 'react';
import { examples } from './examples';
import { OutputPanel } from './OutputPanel';
import { ReactDemo } from './ReactDemo';
import { resetServer, API } from './env';
import { note } from './outputStore';

export function App() {
    // Each press on "Run" of the React example mounts a fresh pair of components (new key).
    const [reactRun, setReactRun] = useState(0);
    return (
        <main>
            <h1>DeduplicationSubscriber in React</h1>
            <p>
                One example per question. Press <b>Run</b>, read the panel on the right, then compare with
                <i> What to look at</i>. Page: <code>{location.origin}</code> · API: <code>{API}</code>.
            </p>
            <div className="layout">
                <div>
                    {examples.map((e) => (
                        <section key={e.id} data-testid={`example-${e.id}`}>
                            <h3>{e.title}</h3>
                            <p className="q">{e.question}</p>
                            <pre className="code">{e.code}</pre>
                            <button data-testid={`run-${e.id}`} onClick={async () => {
                                if (e.react) { setReactRun(0); await resetServer(); note('--- example 10'); setReactRun(Date.now()); return; }
                                await resetServer(); await e.run();
                            }}>Run</button>
                            {e.react && reactRun > 0 && <ReactDemo key={reactRun} />}
                            <p className="look"><b>What to look at.</b> {e.look}</p>
                        </section>
                    ))}
                </div>
                <OutputPanel />
            </div>
        </main>
    );
}
