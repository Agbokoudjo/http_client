export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3100';
export const api = (path: string) => `${API}${path}`;
export const resetServer = async () => { await fetch(api('/__reset')); };

/** How many calls the server really received on paths starting with `prefix`. */
export async function serverCalls(prefix: string): Promise<number> {
    const state = await (await fetch(api('/__state'))).json();
    return state.hits.filter((h: { path: string }) => h.path.startsWith(prefix)).length;
}
