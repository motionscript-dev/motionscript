import { contours, segmentPointAt } from "@/attributes/shape/path/walk";
import type { PathCommand, PathData } from "@/render/descriptors/path";
import { hostTextFamily } from "@/components/builtins/text/text-defaults";
import type { SolidPath, SolidText } from "./steps";

type D2 = readonly [number, number];

/** One outline as a recipe holds it, with every number filled in. */
export type SolidOutlineData =
    | { points: readonly D2[]; smooth: boolean; segments: number }
    | { circle: D2; segments: number }
    | { rect: D2; cornerRadius: number; segments: number };

/** Steps for each curve of a drawn path. */
const CURVE = 12;
const MOST_SEGMENTS = 1024;
/** Corners of one outline, once made smooth. */
const MOST_CORNERS = 100_000;
/** @internal A whole count within what the modeler takes. */
export const wholeCount = (v: number, least: number) => Math.min(MOST_SEGMENTS, Math.max(least, Math.floor(v + 1e-9)));
const notBelow0 = (v: unknown) => (typeof v === "number" ? Math.max(0, v) : v);
/** What makes nothing, and is no mistake. */
const NOTHING = { circle: 0 };

/** @internal A path as recipes write it: drawn ones (`PathData`) become points, `steps` for each of their curves. What is no path stays as it is, for the modeler to say so. */
export function pathField(path: SolidPath, given?: unknown): unknown {
    if (typeof path !== "string" && (typeof path !== "object" || path === null)) return path;
    const steps = typeof given === "number" && given >= 1 ? wholeCount(given, 1) : CURVE;
    const one = single(path, steps);
    if (one) return one.length === 1 ? one[0] : one.length === 0 ? NOTHING : one;
    const all = (path as readonly SolidPath[]).flatMap((p) => (typeof p === "string" || (typeof p === "object" && p !== null) ? single(p, steps) : null) ?? [p]);
    return all.length === 0 ? NOTHING : all;
}

/** Null for a list of paths. */
function single(path: SolidPath, steps: number): unknown[] | null {
    if (typeof path === "string") return drawn(path, steps);
    if (Array.isArray(path)) {
        const first = path[0] as unknown;
        if (first === undefined) return [];
        if (Array.isArray(first) && typeof first[0] === "number") return [{ points: path }];
        return typeof first === "object" && first !== null && "type" in first ? drawn(path as PathCommand[], steps) : null;
    }
    const builder = path as { toCommands?: () => PathCommand[] };
    if (typeof builder.toCommands === "function") return drawn(builder.toCommands(), steps);
    const out: Record<string, unknown> = { ...path as object };
    for (const key of ["circle", "rect", "cornerRadius"]) if (key in out) out[key] = Array.isArray(out[key]) ? (out[key] as unknown[]).map(notBelow0) : notBelow0(out[key]);
    if (typeof out.segments === "number") out.segments = wholeCount(out.segments, out.circle !== undefined ? 3 : 1);
    return [out];
}

const MEMO = new Map<string, unknown[]>();
const MEMO_MAX = 64;

/** Kept by value, since a component draws the same outline every frame. */
function drawn(path: PathData, steps: number): unknown[] {
    const key = `${steps}|${typeof path === "string" ? path : JSON.stringify(path)}`;
    let made = MEMO.get(key);
    if (!made) {
        if (MEMO.size >= MEMO_MAX) MEMO.delete(MEMO.keys().next().value!);
        MEMO.set(key, (made = pathRings(path, steps).map((points) => ({ points }))));
    }
    return made;
}

/** @internal Each closed contour of `path` as points, curves flattened into `steps` each, without repeats. */
export function pathRings(path: PathData, steps: number): D2[][] {
    const rings: D2[][] = [];
    for (const contour of contours(path)) {
        const ring: D2[] = [];
        const add = (p: { x: number; y: number }) => {
            const last = ring[ring.length - 1];
            if (!last || Math.hypot(p.x - last[0], p.y - last[1]) > 1e-9) ring.push([p.x, p.y]);
        };
        add(contour.start);
        for (const segment of contour.segments) {
            if (segment.kind === "line") add(segment.to);
            else for (let i = 1; i <= steps; i++) add(segmentPointAt(segment, i / steps));
        }
        while (ring.length > 1 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= 1e-9) ring.pop();
        if (ring.length >= 3 && !onOneLine(ring)) rings.push(ring);
    }
    return rings;
}

