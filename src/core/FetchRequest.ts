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

//src/core/FetchRequest.ts
import {
    EventTargetRequest,
    FetchRequestOptions,
    HttpResponseType,
    ResponseTypeMap,
    RequestType,
    HttpMethod,
    RetryContext,
    RetryReason
} from "../types";

import {
    FetchResponseInterface,
    FetchDelegateInterface,
    FetchRequestInterface
} from "../contracts";

import {
    isServerError,
    mapStatusToResponseType
} from "../utils"
 
import {
    parseHttpErrorResponse,
    responseTypeHandle
} from "./FetchResponse";

import {
    EventDispatcherInterface
} from "@wlindabla/event_dispatcher";

import {
    FetchRequestErrorEvent,
    FetchRequestEvent,
     FetchResponseEvent,
     HttpClientEvents,
     TerminateEvent,
    FetchBeforeSendEvent,
 } from "../events";
import { DefaultFetchDelegate } from "./DefaultFetchDelegate";

import { HttpRedirectResponseError } from "../exceptions";

/**
 * Provides flexible methods for requesting HTTP resources synchronously or asynchronously.
 *
 * @author AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 */
export class FetchRequest implements FetchRequestInterface {
    private _abortController: AbortController | null = null;
    private _isCancelled: boolean = false;
    private _resolveRequestPromise: (value: unknown) => void = () => { };
    private _rejectRequestPromise: (reason?: any) => void = () => { };
    private readonly fetchDelegate: FetchDelegateInterface;
    
    public constructor(
        _fetchDelegate: FetchDelegateInterface|undefined=undefined,
        private readonly eventDispatcher: EventDispatcherInterface,
        private _fetchRequestOptions: FetchRequestOptions,
        private readonly requestType: RequestType = RequestType.MAIN,
        private readonly eventTarget?: EventTargetRequest
    ) { 
        this.fetchDelegate = _fetchDelegate ?? new DefaultFetchDelegate()
        this._abortController = new AbortController();
    }


    async handle(): Promise<FetchResponseInterface> {
        if (this._isCancelled) {
            throw new HttpFetchError("Request was cancelled", this._fetchRequestOptions.url);
        }

        this.fetchDelegate.prepareRequest(this);

        let fetchResponse: FetchResponseInterface | undefined;
        let error: Error | null = null;

        try {
            const requestEvent = await this.dispatchRequestEvent(); // Phase 1: REQUEST - Allows interception before sending

            this.fetchDelegate.requestStarted(this);
            
             if (requestEvent.getUrl() !== this._fetchRequestOptions.url) {
                this._fetchRequestOptions.url = requestEvent.getUrl();
            }

            if (requestEvent.hasResponse()) { // If a listener has already provided a response, the request is not made
                fetchResponse = requestEvent.getResponse() as FetchResponseInterface;
            } else {
                const beforeSendEvent = await this.dispatchBeforeSendEvent();  // Phase 2: BEFORE_SEND - Last chance to modify the request

                if (beforeSendEvent.hasResponse()) {
                    fetchResponse = beforeSendEvent.getResponse() as FetchResponseInterface;
                } else {
                    if (this._abortController) {
                        this._fetchRequestOptions.signal = this._abortController.signal;
                    }

                    fetchResponse = await safeFetch(this._fetchRequestOptions);
                }
            }

            fetchResponse = await this.dispatchResponseEvent(fetchResponse); // Phase 3: RESPONSE - Response Processing

            return fetchResponse;

        } catch (err) {
            error = err as Error;
            const errorEvent = await this.dispatchErrorEvent(error);  // Phase 4: ERROR - Error Handling
            if (errorEvent.isRecovered() && errorEvent.hasResponse()) {
                fetchResponse = errorEvent.getResponse() as FetchResponseInterface;
                error = null;
            } else {
                if (this.willDelegateErrorHandling(errorEvent)) {
                    this.fetchDelegate.requestErrored(this, error);
                }
                throw error;
            }

            return fetchResponse!;

        } finally {
            await this.dispatchTerminateEvent(fetchResponse ?? null, error);  // Phase 5: TERMINATE - Always called
            this.fetchDelegate.requestFinished(this);
        }
    }
    
