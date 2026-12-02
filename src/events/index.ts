/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 * Phone: +229 0167 25 18 86
 * LinkedIn: https://www.linkedin.com/in/internationales-web-services-120520193/
 * Github: https://github.com/Agbokoudjo/form_validator
 * Company: INTERNATIONALES WEB APPS & SERVICES
 *
 * For more information, please feel free to contact the author.
 */

import {
    ResponseInterface,
    FetchResponseInterface,
    FetchRequestInterface
} from "../contracts";

import { BaseEvent } from "@wlindabla/event_dispatcher";

import {
    RequestType ,
    EventTargetRequest,
    EventTargetType,
    FetchRequestOptions
} from "../types";

/**
 * Interface for events that can carry a response
 */
export interface ResponseEventInterface {
    /**
     * Returns the response object.
     */
    getResponse(): ResponseInterface | null;

    /**
     * Sets a response and stops event propagation.
     */
    setResponse(response: ResponseInterface | null): void;

    /**
     * Returns whether a response was set.
     */
    hasResponse(): boolean;
}

/**
 * HTTP Client event names - following Symfony naming convention
 */
export class HttpClientEvents {
    /**
     * Dispatched before sending the request
     * Listeners can modify the request or set a response to prevent sending
     */
    public static readonly REQUEST = "http_client.request";

    /**
     * Dispatched just before the fetch call
     * Last chance to modify request options
     */
    public static readonly BEFORE_SEND = "http_client.before_send";

    /**
     * Dispatched when receiving a response
     * Listeners can modify the response
     */
    public static readonly RESPONSE = "http_client.response";

    /**
     * Dispatched when an error occurs during the request
     */
    public static readonly ERROR = "http_client.error";

    /**
     * Dispatched after the response is processed (success or error)
     */
    public static readonly TERMINATE = "http_client.terminate";
}


/**
 * Base class for all HTTP events
 * Inspired by Symfony's KernelEvent
 * 
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export abstract class HttpEvent extends BaseEvent {
    private _defaultPrevented: boolean = false;

    /**
     * @param request - The Request object
     * @param requestType - Type of request (MAIN or SUB)
     */
    protected constructor(
        private readonly request: FetchRequestInterface,
        private readonly requestType: RequestType = RequestType.MAIN
    ) {
        super();
    }

    /**
     * Returns the request being processed
     */
    public getRequest(): FetchRequestInterface {
        return this.request;
    }

    /**
     * Returns the request type
     */
    public getRequestType(): RequestType {
        return this.requestType;
    }

    /**
     * Checks if this is a main request
     */
    public isMainRequest(): boolean {
        return this.requestType === RequestType.MAIN;
    }

    /**
     * Checks if this is a sub request
     */
    public isSubRequest(): boolean {
        return this.requestType === RequestType.SUB;
    }

    /**
     * Prevents the default action
     */
    public preventDefault(): void {
        this._defaultPrevented = true;
    }

    /**
     * Returns whether the default action was prevented
     */
    public isDefaultPrevented(): boolean {
        return this._defaultPrevented;
    }

    /**
     * Getter for backward compatibility
     */
    public get defaultPrevented(): boolean {
        return this._defaultPrevented;
    }

    /**
     * Setter for backward compatibility
     */
    public set defaultPrevented(value: boolean) {
        this._defaultPrevented = value;
    }
}

/**
 * Event dispatched at the beginning of request processing
 * Allows listeners to create a response before the request is sent
 */
export abstract class RequestEvent extends HttpEvent implements ResponseEventInterface {
    private response: ResponseInterface | null = null;
    private readonly eventTarget: EventTargetRequest;

    private readonly customOptions: Record<string, any>;

    constructor(
        request: FetchRequestInterface,
        requestType: RequestType = RequestType.MAIN,
        eventTarget?: EventTargetRequest,
        customOptions?: Record<string, any> 
    ) {
        super(request, requestType);
        this.eventTarget = eventTarget || {
            type: EventTargetType.UNKNOWN,
            instance: null
        };
        this.customOptions = customOptions || {};
    }

    /**
     * Returns the response object
     */
    public getResponse(): ResponseInterface | null {
        return this.response;
    }

    /**
     * Sets a response and stops event propagation
     */
    public  setResponse(response: ResponseInterface | null): void {
        this.response = response;
        if (response) {
            this.stopPropagation();
        }
    }

    /**
     * Returns whether a response was set
     */
    public hasResponse(): boolean {
        return this.response !== null;
    }

    /**
     * Returns the event target
     */
    public getEventTarget(): EventTargetRequest {
        return this.eventTarget;
    }

