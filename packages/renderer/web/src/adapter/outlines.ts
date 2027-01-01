// The boxes, compounds and transforms that a shape's paints are measured with.

import { isProjective, type Mat, type Member, type PathData, pathBounds, type Xform } from "../doc";
import type { NativeShape, TextOut } from "./shapes";

export type Bounds = [number, number, number, number];

/** Device px between shapes that share no pixel, their soft edges included. */
export const PIXELS_APART = 2;

/** Device px per unit along the axis that has fewer; 0 in perspective. */
export const leastScale = (m: Xform) => (isProjective(m) ? 0 : Math.min(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])));

export const isWithin = ([from, to]: readonly [number, number], m: Xform) => (from === 0 && to === Infinity) || (from <= leastScale(m) && leastScale(m) < to);

/** `box` grown by `d` (shrunk when negative), each rounded corner with it; null where that is no longer the offset outline. */
export function offsetBox(box: NativeShape, d: number): NativeShape | null {
    if (d === 0) return box;
    const w = box.w + 2 * d, h = box.h + 2 * d;
    if (!(w > 0 && h > 0)) return null;
    if (box.kind === "ellipse") return { ...box, x: box.x - d, y: box.y - d, w, h };
    if (box.radii.some((r) => r > 0 && !(r + d > 0))) return null;
    return { ...box, x: box.x - d, y: box.y - d, w, h, radii: box.radii.map((r) => (r > 0 ? r + d : 0)) as NativeShape["radii"] };
}

/** The least distance between any two boxes, no further than `far`; 0 where two touch. */
export function apart(boxes: NativeShape[], far: number): number {
    const open: NativeShape[] = [];
    let least = far;
    for (const b of boxes.slice().sort((p, q) => p.x - q.x)) {
        let n = 0;
        for (const a of open) {
            if (a.x + a.w + least <= b.x) continue;
            open[n++] = a;
            least = Math.min(least, Math.max(b.x - a.x - a.w, b.y - a.y - a.h, a.y - b.y - b.h));
            if (!(least > 0)) return 0;
        }
        open.length = n;
        open.push(b);
    }
    return least;
}

/** What a paint covers: one path, or a compound's members (a boolean result). */
export type Geom = { path: PathData } | { members: Member[] };

/** A text block's box, centred on its node's origin: the space its paints resolve in. */
export const textBox = (t: TextOut): Bounds => [-t.size[0] / 2, -t.size[1] / 2, t.size[0] / 2, t.size[1] / 2];

/** A compound's result bounds, as its members fold: unions grow, intersections shrink, cuts keep. */
export function membersBounds(members: Member[]): Bounds | null {
    let acc: Bounds | null = null;
    for (const m of members) {
        const b = pathBounds(m.path!);
        const op = m.op ?? "union";
        if (!acc) {
            if (op === "union" || op === "exclude") acc = b;
        } else if (op === "union" || op === "exclude") {
            acc = [Math.min(acc[0], b[0]), Math.min(acc[1], b[1]), Math.max(acc[2], b[2]), Math.max(acc[3], b[3])];
        } else if (op === "intersect") {
            acc = [Math.max(acc[0], b[0]), Math.max(acc[1], b[1]), Math.min(acc[2], b[2]), Math.min(acc[3], b[3])];
            if (acc[2] < acc[0] || acc[3] < acc[1]) acc = [acc[0], acc[1], acc[0], acc[1]];
        }
    }
    return acc;
}

export function invert(m: Xform): Mat | null {
    const det = m[0] * m[3] - m[1] * m[2];
    if (!det) return null;
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export const sameXform = (a: Xform, b: Xform) => a.length === b.length && a.every((v, i) => v === b[i]);
