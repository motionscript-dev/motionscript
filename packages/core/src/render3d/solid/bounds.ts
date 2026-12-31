import { multiply4, transformMatrix4, type Matrix4 } from "../matrix4";
import { centeredBox3, corners3, transformBox3, unionBox3, type Box3 } from "../bounds3d";
import type { Vector3 } from "../vector3";
import { isSolidText, pathList } from "./outline";
import { sculptBoxes, sculptParts } from "./sculpt-bounds";
import { facesOf, plainShape, shapeRule } from "./shapes";
import { plainNames, type Solid } from "./solid";
import type { SolidPath, SolidStepOptions } from "./steps";

/**
 * Boxes for a solid nobody has built yet, step by step from its numbers. Never too small: what is cut away still
 * counts, and what is bent or lies on a curve gets room. The mesh itself says how big it is exactly.
 */

type Fields = Readonly<Record<string, unknown>>;
export type Axis = "x" | "y" | "z";
export const AXES = ["x", "y", "z"] as const;
export const num = (v: unknown, unset = 0) => (typeof v === "number" ? v : unset);

/** @internal How a step places what it makes. */
export function placement(f: Pick<SolidStepOptions, "position" | "rotation" | "scale" | "mirror">): Matrix4 {
    const m = transformMatrix4({ position: f.position, rotation: f.rotation, scale: f.scale }, null);
    if (f.mirror === undefined) return m;
    const flip = { x: 1, y: 1, z: 1, [f.mirror]: -1 };
    return multiply4(m, [flip.x, 0, 0, 0, 0, flip.y, 0, 0, 0, 0, flip.z, 0, 0, 0, 0, 1]);
}

const known = new WeakMap<Solid, Box3 | null>();

export function stepBounds(solid: Solid): Box3 | null {
    const before = known.get(solid);
    if (before !== undefined) return before;
    const f = solid.fields;
    const box = measured(() => {
        const rule = BOXES[solid.op];
        const inner = rule ? rule(f) : ((f.of ?? f.from) as Solid | undefined)?.bounds ?? null;
        const placed = f.position !== undefined || f.rotation !== undefined || f.scale !== undefined || f.mirror !== undefined;
        return inner && placed ? transformBox3(inner, placement(f as SolidStepOptions)) : inner;
    });
    known.set(solid, box);
    return box;
}

/** Null where the numbers make no sense. The modeler says which, and nothing of it is drawn. */
function measured(box: () => Box3 | null): Box3 | null {
    try {
        const b = box();
        return b && AXES.every((k) => Number.isFinite(b.min[k]) && Number.isFinite(b.max[k])) ? b : null;
    } catch {
        return null;
    }
}

/** Which side of a shape's box each of its faces is on; one that isn't here goes around. */
const SIDES: Readonly<Record<string, readonly [Axis, "min" | "max"]>> = {
    right: ["x", "max"], left: ["x", "min"], top: ["y", "max"], bottom: ["y", "min"], front: ["z", "max"], back: ["z", "min"],
};

/** @internal A box around what of `solid` is called `name`, by its steps as {@link stepBounds} is. `unnamed` is what a step around it calls what has no name. */
export function partBox(solid: Solid, name: string): Box3 | null {
    return measured(() => namedBox(solid, name));
}
function namedBox(solid: Solid, name: string, unnamed?: string): Box3 | null {
    const f = solid.fields, called = (f.part as string | undefined) ?? unnamed;
    const shape = shapeRule(solid.op);
    let box: Box3 | null = null;
    if (shape) {
        const whole = BOXES[solid.op]?.(f) ?? null;
        if (!whole) return null;
        const one = plainShape(solid.op, f);
        for (const face of one ? facesOf(one) : shape.faces) {
            if (((f.faces as Record<string, string> | undefined)?.[face] ?? called ?? face) !== name) continue;
            const side = SIDES[face];
            const at = side && { ...whole, [side[1] === "min" ? "max" : "min"]: { ...whole[side[1] === "min" ? "max" : "min"], [side[0]]: whole[side[1]][side[0]] } };
            box = unionBox3(box, at ?? whole);
        }
    } else if (solid.op === "sculpt") {
        const { whole, parts, out } = sculptBoxes(f);
        // What it starts from keeps its names.
        const before = f.of === undefined ? null : grown(namedBox(f.of as Solid, name, called), out);
        box = called === name ? whole : unionBox3(parts.get(name) ?? null, before);
    } else if (solid.op === "subtract") {
        const from = f.from as Solid;
        box = namedBox(from, name, called);
        for (const cut of f.cut as readonly Solid[]) box = unionBox3(box, overlap(namedBox(cut, name, called), from.bounds));
    } else if (solid.op === "intersect") {
        const every = f.of as readonly Solid[];
        for (const s of every) box = unionBox3(box, every.reduce<Box3 | null>((b, other) => (other === s ? b : overlap(b, other.bounds)), namedBox(s, name, called)));
    } else if (Array.isArray(f.of)) {
        for (const s of f.of as readonly Solid[]) box = unionBox3(box, namedBox(s, name, called));
    } else {
        // What a step does to a box around all of it, it does to one around a part.
        const inner = f.of === undefined ? null : namedBox(f.of as Solid, name, called);
        const over = (bounds: Box3 | null) => (BOXES[solid.op] ? BOXES[solid.op]({ ...f, of: { bounds } }) : bounds);
        box = inner && over(inner);
        if (Object.values((f.faces ?? {}) as Record<string, string>).includes(name)) box = unionBox3(box, over((f.of as Solid).bounds));
    }
    const placed = f.position !== undefined || f.rotation !== undefined || f.scale !== undefined || f.mirror !== undefined;
    return box && placed ? transformBox3(box, placement(f as SolidStepOptions)) : box;
}

