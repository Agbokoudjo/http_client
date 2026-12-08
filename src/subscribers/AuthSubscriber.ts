/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/AuthSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchBeforeSendEvent, HttpClientEvents } from "../events";

export type TokenProvider = () => string | null | undefined | Promise<string | null | undefined>;

export interface AuthSubscriberOptions {
    /** The token, or a function returning it (may be async: read a store, refresh…). */
    token: string | TokenProvider;
    /** Header name. Default "Authorization". */
    header?: string;
    /** Prefix put before the token. Default "Bearer" (use "" for a raw API key). */
    scheme?: string;
    /**
     * Origins allowed to receive the token, e.g. ['https://api.x.com'].
     * STRONGLY recommended: without it the token is sent to every host you call.
     */
    origins?: string[];
    /** Listener priority (higher runs first). Default 50. */
    priority?: number;
}

/**
 * Adds an authentication header on BEFORE_SEND. Opt-in: never registered by the library.
 * A header already present on the request is kept.
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class AuthSubscriber implements EventSubscriberInterface {
    constructor(private readonly options: AuthSubscriberOptions) { }

    getSubscribedEvents() {
        return { [HttpClientEvents.BEFORE_SEND]: { listener: 'onBeforeSend', priority: this.options.priority ?? 50 } };
    }

    async onBeforeSend(event: FetchBeforeSendEvent): Promise<void> {
        const { origins, header = 'Authorization', scheme = 'Bearer', token } = this.options;

        if (origins) {
            let origin: string;
            try { origin = new URL(String(event.getUrl())).origin; } catch { return; }
            if (!origins.includes(origin)) return;
        }

        if (new Headers(event.getFetchOptions().headers).has(header)) return;

        const value = typeof token === 'function' ? await token() : token;
        if (!value) return;

        event.mergeFetchOptions({ headers: { [header]: scheme ? `${scheme} ${value}` : value } });
    }
}
