// A tiny store that React reads (useSyncExternalStore). Examples write what they observe in it,
// the <OutputPanel/> component shows it. LoggerSubscriber also writes in it (see reactLogger).
import type { LoggerLike } from '@wlindabla/http_client';

export interface OutLine { id: number; kind: 'info' | 'error' | 'note' | 'result'; message: string }

let lines: OutLine[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const outputStore = {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => lines,
    push(kind: OutLine['kind'], message: string) { lines = [...lines, { id: nextId++, kind, message }]; emit(); },
    clear() { lines = []; emit(); },
};

export const note = (text: string) => outputStore.push('note', text);
export const result = (text: string) => outputStore.push('result', text);

/** For LoggerSubscriber: its lines show who really left (→) and who got an answer (←). */
export const reactLogger: LoggerLike = {
    info: (message) => outputStore.push('info', message.replace(/http:\/\/127\.0\.0\.1:\d+/, '')),
    error: (message) => outputStore.push('error', message.replace(/http:\/\/127\.0\.0\.1:\d+/, '')),
};