/** @internal Every name given in a solid, or its faces' own where it is one plain shape. */
export function partsOf(solid: Solid): readonly string[] {
    const plain = solid.plain();
    if (plain) return plainNames(plain);
    const out = new Set<string>();
    for (const node of Object.values(solid.recipe.nodes ?? {}) as (Fields | null)[]) {
        for (const name of [node?.part, ...Object.values(node?.faces ?? {})]) if (typeof name === "string") out.add(name);
        if (node?.op === "sculpt") for (const name of sculptParts(node)) out.add(name);
    }
    return [...out];
}

export function overlap(a: Box3 | null, b: Box3 | null): Box3 | null {
    if (!a || !b) return null;
    const box = { min: { x: Math.max(a.min.x, b.min.x), y: Math.max(a.min.y, b.min.y), z: Math.max(a.min.z, b.min.z) }, max: { x: Math.min(a.max.x, b.max.x), y: Math.min(a.max.y, b.max.y), z: Math.min(a.max.z, b.max.z) } };
    return AXES.some((k) => box.min[k] > box.max[k]) ? null : box;
}

const all = (solids: unknown): Box3 | null => (solids as readonly Solid[]).reduce<Box3 | null>((box, s) => unionBox3(box, s.bounds), null);
const of = (f: Fields) => (f.of as Solid).bounds;
export const moved = (b: Box3, by: Vector3): Box3 => ({ min: plus(b.min, by), max: plus(b.max, by) });
const plus = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const grown = (b: Box3 | null, by: number): Box3 | null => b && { min: plus(b.min, { x: -by, y: -by, z: -by }), max: plus(b.max, { x: by, y: by, z: by }) };
const sized = (sizes: readonly number[], box: Box3): Box3 | null => (sizes.some((s) => s === 0) ? null : box);
export const reach = (b: Box3) => Math.max(...corners3(b).map((c) => Math.hypot(c.x, c.y, c.z)));

export function around(points: readonly (readonly number[])[], smooth = false): Box3 | null {
    if (points.length === 0) return null;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of points) {
        for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], p[k] ?? 0);
            hi[k] = Math.max(hi[k], p[k] ?? 0);
        }
    }
    // How far a smooth line may leave the box of its points.
    const out = smooth ? Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 0.12 : 0;
    return grown({ min: { x: lo[0], y: lo[1], z: lo[2] }, max: { x: hi[0], y: hi[1], z: hi[2] } }, out);
}

export function outline(path: unknown): Box3 | null {
    return pathList(path).reduce<Box3 | null>((box, p) => {
        const o = p as Exclude<SolidPath, string> & { points?: number[][]; circle?: number | number[]; rect?: number[]; smooth?: boolean };
        if (isSolidText(o)) {
            // No letter is wider than about its size, and lines are a little more apart than that.
            const size = o.fontSize ?? 1, lines = o.text.split("\n");
            return unionBox3(box, centeredBox3(Math.max(...lines.map((l) => l.length)) * (size + Math.max(0, o.letterSpacing ?? 0)) * 0.5, lines.length * size * 0.75, 0));
        }
        if (o.circle !== undefined) {
            const [x, y] = typeof o.circle === "number" ? [o.circle, o.circle] : o.circle;
            return x === 0 || y === 0 ? box : unionBox3(box, centeredBox3(x, y, 0));
        }
        if (o.rect !== undefined) return unionBox3(box, sized(o.rect, centeredBox3(o.rect[0] / 2, o.rect[1] / 2, 0)));
        return unionBox3(box, around(Array.isArray(o.points) ? o.points : [], o.smooth));
    }, null);
}