    /**
     * Returns custom options
     */
    public getCustomOptions(): Record<string, any> {
        return this.customOptions;
    }

    /**
     * Returns a custom option value
     */
    public getCustomOption<T = any>(key: string, defaultValue?: T): T | undefined {
        return this.customOptions[key] ?? defaultValue;
    }
}

/**
 * Event dispatched just before making the fetch call
 * Allows modification of fetch options and URL
 */
export class FetchRequestEvent extends RequestEvent {
    private _url: string | URL;
    private _fetchOptions: FetchRequestOptions;
    private readonly resolvePromise: (value: unknown) => void;
    private readonly rejectPromise: (reason?: any) => void;

    constructor(
        request: FetchRequestInterface,
        url: string | URL,
        fetchOptions: FetchRequestOptions ,
        resolvePromise: (value: unknown) => void,
        rejectPromise: (reason?: any) => void,
        requestType: RequestType = RequestType.MAIN,
        eventTarget?: EventTargetRequest,
        customOptions?: Record<string, any>
    ) {
        super(request, requestType, eventTarget, customOptions);
        this._url = url;
        this._fetchOptions = { ...fetchOptions };
        this.resolvePromise = resolvePromise;
        this.rejectPromise = rejectPromise;
    }

    /**
     * Returns the URL to fetch
     */
    public getUrl(): string | URL {
        return this._url;
    }

    /**
     * Sets the URL to fetch
     */
    public setUrl(url: string | URL): void {
        this._url = url;
    }

    /**
     * Returns the fetch options
     */
    public getFetchOptions():FetchRequestOptions {
        return this._fetchOptions;
    }

    /**
     * Sets the fetch options
     */
    public setFetchOptions(options: FetchRequestOptions): void {
        this._fetchOptions = { ...options };
    }

    /**
     * Short-circuits the request by resolving it with a provided value,
     * bypassing the actual fetch call entirely.
     * 
     * This method is intentionally available ONLY on {@link FetchRequestEvent} (REQUEST phase),
     * not on {@link FetchBeforeSendEvent} (BEFORE_SEND phase).
     * 
     * Typical use cases: cache hit, mock response, feature flag bypass.
     * 
     * Calling this also stops event propagation.
     */
    public resolve(value: unknown): void {
        // Short-circuit as documented: handle() waits for this resolution instead of fetching.
        this.preventDefault();
        this.resolvePromise(value);
        this.stopPropagation();
    }

    /**
     * Short-circuits the request by rejecting it with an error.
     * 
     * This method is intentionally available ONLY on {@link FetchRequestEvent} (REQUEST phase),
     * not on {@link FetchBeforeSendEvent} (BEFORE_SEND phase).
     * 
     * Calling this also stops event propagation.
     */
    public reject(reason?: any): void {
        this.preventDefault();
        this.rejectPromise(reason);
        this.stopPropagation();
    }
}

/**
 * Event dispatched just before the actual fetch call is made.
 * This is the last chance to modify request options (headers, body, etc.).
 * 
 * Unlike {@link FetchRequestEvent}, this event does NOT allow short-circuiting
 * the request via resolve()/reject(). Its sole purpose is technical modification
 * of fetch options.
 * 
 * Typical use cases:
 * - Injecting authentication headers (Bearer token, API key)
 * - Adding CSRF tokens
 * - Modifying request body encoding
 * 
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class FetchBeforeSendEvent extends RequestEvent {
    private _url: string | URL;
    private _fetchOptions: FetchRequestOptions;

    constructor(
        request: FetchRequestInterface,
        url: string | URL,
        fetchOptions: FetchRequestOptions,
        requestType: RequestType = RequestType.MAIN,
        eventTarget?: EventTargetRequest,
        customOptions?: Record<string, any>
    ) {
        super(request, requestType, eventTarget, customOptions);
        this._url = url;
        this._fetchOptions = { ...fetchOptions };
    }

    /**
     * Returns the URL that will be fetched.
     */
    public getUrl(): string | URL {
        return this._url;
    }

    /**
     * Overrides the URL just before the fetch call.
     * Useful for environment-based URL rewriting (e.g., dev vs prod).
     */
    public setUrl(url: string | URL): void {
        this._url = url;
    }

    /**
     * Returns the current fetch options.
     */
    public getFetchOptions(): FetchRequestOptions {
        return this._fetchOptions;
    }

    /**
     * Replaces fetch options entirely.
     */
    public setFetchOptions(options: FetchRequestOptions): void {
        this._fetchOptions = { ...options };
    }

    /**
     * Merges additional options into the existing fetch options.
     * Headers are deep-merged to avoid overwriting existing ones.
     * 
     * This is the primary method listeners should use on BEFORE_SEND.
     * 
     * @example
     * ```typescript
     * dispatcher.addListener(HttpClientEvents.BEFORE_SEND, (event: FetchBeforeSendEvent) => {
     *   event.mergeFetchOptions({
     *     headers: { 'Authorization': `Bearer ${token}` }
     *   });
     * });
     * ```
     */
    public mergeFetchOptions(options: Partial<FetchRequestOptions>): void {
        this._fetchOptions = {
            ...this._fetchOptions,
            ...options,
            headers: {
                ...headersToRecord(this._fetchOptions.headers),
                ...headersToRecord(options.headers)
            }
        };
    }
}

