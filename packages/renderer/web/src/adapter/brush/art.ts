// Vector artwork along a path. A `Layout` is what to paint, in order: outlines
// of the artwork's pieces, bent (stretch, pattern) or placed (scatter), each
// with the piece it belongs to. Copies that paint alike are one outline.

import { profileOps, toPathString, type BrushArtResolved, type PatternBrushResolved, type ScatterBrushResolved, type StretchBrushResolved, type StrokeResolved } from "@motionscript/core";
import { type Mat, type PathData, PathBuilder, transformPath, VERB } from "../../doc";
import { type Contour, reversePath, signedArea } from "../path-measure";
import { parseSvgPath } from "../svg-path";
import { merge } from "./merge";
import { random } from "./noise";
import type { Spine, SpinePoint, Stretch } from "./spine";

export interface ArtDraw {
    /** Which of the artwork's pieces. */
    piece: number;
    path: PathData;
    /** -1–1: how far toward black or white the copy is shaded. */
    shade: number;
}

/** A piece of artwork, parsed: its outline, and flattened to closed polygons. */
export interface ArtPiece {
    path: PathData;
    polygons: number[][];
}

export interface Art {
    pieces: ArtPiece[];
    /** What every piece together covers: x, y, w, h. */
    box: [number, number, number, number];
    id: number;
}

/** Chords a curve of artwork is flattened to: it may be stretched over a whole path. */
const CHORDS = 24;

const parsedArt = new Map<string, Art>();
const dataIds = new WeakMap<object, number>();
let nextData = 1;
let nextArt = 1;
const ARTS = 256;

/** The artwork parsed, kept by its data; null when it covers nothing. */
export function artOf(shape: readonly BrushArtResolved[]): Art | null {
    const key = shape.map(({ data }) => {
        if (typeof data === "string") return data;
        let id = dataIds.get(data);
        if (id === undefined) dataIds.set(data, (id = nextData++));
        return `#${id}`;
    }).join("|");
    let art = parsedArt.get(key);
    if (art) parsedArt.delete(key);
    else {
        const pieces = shape.map(({ data }): ArtPiece => {
            const raw = parseSvgPath(toPathString(data));
            const path = signedArea(raw) < 0 ? reversePath(raw) : raw;
            return { path, polygons: flatten(path) };
        });
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of pieces.flatMap((piece) => piece.polygons)) {
            for (let i = 0; i < p.length; i += 2) {
                x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
                y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
            }
        }
        art = { pieces, box: [x0, y0, x1 - x0, y1 - y0], id: nextArt++ };
    }
    parsedArt.set(key, art);
    if (parsedArt.size > ARTS) parsedArt.delete(parsedArt.keys().next().value!);
    return art.box[2] > 0 && art.box[3] > 0 ? art : null;
}

