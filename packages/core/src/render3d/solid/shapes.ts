import type { Vector3Input } from "../vector3";
import type { Segments3D } from "../segments";
import { outlinesOf, wholeCount, type SolidOutlineData } from "./outline";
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

type Check = (v: unknown) => boolean;

interface ShapeRule {
    /** What it has where nothing is said. */
    unset: Fields;
    segments?: Segments;
    /** Every face one of these can have; {@link facesOf} says which a certain one has. */
    faces: readonly string[];
    /** Its fields, and what they may be, as `recipe.rs` in the modeler has them. Absent for shapes only the modeler makes. */
    fields?: Readonly<Record<string, Check>>;
    /** From fields that are right. Null where the modeler has something to say about it, which it does better. */
    plain?: (f: Fields, segments: readonly number[]) => PlainShape3D | null;
}

/** @internal What a smooth line is divided into from one point to the next. */
export const STEPS = 8;
const TURNED = ["side", "top", "bottom", "start", "end"];
const MOST_WINDINGS = 100;
const POLYHEDRA = ["tetrahedron", "octahedron", "icosahedron", "dodecahedron"];

const within = (from: number, to: number): Check => (v) => typeof v === "number" && v >= from && v <= to;
const any = within(-1e6, 1e6), size = within(0, 1e6), angle = within(-36000, 36000);
const flag: Check = (v) => typeof v === "boolean";
const list = (n: number, of: Check): Check => (v) => Array.isArray(v) && v.length === n && v.every(of);
const either = (a: Check, b: Check): Check => (v) => a(v) || b(v);
const points = (n: number, least: number): Check => (v) => Array.isArray(v) && v.length >= least && v.length <= 20_000 && v.every(list(n, any));
/** Up to 100 bytes. */
const name: Check = (v) => typeof v === "string" && v !== "" && (v.length <= 33 || (v.length <= 100 && /^[ -~]*$/.test(v)));
const object = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const BEVEL: Readonly<Record<string, Check>> = { size, thickness: size, offset: any, segments: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 16 };
const TURN = { startAngle: angle, sweep: within(0, 360) }, CAPPED = { capped: flag }, ROUND = { radius: size, thickness: size };

/** @internal What any step may have, as far as a plain shape can take it. */
export const COMMON: Readonly<Record<string, Check>> = {
    position: list(3, any), rotation: list(3, angle), scale: list(3, within(-1000, 1000)),
    mirror: (v) => v === "x" || v === "y" || v === "z",
    part: name, uv: (v) => v === "shape",
    faces: (v) => object(v) && Object.values(v).every(name),
};

const num = (v: unknown) => v as number;
const turn = (f: Fields): D2 => [num(f.startAngle ?? 0), num(f.sweep ?? 360)];
const capped = (f: Fields) => f.capped !== false;
const cylinder = (f: Fields, top: number, bottom: number, [a, b]: readonly number[]): PlainShape3D =>
    ({ op: "cylinder", top, bottom, height: num(f.height), segments: [a, b], turn: turn(f), capped: capped(f) });

