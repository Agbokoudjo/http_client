import { useEffect, useState } from 'react';
import { session, createRequest } from '../http/client';
import { api, resetServer } from '../http/env';

function Widget({ n }: { n: number }) {
    const [status, setStatus] = useState<string>('loading');
    useEffect(() => {
        const request = createRequest(`secure?i=${n}`, { retryCount: 1 });
        let active = true;
        request.handle().then((r) => active && setStatus(String(r.statusCode)), (e) => active && setStatus(`error: ${e.message}`));
        return () => { active = false; request.cancel(); };
    }, [n]);
    return <li data-testid={`widget-${n}`} data-status={status}>widget {n}: {status}</li>;
}

/** AuthRefreshSubscriber inside React: many components fail with 401 at once, ONE refresh, all replayed. */
export function SecureWidgets() {
    const [round, setRound] = useState(0);
    const [loggedOut, setLoggedOut] = useState(false);
    const [refreshes, setRefreshes] = useState<number | null>(null);

    useEffect(() => session.onLogout(() => setLoggedOut(true)), []);

    async function start(expire: boolean, breakRefresh: boolean) {
        await resetServer();
        const login = await (await fetch(api('/auth/login'), { method: 'POST' })).json();
        session.token = login.accessToken;
        if (expire) await fetch(api('/__expire'));
        session.breakRefresh = breakRefresh;
        setLoggedOut(false); setRefreshes(null);
        setRound((r) => r + 1);
        setTimeout(async () => {
            const state = await (await fetch(api('/__state'))).json();
            setRefreshes(state.hits.filter((h: { path: string }) => h.path === '/auth/refresh').length);
        }, 600);
    }

    return (
        <section>
            <h2>Expired token: one refresh for five components</h2>
            <button data-testid="expired-ok" onClick={() => start(true, false)}>Expire the token, then load 5 widgets</button>{' '}
            <button data-testid="expired-broken" onClick={() => start(true, true)}>Same, but the refresh token is dead</button>
            <p>Refresh calls received by the server: <strong data-testid="refreshes">{refreshes ?? '…'}</strong>{' '}
                {loggedOut && <strong data-testid="logged-out" className="ko">logged out (onRefreshFailed)</strong>}</p>
            {round > 0 && <ul key={round}>{[1, 2, 3, 4, 5].map((n) => <Widget key={n} n={n} />)}</ul>}
        </section>
    );
}