    public set fetchRequestOptions(_fetchRequestOptions:FetchRequestOptions){
        this._fetchRequestOptions = _fetchRequestOptions;
    }

    public getFetchRequestOptions(): FetchRequestOptions{
        return this._fetchRequestOptions ;
    }

    public set data(_data:unknown){
        this._fetchRequestOptions.data = _data;
    }

    set headers(value: HeadersInit) {
        this._fetchRequestOptions.headers = value;
    }

    get method():HttpMethod {
        return this._fetchRequestOptions.methodSend ?? "GET"
    }

    get url(): string | URL { return this._fetchRequestOptions.url; }

    /**
      * Phase 1: REQUEST Event
      */
    private async dispatchRequestEvent(): Promise<FetchRequestEvent> {
        const requestInterception = new Promise((resolve, reject) => {
            this._resolveRequestPromise = resolve;
            this._rejectRequestPromise = reject;
        });
        // cancel() peut rejeter cette promesse alors que personne ne l'attend
        // (REQUEST sans preventDefault) : on évite l'unhandledRejection.
        // Le `await requestInterception` plus bas rejette toujours normalement.
        requestInterception.catch(() => { });

        const event = await this.eventDispatcher.dispatchAsync(
            new FetchRequestEvent(
                this,
                this._fetchRequestOptions.url,
                this._fetchRequestOptions,
                this._resolveRequestPromise,
                this._rejectRequestPromise,
                this.requestType,
                this.eventTarget,
                {
                    cancelable: true
                }
            ),
            HttpClientEvents.REQUEST
        );

        // If preventDefault() has been called, wait for manual resolution
        if (event.isDefaultPrevented()) {
            const resolved = await requestInterception;
            // resolve(response) short-circuits the fetch with that response;
            // resolve() with no value simply lets the request continue.
            if (resolved !== undefined && resolved !== null) {
                event.setResponse(resolved as FetchResponseInterface);
            }
        }
        return event;
    }

    /**
     * Phase 2: BEFORE_SEND Event
     * 
     * Dispatches a {@link FetchBeforeSendEvent} instead of {@link FetchRequestEvent}.
     * This enforces the semantic distinction: listeners on BEFORE_SEND can only
     * modify fetch options, they cannot short-circuit the request via resolve()/reject().
     */
    private async dispatchBeforeSendEvent(): Promise<FetchBeforeSendEvent> {
        const originalUrl = this._fetchRequestOptions.url;
        const event = await this.eventDispatcher.dispatchAsync(
            new FetchBeforeSendEvent(
                this,
                originalUrl,
                // Listeners must see (and merge into) the headers that will really be sent.
                { ...this._fetchRequestOptions, headers: this._fetchRequestOptions.headers ?? DEFAULT_HEADERS },
                this.requestType,
                this.eventTarget
            ),
            HttpClientEvents.BEFORE_SEND
        );

        const options = event.getFetchOptions();
        this._fetchRequestOptions = {
            ...this._fetchRequestOptions,
            ...options,
            // setUrl() wins over the url carried by the options.
            url: event.getUrl() !== originalUrl ? event.getUrl() : options.url,
        };

        return event;
    }

    /**
     * Phase 3: RESPONSE Event
     */
    private async dispatchResponseEvent(
        fetchResponse: FetchResponseInterface
    ): Promise<FetchResponseInterface> {
        const event = await this.eventDispatcher.dispatchAsync(
            new FetchResponseEvent(
                this,
                fetchResponse,
                this.requestType,
                this.eventTarget,
                {
                    cancelable: true,
                    bubbles: true
                }
            ),
            HttpClientEvents.RESPONSE,
            {
                cancelable: true,
                bubbles: true
            }
        );

        // Vérifier si event.preventDefault() a été appelé
        if (event.isDefaultPrevented()) {
            this.fetchDelegate.requestPreventedHandlingResponse(this, event.getResponse());
        } else if (fetchResponse.succeeded || fetchResponse.serverInfo) {
            this.fetchDelegate.requestSucceededWithResponse(this, event.getResponse());
        } else {
            this.fetchDelegate.requestFailedWithResponse(this, event.getResponse());
        }

        return event.getResponse();
    }

