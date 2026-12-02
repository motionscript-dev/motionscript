// Seeded randomness for brushes: a number depends only on its integer
// coordinates, never on how many were drawn before it.

/** 0–1 for (seed, a, b). */
export function random(seed: number, a: number, b = 0): number {
    let h = Math.imul(Math.round(seed * 8191) ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ a ^ (h >>> 15), 0xc2b2ae35);
    h = Math.imul(h ^ Math.imul(b + 1, 0x27d4eb2f) ^ (h >>> 13), 0x165667b1);
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Smooth value noise in -1–1, one lattice step per unit of `x`; with `period` (a whole number) it repeats. */
export function noise(seed: number, channel: number, x: number, period = 0): number {
    const i = Math.floor(x), t = x - i;
    const at = (k: number) => random(seed, period > 0 ? ((k % period) + period) % period : k, channel) * 2 - 1;
    const a = at(i);
    return a + (at(i + 1) - a) * t * t * t * (t * (t * 6 - 15) + 10);
}
