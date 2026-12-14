/**
 * When each piece of a staggered animation moves: one schedule for letters, words and a layout's children, so a
 * host that draws the cascade or splits it into one command per piece reads the numbers the command plays.
 */
import { SeedGenerator } from "@/util/random";
import { clamp01 } from "@/util/clamp";

export const STAGGER_ORDERS = ["first", "last", "middle", "ends", "shuffled"] as const;

/** The order pieces in a line start in: first to last, last to first, from the middle out, from both ends in, or shuffled by a seed. */
export type StaggerOrder = (typeof STAGGER_ORDERS)[number];

/** One piece's share of the command, as fractions of its duration. */
export interface StaggerWindow {
    start: number;
    length: number;
}

/** Each of `count` pieces in a line: how many steps after the first it starts. Pieces that start together share a rank. */
export function staggerRanks(count: number, order: StaggerOrder, seed = 1): number[] {
    const n = Math.max(0, Math.floor(count));
    const c = (n - 1) / 2;
    switch (order) {
        case "last": return Array.from({ length: n }, (_, i) => n - 1 - i);
        case "middle": return Array.from({ length: n }, (_, i) => Math.floor(Math.abs(i - c)));
        case "ends": return Array.from({ length: n }, (_, i) => Math.floor(c) - Math.floor(Math.abs(i - c)));
        case "shuffled": {
            const random = new SeedGenerator(seed);
            const slots = Array.from({ length: n }, (_, i) => i);
            for (let i = n - 1; i > 0; i--) {
                const j = Math.floor(random.next() * (i + 1));
                [slots[i], slots[j]] = [slots[j], slots[i]];
            }
            const ranks = new Array<number>(n);
            slots.forEach((piece, rank) => { ranks[piece] = rank; });
            return ranks;
        }
        default: return Array.from({ length: n }, (_, i) => i);
    }
}

/**
 * Each piece's window, by rank. `spread` 0 moves every piece at once over the whole duration; 1 starts each as the
 * one before ends; between, each starts `spread` of a piece's length after the rank before. Every piece lasts the
 * same, and the last ends with the command.
 */
export function staggerSchedule(ranks: readonly number[], spread: number): StaggerWindow[] {
    const s = clamp01(Number.isFinite(spread) ? spread : 0);
    const top = Math.max(0, ...ranks);
    const length = 1 / (1 + top * s);
    return ranks.map((rank) => ({ start: rank * length * s, length }));
}

/** How far a piece has come at `t` (0–1 through the command), before easing. */
export function staggerProgress(window: StaggerWindow, t: number): number {
    return window.length > 0 ? clamp01((t - window.start) / window.length) : t >= window.start ? 1 : 0;
}
