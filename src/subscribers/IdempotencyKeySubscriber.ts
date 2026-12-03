/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/IdempotencyKeySubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchBeforeSendEvent, HttpClientEvents } from "../events";

export interface IdempotencyKeySubscriberOptions {
    /** Methods that receive a key. Default ['POST', 'PATCH'] (GET, PUT and DELETE are idempotent by definition). */
    methods?: string[];
    /** Header name. Default "Idempotency-Key". */
    header?: string;
    /** Origins allowed to receive the key. Default: every origin. */
    origins?: string[];
    /** Listener priority (higher runs first). Default 40. */
    priority?: number;
}

/**
 * Adds an `Idempotency-Key` header on BEFORE_SEND so a request can be replayed safely.
 * Opt-in: never registered by the library.
 *
 * The key is created once per request, before the retry loop: every retry attempt of the same
 * request carries the SAME key, which is what lets the server recognise the replay and not run
 * the action twice. A header already present on the request is kept.
 *
 * Provides flexible methods for requesting HTTP resources synchronously or asynchronously.
 *
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class IdempotencyKeySubscriber implements EventSubscriberInterface {
    private readonly methods: Set<string>;
    private readonly header: string;
    private readonly generator: () => string;
    private readonly origins?: string[];
    private readonly priority: number;

    /**
     * 
     * @param options IdempotencyKeySubscriberOptions 
     * @param __generator  Key generator. Default: crypto.randomUUID().
     */
    constructor(
        options: IdempotencyKeySubscriberOptions = {},
        __generator?: () => string) {
        this.methods = new Set((options.methods ?? ['POST', 'PATCH']).map((m) => m.toUpperCase()));
        this.header = options.header ?? 'Idempotency-Key';
        this.generator = __generator ?? (() => globalThis.crypto.randomUUID());
        this.origins = options.origins;
        this.priority = options.priority ?? 40;
    }

    getSubscribedEvents() {
        return { [HttpClientEvents.BEFORE_SEND]: { listener: 'onBeforeSend', priority: this.priority } };
    }

    onBeforeSend(event: FetchBeforeSendEvent): void {
        const options = event.getFetchOptions();
        const method = String(options.methodSend ?? 'GET').toUpperCase();
        if (!this.methods.has(method)) return;

        if (this.origins) {
            let origin: string;
            try { origin = new URL(String(event.getUrl())).origin; } catch { return; }
            if (!this.origins.includes(origin)) return;
        }

        if (new Headers(options.headers).has(this.header)) return;

        event.mergeFetchOptions({ headers: { [this.header]: this.generator() } });
    }
}
