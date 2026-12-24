import { resolveVector3, type Vector3Input } from "../vector3";
import type { Segments3D } from "../segments";
import { outlinesOf, type SolidOutlineData } from "./outline";
import type { Bevel3D } from "./steps";

type Fields = Readonly<Record<string, unknown>>;
type D2 = readonly [number, number];
type D3 = readonly [number, number, number];

/** A shape with every number filled in: what a renderer that makes plain shapes itself reads. */
export type PlainShape3D =
    | { op: "box"; size: D3; cornerRadius: number; segments: D3 }
    | { op: "sphere"; radius: D3; segments: D2; turn: D2; latitude: D2; capped: boolean }
    | { op: "cylinder"; top: number; bottom: number; height: number; segments: D2; turn: D2; capped: boolean }
    | { op: "torus"; radius: number; thickness: number; segments: D2; turn: D2; capped: boolean }
    | { op: "torusKnot"; radius: number; thickness: number; segments: D2; windings: D2 }
    | { op: "capsule"; radius: number; height: number; segments: D2 }
    | { op: "polyhedron"; shape: number; radius: number; detail: number }
    | { op: "plane"; size: D2; segments: D2 }
    | { op: "circle"; radius: number; segments: number; turn: D2 }
    | { op: "ring"; radius: number; inner: number; segments: D2; turn: D2 }
    | { op: "lathe"; points: readonly D2[]; smooth: boolean; steps: number; segments: number; turn: D2; capped: boolean }
    | { op: "tube"; points: readonly D3[]; closed: boolean; radius: number; segments: D2; capped: boolean }
    | { op: "extrude"; outline: readonly SolidOutlineData[]; depth: number; bevel: Required<Bevel3D> | null };

/** @internal Names of the faces a shape can have, by the number the modeler gives them. */
export const SOLID_FACES = ["side", "top", "bottom", "front", "back", "left", "right", "start", "end", "round", "bevel", "inset", "inside", "rim"] as const;

/** Per direction the count unset, and the least that still makes a surface. `around`: one number says the first only. */
interface Segments {
    unset: readonly number[];
    least: readonly number[];
    around?: boolean;
}

interface ShapeRule {
    /** What it has where nothing is said. */
    unset: Fields;
    segments?: Segments;
    faces: readonly string[];
    /** Null where the modeler has something to say about it, which it does better. Absent for shapes only the modeler makes. */
    plain?: (f: Fields, segments: readonly number[]) => PlainShape3D | null;
}

/** @internal What a smooth line is divided into from one point to the next. */
export const STEPS = 8;
const TURNED = ["side", "top", "bottom", "start", "end"];
const POLYHEDRA = ["tetrahedron", "octahedron", "icosahedron", "dodecahedron"];
const MOST_SEGMENTS = 1024;

const num = (v: unknown) => v as number;
const turn = (f: Fields): D2 => [num(f.startAngle ?? 0), num(f.sweep ?? 360)];
const inTurn = ([start, sweep]: D2, most = 360) => Math.abs(start) <= 36000 && sweep >= 0 && sweep <= most;
const capped = (f: Fields) => f.capped !== false;
const cylinder = (f: Fields, top: number, bottom: number, [a, b]: readonly number[]): PlainShape3D | null => {
    const t = turn(f);
    return inTurn(t) ? { op: "cylinder", top, bottom, height: num(f.height), segments: [a, b], turn: t, capped: capped(f) } : null;
};

