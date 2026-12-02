// Filled outlines built of same-wound pieces: strips between a path's two edges,
// and the joins and caps that finish them. Pieces overlap freely: the outline
// is drawn as a compound member, which unions them under the non-zero rule.

import type { StrokeResolved } from "@motionscript/core";
import { type PathData, PathBuilder } from "../../doc";
import type { Spine, SpinePoint } from "./spine";

/** Where a path's two edges are at one point along it. */
export interface Rib {
    lx: number;
    ly: number;
    rx: number;
    ry: number;
}

/** How far a chord may stray from its arc, device px. */
const SAG = 0.04;

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Chords for an arc of `angle` radians, so each strays less than a pixel's share. */
export function arcSteps(angle: number, radius: number, scale: number): number {
    const r = radius * scale;
    if (!(r > SAG)) return 1;
    return Math.max(1, Math.ceil(Math.abs(angle) / (2 * Math.acos(1 - SAG / r))));
}

export class Outline {
    private readonly b = new PathBuilder();

    /** A closed polygon, wound as every other. */
    polygon(p: number[]): void {
        if (p.length < 6) return;
        let area = 0;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) area += p[j] * p[i + 1] - p[i] * p[j + 1];
        const n = p.length / 2;
        for (let k = 0; k < n; k++) {
            const i = 2 * (area < 0 ? n - 1 - k : k);
            if (k === 0) this.b.moveTo(p[i], p[i + 1]);
            else this.b.lineTo(p[i], p[i + 1]);
        }
        this.b.close();
    }

    /**
     * The strip between two edges. A step whose edges cross (a bend tighter than
     * the band is wide) would wind against the rest, so it goes in as its hull;
     * `folded` hears of it.
     */
    strip(ribs: readonly Rib[], folded?: (i: number) => void): void {
        let from = 0;
        for (let i = 1; i < ribs.length; i++) {
            const a = ribs[i - 1], z = ribs[i];
            if (
                cross(a.lx, a.ly, z.lx, z.ly, z.rx, z.ry) >= -1e-6 && cross(a.lx, a.ly, z.rx, z.ry, a.rx, a.ry) >= -1e-6
                && cross(a.lx, a.ly, z.lx, z.ly, a.rx, a.ry) >= -1e-6 && cross(z.lx, z.ly, z.rx, z.ry, a.rx, a.ry) >= -1e-6
            ) continue;
            this.run(ribs, from, i - 1);
            this.polygon(hull([a.lx, a.ly, z.lx, z.ly, z.rx, z.ry, a.rx, a.ry]));
            folded?.(i);
            from = i;
        }
        this.run(ribs, from, ribs.length - 1);
    }

    build(): PathData {
        return this.b.build();
    }

    private run(ribs: readonly Rib[], from: number, to: number): void {
        if (to <= from) return;
        this.b.moveTo(ribs[from].lx, ribs[from].ly);
        for (let i = from + 1; i <= to; i++) this.b.lineTo(ribs[i].lx, ribs[i].ly);
        for (let i = to; i >= from; i--) this.b.lineTo(ribs[i].rx, ribs[i].ry);
        this.b.close();
    }
}

function hull(p: number[]): number[] {
    const pts: [number, number][] = [];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list: [number, number][]) => {
        const out: [number, number][] = [];
        for (const q of list) {
            while (out.length > 1 && cross(...out[out.length - 2], ...out[out.length - 1], ...q) <= 0) out.pop();
            out.push(q);
        }
        out.pop();
        return out;
    };
    return [...half(pts), ...half([...pts].reverse())].flat();
}

/** The spine cut at its corners. */
export function smoothRuns(points: readonly SpinePoint[]): SpinePoint[][] {
    const runs: SpinePoint[][] = [];
    for (const p of points) {
        if (!runs.length || p.corner) runs.push([]);
        runs[runs.length - 1].push(p);
    }
    return runs;
}

type BandStyle = Pick<StrokeResolved, "cap" | "startCap" | "endCap" | "join" | "miterLimit" | "dash">;