    /**
     * Phase 4: ERROR Event
     */
    private async dispatchErrorEvent(error: Error): Promise<FetchRequestErrorEvent> {
        const event = await this.eventDispatcher.dispatchAsync(
            new FetchRequestErrorEvent(
                this,
                error,
                this.requestType,
                this.eventTarget,
                { cancelable: true }
            ),
            HttpClientEvents.ERROR,
            { cancelable: true }
        );

        return event;
    }

    /**
     * Phase 5: TERMINATE Event
     */
    private async dispatchTerminateEvent(
        response: FetchResponseInterface | null,
        error: Error | null
    ): Promise<void> {
        try {
            await this.eventDispatcher.dispatchAsync(
                new TerminateEvent(
                    this,
                    response,
                    error,
                    this.requestType,
                    this.eventTarget
                ),
                HttpClientEvents.TERMINATE
            );
        } catch {
            // TERMINATE runs once the outcome is settled: a failing listener
            // must not replace the response or the original error.
        }
    }

    /**
    * Determines whether the error should be delegated
    */
    private willDelegateErrorHandling(errorEvent: FetchRequestErrorEvent): boolean {
        return !errorEvent.isDefaultPrevented();
    }

    /**
     * Cancel the current request
     */
    public cancel(): void {
        if (!this._isCancelled && this._abortController) {
            this._isCancelled = true;
            this._abortController.abort();
            this._rejectRequestPromise(
                new HttpFetchError(
                    "Request was cancelled by user",
                    this._fetchRequestOptions.url  
                )
            );
        }
    }

    /**
     * Check if the request has been cancelled.
     */
    public get isCancelled(): boolean {
        return this._isCancelled;
    }


}

/**
 *
### **safeFetch Function**
The `safeFetch` function is an asynchronous utility for making HTTP requests with built-in timeout handling, retry attempts, and automatic response parsing.

### **Parameters**
| Parameter       | Type                                  | Default Value    | Description |
|----------------|--------------------------------------|-----------------|-------------|
| `url`          | `string | URL`                      | **Required**     | The API endpoint to send the request to. |
| `methodSend`   | `string`                             | `"GET"`          | The HTTP method (`GET`, `POST`, `PUT`, `DELETE`, etc.). |
| `data`         | `any`                                | `null`           | The data to send in the request body (supports JSON and FormData). |
| `optionsheaders` | `HeadersInit`                     | `{ 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }` | Custom headers for the request. |
| `timeout`      | `number`                             | `5000` (5 sec)   | The maximum time (in milliseconds) before the request is aborted. |
| `retryCount`   | `number`                             | `3`              | Number of times to retry the request if it fails. |
| `responseType` | `'json' | 'text' | 'blob' | 'arrayBuffer' | 'formData' | 'stream'` | `'json'`          | The expected response format. |

### **Return Value**
The function returns a `Promise` that resolves to the requested data in the specified `responseType`.

### **Function Workflow**
1. **FormData Handling**  
 - If `data` is an instance of `FormData`, it automatically manages headers.
 - The `"Content-Type"` header is **removed** to let the browser set it correctly.

2. **Headers Handling**  
 - If the headers are a `HeadersInit` object, they are converted to a mutable object using:  
   ```ts
   Object.fromEntries(new Headers(optionsheaders).entries());
   ```
 - This avoids `TypeScript` errors when modifying headers.

3. **Data Handling with `JSON.stringify`**  
 - When sending `JSON` data, the function **automatically converts it** using `JSON.stringify(data)`.  
 - **Important:** Do not manually stringify the data before passing it, to avoid double encoding.  
 - Example:  
   ```ts
   safeFetch({ url: "/api", methodSend: "POST", data: { name: "John" } });
   ```
   The function internally does:  
   ```ts
   JSON.stringify({ name: "John" });
   ```

4. **Request Timeout Handling**  
 - Uses `AbortController` to automatically cancel requests after `timeout` milliseconds.

5. **Retry Mechanism**  
 - If the request fails, the function retries up to `retryCount` times before throwing an error.

### **Example Usage**
```ts
const response = await safeFetch({
url: "https://api.example.com/data",
methodSend: "POST",
data: { username: "Alice" },
responseType: "json"
});

console.log(response); // Parsed JSON response
```

---
 */
