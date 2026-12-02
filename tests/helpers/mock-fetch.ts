import { vi } from 'vitest';

/** Build a real `Response` carrying a JSON body. */
export const jsonResponse = (data: unknown, status = 200): Response =>
    new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
    });

/**
 * Replace `global.fetch` for the current test (the real one is restored
 * after each test by tests/setup.ts). Returns the spy for call assertions.
 */
export function mockFetch(impl: (url: any, init?: any) => Promise<Response>) {
    const spy = vi.fn(impl);
    global.fetch = spy as unknown as typeof fetch;
    return spy;
}

export const mockFetchJson = (data: unknown, status = 200) =>
    mockFetch(async () => jsonResponse(data, status));

export const mockFetchReject = (error: unknown) =>
    mockFetch(async () => { throw error; });

/** A request that never answers but honours its AbortSignal (timeout / cancel tests). */
export const mockFetchHanging = () =>
    mockFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')));
    }));
