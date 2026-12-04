// The ONE http client of the React app, built like a real application would build it.
// It lives at MODULE level: building it inside a component (useState, useRef) would create two clients
// in StrictMode and split the cache, the quota and the circuit breaker in two.
import { FetchRequest, GenericRetryStrategy, ScopingSubscriber, AuthSubscriber, LoggerSubscriber,
         DeduplicationSubscriber, IdempotencyKeySubscriber, AuthRefreshSubscriber } from '@wlindabla/http_client';
import type { FetchRequestOptions, HttpResponse } from '@wlindabla/http_client';
import { BrowserEventDispatcher } from '@wlindabla/event_dispatcher/browser';
import { API } from './env';

export const logs: string[] = [];
const logger = { info: (m: string) => logs.push(m), error: (m: string) => logs.push(`ERR ${m}`) };

let accessToken = 'tok-1';
type Listener = () => void;
const logoutListeners = new Set<Listener>();
export const session = {
    get token() { return accessToken; },
    set token(t: string) { accessToken = t; },
    /** Lets React components react to a failed refresh (see SecureWidgets). */
    onLogout(listener: Listener) { logoutListeners.add(listener); return () => { logoutListeners.delete(listener); }; },
    breakRefresh: false,
};

export const dispatcher = new BrowserEventDispatcher();
dispatcher.addSubscriber(new LoggerSubscriber(logger));
dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: `${API}/api/`, headers: { 'X-Client': 'react-app' } }));
dispatcher.addSubscriber(new AuthSubscriber({ token: () => accessToken, origins: [API] }));
dispatcher.addSubscriber(new AuthRefreshSubscriber(
    { origins: [API] },
    dispatcher,
    async () => {
        if (session.breakRefresh) throw new Error('refresh token expired');
        const answer = await fetch(`${API}/auth/refresh`, { method: 'POST' });
        accessToken = (await answer.json()).accessToken;
    },
    undefined,
    () => { logoutListeners.forEach((l) => l()); },
));
dispatcher.addSubscriber(new DeduplicationSubscriber());
dispatcher.addSubscriber(new IdempotencyKeySubscriber());

/** Starts a request. The caller keeps the FetchRequest to be able to cancel() it. */
export function createRequest(path: string, options: Partial<FetchRequestOptions> = {}): FetchRequest {
    return new FetchRequest(undefined, dispatcher, {
        url: path, retryCount: 3, retryStrategy: new GenericRetryStrategy({ delayMs: 50, jitter: 0 }), ...options,
    });
}
export type Response<T> = HttpResponse<T>;