export async function safeFetch<K extends HttpResponseType = "json">(
    fetchRequestOptions: FetchRequestOptions
): Promise<FetchResponseInterface<ResponseTypeMap[K]>> {

    let {
        url,
        methodSend = "GET",
        data = null,
        headers = DEFAULT_HEADERS,
        timeout = 45000,
        retryCount = 3,
        responseType = 'json' as K,
        retryOnStatusCode = false,
        retryMethods = DEFAULT_RETRY_METHODS,
        keepalive = false
    } = fetchRequestOptions;

    const isFormData = data instanceof FormData;
    const headers_request: HeadersInit = { ...headers };

    if (isFormData && headers_request instanceof Object) {
        delete (headers_request as Record<string, string>)["Content-Type"];
    }

    if (keepalive) {
        retryCount = 1;
        timeout = 0;
    }

    // retryCount = maximum number of attempts, always >= 1 (0 or 1 => a single attempt).
    retryCount = Number.isFinite(retryCount) ? Math.max(1, Math.floor(retryCount)) : 3;

    // Only replay methods that are safe to repeat; POST/PATCH need an explicit opt-in.
    const canRetry = retryMethods
        .map((m) => m.toUpperCase())
        .includes(String(methodSend).toUpperCase());
    const maxAttempts = canRetry ? retryCount : 1;

    const fetchParams: RequestInit = {
        ...fetchRequestOptions,
        method: methodSend,
        headers: headers_request,
        keepalive,
    };

    if (data && ["POST", "PUT", "PATCH"].includes(methodSend)) {
        fetchParams.body = isFormData ? data : JSON.stringify(data);
    }

    // Signal fourni par l'appelant (FetchRequest.cancel() ou l'utilisateur) :
    // il est propagé à CHAQUE tentative, en plus du timeout.
    const userSignal = fetchRequestOptions.signal ?? undefined;

    const retryStrategy = fetchRequestOptions.retryStrategy;
    const onRetry = fetchRequestOptions.onRetry;

    /**
     * Returns the delay (ms) before the next attempt, or null when the failure must not be retried.
     * Without a strategy the historical rules apply; with one, the strategy alone decides.
     */
    const planRetry = (context: RetryContext): number | null => {
        if (retryStrategy) {
            return retryStrategy.shouldRetry(context)
                ? Math.max(0, retryStrategy.getDelay(context))
                : null;
        }
        const n = context.attempt;
        switch (context.reason) {
            case 'status':
                return isServerError(context.response!.status) && retryOnStatusCode ? 500 * n : null;
            case 'timeout': return 0;
            case 'network': return 1000 * n;
            default: return 500 * n;
        }
    };

    const wait = async (context: RetryContext, delay: number): Promise<void> => {
        if (onRetry) {
            try { await onRetry({ ...context, delay }); } catch { /* a logging hook must not break the request */ }
        }
        await sleep(delay, userSignal);
    };

    for (let attempt = 0; attempt < maxAttempts; ++attempt) {
        const controller = new AbortController();
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const onUserAbort = () => controller.abort(userSignal?.reason);
        const base = { attempt: attempt + 1, maxAttempts, url, method: String(methodSend) };
        const isLastAttempt = attempt === maxAttempts - 1;

        if (userSignal) {
            if (userSignal.aborted) onUserAbort();
            else userSignal.addEventListener('abort', onUserAbort, { once: true });
        }

        if (!keepalive && timeout > 0) {
            timeoutId = setTimeout(() => controller.abort(), timeout);
        }
        fetchParams.signal = controller.signal;

        try {
            const response = await fetch(url, fetchParams);

            if (timeoutId) clearTimeout(timeoutId);

            const statusCode = response.status;
            const isErrror = mapStatusToResponseType(statusCode) === "error"

            if (isErrror) {
                const context: RetryContext = { ...base, reason: 'status', response };
                const delay = isLastAttempt ? null : planRetry(context);

                if (delay === null) {
                    return await parseHttpErrorResponse(response);
                }

                // Free the connection before waiting.
                void response.body?.cancel().catch(() => { });
                await wait(context, delay);

                continue;
            }

            return await responseTypeHandle(responseType, response) as FetchResponseInterface<ResponseTypeMap[K]>;

        } catch (error: any) {

            if (timeoutId) clearTimeout(timeoutId);

            if (error instanceof HttpRedirectResponseError) {
                // Retrying won't help: the server will keep redirecting
                // (expired session/token, maintenance page, etc.). Surface
                // it immediately with its full context intact.
                throw error;
            }

            if (userSignal?.aborted) {
                // Annulation voulue par l'appelant : jamais de nouvelle tentative.
                throw new HttpFetchError("Request was cancelled by user", url, { cause: error });
            }

            const reason: RetryReason = error?.name === "AbortError"
                ? 'timeout'
                : isNetworkError(error) ? 'network' : 'error';
            const context: RetryContext = { ...base, reason, error };
            const delay = isLastAttempt ? null : planRetry(context);

            if (delay === null) {
                if (reason === 'timeout') {
                    throw new HttpFetchError(
                        "Request timed out because the server did not respond within the specified time.",
                        url,
                        { cause: error }
                    );
                }
                throw new HttpFetchError(
                    `${reason === 'network' ? 'Network' : 'Unexpected'} error after ${attempt + 1} attempts: ${error?.message}`,
                    url,
                    { cause: error }
                );
            }

            await wait(context, delay);
            continue;
        } finally {
            userSignal?.removeEventListener('abort', onUserAbort);
        }
    }

    throw new HttpFetchError("Unexpected fallthrough in httpFetchHandler", url);
}

