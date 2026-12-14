/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/CircuitBreakerSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import {
    FetchRequestErrorEvent, FetchRequestEvent, FetchResponseEvent, HttpClientEvents, TerminateEvent
} from "../events";
import type { FetchRequestInterface } from "../contracts";
import { HttpFetchError,CircuitOpenError } from "../exceptions";

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerSubscriberOptions {
    /** Consecutive failures that open the circuit. Default 5. */
    failureThreshold?: number;
    /** How long the circuit stays open before one trial call is allowed (ms). Default 30000. */
    resetTimeoutMs?: number;
    /** Priority of the REQUEST listener. Default 5 (after CacheSubscriber, so a cache hit is never blocked). */
    priority?: number;
}

interface Circuit {
    state: CircuitState;
    failures: number;
    openedAt: number;
    probing: boolean;
}

interface InFlight {
    key: string;
    probe: boolean;
    settled: boolean;
}

/**
 * Circuit breaker per host. Opt-in: never registered by the library.
 *
 * closed → N consecutive failures → open (calls refused at once, no network)
 * open → after resetTimeoutMs → half-open (ONE trial call) → success: closed / failure: open
 *
 * Failures = responses matching `isFailureStatus`, timeouts and network errors.
 * Not failures: a cancellation by the caller, 4xx responses, errors raised by other listeners.
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class CircuitBreakerSubscriber implements EventSubscriberInterface {
    private readonly circuits = new Map<string, Circuit>();
    private readonly inFlight = new WeakMap<FetchRequestInterface, InFlight>();

    private readonly failureThreshold: number;
    private readonly resetTimeoutMs: number;
    private readonly isFailureStatus: (status: number) => boolean;
    private readonly keyGenerator: (url: string) => string;
    private readonly onStateChange?: (key: string, from: CircuitState, to: CircuitState) => void ;
    private readonly priority: number;

    /**
     * 
     * @param options  CircuitBreakerSubscriberOptions
     * @param __keyGenerator  Circuit identity. Default: the URL origin (one circuit per host).
     * @param __isFailureStatus   Which responses count as a failure. Default: status >= 500. 
     * @param __onStateChange Called on every state change (logging, metrics). Errors thrown here are ignored.
     */
    constructor(
        options: CircuitBreakerSubscriberOptions = {},
        __keyGenerator?: (url: string) => string,
        __isFailureStatus?: (status: number) => boolean,
        __onStateChange?: (key: string, from: CircuitState, to: CircuitState) => void
        ) {
        this.failureThreshold = Math.max(1, options.failureThreshold ?? 5);
        this.resetTimeoutMs = Math.max(0, options.resetTimeoutMs ?? 30_000);
        this.isFailureStatus =__isFailureStatus ?? ((s) => s >= 500);
        this.keyGenerator =__keyGenerator ?? ((url) => new URL(url).origin);
        this.onStateChange = __onStateChange;
        this.priority = options.priority ?? 5;
    }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: this.priority },
            [HttpClientEvents.RESPONSE]: { listener: 'onResponse' },
            [HttpClientEvents.ERROR]: { listener: 'onError' },
            [HttpClientEvents.TERMINATE]: { listener: 'onTerminate' },
        };
    }

    /** Current state of a circuit (for dashboards and tests). */
    getState(key: string): CircuitState {
        return this.circuits.get(key)?.state ?? 'closed';
    }

    /** Forces a circuit back to closed. */
    reset(key: string): void {
        const circuit = this.circuits.get(key);
        if (circuit) this.transition(key, circuit, 'closed');
    }

    onRequest(event: FetchRequestEvent): void {
        const url = String(event.getUrl());
        let key: string;
        try { key = this.keyGenerator(url); } catch { return; } // relative/invalid URL: not our business

        const circuit = this.circuit(key);
        const now = Date.now();

        if (circuit.state === 'open') {
            const elapsed = now - circuit.openedAt;
            if (elapsed < this.resetTimeoutMs) {
                return event.reject(new CircuitOpenError(url, key, this.resetTimeoutMs - elapsed));
            }
            this.transition(key, circuit, 'half-open');
        }

        if (circuit.state === 'half-open') {
            if (circuit.probing) {
                return event.reject(new CircuitOpenError(url, key, this.resetTimeoutMs));
            }
            circuit.probing = true;
            this.inFlight.set(event.getRequest(), { key, probe: true, settled: false });
            return;
        }

        this.inFlight.set(event.getRequest(), { key, probe: false, settled: false });
    }

    onResponse(event: FetchResponseEvent): void {
        const flight = this.inFlight.get(event.getRequest());
        if (!flight || flight.settled) return;

        if (this.isFailureStatus(event.getResponse().statusCode)) this.recordFailure(flight);
        else this.recordSuccess(flight);
    }

    onError(event: FetchRequestErrorEvent): void {
        const request = event.getRequest();
        const flight = this.inFlight.get(request);
        if (!flight || flight.settled) return;

        const error = event.getError();
        const cancelled = request.getFetchRequestOptions().signal?.aborted === true;

        // Only transport failures (timeout, network) say something about the server.
        if (error instanceof HttpFetchError && !(error instanceof CircuitOpenError) && !cancelled) {
            this.recordFailure(flight);
        }
    }

    /** A trial call that ended without any verdict must not keep the circuit half-open forever. */
    onTerminate(event: TerminateEvent): void {
        const flight = this.inFlight.get(event.getRequest());
        if (!flight) return;

        if (flight.probe && !flight.settled) {
            const circuit = this.circuits.get(flight.key);
            if (circuit) circuit.probing = false;
        }
        this.inFlight.delete(event.getRequest());
    }

    private recordSuccess(flight: InFlight): void {
        flight.settled = true;
        const circuit = this.circuit(flight.key);
        circuit.failures = 0;
        circuit.probing = false;
        if (circuit.state !== 'closed') this.transition(flight.key, circuit, 'closed');
    }

    private recordFailure(flight: InFlight): void {
        flight.settled = true;
        const circuit = this.circuit(flight.key);
        circuit.probing = false;
        circuit.failures++;

        if (circuit.state === 'half-open' || circuit.failures >= this.failureThreshold) {
            circuit.openedAt = Date.now();
            if (circuit.state !== 'open') this.transition(flight.key, circuit, 'open');
        }
    }

    private circuit(key: string): Circuit {
        let circuit = this.circuits.get(key);
        if (!circuit) {
            circuit = { state: 'closed', failures: 0, openedAt: 0, probing: false };
            this.circuits.set(key, circuit);
        }
        return circuit;
    }

    private transition(key: string, circuit: Circuit, to: CircuitState): void {
        const from = circuit.state;
        circuit.state = to;
        if (to === 'closed') { circuit.failures = 0; circuit.probing = false; }
        try { this.onStateChange?.(key, from, to); } catch { /* observer errors are ignored */ }
    }
}
