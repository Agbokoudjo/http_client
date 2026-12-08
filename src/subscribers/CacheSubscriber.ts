/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/CacheSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchRequestEvent, FetchResponseEvent, HttpClientEvents } from "../events";
import type { FetchRequestInterface, FetchResponseInterface } from "../contracts";

export interface CacheEntry {
    value: FetchResponseInterface;
    /** Epoch milliseconds after which the entry is stale. */
    expiresAt: number;
}

/**
 * Where responses are kept. Implement it to use anything (Redis, IndexedDB, a file…).
 * Entries hold a parsed response object: an external store must serialize/deserialize it itself.
 */
export interface CacheStorageInterface {
    get(key: string): CacheEntry | undefined | Promise<CacheEntry | undefined>;
    set(key: string, entry: CacheEntry): void | Promise<void>;
    delete(key: string): void | Promise<void>;
}

/** In-memory storage, oldest entry evicted first once `maxEntries` is reached. */
export class MemoryCacheStorage implements CacheStorageInterface {
    private readonly entries = new Map<string, CacheEntry>();

    constructor(private readonly maxEntries: number = 100) { }

    get(key: string): CacheEntry | undefined { return this.entries.get(key); }

    set(key: string, entry: CacheEntry): void {
        this.entries.delete(key);
        this.entries.set(key, entry);
        while (this.entries.size > this.maxEntries) {
            this.entries.delete(this.entries.keys().next().value as string);
        }
    }

    delete(key: string): void { this.entries.delete(key); }

    clear(): void { this.entries.clear(); }

    get size(): number { return this.entries.size; }
}

export interface CacheKeyContext {
    method: string;
    url: string;
    headers: Headers;
}

export interface CacheSubscriberOptions {
    /** Lifetime of an entry in ms when the server gives none. Default 60000. */
    ttlMs?: number;
    /** Methods whose responses are cached. Default ['GET']. */
    methods?: string[];
    /** Obey `Cache-Control: no-store | no-cache | private` and `max-age`. Default true. */
    respectCacheControl?: boolean;
    /** Delete the cached GET of a URL after a successful POST/PUT/PATCH/DELETE on it. Default true. */
    invalidateOnUnsafe?: boolean;
    /** Priority of the REQUEST/RESPONSE listeners. Default 10 / -10. */
    priority?: number;
}

