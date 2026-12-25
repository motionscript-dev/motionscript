import type { Box3 } from "@motionscript/core";
import { solveLinear } from "./mask-geometry";
import type { ModelReading, OutlineSpot } from "./model-reading";
import { seenIn, type Triple } from "./photo-view";

/**
 * Whether one move of the whole model, or of one part of it, explains what the outlines say: Gauss and Newton's method on
 * the distances from the model's outline to the subject's, all photos in one sum (the iterative closest point of a shape
 * in space against outlines in pictures).
 */

/** Numbers a move is made of: along x, y and z in the model's units; about y, x and z in radians; `log` of its size, and of its height alone. */
const SHIFT = [0, 1, 2], TURN = [3], LEAN = [4, 5], SIZE = [6], TALL = [7];
export type Move = readonly number[];
const STILL: Move = [0, 0, 0, 0, 0, 0, 0, 0];

/** Outlines this near, as a share of the subject's size, agree. */
export const NEAR = 0.006;

export interface Moved {
    move: Move;
    /** What it is about: the middle of the foot, or a part's middle. */
    about: Triple;
    /** What is left of the outlines' disagreement, 0 to 1. */
    left: number;
}

/** Where `move` takes a place. */
export function movedTo({ move: [dx, dy, dz, turn, tip, roll, size, tall], about }: Pick<Moved, "move" | "about">, place: Triple): Triple {
    const s = Math.exp(size);
    let [x, y, z] = [(place[0] - about[0]) * s, (place[1] - about[1]) * s * Math.exp(tall), (place[2] - about[2]) * s];
    [x, z] = [x * Math.cos(turn) + z * Math.sin(turn), z * Math.cos(turn) - x * Math.sin(turn)];
    [y, z] = [y * Math.cos(tip) - z * Math.sin(tip), z * Math.cos(tip) + y * Math.sin(tip)];
    [x, y] = [x * Math.cos(roll) - y * Math.sin(roll), y * Math.cos(roll) + x * Math.sin(roll)];
    return [about[0] + x + dx, about[1] + y + dy, about[2] + z + dz];
}

interface Outlines {
    readings: readonly ModelReading[];
    /** The subject's size in each photo, in the pictures' pixels. */
    sizes: ReadonlyMap<ModelReading["seen"], number>;
    /** The model's largest side. */
    largest: number;
}

export function outlinesOf(readings: readonly ModelReading[], largest: number): Outlines {
    return { readings, largest, sizes: new Map(readings.map(({ seen }) => [seen, Math.max(seen.comparison.reference?.width ?? 1, seen.comparison.reference?.height ?? 1) * (seen.parts.width / seen.size.width)])) };
}

/** Tried from the plainest on: a fuller one has to explain far more. */
const WHOLE = [SHIFT, [...SHIFT, ...SIZE], [...SHIFT, ...TALL], [...SHIFT, ...TURN], [...SHIFT, ...LEAN]];

/**
 * The one move of the whole model that all photos ask for. `null` where they do not, and where it is too small to speak
 * of: what a few parts have wrong pulls at it as well, so most of the outline has to come right in every photo.
 */
export function wholeMove(outlines: Outlines, bounds: Box3): Moved | null {
    const { min, max } = bounds, about: Triple = [(min.x + max.x) / 2, min.y, (min.z + max.z) / 2];
    const spots = outlines.readings.flatMap((reading) => reading.spots);
    const tried = WHOLE.flatMap((free) => fitted(outlines, spots, free, about) ?? []);
    const best = plainest(tried);
    if (!best || best.left > 0.5) return null;
    const far = spots.reduce((sum, { place }) => { const to = movedTo(best, place); return sum + Math.hypot(to[0] - place[0], to[1] - place[1], to[2] - place[2]); }, 0) / spots.length;
    if (far < NEAR * outlines.largest) return null;
    const each = outlines.readings.every((reading) => { const own = reading.spots; return own.length < 20 || disagreement(outlines, own, best) < 0.8 * disagreement(outlines, own) || disagreement(outlines, own) < 0.1; });
    return each ? best : null;
}

