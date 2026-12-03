/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/AuthRefreshSubscriber.ts
import type { EventDispatcherInterface, EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchRequestEvent, FetchResponseEvent, HttpClientEvents } from "../events";
import type { FetchDelegateInterface, FetchRequestInterface } from "../contracts";
import { FetchRequest } from "../core/FetchRequest";
import { RequestType } from "../types";

export interface AuthRefreshSubscriberOptions {
    /** Status codes that trigger a refresh. Default [401]. */
    statusCodes?: number[];
    /** Auth header name, removed from the replay. Default "Authorization". */
    header?: string;
    /** Prefix put before a token returned by `refresh`. Default "Bearer" ("" for a raw key). */
    scheme?: string;
    /** Origins concerned. Default: every origin. */
    origins?: string[];
    /**
     * Priority of the RESPONSE listener. Default -5: after CircuitBreakerSubscriber (0), so the
     * circuit has already recorded the first answer, and before CacheSubscriber (-10), so the cache
     * sees the replayed response and never the 401.
     */
    priority?: number;
}

/**
 * Refreshes an expired token and replays the request once. Opt-in: never registered by the library.
 *
 * On a 401 answer (RESPONSE phase):
 * 1. `refresh()` is called. Requests that get a 401 at the same time share ONE refresh.
 * 2. The request is replayed ONCE through the same dispatcher, so every subscriber sees it again
 *    (scoping, auth, quota, circuit, logger...).
 * 3. The replayed response replaces the 401 for the caller.
 *
 * A replayed request is never replayed again, so a server that keeps answering 401 cannot loop.
 * The body is sent again: a one-shot stream body cannot be replayed.
 *
 * Provides flexible methods for requesting HTTP resources synchronously or asynchronously.
 *
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class AuthRefreshSubscriber implements EventSubscriberInterface {
    private readonly dispatcher: EventDispatcherInterface;
    private readonly statusCodes: Set<number>;
    private readonly header: string;
    private readonly scheme: string;
    private readonly priority: number;

    /** Requests created by this subscriber: never replayed again. */
    private readonly replays = new WeakSet<FetchRequestInterface>();
    /** Number of refreshes completed when each request started. */
    private readonly startedAt = new WeakMap<FetchRequestInterface, number>();
    private generation = 0;
    private lastToken: string | undefined;
    private refreshing: Promise<string | undefined> | null = null;

    /**
     * 
     * @param options AuthRefreshSubscriberOptions
     * @param _dispatcher The dispatcher the replayed request goes through (the one this subscriber is added to).
     * @param refresh Gets a new token. Called once at a time, however many requests receive a 401 together.
     * May return the new token (then the subscriber puts it on the replayed request itself),
     * or nothing (then the replay is sent without the auth header, so that `AuthSubscriber`
     * adds the new token it reads from your store).
     * @param delegate Delegate used by the replayed request. Default: the silent DefaultFetchDelegate. 
     * @param onRefreshFailed  Called when `refresh` fails (log the user out, go to the login page…). The 401 response is then returned as is.
     */
    constructor(
        private readonly options: AuthRefreshSubscriberOptions,
        _dispatcher: EventDispatcherInterface,
        private refresh: () => string | null | undefined | void | Promise<string | null | undefined | void>,
        private delegate?: FetchDelegateInterface,
        private onRefreshFailed?: (error: unknown) => void
        ) {
        this.dispatcher = _dispatcher;
        this.statusCodes = new Set(options.statusCodes ?? [401]);
        this.header = options.header ?? 'Authorization';
        this.scheme = options.scheme ?? 'Bearer';
        this.priority = options.priority ?? -5;
    }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: 1000 },
            [HttpClientEvents.RESPONSE]: { listener: 'onResponse', priority: this.priority },
        };
    }

    /** Remembers which token generation the request started with. */
    onRequest(event: FetchRequestEvent): void {
        this.startedAt.set(event.getRequest(), this.generation);
    }

    async onResponse(event: FetchResponseEvent): Promise<void> {
        const request = event.getRequest();
        if (this.replays.has(request) || request.isCancelled) return;
        if (!this.statusCodes.has(event.getResponse().statusCode)) return;

        const options = request.getFetchRequestOptions();
        if (this.options.origins) {
            let origin: string;
            try { origin = new URL(String(options.url)).origin; } catch { return; }
            if (!this.options.origins.includes(origin)) return;
        }

        let token: string | undefined;
        if ((this.startedAt.get(request) ?? this.generation) < this.generation) {
            // Another request already refreshed the token since this one started: just replay.
            token = this.lastToken;
        } else {
            try {
                token = await this.refreshOnce();
            } catch (error) {
                try { this.onRefreshFailed?.(error); } catch { /* observer errors never break a request */ }
                return; // the caller receives the 401
            }
        }

        const replay = new FetchRequest(this.delegate, this.dispatcher, this.replayOptions(options, token), RequestType.SUB);
        this.replays.add(replay);
        event.setResponse(await replay.handle());
    }

    /** One refresh at a time: concurrent callers share the same promise. */
    private refreshOnce(): Promise<string | undefined> {
        if (!this.refreshing) {
            this.refreshing = (async () => {
                try {
                    const token = (await this.refresh()) || undefined;
                    this.lastToken = token;
                    this.generation++;
                    return token;
                } finally {
                    this.refreshing = null;
                }
            })();
        }
        return this.refreshing;
    }

    /** Same request, without the old auth header (and with the new token when `refresh` returned one). */
    private replayOptions(options: ReturnType<FetchRequestInterface['getFetchRequestOptions']>, token?: string) {
        const headers = new Headers(options.headers);
        headers.delete(this.header);
        if (token) headers.set(this.header, this.scheme ? `${this.scheme} ${token}` : token);
        return { ...options, headers: Object.fromEntries(headers.entries()) };
    }
}
