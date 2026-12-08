// A tiny store that React can subscribe to (useSyncExternalStore). The logger writes in it,
// the <LogPanel/> component reads it. It is the "screen" of LoggerSubscriber in this project.
import type { LoggerLike } from '@wlindabla/http_client';

export interface LogLine { id: number; kind: 'info' | 'error' | 'note'; message: string; context?: Record<string, unknown> }

let lines: LogLine[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const logStore = {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => lines,
    push(kind: LogLine['kind'], message: string, context?: Record<string, unknown>) {
        lines = [...lines, { id: nextId++, kind, message, context }]; emit();
    },
    clear() { lines = []; emit(); },
};

/** A logger for LoggerSubscriber: any object with info() and error() is accepted (LoggerLike). */
export const reactLogger: LoggerLike = {
    info: (message, context) => logStore.push('info', message, context),
    error: (message, context) => logStore.push('error', message, context),
};