function flatten(path: PathData): number[][] {
    const out: number[][] = [];
    const p = path.points;
    let k = 0, x = 0, y = 0;
    let cur: number[] = [];
    for (const v of path.verbs) {
        if (v === VERB.move) {
            out.push((cur = [(x = p[k++]), (y = p[k++])]));
        } else if (v !== VERB.close) {
            const n = v === VERB.line ? 1 : v === VERB.quad ? 2 : 3, steps = n === 1 ? 1 : CHORDS;
            const c = [x, y, ...p.subarray(k, k + 2 * n)];
            k += 2 * n;
            for (let i = 1; i <= steps; i++) {
                const t = i / steps, u = 1 - t;
                const w = n === 1 ? [u, t] : n === 2 ? [u * u, 2 * u * t, t * t] : [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
                cur.push(w.reduce((sum, m, j) => sum + m * c[2 * j], 0), w.reduce((sum, m, j) => sum + m * c[2 * j + 1], 0));
            }
            x = c[2 * n]; y = c[2 * n + 1];
        }
    }
    return out.filter((c) => c.length >= 6);
}

/** Artwork bent along a path: one piece over each contour, or tiles. */
export function bendArt(art: Art, shape: readonly BrushArtResolved[], brush: StretchBrushResolved | PatternBrushResolved, runs: readonly Stretch[], wholeOf: (contour: Contour) => Spine, weight: number): ArtDraw[] {
    const [bx, by, bw, bh] = art.box;
    const copies: PathBuilder[][] = [];
    for (const list of byContour(runs).values()) {
        const { contour } = list[0];
        const spine = wholeOf(contour);
        const tiles = brush.type === "stretch" ? [{ at: 0, length: contour.length }] : tiling(contour.length, (bw / bh) * weight, brush.gap, contour.closed);
        const turned = brush.type === "stretch" && brush.reverse;
        tiles.forEach((tile) => {
            const visible = windows(list, contour.length, tile.at, tile.at + tile.length);
            if (!visible.length) return;
            const pieces = art.pieces.map(() => new PathBuilder());
            let any = false;
            art.pieces.forEach((piece, j) => {
                for (const polygon of piece.polygons) {
                    const flat: number[] = [];
                    // x along the contour, y across it: -1 at the left edge, 1 at the right.
                    for (let i = 0; i < polygon.length; i += 2) {
                        const u = (polygon[i] - bx) / bw, v = ((polygon[i + 1] - by) / bh) * 2 - 1;
                        flat.push(tile.at + (turned ? 1 - u : u) * tile.length, turned ? -v : v);
                    }
                    for (const [from, to, offset] of visible) any = bend(clipped(flat, from, to), offset, spine.points, pieces[j]) || any;
                }
            });
            if (any) copies.push(pieces);
        });
    }
    // Copies that only meet paint piece by piece; overlapping ones go down whole, so each lies over the one before.
    const apart = brush.type === "stretch" || brush.gap >= 0;
    const solid = shape.every((piece) => piece.fill === null || piece.fill.every((f) => f.type === "solid"));
    const drawn = copies.map((pieces) => pieces.map((b) => b.build()));
    if (art.pieces.length === 1 || (apart && solid)) {
        return art.pieces.flatMap((_, piece) => {
            const paths = drawn.map((pieces) => pieces[piece]).filter((p) => p.verbs.length > 0);
            return paths.length ? [{ piece, path: merge(paths), shade: 0 }] : [];
        });
    }
    return drawn.flatMap((pieces) => pieces.flatMap((path, piece) => (path.verbs.length ? [{ piece, path, shade: 0 }] : [])));
}

function byContour(runs: readonly Stretch[]): Map<number, Stretch[]> {
    const out = new Map<number, Stretch[]>();
    for (const run of runs) {
        const list = out.get(run.index);
        if (list) list.push(run);
        else out.set(run.index, [run]);
    }
    return out;
}

/** Tiles `natural` long, fitted so a whole number of them and the gaps between fill `length`. */
export function tiling(length: number, natural: number, gap: number, closed: boolean): { at: number; length: number }[] {
    const n = Math.min(MAX_COPIES, Math.max(1, Math.round(closed ? length / (natural * (1 + gap)) : (length / natural + gap) / (1 + gap))));
    const tile = length / (closed ? n * (1 + gap) : n + (n - 1) * gap);
    return Array.from({ length: n }, (_, k) => ({ at: k * tile * (1 + gap), length: tile }));
}

const MAX_COPIES = 4000;

/** What of [a, z] the runs show: where, and what to take off to be back on the contour (a closed one's last tile passes its end). */
function windows(runs: readonly Stretch[], length: number, a: number, z: number): [from: number, to: number, offset: number][] {
    const out: [number, number, number][] = [];
    for (const offset of z > length + 1e-6 ? [0, length] : [0]) {
        for (const run of runs) {
            const from = Math.max(a, run.from + offset), to = Math.min(z, run.to + offset);
            if (to - from > 1e-6) out.push([from, to, offset]);
        }
    }
    return out;
}

/** A polygon's part with `from` ≤ x ≤ `to` (Sutherland–Hodgman); pieces stay joined along the cut, where they cancel. */
function clipped(polygon: number[], from: number, to: number): number[] {
    const cut = (p: number[], bound: number, sign: 1 | -1) => {
        const out: number[] = [];
        for (let i = 0; i < p.length; i += 2) {
            const j = (i + 2) % p.length;
            const a = (p[i] - bound) * sign, b = (p[j] - bound) * sign;
            if (a >= 0) out.push(p[i], p[i + 1]);
            if ((a >= 0) !== (b >= 0)) out.push(bound, p[i + 1] + ((p[j + 1] - p[i + 1]) * a) / (a - b));
        }
        return out;
    };
    return cut(cut(polygon, from, 1), to, -1);
}

/** The polygon (x along the contour, y -1–1 across) bent along the points, its edges cut at each of them. */
function bend(polygon: number[], offset: number, points: readonly SpinePoint[], b: PathBuilder): boolean {
    if (polygon.length < 6) return false;
    /** The last span that starts at or before `d`, so a point on a corner leaves it. */
    const spanAt = (d: number) => {
        let lo = 0, hi = points.length - 2;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (points[mid].d <= d) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    };
    let started = false;
    const to = (span: number, d: number, v: number) => {
        const a = points[span], z = points[span + 1], gap = z.d - a.d;
        const t = gap > 1e-9 ? Math.min(1, Math.max(0, (d - a.d) / gap)) : 0;
        const tx = a.tx + (z.tx - a.tx) * t, ty = a.ty + (z.ty - a.ty) * t, n = Math.hypot(tx, ty) || 1;
        const reach = v * (v < 0 ? a.left + (z.left - a.left) * t : a.right + (z.right - a.right) * t);
        const x = a.x + (z.x - a.x) * t - (ty / n) * reach, y = a.y + (z.y - a.y) * t + (tx / n) * reach;
        if (started) b.lineTo(x, y);
        else b.moveTo(x, y);
        started = true;
    };
    const n = polygon.length;
    let span = spanAt(polygon[0] - offset);
    to(span, polygon[0] - offset, polygon[1]);
    for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n;
        const d0 = polygon[i] - offset, v0 = polygon[i + 1], d1 = polygon[j] - offset, v1 = polygon[j + 1];
        const at = (d: number) => v0 + ((v1 - v0) * (d - d0)) / (d1 - d0);
        while (d1 > points[span + 1].d + 1e-9 && span < points.length - 2) {
            const { d } = points[span + 1];
            if (d > d0) to(span, d, at(d));
            span++;
            if (d > d0 && points[span].d === d && points[span + 1].corner) {
                to(++span, d, at(d));
            }
        }
        while (d1 < points[span].d - 1e-9 && span > 0) {
            const { d } = points[span];
            if (d < d0) to(span, d, at(d));
            span--;
            if (d < d0 && points[span + 1].corner && span > 0) {
                to(--span, d, at(d));
            }
        }
        if (j !== 0) to(span, d1, v1);
    }
    b.close();
    return true;
}

