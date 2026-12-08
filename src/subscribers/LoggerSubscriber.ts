/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 *
 * For more information, please feel free to contact the author.
 */
//src/subscribers/LoggerSubscriber.ts
import type { EventSubscriberInterface } from "@wlindabla/event_dispatcher";
import {
    FetchBeforeSendEvent, FetchRequestEvent, HttpClientEvents, TerminateEvent
} from "../events";
import type { FetchRequestInterface } from "../contracts";

/** Minimal logger: `console` and most loggers (pino, winston…) fit. */
export interface LoggerLike {
    info(message: string, context?: Record<string, unknown>): void;
    error(message: string, context?: Record<string, unknown>): void;
}

/**
 * Logs one line per request when it is sent and one when it ends (status, duration, error).
 * Headers and bodies are never logged. Opt-in: never registered by the library.
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class LoggerSubscriber implements EventSubscriberInterface {
    private readonly startedAt = new WeakMap<FetchRequestInterface, number>();

    constructor(private readonly logger: LoggerLike = console) { }

    getSubscribedEvents() {
        return {
            [HttpClientEvents.REQUEST]: { listener: 'onRequest', priority: 1000 },
            [HttpClientEvents.BEFORE_SEND]: { listener: 'onBeforeSend', priority: -1000 },
            [HttpClientEvents.TERMINATE]: { listener: 'onTerminate', priority: -1000 },
        };
    }

    onRequest(event: FetchRequestEvent): void {
        this.startedAt.set(event.getRequest(), Date.now());
    }

    onBeforeSend(event: FetchBeforeSendEvent): void {
        const method = event.getRequest().getFetchRequestOptions().methodSend ?? 'GET';
        this.logger.info(`→ ${method} ${String(event.getUrl())}`);
    }

    onTerminate(event: TerminateEvent): void {
        const request = event.getRequest();
        const start = this.startedAt.get(request);
        const ms = start === undefined ? undefined : Date.now() - start;
        const options = request.getFetchRequestOptions();
        const label = `${options.methodSend ?? 'GET'} ${String(options.url)}`;
        const error = event.getError();

        if (error) {
            this.logger.error(`✗ ${label} — ${error.message}`, { ms });
            return;
        }
        const status = (event.getResponse() as { statusCode?: number } | null)?.statusCode;
        this.logger.info(`← ${status ?? '?'} ${label}`, { ms });
    }
}
