import { format } from 'node:util';

export interface ConsoleMessage {
    type: 'warning' | 'error';
    text: string;
}

type Listener = (message: ConsoleMessage) => void;

const listeners = new Set<Listener>();
let original: { warn: typeof console.warn; error: typeof console.error } | null = null;

function forward(type: ConsoleMessage['type'], args: unknown[]): void {
    const text = format(...args);
    for (const listener of listeners) listener({ type, text });
}

/**
 * Runs `work` with `console.warn` and `console.error` handed to `listener`
 * instead of printed: the engine reports soft failures (an undeclared font, an
 * image it could not load) only there, and the page's console used to carry
 * them to `onPageMessage`. Process-wide while any capture runs, so renders
 * overlapping in time each hear the other's messages.
 */
export async function capturingConsole<T>(listener: Listener, work: () => Promise<T>): Promise<T> {
    listeners.add(listener);
    if (!original) {
        original = { warn: console.warn, error: console.error };
        console.warn = (...args: unknown[]) => forward('warning', args);
        console.error = (...args: unknown[]) => forward('error', args);
    }
    try {
        return await work();
    } finally {
        listeners.delete(listener);
        if (listeners.size === 0 && original) {
            console.warn = original.warn;
            console.error = original.error;
            original = null;
        }
    }
}