export function radii(r: unknown): number[] {
    return typeof r === "number" ? [r] : [...(r as readonly number[])];
}

/** Turned all the way about `axis`, which is where the copies of a full circle reach. */
function turned(b: Box3, axis: Axis): Box3 {
    const [u, v] = AXES.filter((k) => k !== axis);
    const r = Math.max(...corners3(b).map((c) => Math.hypot(c[u], c[v])));
    const at = (side: Vector3, way: number) => ({ [axis]: side[axis], [u]: r * way, [v]: r * way }) as unknown as Vector3;
    return { min: at(b.min, -1), max: at(b.max, 1) };
}

/** Null where there is nothing. An op that isn't here is as big as what it works on. */
export const BOXES: Readonly<Record<string, (f: Fields) => Box3 | null>> = {
    box: (f) => sized([num(f.width), num(f.height), num(f.depth)], centeredBox3(num(f.width) / 2, num(f.height) / 2, num(f.depth) / 2)),
    sphere: (f) => {
        const [x, y = x, z = x] = radii(f.radius);
        return sized([x, y, z], centeredBox3(x, y, z));
    },
    cylinder: (f) => {
        const r = Math.max(...radii(f.radius));
        return sized([r, num(f.height)], centeredBox3(r, num(f.height) / 2, r));
    },
    cone: (f) => sized([num(f.radius), num(f.height)], centeredBox3(num(f.radius), num(f.height) / 2, num(f.radius))),
    torus: (f) => {
        const r = num(f.radius) + num(f.thickness);
        return sized([num(f.radius), num(f.thickness)], centeredBox3(r, r, num(f.thickness)));
    },
    torusKnot: (f) => {
        const r = num(f.radius), t = num(f.thickness);
        return sized([r, t], centeredBox3(r * 1.5 + t, r * 1.5 + t, r * 0.5 + t));
    },
    capsule: (f) => sized([num(f.radius)], centeredBox3(num(f.radius), num(f.height) / 2 + num(f.radius), num(f.radius))),
    polyhedron: (f) => sized([num(f.radius)], centeredBox3(num(f.radius), num(f.radius), num(f.radius))),
    plane: (f) => sized([num(f.width), num(f.height)], centeredBox3(num(f.width) / 2, num(f.height) / 2, 0)),
    circle: (f) => sized([num(f.radius)], centeredBox3(num(f.radius), num(f.radius), 0)),
    ring: (f) => sized([num(f.radius)], centeredBox3(num(f.radius), num(f.radius), 0)),
    lathe: (f) => {
        const box = around((f.points ?? []) as number[][], f.smooth === true);
        return box && turned({ min: { ...box.min, z: 0 }, max: { ...box.max, z: 0 } }, "y");
    },
    tube: (f) => sized([num(f.radius)], grown(around((f.points ?? []) as number[][], true), num(f.radius)) ?? centeredBox3(0, 0, 0)),
    extrude: (f) => {
        const flat = outline(f.path), depth = num(f.depth);
        if (!flat || depth === 0) return null;
        const b = f.bevel as { size: number; thickness: number; offset: number } | undefined;
        const out = b ? Math.max(0, b.size + b.offset) : 0, past = b?.thickness ?? 0;
        return { min: { x: flat.min.x - out, y: flat.min.y - out, z: 0 - past }, max: { x: flat.max.x + out, y: flat.max.y + out, z: depth + past } };
    },
    sweep: (f) => {
        const flat = outline(f.path);
        return flat && grown(around((f.points ?? []) as number[][], f.smooth === true), reach(flat) * Math.max(1, num(f.endScale, 1)) * (f.smooth === true ? 1 : Math.SQRT2));
    },
    loft: (f) => {
        const box = ((f.sections ?? []) as readonly SolidStepOptions[]).reduce<Box3 | null>((b, s) => {
            const flat = outline((s as { path?: unknown }).path) ?? centeredBox3(0, 0, 0);
            return unionBox3(b, transformBox3(flat, placement(s)));
        }, null);
        return f.smooth === true && box ? around(corners3(box).map((c) => [c.x, c.y, c.z]), true) : box;
    },

    sculpt: (f) => sculptBoxes(f).whole,

    union: (f) => all(f.of),
    group: (f) => all(f.of),
    intersect: (f) => {
        const boxes = (f.of as readonly Solid[]).map((s) => s.bounds);
        return boxes.reduce(overlap);
    },
    mirror: (f) => {
        const box = of(f), axis = f.axis as Axis;
        if (!box || !AXES.includes(axis)) return box;
        const back = (v: Vector3) => ({ ...v, [axis]: 2 * num(f.offset) - v[axis] });
        const a = back(box.min), b = back(box.max);
        return unionBox3(box, { min: { ...a, [axis]: b[axis] }, max: { ...b, [axis]: a[axis] } });
    },
    array: (f) => {
        const box = of(f), n = num(f.count);
        if (!box || n === 0) return null;
        const [x = 0, y = 0, z = 0] = ((f.step ?? []) as number[]).map((v) => v * (n - 1));
        return unionBox3(box, moved(box, { x, y, z }));
    },
    radial: (f) => {
        const box = of(f), n = num(f.count), axis = (f.axis ?? "y") as Axis;
        if (!box || n === 0) return null;
        const ring = turned(box, axis);
        return unionBox3(ring, moved(ring, { x: 0, y: 0, z: 0, [axis]: num(f.rise) * (n - 1) }));
    },
    along: (f) => {
        const box = of(f);
        return box && num(f.count) > 0 ? grown(around((f.points ?? []) as number[][], f.smooth === true), reach(box)) : null;
    },

    inset: (f) => grown(of(f), Math.max(0, -num(f.depth))),
    solidify: (f) => grown(of(f), num(f.thickness)),
    displace: (f) => grown(of(f), Math.abs(num(f.amount))),
    bend: (f) => bent(of(f), f),
    twist: (f) => {
        const box = of(f);
        return box && num(f.angle) !== 0 ? turned(box, (f.axis ?? "y") as Axis) : box;
    },
    taper: (f) => {
        const box = of(f), axis = (f.axis ?? "y") as Axis;
        if (!box) return null;
        const [a, b = a] = radii(f.factor), [u, v] = AXES.filter((k) => k !== axis);
        const by = { [axis]: 1, [u]: Math.max(1, a), [v]: Math.max(1, b) } as unknown as Vector3;
        return { min: times(box.min, by), max: times(box.max, by) };
    },
};
const times = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x * b.x, y: a.y * b.y, z: a.z * b.z });