/** The cap a stretch's end wears; a marker draws itself, past a butt end. */
function endCaps(spine: Spine, st: BandStyle): [StrokeResolved["cap"], StrokeResolved["cap"]] {
    const dashed = !!st.dash?.length;
    const cap = (own: StrokeResolved["startCap"], atEnd: boolean): StrokeResolved["cap"] => {
        const end = !dashed || atEnd ? own ?? st.cap : st.cap;
        return end === "round" || end === "square" ? end : "butt";
    };
    return [cap(st.startCap, spine.head), cap(st.endCap, spine.tail)];
}

/** A stroke as wide as its spines say. */
export function bandOutline(spines: readonly Spine[], st: BandStyle, scale: number): PathData {
    const out = new Outline();
    for (const spine of spines) {
        const runs = smoothRuns(spine.points);
        runs.forEach((run, i) => {
            out.strip(run.map(rib));
            if (i > 0) join(out, runs[i - 1][runs[i - 1].length - 1], run[0], st, scale);
        });
        const first = spine.points[0], last = spine.points[spine.points.length - 1];
        if (spine.closed) join(out, last, first, st, scale);
        else {
            const [start, end] = endCaps(spine, st);
            cap(out, first, -1, start, scale);
            cap(out, last, 1, end, scale);
        }
    }
    return out.build();
}

function rib(p: SpinePoint): Rib {
    return { lx: p.x + p.ty * p.left, ly: p.y - p.tx * p.left, rx: p.x - p.ty * p.right, ry: p.y + p.tx * p.right };
}

/** What fills the outside of the turn from `a` to `z`, which share their place. */
function join(out: Outline, a: SpinePoint, z: SpinePoint, st: BandStyle, scale: number): void {
    const turn = Math.atan2(a.tx * z.ty - a.ty * z.tx, a.tx * z.tx + a.ty * z.ty);
    if (Math.abs(turn) < 1e-3) return;
    // Turning right (y down), the left edge is on the outside.
    const side = turn > 0 ? 1 : -1;
    const reach = (p: SpinePoint) => (side > 0 ? p.left : p.right) * side;
    const ra = reach(a), rz = reach(z);
    const { x, y } = a;
    const start = Math.atan2(-a.tx * ra, a.ty * ra);
    const pts = [x, y, x + a.ty * ra, y - a.tx * ra];
    if (st.join === "round") {
        const n = arcSteps(turn, Math.abs(ra), scale);
        for (let i = 1; i < n; i++) {
            const t = start + (turn * i) / n, r = Math.abs(ra + ((rz - ra) * i) / n);
            pts.push(x + Math.cos(t) * r, y + Math.sin(t) * r);
        }
    } else if (st.join === "miter") {
        const stretch = 1 / Math.max(1e-6, Math.cos(turn / 2));
        if (stretch <= st.miterLimit) {
            const t = start + turn / 2, r = Math.abs(ra) * stretch;
            pts.push(x + Math.cos(t) * r, y + Math.sin(t) * r);
        }
    }
    pts.push(x + z.ty * rz, y - z.tx * rz);
    out.polygon(pts);
}

function cap(out: Outline, p: SpinePoint, outward: 1 | -1, kind: StrokeResolved["cap"], scale: number): void {
    if (kind === "butt") return;
    const e = rib(p);
    const cx = (e.lx + e.rx) / 2, cy = (e.ly + e.ry) / 2, h = (p.left + p.right) / 2;
    if (!(h > 1e-4)) return;
    const dx = p.tx * outward, dy = p.ty * outward;
    if (kind === "square") {
        out.polygon([e.lx, e.ly, e.lx + dx * h, e.ly + dy * h, e.rx + dx * h, e.ry + dy * h, e.rx, e.ry]);
        return;
    }
    const n = Math.max(8, arcSteps(Math.PI, h, scale)), pts: number[] = [];
    for (let i = 0; i <= n; i++) {
        const t = -Math.PI / 2 + (Math.PI * i) / n, c = Math.cos(t) * h, s = Math.sin(t) * h;
        pts.push(cx + c * dx - s * dy, cy + c * dy + s * dx);
    }
    out.polygon(pts);
}
