/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/DeduplicationSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchRequestEvent, HttpClientEvents, TerminateEvent } from "../events";
import { HttpFetchError } from "../exceptions";
import type { FetchRequestInterface, FetchResponseInterface } from "../contracts";
import { RequestType } from "../types";

export interface DeduplicationKeyContext {
    method: string;
    url: string;
    headers: Headers;
}

export interface DeduplicationSubscriberOptions {
    /** Methods that are merged. Default ['GET', 'HEAD'] (safe methods only). */
    methods?: string[];
    /** Priority of the REQUEST listener. Default 8 (after CacheSubscriber, before CircuitBreakerSubscriber). */
    priority?: number;
}

interface Outcome {
    response?: FetchResponseInterface;
    error?: unknown;
    /** The leader was cancelled by its caller: followers must not inherit that. */
    cancelled?: boolean;
}

interface Flight {
    key: string;
    promise: Promise<Outcome>;
    settle: (outcome: Outcome) => void;
}

/**
 * Request deduplication. Opt-in: never registered by the library.
 *
 * While a `GET` is in flight, identical requests do not go to the network: they wait for it and
 * receive the same outcome (response, or error). Once it ends nothing is kept (that is the job of
 * `CacheSubscriber`).
 *
 * - The first request (the "leader") really goes out; the others ("followers") share its result.
 * - If the leader is cancelled by its caller, followers are NOT cancelled: one of them takes over.
 * - Followers receive the same response object: treat `response.data` as read-only.
 * - A follower that was cancelled while waiting is rejected as cancelled; an explicit `signal`
 *   given by the caller also interrupts the wait at once.
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class DeduplicationSubscriber implements EventSubscriberInterface {
    private readonly methods: Set<string>;
    private readonly keyGenerator: (context: DeduplicationKeyContext) => string;
    private readonly priority: number;

    private readonly inFlight = new Map<string, Flight>();
    private readonly leaders = new WeakMap<FetchRequestInterface, Flight>();

    /**
     * 
     * @param options DeduplicationSubscriberOptions
     * @param __keyGenerator Identity of a request. Default `"METHOD url"`. IMPORTANT: if the response depends on who is asking (user, language…), include it here, otherwise a response can be shared between different users.
     */
    constructor(
        options: DeduplicationSubscriberOptions = {},
        __keyGenerator?: (context: DeduplicationKeyContext) => string) {
        this.methods = new Set((options.methods ?? ['GET', 'HEAD']).map((m) => m.toUpperCase()));
        this.keyGenerator = __keyGenerator ?? ((c) => `${c.method} ${c.url}`);
        this.priority = options.priority ?? 8;
    }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: this.priority },
            // Early: followers are waiting for it.
            [HttpClientEvents.TERMINATE]: { listener: 'onTerminate', priority: 100 },
        };
    }

    /** Number of distinct requests currently in flight (for tests and dashboards). */
    get pending(): number {
        return this.inFlight.size;
    }

    /**
     * `REQUEST` listener (priority `priority`, default 8): merges identical requests that are in flight at the same time.
     *
     * - Only main requests are handled: a sub request (for example the replay made by `AuthRefreshSubscriber`)
     *   is ignored, otherwise it would wait for the request that is waiting for it (deadlock).
     * - Only the methods listed in `options.methods` are handled (default: `GET` and `HEAD`).
     * - The request identity comes from the key generator (default: `"METHOD url"`, the final URL after `ScopingSubscriber`).
     * - If no identical request is in flight, this request becomes the *leader*: it is registered and goes to the network.
     * - Otherwise it becomes a *follower* and waits for the leader:
     *   - it is rejected as cancelled if it was cancelled, or if its own `signal` was aborted, while waiting;
     *   - it is resolved with the leader's response (a 4xx or 5xx answer is a response too), with no network call;
     *   - it is rejected with the leader's error if the leader failed;
     *   - if the leader was cancelled, the follower looks again: it waits for the request that took over,
     *     or becomes the new leader itself.
     *
     * Nothing is kept once the leader has ended: keeping a response for later is the job of `CacheSubscriber`.
     *
     * @param event The `REQUEST` event of the current request.
     */
    async onRequest(event: FetchRequestEvent): Promise<void> {
        // Sub requests (for example the replay made by AuthRefreshSubscriber) are internal: they never
        // wait for, nor stand in for, the main request that created them.
        if (event.getRequestType() !== RequestType.MAIN) return;
    
        const options = event.getFetchOptions();
        const method = (options.methodSend ?? 'GET').toUpperCase();
        if (!this.methods.has(method)) return;

        const url = String(event.getUrl());
        const key = this.keyGenerator({ method, url, headers: new Headers(options.headers) });
        const request = event.getRequest();

        for (;;) {
            const flight = this.inFlight.get(key);
            if (!flight) break; // nobody in flight: this request becomes the leader

            const outcome = await this.wait(flight, options.signal ?? undefined);

            if (outcome === 'aborted' || request.isCancelled) {
                return event.reject(new HttpFetchError("Request was cancelled by user", url));
            }
            if (outcome.response) return event.resolve(outcome.response);
            if (outcome.error !== undefined && !outcome.cancelled) return event.reject(outcome.error as Error);
            // The leader was cancelled: look again (another follower may already have taken over).
        }

        let settle!: (outcome: Outcome) => void;
        const promise = new Promise<Outcome>((resolve) => { settle = resolve; });
        const flight: Flight = { key, promise, settle };
        this.inFlight.set(key, flight);
        this.leaders.set(request, flight);
    }

    /**
     * `TERMINATE` listener (priority 100, early because followers are waiting): ends the flight of a leader.
     *
     * - `TERMINATE` always fires, whether the request succeeded, failed or was cancelled.
     * - Requests that were not leaders (followers, methods that are not merged, sub requests) are ignored.
     * - The flight is removed before the followers are released, so a request that arrives right after
     *   becomes a new leader instead of following a request that has already ended. The removal is skipped
     *   if the key now belongs to a newer flight (a follower that took over).
     * - With a response (including 4xx and 5xx), the followers are released with that response.
     * - Without a response, they are released with the error and a `cancelled` flag, true when the leader's `signal`
     *   was aborted or the request was cancelled, which tells them to take over instead of failing.
     *
     * @param event The `TERMINATE` event of the leader request.
     * The final outcome of the leader (TERMINATE always fires, whatever happened). 
     */
    onTerminate(event: TerminateEvent): void {
        const request = event.getRequest();
        const flight = this.leaders.get(request);
        if (!flight) return;

        this.leaders.delete(request);
        if (this.inFlight.get(flight.key) === flight) this.inFlight.delete(flight.key);

        const response = event.getResponse();
        if (response) {
            flight.settle({ response: response as FetchResponseInterface });
            return;
        }
        flight.settle({
            error: event.getError() ?? undefined,
            cancelled: request.getFetchRequestOptions().signal?.aborted === true || request.isCancelled,
        });
    }

    private wait(flight: Flight, signal?: AbortSignal): Promise<Outcome | 'aborted'> {
        if (!signal) return flight.promise;
        if (signal.aborted) return Promise.resolve('aborted');

        return new Promise((resolve) => {
            const onAbort = () => resolve('aborted');
            signal.addEventListener('abort', onAbort, { once: true });
            flight.promise.then((outcome) => {
                signal.removeEventListener('abort', onAbort);
                resolve(outcome);
            });
        });
    }
}
