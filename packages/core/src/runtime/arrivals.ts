/** How far each late load has arrived, for the paint now running; `null` outside one. */
let current: ((key: string) => number) | null = null;

/** Runs a paint whose components read {@link arrived} from `of`. */
export function withArrivals<T>(of: (key: string) => number, run: () => T): T {
    const outer = current;
    current = of;
    try {
        return run();
    } finally {
        current = outer;
    }
}

/**
 * How far the load `key`, declared with `before: "export"`, has come in: 0 to 1 over a moment when a preview had to
 * draw without it, so a component can ease it in rather than have it pop. Always 1 for one that was there in time, and
 * in an export, a still or a screenshot, so it never changes a frame that is kept.
 */
export function arrived(key: string): number {
    return current === null ? 1 : current(key);
}
