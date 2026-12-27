/** Triangles in a plane: `xy` pairs, and three indices into them each. */
export interface FlatMesh {
    xy: number[];
    index: number[];
}

/** Corners are snapped to this grid, so that no two levels of the sweep lie closer than it can tell apart. */
const GRID = 1 / 4096;
/** Corners on one level closer than this are one. */
const SAME = 1e-6;

interface Edge {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    /** Up or down, times how often. */
    winding: number;
    /** Where it is on the level the sweep stands on, and on the next. */
    low: number;
    high: number;
}

/** What is covered between two edges from one level up to another. */
interface Span {
    left: Edge;
    right: Edge;
    from: number;
    to: number;
}

const xAt = (e: Edge, y: number) => (y <= e.y0 ? e.x0 : y >= e.y1 ? e.x1 : e.x0 + ((e.x1 - e.x0) * (y - e.y0)) / (e.y1 - e.y0));

/**
 * The same area with every spot covered once: what overlaps in `mesh` is joined, whichever way its triangles wind.
 * No triangle's corner lies inside another's side, so nothing shows between two of them either.
 *
 * A sweep upward. Between two levels (corners and crossings) the outline's edges stay in one order from left to right,
 * and what they enclose is the area.
 */
export function flatUnion(mesh: FlatMesh): FlatMesh {
    const spans = spansOf(outline(mesh));
    // On a level every corner that spans above and below it have there, so that both sides are cut at the same places.
    const levels = new Map<number, number[]>();
    const note = (y: number, x: number) => {
        const known = levels.get(y);
        if (known) known.push(x);
        else levels.set(y, [x]);
    };
    for (const { left, right, from, to } of spans) {
        for (const y of [from, to]) {
            note(y, xAt(left, y));
            note(y, xAt(right, y));
        }
    }
    const out: FlatMesh = { xy: [], index: [] };
    const first = new Map<number, number>();
    for (const [y, xs] of levels) {
        xs.sort((a, b) => a - b);
        let kept = 1;
        for (let i = 1; i < xs.length; i++) if (xs[i] - xs[kept - 1] > SAME) xs[kept++] = xs[i];
        xs.length = kept;
        first.set(y, out.xy.length / 2);
        for (const x of xs) out.xy.push(x, y);
    }
    /** The corners of level `y` between two places on it, by number. */
    const chain = (y: number, a: number, b: number): [number, number] => {
        const xs = levels.get(y)!, at = first.get(y)!;
        return [at + nearest(xs, a), at + nearest(xs, b)];
    };
    for (const { left, right, from, to } of spans) {
        let [a, endA] = chain(from, xAt(left, from), xAt(right, from));
        let [b, endB] = chain(to, xAt(left, to), xAt(right, to));
        const x = (i: number) => out.xy[i * 2];
        const share = (i: number, start: number, end: number) => (x(i) - x(start)) / (x(end) - x(start));
        const startA = a, startB = b;
        while (a < endA || b < endB) {
            if (b >= endB || (a < endA && share(a + 1, startA, endA) <= share(b + 1, startB, endB))) out.index.push(a, ++a, b);
            else out.index.push(a, b + 1, b++);
        }
    }
    return out;
}

function nearest(xs: readonly number[], x: number): number {
    let lo = 0, hi = xs.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] < x) lo = mid + 1;
        else hi = mid;
    }
    return lo > 0 && x - xs[lo - 1] < Math.abs(xs[lo] - x) ? lo - 1 : lo;
}