const UNSAFE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * HTTP response cache. Opt-in: never registered by the library.
 * A hit short-circuits the request (no network); the cache never makes a request fail:
 * a storage error is ignored.
 *  @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class CacheSubscriber implements EventSubscriberInterface {
    private readonly storage: CacheStorageInterface;
    private readonly ttlMs: number;
    private readonly methods: Set<string>;
    private readonly respectCacheControl: boolean;
    private readonly invalidateOnUnsafe: boolean;
    private readonly keyGenerator: (context: CacheKeyContext) => string;
    private readonly priority: number;

    /** Key computed at REQUEST, reused at RESPONSE. */
    private readonly pending = new WeakMap<FetchRequestInterface, string>();
    /** Responses served from the cache: they must not be stored again. */
    private readonly served = new WeakSet<object>();

    /**
     * 
     * @param options CacheSubscriberOptions 
     * @param __storage Storage. Default: a new `MemoryCacheStorage` (100 entries).
     * 
     * @param __keyGenerator Cache key. Default `"METHOD url"`.IMPORTANT: if the response depends on who is asking (user, language…), include it here,otherwise one user's response can be served to another.
     */
    constructor(
        options: CacheSubscriberOptions = {},
        __storage?: CacheStorageInterface,
        __keyGenerator?: (context: CacheKeyContext) => string) {
        this.storage =__storage ?? new MemoryCacheStorage();
        this.ttlMs = options.ttlMs ?? 60_000;
        this.methods = new Set((options.methods ?? ['GET']).map((m) => m.toUpperCase()));
        this.respectCacheControl = options.respectCacheControl ?? true;
        this.invalidateOnUnsafe = options.invalidateOnUnsafe ?? true;
        this.keyGenerator = __keyGenerator ?? ((c) => `${c.method} ${c.url}`);
        this.priority = options.priority ?? 10;
    }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: this.priority },
            [HttpClientEvents.RESPONSE]: { listener: 'onResponse', priority: -this.priority },
        };
    }

    /**
     * `REQUEST` listener (priority `priority`, default 10): looks for a cached answer before the request leaves.
     *
     * - Only the methods listed in `options.methods` are handled (default: `GET`); any other method is ignored.
     * - Builds the cache key with the key generator, and remembers it for this request so that
     *   {@link CacheSubscriber.onResponse} can store the answer under the same key.
     * - On a fresh entry, short-circuits the request with `event.resolve(...)`: no network call is made,
     *   and the later events (`RESPONSE`, `TERMINATE`) still fire.
     * - An expired entry is deleted and the request goes on to the network.
     * - A failing storage never breaks the request: the error is swallowed and the request proceeds as a cache miss.
     *
     * @param event The `REQUEST` event of the current request.
     */
    async onRequest(event: FetchRequestEvent): Promise<void> {
        const options = event.getFetchOptions();
        const method = (options.methodSend ?? 'GET').toUpperCase();
        if (!this.methods.has(method)) return;

        const key = this.keyGenerator({ method, url: String(event.getUrl()), headers: new Headers(options.headers) });
        this.pending.set(event.getRequest(), key);

        try {
            const entry = await this.storage.get(key);
            if (!entry) return;
            if (entry.expiresAt <= Date.now()) {
                await this.storage.delete(key);
                return;
            }
            this.served.add(entry.value);
            event.resolve(entry.value);
        } catch { /* a broken cache must not break the request */ }
    }

    /**
     * `RESPONSE` listener (priority `-priority`, default -10): stores the answer, or invalidates stale entries.
     *
     * - Invalidation: after a successful `POST`, `PUT`, `PATCH` or `DELETE` (when `options.invalidateOnUnsafe`
     *   is `true`, the default), the cached `GET` entry for the same URL is deleted and nothing is stored.
     * - Storage: a successful answer to a request seen by {@link CacheSubscriber.onRequest} is stored
     *   for the computed time to live (see `resolveTtl`).
     * - Never stored: failed answers (non-2xx), answers that were themselves served from the cache,
     *   streamed bodies (`ReadableStream`, not replayable), and answers with a time to live of 0 or less.
     * - With `options.respectCacheControl` (default `true`), `Cache-Control: no-store`, `no-cache` or `private`
     *   disables storage and `max-age=N` sets the time to live to N seconds; otherwise `options.ttlMs` applies (default 60 000 ms).
     * - Storage errors are ignored: caching is best effort and never changes the answer returned to the caller.
     *
     * @param event The `RESPONSE` event of the current request.
     */
    async onResponse(event: FetchResponseEvent): Promise<void> {
        const request = event.getRequest();
        const response = event.getResponse();
        const options = request.getFetchRequestOptions();
        const method = (options.methodSend ?? 'GET').toUpperCase();

        try {
            if (this.invalidateOnUnsafe && UNSAFE_METHODS.includes(method) && response.succeeded) {
                const key = this.keyGenerator({ method: 'GET', url: String(options.url), headers: new Headers(options.headers) });
                await this.storage.delete(key);
                return;
            }

            const key = this.pending.get(request);
            if (key === undefined || this.served.has(response) || !response.succeeded) return;
            if (typeof ReadableStream !== 'undefined' && response.data instanceof ReadableStream) return; // not replayable

            const ttl = this.resolveTtl(response);
            if (ttl <= 0) return;

            await this.storage.set(key, { value: response, expiresAt: Date.now() + ttl });
        } catch { /* ignore storage errors */ }
    }

    private resolveTtl(response: FetchResponseInterface): number {
        if (!this.respectCacheControl) return this.ttlMs;

        const cacheControl = (response.header('cache-control') ?? '').toLowerCase();
        if (/\b(no-store|no-cache|private)\b/.test(cacheControl)) return 0;

        const maxAge = /\bmax-age=(\d+)/.exec(cacheControl);
        return maxAge ? Number(maxAge[1]) * 1000 : this.ttlMs;
    }
}
