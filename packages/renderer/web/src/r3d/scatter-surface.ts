// Where a surface that copies are scattered on has edges.

import { hash3D, turned3D, upIn, type ScatterPlan3D, type Surface } from "@motionscript/core";

/** The cosine of the angle between two faces above which the edge they share is one to stay away from, and of half of it. */
const SHARP = 0.6;
const HALF_SHARP = Math.sqrt((1 + SHARP) / 2);

interface Edge {
    a: number;
    b: number;
    faces: [number, number];
    /** How many faces share it. */
    n: number;
    sharp: boolean;
}

/**
 * Two ends for each edge copies stay `edge` away from: an open one, one between two faces at a sharp angle, one that eases into
 * another way within half of `edge`, and the border of what `slope` leaves.
 */
function edgesOf(s: Surface, edge: number, slope: ScatterPlan3D["slope"]): Float64Array {
    const grain = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2], 1e-9) * 1e-6;
    const ids = new Map<string, number>();
    const id = (at: number) => {
        const key = `${Math.round(s.corner[at] / grain)},${Math.round(s.corner[at + 1] / grain)},${Math.round(s.corner[at + 2] / grain)}`;
        let known = ids.get(key);
        if (known === undefined) ids.set(key, (known = ids.size));
        return known;
    };
    const { face } = s, cosine = (t: number, u: number) => face[t * 3] * face[u * 3] + face[t * 3 + 1] * face[u * 3 + 1] + face[t * 3 + 2] * face[u * 3 + 2];
    const known = new Map<number, number>(), edges: Edge[] = [], of = new Int32Array(s.n * 3).fill(-1);
    for (let t = 0; t < s.n; t++) {
        const corners = [0, 3, 6].map((k) => t * 9 + k), names = corners.map(id);
        // A sliver, as at a ball's pole: it would have its one edge twice.
        if (names[0] === names[1] || names[1] === names[2] || names[2] === names[0]) continue;
        for (let k = 0; k < 3; k++) {
            const a = names[k], b = names[(k + 1) % 3];
            const key = Math.min(a, b) * 67108864 + Math.max(a, b);
            let at = known.get(key);
            if (at === undefined) {
                known.set(key, (at = edges.length));
                edges.push({ a: corners[k], b: corners[(k + 1) % 3], faces: [t, -1], n: 1, sharp: false });
            } else {
                const e = edges[at];
                if (e.n++ === 1) e.faces[1] = t;
                if (cosine(e.faces[0], t) < SHARP) e.sharp = true;
            }
            of[t * 3 + k] = at;
        }
    }
    const up = upIn(s.frame), stands = slope && (() => {
        const low = turned3D(slope[1] / 360)[0] - 1e-9, high = turned3D(slope[0] / 360)[0] + 1e-9;
        return (t: number) => { const c = face[t * 3] * up[0] + face[t * 3 + 1] * up[1] + face[t * 3 + 2] * up[2]; return c >= low && c <= high; };
    })();
    const eased = easing(s, edge / 2, edges, of, cosine);
    const out: number[] = [];
    edges.forEach((e, i) => {
        const [t, u] = e.faces;
        if (e.n === 1 || e.sharp || (stands && stands(t) !== stands(u)) || eased(i)) for (const at of [e.a, e.b]) out.push(s.corner[at], s.corner[at + 1], s.corner[at + 2]);
    });
    return Float64Array.from(out);
}

/** A quarter of a sharp turn, in radians. */
const SLIGHT = 0.23;
/** Faces looked at for one edge, at the most. */
const MOST_FACES = 2000;

/**
 * Whether a surface that goes on straight up to edge `i` turns away behind it, by a sharp edge's angle within `far`. What is round
 * all over turns as much before as after, and has none.
 */
