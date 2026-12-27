/**
 * Interpolates two layer lists index by index. A layer one side lacks fades out to, or in from, `vanished` of it
 * (the layer drawing nothing) and is not in the list once faded out; one with no such form switches at the midpoint.
 */
export function lerpList<T>(
    from: readonly T[],
    to: readonly T[],
    t: number,
    lerp: (a: T, b: T, t: number) => T,
    vanished: (layer: T) => T | null,
): T[] {
    // A fade does not overshoot with the ease.
    const faded = Math.min(1, Math.max(0, t));
    const result: T[] = [];
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
        const a = from[i];
        const b = to[i];
        if (a && b) {
            result.push(lerp(a, b, t));
        } else if (a) {
            if (faded >= 1) continue;
            const end = faded > 0 ? vanished(a) : null;
            if (end) result.push(lerp(a, end, faded));
            else if (faded < 0.5) result.push(a);
        } else if (b) {
            const start = faded < 1 ? vanished(b) : null;
            if (start) result.push(lerp(start, b, faded));
            else if (faded >= 0.5) result.push(b);
        }
    }
    return result;
}