/** Sleeps `ms`, waking up early when `signal` is aborted (the next fetch then fails as cancelled). */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => { clearTimeout(id); signal?.removeEventListener('abort', done); resolve(); };
        const id = setTimeout(done, ms);
        signal?.addEventListener('abort', done, { once: true });
    });
}

/** Headers used when the caller does not provide any. */
const DEFAULT_HEADERS: Record<string, string> = {
    'Accept': "application/json",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
};

/** Methods retried by default: the ones that are safe to replay. */
const DEFAULT_RETRY_METHODS: HttpMethod[] = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'];

/** Low-level codes carried by `error.cause` in Node (undici) when the transport fails. */
const NETWORK_ERROR_CODES = new Set([
    'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE',
    'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
]);

/** Browser messages: Chrome "Failed to fetch", Firefox "NetworkError…", Safari "Load failed", Node "fetch failed". */
const NETWORK_ERROR_MESSAGE = /fetch failed|failed to fetch|networkerror|load failed|network request failed/i;

function isNetworkError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code && NETWORK_ERROR_CODES.has(code)) return true;
    return error instanceof TypeError && NETWORK_ERROR_MESSAGE.test(error.message);
}

interface HttpFetchErrorOptions {
    attempt?: number;
    responseStatus?: number;
    responseBody?: any;
    cause?: unknown;
}

export class HttpFetchError extends Error {
    private __url: string | URL | Request;
    public readonly attempt?: number;
    public readonly responseStatus?: number;
    public readonly responseBody?: any;
    
    constructor(message: string, url: string | URL | Request, options?: HttpFetchErrorOptions) {
        super(message);
        this.name = 'HttpFetchError';
        this.__url = url;
        this.attempt = options?.attempt;
        this.responseStatus = options?.responseStatus;
        this.responseBody = options?.responseBody;
        this.cause = options?.cause;
        Object.setPrototypeOf(this, HttpFetchError.prototype);
    }

    public get url(): string | URL | Request { return this.__url; }
}