export const SHAPES: Readonly<Record<string, ShapeRule>> = {
    box: {
        unset: { width: 1, height: 1, depth: 1 }, segments: { unset: [1, 1, 1], least: [1, 1, 1] },
        faces: ["right", "left", "top", "bottom", "front", "back"],
        plain: (f, [x, y, z]) => ({ op: "box", size: [num(f.width), num(f.height), num(f.depth)], cornerRadius: num(f.cornerRadius ?? 0), segments: [x, y, z] }),
    },
    sphere: {
        unset: { radius: 1 }, segments: { unset: [32, 16], least: [3, 2] }, faces: TURNED,
        plain: (f, [a, b]) => {
            const r = f.radius as number | D3;
            const latitude: D2 = [num(f.startLatitude ?? 0), num(f.latitudeSweep ?? 180)];
            if (!inTurn(turn(f)) || !inTurn(latitude, 180) || latitude[0] < 0 || latitude[0] > 180) return null;
            return { op: "sphere", radius: typeof r === "number" ? [r, r, r] : [r[0], r[1], r[2]], segments: [a, b], turn: turn(f), latitude, capped: capped(f) };
        },
    },
    cylinder: {
        unset: { radius: 1, height: 1 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: TURNED,
        plain: (f, s) => {
            const r = f.radius as number | D2;
            return typeof r === "number" ? cylinder(f, r, r, s) : cylinder(f, r[0], r[1], s);
        },
    },
    cone: {
        unset: { radius: 1, height: 1 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: TURNED,
        plain: (f, s) => cylinder(f, 0, num(f.radius), s),
    },
    torus: {
        unset: { radius: 1, thickness: 0.4 }, segments: { unset: [16, 48], least: [3, 3] }, faces: ["side", "start", "end"],
        plain: (f, [a, b]) => {
            const radius = num(f.radius), thickness = num(f.thickness);
            if (!inTurn(turn(f)) || (thickness >= radius && radius > 0)) return null;
            return { op: "torus", radius, thickness, segments: [a, b], turn: turn(f), capped: capped(f) };
        },
    },
    torusKnot: {
        unset: { radius: 1, thickness: 0.4 }, segments: { unset: [64, 8], least: [3, 3] }, faces: ["side"],
        plain: (f, [a, b]) => {
            const [p, q] = (f.windings ?? [2, 3]) as D2;
            if (![p, q].every((w) => Number.isInteger(w) && w >= 1 && w <= 100)) return null;
            return { op: "torusKnot", radius: num(f.radius), thickness: num(f.thickness), segments: [a, b], windings: [p, q] };
        },
    },
    capsule: {
        unset: { radius: 0.5, height: 1 }, segments: { unset: [16, 8], least: [3, 1] }, faces: ["side"],
        plain: (f, [a, b]) => ({ op: "capsule", radius: num(f.radius), height: num(f.height), segments: [a, b] }),
    },
    polyhedron: {
        unset: { shape: "icosahedron", radius: 1 }, segments: { unset: [0], least: [0] }, faces: ["side"],
        plain: (f, [detail]) => {
            const shape = POLYHEDRA.indexOf(f.shape as string);
            return shape < 0 || detail > 64 ? null : { op: "polyhedron", shape, radius: num(f.radius), detail };
        },
    },
    plane: {
        unset: { width: 1, height: 1 }, segments: { unset: [1, 1], least: [1, 1] }, faces: ["front"],
        plain: (f, [a, b]) => ({ op: "plane", size: [num(f.width), num(f.height)], segments: [a, b] }),
    },
    circle: {
        unset: { radius: 1 }, segments: { unset: [32], least: [3] }, faces: ["front"],
        plain: (f, [a]) => (inTurn(turn(f)) ? { op: "circle", radius: num(f.radius), segments: a, turn: turn(f) } : null),
    },
    ring: {
        unset: { radius: 1, innerRadius: 0.5 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: ["front"],
        plain: (f, [a, b]) => {
            const radius = num(f.radius), inner = num(f.innerRadius);
            return !inTurn(turn(f)) || inner > radius ? null : { op: "ring", radius, inner, segments: [a, b], turn: turn(f) };
        },
    },
    lathe: {
        unset: {}, segments: { unset: [32, NaN], least: [3, 1], around: true }, faces: TURNED,
        plain: (f, [around, steps]) => {
            const points = f.points as readonly D2[], smooth = f.smooth === true;
            const apart = points.some((p, i) => i > 0 && Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-9);
            const each = Number.isNaN(steps) ? (smooth ? STEPS : 1) : steps;
            if (!inTurn(turn(f)) || !apart || points.some((p) => p[0] < 0) || points.every((p) => p[0] < 1e-9) || points.length * each > 100_000) return null;
            return { op: "lathe", points, smooth, steps: each, segments: around, turn: turn(f), capped: capped(f) };
        },
    },
    tube: {
        unset: { radius: 1 }, segments: { unset: [STEPS, 8], least: [1, 3] }, faces: ["side", "start", "end"],
        plain: (f, [steps, around]) => {
            const points = f.points as readonly D3[], closed = f.closed === true;
            const near = (a: D3, b: D3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-9;
            if (points.length < (closed ? 3 : 2) || points.some((p, i) => i > 0 && near(p, points[i - 1])) || (closed && near(points[0], points[points.length - 1]))) return null;
            return { op: "tube", points, closed, radius: num(f.radius), segments: [(points.length - (closed ? 0 : 1)) * steps, around], capped: capped(f) };
        },
    },
    extrude: {
        unset: { depth: 1 }, faces: ["front", "back", "side"],
        plain: (f) => {
            const outline = outlinesOf(f.path);
            return outline && { op: "extrude", outline, depth: num(f.depth), bevel: (f.bevel as Required<Bevel3D> | undefined) ?? null };
        },
    },
    sweep: { unset: {}, segments: { unset: [NaN], least: [1] }, faces: ["side", "start", "end"] },
    loft: { unset: {}, segments: { unset: [NaN], least: [1] }, faces: ["side", "start", "end"] },
};

const cut = (v: number, least: number) => Math.min(MOST_SEGMENTS, Math.max(least, Math.floor(v)));

/** Whole counts within what the shape takes, so a tween of them never fails. */
export function segmentsField(rule: Segments, given: Segments3D): number | number[] {
    if (typeof given === "number") return rule.around ? cut(given, rule.least[0]) : rule.unset.length === 1 ? cut(given, rule.least[0]) : rule.unset.map((_, i) => cut(given, rule.least[i]));
    return given.slice(0, rule.unset.length).map((v, i) => cut(v, rule.least[i]));
}

const NONE: readonly number[] = [];
/** @internal The shape a step's fields describe, or null where only the modeler can make it or say what is wrong. */
export function plainShape(op: string, f: Fields): PlainShape3D | null {
    const rule = SHAPES[op];
    if (!rule?.plain || !finite(f)) return null;
    const given = f.segments as number | readonly number[] | undefined;
    const unset = rule.segments?.unset ?? NONE;
    const segments = given === undefined ? unset : unset.map((n, i) => (typeof given === "number" ? (i === 0 ? given : n) : given[i] ?? n));
    return rule.plain(f, segments);
}

function finite(v: unknown): boolean {
    if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) <= 1e6;
    if (Array.isArray(v)) return v.every(finite);
    if (typeof v !== "object") return true;
    for (const key in v) if (!finite((v as Fields)[key])) return false;
    return true;
}

/** @internal */
export function vectorField(v: Vector3Input): D3 {
    const { x, y, z } = resolveVector3(v);
    return [x, y, z];
}

/** @internal An extrusion's rim with every number filled in. */
export function bevelField(bevel: number | Bevel3D): Required<Bevel3D> {
    const o = typeof bevel === "number" ? { size: bevel } : bevel;
    const size = Math.max(0, o.size ?? 0.1);
    return { size, thickness: Math.max(0, o.thickness ?? size * 2), offset: o.offset ?? 0, segments: Math.min(16, cut(o.segments ?? 3, 1)) };
}