/** The edges of the triangles that no neighbour shares, lowest first; level ones enclose nothing and are left out. */
function outline({ xy, index }: FlatMesh): Edge[] {
    const at = xy.map((v) => Math.round(v / GRID) * GRID);
    const corners = at.length / 2;
    const count = new Map<number, number>();
    for (let i = 0; i < index.length; i += 3) {
        const a = index[i];
        let b = index[i + 1], c = index[i + 2];
        const area = (at[b * 2] - at[a * 2]) * (at[c * 2 + 1] - at[a * 2 + 1]) - (at[c * 2] - at[a * 2]) * (at[b * 2 + 1] - at[a * 2 + 1]);
        if (area === 0) continue;
        if (area < 0) [b, c] = [c, b];
        for (const [p, q] of [[a, b], [b, c], [c, a]]) {
            const key = p < q ? p * corners + q : q * corners + p;
            count.set(key, (count.get(key) ?? 0) + (p < q ? 1 : -1));
        }
    }
    const edges: Edge[] = [];
    for (const [key, winding] of count) {
        const q = key % corners, p = (key - q) / corners;
        const y0 = at[p * 2 + 1], y1 = at[q * 2 + 1];
        if (winding === 0 || y0 === y1) continue;
        edges.push(y0 < y1
            ? { x0: at[p * 2], y0, x1: at[q * 2], y1, winding, low: 0, high: 0 }
            : { x0: at[q * 2], y0: y1, x1: at[p * 2], y1: y0, winding: -winding, low: 0, high: 0 });
    }
    return edges.sort((a, b) => a.y0 - b.y0);
}

function spansOf(edges: readonly Edge[]): Span[] {
    const levels = [...new Set(edges.flatMap((e) => [e.y0, e.y1]))].sort((a, b) => a - b);
    const done: Span[] = [];
    let open: Span[] = [];
    let active: Edge[] = [];
    let next = 0;

    const band = (from: number, to: number) => {
        const now: Span[] = [];
        let winding = 0, left: Edge | null = null;
        for (const e of active) {
            const was = winding;
            winding += e.winding;
            if (was === 0) left = e;
            if (winding !== 0 || !left || (left.low === e.low && left.high === e.high)) continue;
            const going = open.find((s) => s.left === left && s.right === e);
            if (going) going.to = to;
            now.push(going ?? { left, right: e, from, to });
        }
        for (const s of open) if (s.to !== to) done.push(s);
        open = now;
    };

    for (let i = 0; i + 1 < levels.length; i++) {
        const from = levels[i], to = levels[i + 1];
        active = active.filter((e) => e.y1 > from);
        while (next < edges.length && edges[next].y0 === from) active.push(edges[next++]);
        for (const e of active) {
            e.low = xAt(e, from);
            e.high = xAt(e, to);
        }
        sortEdges(active, (a, b) => a.low - b.low || a.high - b.high);
        // Edges that change places on the way up cross there: the band is cut at each crossing.
        const cuts: number[] = [];
        sortEdges([...active], (a, b) => a.high - b.high || a.low - b.low, (a, b) => {
            const under = b.low - a.low, over = a.high - b.high;
            if (under > 0 && over > 0) cuts.push(from + ((to - from) * under) / (under + over));
        });
        cuts.sort((a, b) => a - b);
        let low = from;
        for (const cut of [...cuts, to]) {
            if (cut !== to && (cut - low < SAME || to - cut < SAME)) continue;
            if (cuts.length > 0) {
                for (const e of active) {
                    e.low = xAt(e, low);
                    e.high = xAt(e, cut);
                }
                sortEdges(active, (a, b) => a.low + a.high - (b.low + b.high));
            }
            band(low, cut);
            low = cut;
        }
    }
    return [...done, ...open];
}

/** By insertion, as they are nearly in order from the band before; `swapped` hears of each pair that changes places. */
function sortEdges(edges: Edge[], compare: (a: Edge, b: Edge) => number, swapped?: (left: Edge, right: Edge) => void): void {
    for (let i = 1; i < edges.length; i++) {
        const e = edges[i];
        let j = i - 1;
        while (j >= 0 && compare(edges[j], e) > 0) {
            swapped?.(edges[j], e);
            edges[j + 1] = edges[j];
            j--;
        }
        edges[j + 1] = e;
    }
}
