/** Where the test API listens. The page runs on another origin, so every call is a real CORS call. */
export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3200';
export const api = (path: string) => `${API}${path}`;

export interface ServerState {
    hits: { n: number; method: string; path: string; authorization?: string; idempotencyKey?: string }[];
    orders: unknown[];
    counters: Record<string, number>;
    token: string;
}
export const serverState = async (): Promise<ServerState> => (await fetch(api('/__state'))).json();
export const resetServer = async () => { await fetch(api('/__reset')); };
export const hitsOn = async (prefix: string) => (await serverState()).hits.filter((h) => h.path.startsWith(prefix));