export function isSolidText(path: unknown): path is SolidText {
    return typeof path === "object" && path !== null && typeof (path as SolidText).text === "string";
}

/** @internal Letters of a recipe's `path`, with their size and face; null for any other outline. */
export function solidTextOf(path: unknown): SolidText & { fontSize: number; fontFamily: string } | null {
    return isSolidText(path) ? { ...path, fontSize: path.fontSize ?? 1, fontFamily: path.fontFamily || hostTextFamily() } : null;
}

/** @internal A recipe's `path` as a list. */
export function pathList(path: unknown): readonly unknown[] {
    return Array.isArray(path) ? path : [path];
}

const number = (v: unknown): v is number => typeof v === "number" && Math.abs(v) <= 1e6;
const size = (v: unknown): v is number => number(v) && v >= 0;
const pair = (v: unknown, is: (v: unknown) => boolean): v is D2 => Array.isArray(v) && v.length === 2 && is(v[0]) && is(v[1]);
const count = (v: unknown, least: number) => v === undefined || (Number.isInteger(v) && (v as number) >= least && (v as number) <= MOST_SEGMENTS);

/** @internal A recipe's `path` filled in, or null where the modeler has something to say about it, or it has letters nobody has shaped. */
export function outlinesOf(path: unknown): SolidOutlineData[] | null {
    const list = pathList(path);
    if (list.length > 1000) return null;
    const out: SolidOutlineData[] = [];
    for (const p of list) {
        if (typeof p !== "object" || p === null) return null;
        const o = p as Record<string, unknown>;
        const kind = o.circle !== undefined ? "circle" : o.rect !== undefined ? "rect" : "points";
        for (const key in o) if (o[key] !== undefined && key !== kind && !MAY[kind].includes(key)) return null;
        if (!count(o.segments, kind === "circle" ? 3 : 1)) return null;
        const segments = o.segments as number | undefined;
        if (kind === "circle") {
            const r = o.circle;
            if (!size(r) && !pair(r, size)) return null;
            out.push({ circle: typeof r === "number" ? [r, r] : r, segments: segments ?? 32 });
        } else if (kind === "rect") {
            if (!pair(o.rect, size) || !size(o.cornerRadius ?? 0)) return null;
            out.push({ rect: o.rect, cornerRadius: (o.cornerRadius ?? 0) as number, segments: segments ?? 8 });
        } else {
            const smooth = o.smooth === true, each = smooth ? segments ?? 8 : 1;
            const points = o.points as readonly D2[];
            if ((o.smooth !== undefined && typeof o.smooth !== "boolean") || !Array.isArray(points) || points.length < 3 || points.length > 20_000 || points.length * each > MOST_CORNERS) return null;
            if (!points.every((q) => pair(q, number)) || onOneLine(points)) return null;
            out.push({ points, smooth, segments: each });
        }
    }
    return out;
}
const MAY = { circle: ["segments"], rect: ["segments", "cornerRadius"], points: ["segments", "smooth"] };

/** Whether nothing lies between the points, however they are joined. */
function onOneLine(points: readonly D2[]): boolean {
    const [x, y] = points[0];
    let far: D2 = [0, 0], reach = 0, size = 0;
    for (const p of points) {
        const d = Math.hypot(p[0] - x, p[1] - y);
        size = Math.max(size, Math.abs(p[0]) + Math.abs(p[1]));
        if (d > reach) [far, reach] = [[p[0] - x, p[1] - y], d];
    }
    // What the modeler's own test (shapes/outline.rs) takes for flat.
    return points.every((p) => Math.abs((p[0] - x) * far[1] - (p[1] - y) * far[0]) <= size * size * 2e-7);
}