export const SHAPES: Readonly<Record<string, ShapeRule>> = {
    box: {
        unset: { width: 1, height: 1, depth: 1 }, segments: { unset: [1, 1, 1], least: [1, 1, 1] },
        faces: ["right", "left", "top", "bottom", "front", "back"], fields: { width: size, height: size, depth: size, cornerRadius: size },
        plain: (f, [x, y, z]) => ({ op: "box", size: [num(f.width), num(f.height), num(f.depth)], cornerRadius: num(f.cornerRadius ?? 0), segments: [x, y, z] }),
    },
    sphere: {
        unset: { radius: 1 }, segments: { unset: [32, 16], least: [3, 2] }, faces: TURNED,
        fields: { radius: either(size, list(3, size)), startLatitude: within(0, 180), latitudeSweep: within(0, 180), ...TURN, ...CAPPED },
        plain: (f, [a, b]) => {
            const r = f.radius as number | D3;
            const latitude: D2 = [num(f.startLatitude ?? 0), num(f.latitudeSweep ?? 180)];
            return { op: "sphere", radius: typeof r === "number" ? [r, r, r] : [r[0], r[1], r[2]], segments: [a, b], turn: turn(f), latitude, capped: capped(f) };
        },
    },
    cylinder: {
        unset: { radius: 1, height: 1 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: TURNED,
        fields: { radius: either(size, list(2, size)), height: size, ...TURN, ...CAPPED },
        plain: (f, s) => {
            const r = f.radius as number | D2;
            return typeof r === "number" ? cylinder(f, r, r, s) : cylinder(f, r[0], r[1], s);
        },
    },
    cone: {
        unset: { radius: 1, height: 1 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: TURNED,
        fields: { radius: size, height: size, ...TURN, ...CAPPED },
        plain: (f, s) => cylinder(f, 0, num(f.radius), s),
    },
    torus: {
        unset: { radius: 1, thickness: 0.4 }, segments: { unset: [16, 48], least: [3, 3] }, faces: ["side", "start", "end"], fields: { ...ROUND, ...TURN, ...CAPPED },
        plain: (f, [a, b]) => {
            const radius = num(f.radius), thickness = num(f.thickness);
            if (thickness >= radius && radius > 0) return null;
            return { op: "torus", radius, thickness, segments: [a, b], turn: turn(f), capped: capped(f) };
        },
    },
    torusKnot: {
        unset: { radius: 1, thickness: 0.4 }, segments: { unset: [64, 8], least: [3, 3] }, faces: ["side"],
        fields: { ...ROUND, windings: list(2, (w) => Number.isInteger(w) && (w as number) >= 1 && (w as number) <= MOST_WINDINGS) },
        plain: (f, [a, b]) => {
            const [p, q] = (f.windings ?? [2, 3]) as D2;
            return { op: "torusKnot", radius: num(f.radius), thickness: num(f.thickness), segments: [a, b], windings: [p, q] };
        },
    },
    capsule: {
        unset: { radius: 0.5, height: 1 }, segments: { unset: [16, 8], least: [3, 1] }, faces: ["side"], fields: { radius: size, height: size },
        plain: (f, [a, b]) => ({ op: "capsule", radius: num(f.radius), height: num(f.height), segments: [a, b] }),
    },
    polyhedron: {
        unset: { shape: "icosahedron", radius: 1 }, segments: { unset: [0], least: [0] }, faces: ["side"], fields: { shape: (v) => POLYHEDRA.includes(v as string), radius: size },
        plain: (f, [detail]) => (detail > 64 ? null : { op: "polyhedron", shape: POLYHEDRA.indexOf(f.shape as string), radius: num(f.radius), detail }),
    },
    plane: {
        unset: { width: 1, height: 1 }, segments: { unset: [1, 1], least: [1, 1] }, faces: ["front"], fields: { width: size, height: size },
        plain: (f, [a, b]) => ({ op: "plane", size: [num(f.width), num(f.height)], segments: [a, b] }),
    },
    circle: {
        unset: { radius: 1 }, segments: { unset: [32], least: [3] }, faces: ["front"], fields: { radius: size, ...TURN },
        plain: (f, [a]) => ({ op: "circle", radius: num(f.radius), segments: a, turn: turn(f) }),
    },
    ring: {
        unset: { radius: 1, innerRadius: 0.5 }, segments: { unset: [32, 1], least: [3, 1], around: true }, faces: ["front"], fields: { radius: size, innerRadius: size, ...TURN },
        plain: (f, [a, b]) => {
            const radius = num(f.radius), inner = num(f.innerRadius);
            return inner > radius && radius > 0 ? null : { op: "ring", radius, inner, segments: [a, b], turn: turn(f) };
        },
    },
    lathe: {
        unset: {}, segments: { unset: [32, NaN], least: [3, 1], around: true }, faces: TURNED, fields: { points: points(2, 2), smooth: flag, ...TURN, ...CAPPED },
        plain: (f, [around, steps]) => {
            const points = f.points as readonly D2[] | undefined, smooth = f.smooth === true;
            if (!points) return null;
            const apart = points.some((p, i) => i > 0 && Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-9);
            const each = Number.isNaN(steps) ? (smooth ? STEPS : 1) : steps;
            if (!apart || points.some((p) => p[0] < 0) || points.every((p) => p[0] < 1e-9) || points.length * each > 100_000) return null;
            return { op: "lathe", points, smooth, steps: each, segments: around, turn: turn(f), capped: capped(f) };
        },
    },
    tube: {
        unset: { radius: 1 }, segments: { unset: [STEPS, 8], least: [1, 3] }, faces: ["side", "start", "end"],
        fields: { points: points(3, 2), closed: flag, radius: size, ...CAPPED },
        plain: (f, [steps, around]) => {
            const points = f.points as readonly D3[] | undefined, closed = f.closed === true;
            if (!points || points.length < (closed ? 3 : 2) || points.some((p, i) => i > 0 && near(p, points[i - 1])) || (closed && near(points[0], points[points.length - 1]))) return null;
            return { op: "tube", points, closed, radius: num(f.radius), segments: [(points.length - (closed ? 0 : 1)) * steps, around], capped: capped(f) };
        },
    },
    extrude: {
        unset: { depth: 1 }, faces: ["front", "back", "side"],
        fields: { path: () => true, depth: size, bevel: (v) => object(v) && Object.entries(v).every(([key, n]) => BEVEL[key]?.(n)) && size(v.size) && size(v.thickness) },
        plain: (f) => {
            const outline = f.path === undefined ? null : outlinesOf(f.path);
            return outline && { op: "extrude", outline, depth: num(f.depth), bevel: (f.bevel as Required<Bevel3D> | undefined) ?? null };
        },
    },
    sweep: { unset: {}, segments: { unset: [NaN], least: [1] }, faces: ["side", "start", "end"] },
    loft: { unset: {}, segments: { unset: [NaN], least: [1] }, faces: ["side", "start", "end"] },
};

/** Whole counts within what the shape takes, so a tween of them never fails. What is no count stays, for the modeler to say so. */
export function segmentsField(rule: Segments, given: Segments3D): unknown {
    if (typeof given === "number") return rule.around || rule.unset.length === 1 ? wholeCount(given, rule.least[0]) : rule.unset.map((_, i) => wholeCount(given, rule.least[i]));
    return Array.isArray(given) ? given.slice(0, rule.unset.length).map((v: unknown, i) => (typeof v === "number" ? wholeCount(v, rule.least[i]) : v)) : given;
}

function segmentsRight({ least }: Segments, v: unknown): boolean {
    const is = (n: unknown, i: number) => Number.isInteger(n) && (n as number) >= least[i] && (n as number) <= 1024;
    return Array.isArray(v) ? v.length > 0 && v.length <= least.length && v.every(is) : is(v, 0);
}

const NONE: readonly number[] = [];
/** @internal The shape a step's fields describe, or null where only the modeler can make it or say what is wrong. */
export function plainShape(op: string, f: Fields): PlainShape3D | null {
    const rule = shapeRule(op);
    if (!rule?.plain) return null;
    // Whatever isn't as it should be is for the modeler to say, in the words it has for it anywhere.
    for (const key in f) {
        const is = rule.fields![key] ?? COMMON[key];
        if (!(is ? is(f[key]) : key === "segments" && rule.segments && segmentsRight(rule.segments, f[key]))) return null;
    }
    const given = f.segments as number | readonly number[] | undefined;
    const unset = rule.segments?.unset ?? NONE;
    const segments = given === undefined ? unset : unset.map((n, i) => (typeof given === "number" ? (i === 0 ? given : n) : given[i] ?? n));
    return rule.plain(f, segments);
}

/** @internal Any way to write a vector as three numbers. What is none stays as it is, for the modeler to say so. */
export function vectorField(v: Vector3Input): D3 {
    if (typeof v === "number") return [v, v, v];
    if (Array.isArray(v)) return [or0(v[0]), or0(v[1]), or0(v[2])];
    if (!object(v)) return v as never;
    const { x, y, z } = v as Partial<Record<"x" | "y" | "z", number>>;
    return x === undefined && y === undefined && z === undefined ? v as never : [or0(x), or0(y), or0(z)];
}
const or0 = (v: number | undefined) => (v === undefined ? 0 : v);

/** @internal An extrusion's rim with every number filled in. Undefined where it has none. */
export function bevelField(bevel: unknown): unknown {
    if (typeof bevel !== "number" && !object(bevel)) return bevel;
    const o: Fields = typeof bevel === "number" ? { size: bevel } : bevel;
    const size = least0(o.size ?? 0.1);
    const out = {
        ...o, size, thickness: least0(o.thickness ?? (typeof size === "number" ? size * 2 : 0)), offset: o.offset ?? 0,
        segments: typeof o.segments === "number" ? Math.min(16, wholeCount(o.segments, 1)) : o.segments ?? 3,
    };
    return out.size === 0 && out.thickness === 0 ? undefined : out;
}

/** @internal What a line of no length comes to. */
export const NO_LINE: readonly D3[] = [];
/** @internal The points of a line without those that lie on the one before. */
export function lineField(given: unknown, closed: boolean): unknown {
    if (!Array.isArray(given)) return given;
    const all = given.map(vectorField), out: D3[] = [];
    if (!all.every((p) => Array.isArray(p))) return all;
    for (const p of all) if (out.length === 0 || !near(p, out[out.length - 1])) out.push(p);
    while (closed && out.length > 1 && near(out[0], out[out.length - 1])) out.pop();
    return out.length < 2 && all.length > 1 ? NO_LINE : out;
}
const near = (a: D3, b: D3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-9;

/** @internal The rule of a shape; nothing for any other step. */
export const shapeRule = (op: string): ShapeRule | undefined => (Object.hasOwn(SHAPES, op) ? SHAPES[op] : undefined);

const words = new Map<string, ReadonlySet<string>>();
/** @internal What may be said of a shape, but for its place. */
export function shapeWords(op: string): ReadonlySet<string> {
    let out = words.get(op);
    if (!out) words.set(op, (out = new Set([...Object.keys(SHAPES[op].fields ?? {}), "segments", "name", "part", "uv", "crease", "mirror", "faces"])));
    return out;
}

/** @internal The faces this very shape has: a whole turn has no `start`, and a ball no `top`. As the modeler finds them. */
export function facesOf(s: PlainShape3D): readonly string[] {
    const all = SHAPES[s.op].faces;
    const ends = "turn" in s && s.turn[1] < 360;
    const has = (top: boolean, bottom: boolean) => all.filter((f) => f === "side" || (f === "top" ? top : f === "bottom" ? bottom : ends));
    if (s.op === "tube") return s.capped && !s.closed ? all : ["side"];
    if (s.op !== "sphere" && s.op !== "cylinder" && s.op !== "torus" && s.op !== "lathe") return all;
    const drawn = s.op === "lathe" ? flatEnds(s.points) : [];
    if (!s.capped) return all.filter((f) => f === "side" || drawn.includes(f));
    if (s.op === "sphere") return has(s.latitude[0] > 1e-7, s.latitude[0] + s.latitude[1] < 180 - 1e-7);
    if (s.op !== "lathe") return s.op === "torus" ? has(false, false) : has(s.top > 0, s.bottom > 0);
    const first = s.points[0], last = s.points[s.points.length - 1];
    const eps = Math.max(...s.points.map((p) => Math.abs(p[0]) + Math.abs(p[1]))) * 1e-9;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) return has(false, false);
    const top = drawn.includes("top"), bottom = drawn.includes("bottom");
    // Which end is up is which way the profile runs, joined along the axis.
    let area = 0, before: D2 = [0, first[1]];
    for (const p of [...s.points, [0, last[1]] as const]) {
        area += before[0] * p[1] - before[1] * p[0];
        before = p;
    }
    area += before[0] * first[1];
    const [up, down] = area > 0 ? [last, first] : [first, last];
    const faces = has(top || up[0] > eps, bottom || down[0] > eps);
    // Of flat discs, a part of a turn has no cut to show.
    const flat = s.points.every((p, i) => i === 0 || Math.max(p[0], s.points[i - 1][0]) <= eps || Math.abs(p[1] - s.points[i - 1][1]) <= eps);
    return flat ? faces.filter((f) => f !== "start" && f !== "end") : faces;
}

/** The ends of a lathe's profile that go flat to the axis from a sharp corner, which are faces as those closed for it are. As `lathe` in the modeler's `primitives.rs` has it. */
function flatEnds(given: readonly D2[]): string[] {
    const apart = (a: D2, b: D2) => Math.hypot(a[0] - b[0], a[1] - b[1]) >= 1e-12;
    const points: D2[] = [], twice: boolean[] = [];
    for (const p of given) {
        if (points.length > 0 && !apart(points[points.length - 1], p)) twice[twice.length - 1] = true;
        else {
            points.push(p);
            twice.push(false);
        }
    }
    const n = points.length, eps = 1e-9 * Math.max(...points.flat().map(Math.abs));
    if (n < 3 || !apart(points[0], points[n - 1])) return [];
    const heights = points.map((p) => p[1]), low = Math.min(...heights), high = Math.max(...heights);
    const sharp = (j: number) => {
        const [a, b] = [j - 1, j].map((i) => [points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]]);
        return twice[j] || a[0] * b[0] + a[1] * b[1] < Math.cos((75 * Math.PI) / 180) * Math.hypot(...a) * Math.hypot(...b);
    };
    return [[0, 1], [n - 1, -1]].flatMap(([from, step]) => {
        const [r, y] = points[from], face = y <= low + eps ? "bottom" : "top";
        if (r > eps || (face === "top" && y < high - eps)) return [];
        let last = from;
        while (points[last + step] && Math.abs(points[last + step][1] - y) <= eps) last += step;
        return last > 0 && last < n - 1 && last !== from && sharp(last) ? [face] : [];
    });
}

/** @internal `[distance from the axis, height]`. Just past the axis is on it. */
export function flatPoint(p: unknown): unknown {
    const o = p as { x?: number; y?: number } & readonly number[];
    if (Array.isArray(p)) return p.map((v, i) => (i === 0 ? least0(v) : v));
    return typeof p !== "object" || p === null || (o.x === undefined && o.y === undefined) ? p : [least0(o.x ?? 0), o.y ?? 0];
}
const least0 = (v: unknown) => (typeof v === "number" ? Math.max(0, v) : v);
