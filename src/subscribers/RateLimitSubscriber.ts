/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/RateLimitSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import { FetchRequestEvent, HttpClientEvents } from "../events";
import type { FetchRequestInterface } from "../contracts";
import { HttpFetchError, RateLimitError } from "../exceptions";

export interface RateLimitSubscriberOptions {
    /** Maximum number of requests allowed per interval. Default 10. */
    limit?: number;
    /** Length of the sliding window (ms). Default 1000. */
    intervalMs?: number;
    /**
     * Longest wait accepted when the limit is reached (ms). Default 30000.
     * - 0         : never wait, refuse at once with RateLimitError
     * - Infinity  : always wait, never refuse
     * - otherwise : wait when the delay fits, refuse with RateLimitError when it does not
     */
    maxWaitMs?: number;
    /** Limit identity. Default: the URL origin (one budget per host). */
    keyGenerator?: (url: string) => string;
    /** Called when a request has to wait (logging, metrics). Errors thrown here are ignored. */
    onThrottle?: (key: string, delayMs: number) => void;
    /**
     * Priority of the REQUEST listener. Default 6: after CacheSubscriber (10) and
     * DeduplicationSubscriber (8), so a cache hit or a shared call never uses the budget,
     * and before CircuitBreakerSubscriber (5), so a refused call never counts as a server failure.
     */
    priority?: number;
}

/** How often a waiting request checks that nobody cancelled it (ms). */
const CANCEL_POLL_MS = 50;

/**
 * Client-side rate limit (sliding window, one budget per host). Opt-in: never registered by the library.
 *
 * Each request reserves a slot, in arrival order:
 * - slot available now      → the request goes on immediately
 * - slot available later    → the request waits for it, if the wait is <= maxWaitMs
 * - wait longer than allowed → the request is refused with RateLimitError, nothing is reserved
 *
 * The limit counts requests, not retry attempts: the retries of one request are not throttled.
 */
export class RateLimitSubscriber implements EventSubscriberInterface {
    /** Granted slot times per key, ascending, at most `limit` entries. */
    private readonly slots = new Map<string, number[]>();

    private readonly limit: number;
    private readonly intervalMs: number;
    private readonly maxWaitMs: number;
    private readonly keyGenerator: (url: string) => string;
    private readonly onThrottle?: RateLimitSubscriberOptions['onThrottle'];
    private readonly priority: number;

    constructor(options: RateLimitSubscriberOptions = {}) {
        this.limit = Math.max(1, Math.floor(options.limit ?? 10));
        this.intervalMs = Math.max(1, options.intervalMs ?? 1000);
        this.maxWaitMs = Math.max(0, options.maxWaitMs ?? 30_000);
        this.keyGenerator = options.keyGenerator ?? ((url) => new URL(url).origin);
        this.onThrottle = options.onThrottle;
        this.priority = options.priority ?? 6;
    }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: this.priority },
        };
    }

    /** Forgets the slots of one key, or of every key when none is given. */
    reset(key?: string): void {
        if (key === undefined) this.slots.clear();
        else this.slots.delete(key);
    }

    async onRequest(event: FetchRequestEvent): Promise<void> {
        const url = String(event.getUrl());
        let key: string;
        try { key = this.keyGenerator(url); } catch { return; } // relative/invalid URL: not our business

        const delay = this.reserve(key, Date.now());
        if (delay === null) {
            return event.reject(new RateLimitError(url, key, this.nextFreeIn(key, Date.now())));
        }
        if (delay === 0) return;

        try { this.onThrottle?.(key, delay); } catch { /* observer errors never break a request */ }

        const request = event.getRequest();
        const signal = request.getFetchRequestOptions().signal ?? undefined;
        await this.waitFor(delay, request, signal);

        if (request.isCancelled || signal?.aborted) {
            event.reject(new HttpFetchError("Request was cancelled by user", url));
        }
    }

    /**
     * Reserves the next slot for `key`.
     * Returns the delay to wait (0 = now), or null when the delay exceeds maxWaitMs (nothing reserved).
     */
    private reserve(key: string, now: number): number | null {
        const times = this.slots.get(key) ?? [];
        // Only the last `limit` slots matter; older ones are expired or irrelevant.
        const full = times.length >= this.limit;
        let slot = now;
        if (full) slot = Math.max(slot, times[times.length - this.limit]! + this.intervalMs);
        if (times.length > 0) slot = Math.max(slot, times[times.length - 1]!); // keep arrival order

        const delay = slot - now;
        if (delay > this.maxWaitMs) return null;

        times.push(slot);
        if (times.length > this.limit) times.shift();
        this.slots.set(key, times);
        this.purgeExpired(now);
        return delay;
    }

    /** Delay before a request could be accepted, for the RateLimitError (never reserves). */
    private nextFreeIn(key: string, now: number): number {
        const times = this.slots.get(key) ?? [];
        if (times.length < this.limit) return 0;
        const slot = Math.max(now, times[times.length - this.limit]! + this.intervalMs, times[times.length - 1]!);
        return slot - now;
    }

    /** Keeps the map small when many different hosts are called. */
    private purgeExpired(now: number): void {
        if (this.slots.size < 100) return;
        for (const [key, times] of this.slots) {
            if (times[times.length - 1]! <= now - this.intervalMs) this.slots.delete(key);
        }
    }

    /** Sleeps `ms`, waking up early when the request is cancelled or its signal aborted. */
    private async waitFor(ms: number, request: FetchRequestInterface, signal?: AbortSignal): Promise<void> {
        const end = Date.now() + ms;
        for (;;) {
            if (request.isCancelled || signal?.aborted) return;
            const left = end - Date.now();
            if (left <= 0) return;
            await new Promise<void>((resolve) => {
                const done = () => { clearTimeout(id); signal?.removeEventListener('abort', done); resolve(); };
                const id = setTimeout(done, Math.min(left, CANCEL_POLL_MS));
                signal?.addEventListener('abort', done, { once: true });
            });
        }
    }
}