/** The outermost lines of a box, bent as the modeler does. */
function bent(box: Box3 | null, f: Fields): Box3 | null {
    const axis = (f.axis ?? "y") as Axis, towards = (f.towards ?? "x") as Axis;
    if (!box || axis === towards) return box;
    const third = AXES.find((k) => k !== axis && k !== towards)!;
    const from = num(f.from, box.min[axis]), long = num(f.to, box.max[axis]) - from;
    const k = (num(f.angle) * Math.PI) / 180 / long;
    if (!Number.isFinite(k) || k === 0) return box;
    const points: number[][] = [];
    for (const across of [box.min[towards], box.max[towards]]) {
        for (let i = 0; i <= 32; i++) {
            const at = box.min[axis] + ((box.max[axis] - box.min[axis]) * i) / 32;
            const h = Math.min(long, Math.max(0, at - from)), past = at - from - h;
            const sin = Math.sin(k * h), cos = Math.cos(k * h);
            const p = { [axis]: from + sin / k - across * sin + past * cos, [towards]: (1 - cos) / k + across * cos + past * sin };
            for (const z of [box.min[third], box.max[third]]) points.push(AXES.map((n) => (n === third ? z : p[n])));
        }
    }
    const reached = around(points)!;
    return grown(reached, (reached.max[axis] - reached.min[axis]) * 0.01);
}

/** @internal Where `p` of a shape lies through each of its places, innermost last. */
export function placedMatrix(places: readonly Pick<SolidStepOptions, "position" | "rotation" | "scale" | "mirror">[]): Matrix4 | null {
    return places.length === 0 ? null : places.map(placement).reduce((a, b) => multiply4(a, b));
}

