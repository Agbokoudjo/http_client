export const API = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:3100';
export const api = (path: string) => `${API}${path}`;
export const resetServer = async () => { await fetch(api('/__reset')); };