/** A copy scattered along a path. */
export interface Copy {
    x: number;
    y: number;
    /** Radians, y down. */
    angle: number;
    /** Its longest side, px. */
    size: number;
    shade: number;
}

/** Copy k is placed by (seed, its contour, k) alone, so a trim reveals copies without moving them. */
export function scatterCopies(brush: ScatterBrushResolved, seed: number, runs: readonly Stretch[], stroke: StrokeResolved, weight: number): Copy[] {
    const out: Copy[] = [];
    for (const [index, list] of byContour(runs)) {
        const { contour } = list[0];
        const n = Math.min(MAX_COPIES, Math.max(1, Math.round(contour.length / Math.max(brush.gap * weight, 1e-3))));
        const step = contour.length / n;
        for (let k = 0; k < n; k++) {
            const own = (k + 0.5) * step;
            if (!list.some((run) => own >= run.from && own <= run.to)) continue;
            const r = (channel: number) => random(seed, k, index * 8 + channel);
            // Copies held to the path are evenly spaced, as their band's width is what loosens them.
            const d = own + (r(0) - 0.5) * step * Math.min(1, brush.spread);
            const [x, y, tx, ty] = contour.posTan(d);
            const at = stroke.profile ? profileOps.at(stroke.profile, d / contour.length) : { left: 0.5, right: 0.5 };
            const wide = at.left + at.right;
            // -1–1 across: the spread's own half-widths, either side.
            const across = (r(1) * 2 - 1) * brush.spread * weight;
            const off = across * (across < 0 ? at.left : at.right);
            const size = brush.size * weight * wide * (1 - brush.sizeJitter * r(2));
            if (!(size > 1e-3)) continue;
            const turn = brush.rotation + (r(3) * 2 - 1) * brush.angleJitter;
            out.push({ x: x - ty * off, y: y + tx * off, angle: Math.atan2(ty, tx) + (turn * Math.PI) / 180, size, shade: (r(4) * 2 - 1) * brush.colorJitter });
        }
    }
    return out;
}

/** Copies of vector artwork, as outlines. */
export function placeArt(art: Art, shape: readonly BrushArtResolved[], copies: readonly Copy[]): ArtDraw[] {
    const [bx, by, bw, bh] = art.box;
    const placed = copies.map((copy) => {
        const k = copy.size / Math.max(bw, bh), c = Math.cos(copy.angle) * k, s = Math.sin(copy.angle) * k;
        const cx = bx + bw / 2, cy = by + bh / 2;
        return { m: [c, s, -s, c, copy.x - c * cx + s * cy, copy.y - s * cx - c * cy] as Mat, shade: copy.shade };
    });
    if (shape.length === 1 && placed.every((p) => p.shade === 0)) {
        return placed.length ? [{ piece: 0, path: merge(placed.map(({ m }) => transformPath(art.pieces[0].path, m))), shade: 0 }] : [];
    }
    return placed.flatMap(({ m, shade }) => art.pieces.map(({ path }, piece) => ({ piece, path: transformPath(path, m), shade })));
}