/** The move, or the change of size, of one part that explains most of what its outline has wrong, after `whole`. */
export function partMove(outlines: Outlines, spots: readonly OutlineSpot[], whole: Moved | null): Moved | null {
    if (spots.length < 8) return null;
    const placed = whole ? spots.map((spot) => ({ ...spot, place: movedTo(whole, spot.place) })) : spots;
    const about = middleOf(placed.map((spot) => spot.place));
    const best = plainest([SHIFT, [...SHIFT, ...SIZE]].flatMap((free) => fitted(outlines, placed, free, about) ?? []));
    return best && best.left < 0.4 ? best : null;
}

/** Keeps a move from running off along what no photo sees. */
const HOLD = 0.02;

const plainest = (moves: readonly Moved[]) => moves.reduce<Moved | null>((best, move) => (!best || move.left < 0.7 * best.left - 0.01 ? move : best), null);

export function middleOf(places: readonly Triple[]): Triple {
    const side = (i: number) => { let low = Infinity, high = -Infinity; for (const place of places) { low = Math.min(low, place[i]); high = Math.max(high, place[i]); } return (low + high) / 2; };
    return [side(0), side(1), side(2)];
}

/** How far the outline is off at a spot moved to `place`, as a share of the subject's size, or `null` where it is another edge's. */
function offAt({ readings, sizes }: Outlines, { seen, out }: OutlineSpot, place: Triple): number | null {
    const reading = readings.find((one) => one.seen === seen)!, at = seenIn(seen.view, { x: place[0], y: place[1], z: place[2] });
    if (!at) return null;
    const x = at.x * reading.scale - 0.5, y = at.y * reading.scale - 0.5, [dx, dy] = reading.wanted.out(x, y);
    return dx * out[0] + dy * out[1] < 0.3 ? null : reading.wanted.near(x, y) / sizes.get(seen)!;
}

/** 0 where every spot agrees, toward 1 where all are far off. */
function disagreement(outlines: Outlines, spots: readonly OutlineSpot[], moved?: Moved): number {
    return spots.reduce((sum, spot) => {
        const off = offAt(outlines, spot, moved ? movedTo(moved, spot.place) : spot.place), v = off === null ? 3 : off / NEAR;
        return sum + (v * v) / (4 + v * v);
    }, 0) / Math.max(1, spots.length);
}

function fitted(outlines: Outlines, spots: readonly OutlineSpot[], free: readonly number[], about: Triple): Moved | null {
    const { largest } = outlines;
    const first = disagreement(outlines, spots);
    if (first < 0.05) return null;
    const step = STILL.map((_, i) => (i < 3 ? 0.002 * largest : 0.004)), slack = STILL.map((_, i) => (i < 3 ? 0.15 * largest : 0.2));
    let move = [...STILL];
    // A wide reach first, so that what is far off pulls; then only what is near, so that what is wrong by itself does not.
    for (const reach of [12, 12, 8, 5, 3, 2, 2, 2]) {
        const A = free.map(() => free.map(() => 0)), b = free.map(() => 0);
        for (const spot of spots) {
            const here = offAt(outlines, spot, movedTo({ move, about }, spot.place));
            if (here === null) continue;
            const r = here / NEAR, weight = 1 / (1 + (r / reach) ** 2) ** 2;
            const slopes = free.map((i) => {
                const ahead = offAt(outlines, spot, movedTo({ move: move.map((v, k) => (k === i ? v + step[i] : v)), about }, spot.place));
                return ahead === null ? 0 : (ahead / NEAR - r) / step[i];
            });
            slopes.forEach((s, i) => { b[i] -= weight * s * r; slopes.forEach((t, k) => { A[i][k] += weight * s * t; }); });
        }
        // One photo sees next to nothing of what goes toward it, so that has to stay where it is.
        const seen = Math.max(...free.map((i, k) => (i < 3 ? A[k][k] : 0)));
        free.forEach((i, k) => { const hold = HOLD / slack[i] ** 2 + (i < 3 ? 0.012 * seen : 0); A[k][k] += hold; b[k] -= hold * move[i]; });
        const by = solveLinear(A, b);
        if (!by) return null;
        move = move.map((v, i) => { const k = free.indexOf(i); return k < 0 ? v : Math.max(-2 * slack[i], Math.min(2 * slack[i], v + by[k])); });
    }
    const moved = { move, about, left: 1 };
    return { ...moved, left: disagreement(outlines, spots, moved) / first };
}
