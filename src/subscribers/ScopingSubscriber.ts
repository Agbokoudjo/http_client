/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/ScopingSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchBeforeSendEvent, FetchRequestEvent, HttpClientEvents } from "../events";

export interface ScopingSubscriberOptions {
    /** Base URI used to resolve relative URLs (RFC 3986, like `new URL(url, baseUri)`). */
    baseUri: string | URL;
    /**
     * Headers added to every request sent to the base URI's origin.
     * A header already set on the request is never overridden.
     */
    headers?: Record<string, string>;
    /** Listener priority (higher runs first). Default 100. */
    priority?: number;
}

/**
 * Symfony `ScopingHttpClient` equivalent: base URI + default headers.
 * Opt-in: the library never registers it for you.
 *
 * ```ts
 * dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: 'https://api.x.com/v1/', headers: { 'X-Client': 'web' } }));
 * // then use  url: 'users'  →  https://api.x.com/v1/users
 * ```
 * Note: `'/users'` (leading slash) replaces the base path, `'users'` keeps it.
 *  @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class ScopingSubscriber implements EventSubscriberInterface {
    private readonly base: URL;

    constructor(private readonly options: ScopingSubscriberOptions) {
        this.base = new URL(String(options.baseUri));
    }

    getSubscribedEvents() {
        const priority = this.options.priority ?? 100;
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority },
            [HttpClientEvents.BEFORE_SEND]: { listener: 'onBeforeSend', priority },
        };
    }

    onRequest(event: FetchRequestEvent): void {
        event.setUrl(new URL(String(event.getUrl()), this.base));
    }

    onBeforeSend(event: FetchBeforeSendEvent): void {
        const defaults = this.options.headers;
        if (!defaults) return;

        let target: URL;
        try { target = new URL(String(event.getUrl()), this.base); } catch { return; }
        if (target.origin !== this.base.origin) return; // never leak defaults to another host

        const headers = new Headers(event.getFetchOptions().headers);
        for (const [name, value] of Object.entries(defaults)) {
            if (!headers.has(name)) headers.set(name, value);
        }
        event.mergeFetchOptions({ headers: Object.fromEntries(headers.entries()) });
    }
}
