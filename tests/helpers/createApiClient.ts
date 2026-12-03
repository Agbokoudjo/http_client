// api-client.ts
import {
  FetchRequest,
  LoggerSubscriber,
  ScopingSubscriber,
  AuthSubscriber,
  AuthRefreshSubscriber,
  CacheSubscriber,
  DeduplicationSubscriber,
  RateLimitSubscriber,
  CircuitBreakerSubscriber,
  IdempotencyKeySubscriber,
  GenericRetryStrategy,
  type LoggerLike,
  type FetchRequestOptions,
} from '../../src';
import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node'; // browser: use the browser dispatcher

/** What the client needs to know about the signed-in user. */
export interface Tokens {
  getAccessToken(): string | null;
  /** Gets a new access token and stores it (called once, even if ten requests get a 401). */
  refresh(): Promise<void>;
  userId(): string;
  logout(): void;
}

export interface ApiClientConfig {
  /** Origin of the API, e.g. https://api.example.com */
  api: string;
  tokens: Tokens;
  logger?: LoggerLike;
  rateLimit?: { limit: number; intervalMs: number };
}

export function createApiClient({
  api,
  tokens,
  logger = console,
  rateLimit = { limit: 10, intervalMs: 1000 },
}: ApiClientConfig) {
  const dispatcher = new NodeEventDispatcher();

  // The same key everywhere the response depends on the user.
  const perUser = ({ method, url }: { method: string; url: string }) =>
    `${tokens.userId()} ${method} ${url}`;

  dispatcher.addSubscriber(new LoggerSubscriber(logger));
  dispatcher.addSubscriber(new ScopingSubscriber({
    baseUri: `${api}/v1/`,
    headers: { 'X-Client': 'web' },
  }));
  dispatcher.addSubscriber(new AuthSubscriber({
    token: () => tokens.getAccessToken(),
    origins: [api],                         // never send the token to another host
  }));
  dispatcher.addSubscriber(new AuthRefreshSubscriber(
    { origins: [api] },
    dispatcher,                             // the replay goes through this same dispatcher
    () => tokens.refresh(),                 // gets a new token (called once at a time)
    undefined,                              // delegate of the replayed request: default
    () => tokens.logout(),                  // called when the refresh fails
  ));
  dispatcher.addSubscriber(new CacheSubscriber({ ttlMs: 30_000 }, undefined, perUser));
  dispatcher.addSubscriber(new DeduplicationSubscriber({}, perUser));
  dispatcher.addSubscriber(new RateLimitSubscriber({
    ...rateLimit,
    maxWaitMs: 5_000,                       // wait up to 5 s for a free slot, then refuse
  }));
  dispatcher.addSubscriber(new CircuitBreakerSubscriber({
    failureThreshold: 5,
    resetTimeoutMs: 30_000,
  }));
  dispatcher.addSubscriber(new IdempotencyKeySubscriber());

  const retryStrategy = new GenericRetryStrategy({
    delayMs: 300,
    maxDelayMs: 5_000,
    statusCodes: [429, 502, 503, 504],
  });

  return function request<T = unknown>(path: string, options: Partial<FetchRequestOptions> = {}) {
    return new FetchRequest(undefined, dispatcher, {
      url: path,                            // relative: resolved by ScopingSubscriber
      retryCount: 3,
      retryStrategy,
      ...options,
    } as FetchRequestOptions).handle() as Promise<{ data: T; statusCode: number }>;
  };
}