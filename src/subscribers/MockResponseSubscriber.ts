/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */

//src/subscribers/MockResponseSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchRequestEvent, HttpClientEvents } from "../events";
import { HttpFetchError } from "../exceptions";
import { parseHttpErrorResponse, responseTypeHandle } from "../core/FetchResponse";
import { mapStatusToResponseType } from "../utils";
import type { FetchResponseInterface } from "../contracts";
import type { HttpResponseType } from "../types";

/** A canned response. `body` may be a string, any JSON-serializable value, a Blob, FormData…; an object is sent as JSON. */
export interface MockResponse {
    /** Default 200. */
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
    /** Simulated latency in ms. Default 0. */
    delayMs?: number;
}

/** What the code under test asked for. */
export interface MockCall {
    method: string;
    url: string;
    headers: Headers;
    data: unknown;
}

/** Computes the answer from the call. Return an `Error` to simulate a failure. */
export type MockResponder = (call: MockCall) => MockResponse | Error | Promise<MockResponse | Error>;

export interface MockRoute {
    /** Method to match (case-insensitive). Default: any. */
    method?: string;
    /** Exact full URL, a RegExp, or a predicate. */
    url: string | RegExp | ((url: string) => boolean);
    /** A response, a function, or an `Error` (the request is rejected with it). */
    response: MockResponse | MockResponder | Error;
    /** How many times the route answers before it is exhausted. Default: unlimited. */
    times?: number;
}

export interface MockResponseSubscriberOptions {
    /**
     * Request that matches no route:
     * - 'error' (default): the request is rejected, so a forgotten mock never reaches the network;
     * - 'passthrough': the request goes to the network as usual.
     */
    onUnmatched?: 'error' | 'passthrough';
    /** Priority of the REQUEST listener. Default 0 (after scoping, cache and circuit breaker). */
    priority?: number;
}

/**
 * Answers requests with canned responses, without any network call.
 * Equivalent of Symfony's `MockHttpClient`, meant for testing code that uses the library.
 * Opt-in: never registered by the library.
 *
 * The real pipeline still runs around it: RESPONSE and TERMINATE are dispatched, and subscribers
 * registered with a higher priority (scoping, cache, circuit breaker) see the request first.
 * The mock replaces the fetch itself, so `retryCount` / `retryStrategy` do not apply.
 *
 * ```ts
 * const mock = new MockResponseSubscriber([
 *   { method: 'GET', url: 'https://api.test/users', response: { body: [{ id: 1 }] } },
 *   { method: 'POST', url: /\/users$/, response: { status: 422, body: { error: 'invalid' } } },
 * ]);
 * dispatcher.addSubscriber(mock);
 * ```
 */
export class MockResponseSubscriber implements EventSubscriberInterface {
    private readonly routes: Array<{ route: MockRoute; used: number }>;
    private readonly calls: MockCall[] = [];

    constructor(routes: MockRoute[] = [], private readonly options: MockResponseSubscriberOptions = {}) {
        this.routes = routes.map((route) => ({ route, used: 0 }));
    }

    getSubscribedEvents() {
        return { [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: this.options.priority ?? 0 } };
    }

    /** Adds a route after construction. */
    addRoute(route: MockRoute): this {
        this.routes.push({ route, used: 0 });
        return this;
    }

    /** Every request seen, in order (matched or not). */
    getCalls(): MockCall[] {
        return [...this.calls];
    }

    /** Routes that never answered (useful to detect a mock the test forgot to trigger). */
    getUnusedRoutes(): MockRoute[] {
        return this.routes.filter((r) => r.used === 0).map((r) => r.route);
    }

    /** Forgets the recorded calls and the usage counters. */
    reset(): void {
        this.calls.length = 0;
        this.routes.forEach((r) => { r.used = 0; });
    }

    async onRequest(event: FetchRequestEvent): Promise<void> {
        const options = event.getFetchOptions();
        const call: MockCall = {
            method: (options.methodSend ?? 'GET').toUpperCase(),
            url: String(event.getUrl()),
            headers: new Headers(options.headers),
            data: options.data,
        };
        this.calls.push(call);

        const entry = this.routes.find((r) => this.matches(r, call));
        if (!entry) {
            if (this.options.onUnmatched === 'passthrough') return;
            return event.reject(new HttpFetchError(
                `MockResponseSubscriber: no mock for ${call.method} ${call.url}`, call.url));
        }
        entry.used++;

        const answer = typeof entry.route.response === 'function'
            ? await entry.route.response(call)
            : entry.route.response;

        if (answer instanceof Error) return event.reject(answer);

        if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));

        event.resolve(await this.toFetchResponse(answer, options.responseType ?? 'json'));
    }

    private matches(entry: { route: MockRoute; used: number }, call: MockCall): boolean {
        const { route, used } = entry;
        if (route.times !== undefined && used >= route.times) return false;
        if (route.method && route.method.toUpperCase() !== call.method) return false;

        const { url } = route;
        if (typeof url === 'string') return url === call.url;
        if (url instanceof RegExp) { url.lastIndex = 0; return url.test(call.url); }
        return url(call.url);
    }

    /** Same path as safeFetch: error statuses and successes are not built the same way. */
    private async toFetchResponse(mock: MockResponse, responseType: HttpResponseType): Promise<FetchResponseInterface> {
        const status = mock.status ?? 200;
        const headers = new Headers(mock.headers);
        let body: BodyInit | null = null;

        if (mock.body !== undefined && mock.body !== null) {
            const b = mock.body;
            const raw = typeof b === 'string' || b instanceof Blob || b instanceof ArrayBuffer
                || ArrayBuffer.isView(b) || b instanceof FormData || b instanceof URLSearchParams
                || (typeof ReadableStream !== 'undefined' && b instanceof ReadableStream);
            if (raw) {
                body = b as BodyInit;
            } else {
                body = JSON.stringify(b);
                if (!headers.has('content-type')) headers.set('content-type', 'application/json');
            }
        }

        const noContent = [204, 205, 304].includes(status);
        // A real server announces an empty body with Content-Length: 0, and safeFetch relies on it.
        if (body === null && !noContent && !headers.has('content-length')) headers.set('content-length', '0');

        const response = new Response(noContent ? null : body, { status, headers });

        return mapStatusToResponseType(status) === 'error'
            ? await parseHttpErrorResponse(response)
            : await responseTypeHandle(responseType, response);
    }
}