/** Plain-object view of any HeadersInit (Headers instance, tuples or record). */
function headersToRecord(headers?: HeadersInit): Record<string, string> {
    if (!headers) return {};
    if (typeof Headers !== 'undefined' && headers instanceof Headers) return Object.fromEntries(headers.entries());
    if (Array.isArray(headers)) return Object.fromEntries(headers);
    return { ...(headers as Record<string, string>) };
}

/**
 * Event dispatched when an error occurs during the request
 * Allows listeners to handle or transform errors
 */
export class FetchRequestErrorEvent extends RequestEvent {
    private _error: Error;
    private recovered: boolean = false;

    constructor(
        request: FetchRequestInterface,
        error: Error,
        requestType: RequestType = RequestType.MAIN,
        eventTarget?: EventTargetRequest,
        customOptions?: Record<string, any>
    ) {
        super(request, requestType, eventTarget, customOptions);
        this._error = error;
    }

    /**
     * Returns the error
     */
    public getError(): Error {
        return this._error;
    }

    /**
     * Sets a new error
     */
    public setError(error: Error): void {
        this._error = error;
    }

    /**
     * Marks the error as recovered by setting a response
     * This will prevent the error from being thrown
     */
    public override setResponse(response: ResponseInterface | null): void {
        if (response) {
            this.recovered = true;
        }
        super.setResponse(response);
    }

    /**
     * Returns whether the error was recovered
     */
    public isRecovered(): boolean {
        return this.recovered;
    }
}

/**
 * Event dispatched when a response is received
 * Allows modification of the response before it's returned
 */
export class FetchResponseEvent extends HttpEvent {
    private fetchResponse: FetchResponseInterface;

    constructor(
        request: FetchRequestInterface,
        fetchResponse: FetchResponseInterface,
        requestType: RequestType = RequestType.MAIN,
        private readonly eventTarget?: EventTargetRequest,
        private readonly customOptions?: Record<string, any>
    ) {
        super(request, requestType);
        this.fetchResponse = fetchResponse;
    }

    /**
     * Returns the response
     */
    public getResponse(): FetchResponseInterface {
        return this.fetchResponse;
    }

    /**
     * Sets the response
     */
    public setResponse(response: FetchResponseInterface): void {
        this.fetchResponse = response;
    }

    /**
     * Returns the event target
     */
    public getEventTarget(): EventTargetRequest | undefined {
        return this.eventTarget;
    }

    /**
     * Returns custom options
     */
    public getCustomOptions(): Record<string, any> | undefined {
        return this.customOptions;
    }

    /**
     * Returns a custom option value
     */
    public getCustomOption<T = any>(key: string, defaultValue?: T): T | undefined {
        return this.customOptions?.[key] ?? defaultValue;
    }
}


/**
 * Event dispatched after the response has been sent
 * Useful for cleanup, logging, metrics, etc.
 */
export class TerminateEvent extends HttpEvent {
    constructor(
        request: FetchRequestInterface,
        private readonly response: ResponseInterface | null,
        private readonly error: Error | null = null,
        requestType: RequestType = RequestType.MAIN,
        private readonly eventTarget?: EventTargetRequest,
        private readonly customOptions?: Record<string, any>
    ) {
        super(request, requestType);
    }

    /**
     * Returns the response (may be null if an error occurred)
     */
    public getResponse(): ResponseInterface | null {
        return this.response;
    }

    /**
     * Returns the error (if any)
     */
    public getError(): Error | null {
        return this.error;
    }

    /**
     * Returns whether the request was successful
     */
    public isSuccessful(): boolean {
        return this.error === null && this.response !== null;
    }

    /**
     * Returns the event target
     */
    public getEventTarget(): EventTargetRequest | undefined {
        return this.eventTarget;
    }

    /**
     * Returns custom options
     */
    public getCustomOptions(): Record<string, any> | undefined {
        return this.customOptions;
    }
}