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
/** What makes nothing, and is no mistake. */
const NOTHING = { circle: 0 };

/** @internal A path as recipes write it: drawn ones (`PathData`) become points, `steps` for each of their curves. */
export function pathField(path: SolidPath, steps: number = CURVE): unknown {
    const one = single(path, steps);
    if (one) return one.length === 1 ? one[0] : one.length === 0 ? NOTHING : one;
    const all = (path as readonly SolidPath[]).flatMap((p) => single(p, steps) ?? []);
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
    const o = path as { circle?: unknown; rect?: readonly number[]; cornerRadius?: number };
    if (o.circle !== undefined) return [{ ...path as object, circle: typeof o.circle === "number" ? Math.max(0, o.circle) : (o.circle as readonly number[]).map((v) => Math.max(0, v)) }];
    if (o.rect !== undefined) return [{ ...path as object, rect: o.rect.map((v) => Math.max(0, v)), ...(o.cornerRadius !== undefined && { cornerRadius: Math.max(0, o.cornerRadius) }) }];
    return [path];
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
        if (ring.length >= 3 && Math.abs(area(ring)) > 1e-12) rings.push(ring);
    }
    return rings;
}

function area(ring: readonly D2[]): number {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
    return a / 2;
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

/** @internal A recipe's `path` filled in, or null where it isn't one, or has letters nobody has shaped. */
export function outlinesOf(path: unknown): SolidOutlineData[] | null {
    const out: SolidOutlineData[] = [];
    for (const p of pathList(path)) {
        const o = p as { points?: readonly D2[]; smooth?: boolean; segments?: number; circle?: number | D2; rect?: D2; cornerRadius?: number };
        if (typeof o !== "object" || o === null) return null;
        if (o.circle !== undefined) out.push({ circle: typeof o.circle === "number" ? [o.circle, o.circle] : o.circle, segments: Math.max(3, o.segments ?? 32) });
        else if (o.rect !== undefined) out.push({ rect: o.rect, cornerRadius: o.cornerRadius ?? 0, segments: Math.max(1, o.segments ?? 8) });
        else if (Array.isArray(o.points) && o.points.length >= 3 && o.points.every((q) => Array.isArray(q) && q.length === 2)) {
            out.push({ points: o.points, smooth: o.smooth === true, segments: o.smooth ? Math.max(1, o.segments ?? 8) : 1 });
        } else return null;
    }
    return out;
}
