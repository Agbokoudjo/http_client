/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */

//src/retry/GenericRetryStrategy.ts
import type { RetryContext, RetryStrategyInterface } from "../types";

/** Same defaults as Symfony's GenericRetryStrategy. */
export const DEFAULT_RETRY_STATUS_CODES: readonly number[] =
    [423, 425, 429, 500, 502, 503, 504, 507, 510];

export interface GenericRetryStrategyOptions {
    /** HTTP status codes that trigger a retry. Default: 423, 425, 429, 500, 502, 503, 504, 507, 510. */
    statusCodes?: readonly number[];
    /** Delay before the first retry, in ms. Default 1000. */
    delayMs?: number;
    /** Each retry waits `multiplier` times longer than the previous one. Default 2. */
    multiplier?: number;
    /** Upper bound of a delay, in ms (0 = no limit). Default 0. */
    maxDelayMs?: number;
    /** Random variation of the delay, from 0 (none) to 1 (±100%). Default 0.1. */
    jitter?: number;
    /** Honour the `Retry-After` response header (seconds or HTTP date). Default true. */
    respectRetryAfter?: boolean;
    /** Retry timeouts, network and unexpected errors. Default true. */
    retryOnError?: boolean;
    /** Random source in [0,1), injectable for tests. Default Math.random. */
    random?: () => number;
}

/**
 * Exponential back-off with jitter and Retry-After support.
 *
 * ```ts
 * safeFetch({ url, retryCount: 5, retryStrategy: new GenericRetryStrategy({ delayMs: 500, maxDelayMs: 10_000 }) });
 * ```
 */
export class GenericRetryStrategy implements RetryStrategyInterface {
    private readonly statusCodes: ReadonlySet<number>;
    private readonly delayMs: number;
    private readonly multiplier: number;
    private readonly maxDelayMs: number;
    private readonly jitter: number;
    private readonly respectRetryAfter: boolean;
    private readonly retryOnError: boolean;
    private readonly random: () => number;

    constructor(options: GenericRetryStrategyOptions = {}) {
        this.statusCodes = new Set(options.statusCodes ?? DEFAULT_RETRY_STATUS_CODES);
        this.delayMs = Math.max(0, options.delayMs ?? 1000);
        this.multiplier = Math.max(1, options.multiplier ?? 2);
        this.maxDelayMs = Math.max(0, options.maxDelayMs ?? 0);
        this.jitter = Math.min(1, Math.max(0, options.jitter ?? 0.1));
        this.respectRetryAfter = options.respectRetryAfter ?? true;
        this.retryOnError = options.retryOnError ?? true;
        this.random = options.random ?? Math.random;
    }

    shouldRetry(context: RetryContext): boolean {
        if (context.reason === 'status') {
            return context.response !== undefined && this.statusCodes.has(context.response.status);
        }
        return this.retryOnError;
    }

    getDelay(context: RetryContext): number {
        const retryAfter = this.respectRetryAfter ? parseRetryAfter(context.response) : null;

        let delay = retryAfter ?? this.delayMs * Math.pow(this.multiplier, Math.max(0, context.attempt - 1));

        if (retryAfter === null && this.jitter > 0) {
            delay += delay * this.jitter * (this.random() * 2 - 1);
        }
        if (this.maxDelayMs > 0) delay = Math.min(delay, this.maxDelayMs);

        return Math.max(0, Math.round(delay));
    }
}

/** Retry-After in ms, or null when absent/invalid. */
export function parseRetryAfter(response: Response | undefined, now: number = Date.now()): number | null {
    const raw = response?.headers?.get('retry-after')?.trim();
    if (!raw) return null;

    if (/^\d+$/.test(raw)) return Number(raw) * 1000;

    const date = Date.parse(raw);
    return Number.isNaN(date) ? null : Math.max(0, date - now);
}