function easing(s: Surface, far: number, edges: readonly Edge[], of: Int32Array, cosine: (t: number, u: number) => number): (i: number) => boolean {
    const seen = new Int32Array(s.n).fill(-1), waiting: { t: number; turn: number }[] = [];
    let run = 0;
    /** Whether from edge `i` over face `t`, within `far`, there is one turned from `from` by more than `most` (a cosine). The most turned go first. */
    const turns = (i: number, t: number, from: number, most: number): boolean => {
        const e = edges[i], c = s.corner, mx = (c[e.a] + c[e.b]) / 2, my = (c[e.a + 1] + c[e.b + 1]) / 2, mz = (c[e.a + 2] + c[e.b + 2]) / 2;
        run++;
        waiting.length = 0;
        seen[from] = seen[t] = run;
        waiting.push({ t, turn: cosine(from, t) });
        for (let n = 0; waiting.length > 0 && n < MOST_FACES; n++) {
            const { t: at, turn } = waiting.pop()!;
            if (turn < most) return true;
            for (let k = 0; k < 3; k++) {
                const next = of[at * 3 + k];
                if (next < 0 || next === i) continue;
                const g = edges[next], u = g.faces[0] === at ? g.faces[1] : g.faces[0];
                if (g.n !== 2 || u < 0 || seen[u] === run || segment2(c, g.a, g.b, mx, my, mz) > far * far) continue;
                seen[u] = run;
                const one = { t: u, turn: cosine(from, u) };
                // Near enough in order: it only makes the search short.
                if (waiting.length > 0 && waiting[waiting.length - 1].turn < one.turn) waiting.splice(waiting.length - 1, 0, one);
                else waiting.push(one);
            }
        }
        return false;
    };
    /** Twice a face's area: over an edge's length, how deep it is behind that. */
    const deep = (t: number) => {
        const c = s.corner, o = t * 9, ax = c[o + 3] - c[o], ay = c[o + 4] - c[o + 1], az = c[o + 5] - c[o + 2], bx = c[o + 6] - c[o], by = c[o + 7] - c[o + 1], bz = c[o + 8] - c[o + 2];
        return Math.sqrt((ay * bz - az * by) ** 2 + (az * bx - ax * bz) ** 2 + (ax * by - ay * bx) ** 2);
    };
    return (i) => {
        const { faces: [t, u], n, sharp } = edges[i];
        if (n !== 2 || sharp) return false;
        const turn = cosine(t, u);
        if (turn > 1 - 1e-6) return false;
        // One that bends far too little for its faces' width needn't be followed.
        const c = s.corner, { a, b } = edges[i], long = c.slice(b, b + 3).reduce((sum, v, k) => sum + (v - c[a + k]) ** 2, 0);
        if (2 * (1 - turn) * far * far < (SLIGHT * SLIGHT) * Math.min(deep(t), deep(u)) ** 2 / long) return false;
        return (!turns(i, t, t, HALF_SHARP) && turns(i, u, t, SHARP)) || (!turns(i, u, u, HALF_SHARP) && turns(i, t, u, SHARP));
    };
}

/** Things by the cells of a grid they touch. */
export class Grid {
    private readonly cells = new Map<number, number[]>();
    constructor(private readonly side: number) { }
    private static key(x: number, y: number, z: number): number { return hash3D(x, y, z, 5) * 1048576 + ((x & 127) << 13 | (y & 63) << 7 | (z & 127)); }
    cell(v: number): number { return Math.floor(v / this.side); }
    add(x: number, y: number, z: number, what: number): void {
        const key = Grid.key(x, y, z), list = this.cells.get(key);
        if (list) list.push(what);
        else this.cells.set(key, [what]);
    }
    /** Whether any `what` in the cells within `reach` of a point is one `found` says yes to. */
    some(x: number, y: number, z: number, reach: number, found: (what: number) => boolean): boolean {
        for (let i = this.cell(x - reach); i <= this.cell(x + reach); i++) for (let j = this.cell(y - reach); j <= this.cell(y + reach); j++) for (let k = this.cell(z - reach); k <= this.cell(z + reach); k++) {
            const list = this.cells.get(Grid.key(i, j, k));
            if (list) for (const what of list) if (found(what)) return true;
        }
        return false;
    }
}

/** Whether a point is nearer than `edge` to one of the surface's edges. */
export function nearEdges(s: Surface, edge: number, slope: ScatterPlan3D["slope"]): (x: number, y: number, z: number) => boolean {
    const ends = edgesOf(s, edge, slope), long = ends.length / 6;
    if (long === 0) return () => false;
    // Long edges touch many cells, so these are no smaller than what makes a few thousand of them.
    const side = Math.max(edge, (s.max[0] - s.min[0] + s.max[1] - s.min[1] + s.max[2] - s.min[2]) / 200), grid = new Grid(side);
    // An edge may cut a cell's corner between the points it is followed by.
    const reach = edge + side / 2;
    for (let e = 0; e < long; e++) {
        const o = e * 6, steps = [0, 1, 2].reduce((most, k) => Math.max(most, Math.abs(grid.cell(ends[o + k]) - grid.cell(ends[o + 3 + k]))), 0) * 2 + 1;
        let last = "";
        for (let i = 0; i <= steps; i++) {
            const at = [0, 1, 2].map((k) => grid.cell(ends[o + k] + (ends[o + 3 + k] - ends[o + k]) * (i / steps)));
            const key = at.join();
            if (key !== last) grid.add(at[0], at[1], at[2], e);
            last = key;
        }
    }
    return (x, y, z) => grid.some(x, y, z, reach, (e) => distanceToSegment2(ends, e * 6, x, y, z) < edge * edge);
}

/** The square of the distance to the segment whose two ends follow each other from `o` on. */
export const distanceToSegment2 = (p: ArrayLike<number>, o: number, x: number, y: number, z: number): number => segment2(p, o, o + 3, x, y, z);

function segment2(p: ArrayLike<number>, a: number, b: number, x: number, y: number, z: number): number {
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const l = dx * dx + dy * dy + dz * dz;
    const t = l > 0 ? Math.min(Math.max(((x - p[a]) * dx + (y - p[a + 1]) * dy + (z - p[a + 2]) * dz) / l, 0), 1) : 0;
    const ex = x - p[a] - dx * t, ey = y - p[a + 1] - dy * t, ez = z - p[a + 2] - dz * t;
    return ex * ex + ey * ey + ez * ez;
}
