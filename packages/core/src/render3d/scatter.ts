import type { Color } from "@/attributes/shape/fill/color/parser";
import { geometryBounds3D, transformBox3, unionBox3, type Box3 } from "./bounds3d";
import { COLOR, FLAG, fitting3D, misfit3D, numberFit, shown3D, TEXT, type Fit3D, type Fits3D } from "./fits3d";
import type { BufferGeometry3D, Geometry3D } from "./geometry";
import type { MaterialParts3D, MaterialShorthand3D } from "./graphics3d";
import type { Material3D } from "./material";
import { applyMatrix4, transformMatrix4 } from "./matrix4";
import { solidOf, type Solid } from "./solid/solid";
import type { Transform3D } from "./transform";
import { resolveVector3, type Vector3Input } from "./vector3";

/** Copies of things over a surface: what an author says of them, and what can be told of it without a mesh. Where each copy goes is the renderer's to work out (`scatter.ts` there). Lengths are metres of the surface's own space, angles degrees. */

/** A number, or two to pick between for each copy. */
export type ScatterRange3D = number | readonly [number, number];

/** How copies stand and differ. */
export interface ScatterStance3D {
    /** How large each is, against the thing itself. Default 1. */
    size?: ScatterRange3D;
    /** How far each may be turned around its own up. Default 360, any way; along a line 0. */
    turn?: number;
    /** How far each may lean, in any direction. Default 0. */
    tilt?: number;
    /** 0 stands on the surface as it slopes, 1 straight up however it slopes. Default 0. */
    upright?: number;
    /** How deep each is sunk into the surface. A thing stands on its lowest point. Default 0. */
    sink?: number;
    /** Each copy takes one of these, over the thing's own fill: a white thing takes them as they are. */
    colors?: readonly Color[];
    /** How much lighter or darker one copy is than the next, 0 to 1. Default 0. */
    colorVariation?: number;
}

/** Something to scatter: a geometry or a model file, what it is made of as any mesh says it, and how it stands where that differs from the rest. */
export interface ScatterThing3D extends ScatterStance3D, MaterialShorthand3D {
    geometry?: Geometry3D;
    /** A glTF/GLB file, in place of a geometry. `parts` changes its materials, by mesh or material name. */
    src?: string;
    /** How many of the copies are this, against the others' shares. Default 1. */
    share?: number;
}

/** Where copies may stand, as a share of them. `soft` is how far (in metres) it takes from none to all, `outside` turns it around. */
export type ScatterMask3D =
    /** White keeps all, black none. A file, or rows of digits (0 to 9) or numbers (0 to 1). Laid flat, seen from above with -z up; `size` and `center` say over what, the whole surface unless given. */
    | { picture: string | readonly (string | readonly number[])[]; size?: number | readonly [number, number]; center?: readonly [number, number]; outside?: boolean }
    /** Patches about this many metres across, over `amount` of the surface (0.5). */
    | { noise: number; amount?: number; soft?: number; seed?: number; outside?: boolean }
    /** Around `[x, z]`, however high. */
    | { circle: readonly [number, number]; radius: number; soft?: number; outside?: boolean }
    /** Around `[x, y, z]`. */
    | { sphere: Vector3Input; radius: number; soft?: number; outside?: boolean }
    /** Around `[x, z]`, `size` across. */
    | { box: readonly [number, number]; size: number | readonly [number, number]; soft?: number; outside?: boolean }
    /** Along `[x, z]` points. */
    | { path: readonly (readonly [number, number])[]; width: number; soft?: number; outside?: boolean }
    /** Within `radius` metres of the outside of what a node draws: of each copy, where that is a scatter. By its id or `key`, or as the options `g.scatter` was given. */
    | { near: string | ScatterGiven3D; radius: number; soft?: number; outside?: boolean }
    /** Where any of these does. */
    | { any: readonly ScatterMask3D[]; outside?: boolean };

/** What `g.scatter` takes, as another scatter names it. */
export type ScatterGiven3D = ScatterOptions3D & { things: ScatterThing3D | readonly ScatterThing3D[] };

/** Wind over copies, each bent more the higher up. */
export interface ScatterWind3D {
    /** 0 none, 0.3 a breeze, 1 a storm and the most there is. Default 0.3. */
    strength?: number;
    /** The way it blows, around y from +x: 0 is +x, 90 is -z. Default 0. */
    direction?: number;
    /** How fast the gusts go, in metres a second. Default 3. */
    speed?: number;
    /** How far it is from one gust to the next. Default 8. */
    gust?: number;
}

export interface ScatterOptions3D extends ScatterStance3D {
    /** Copies per square metre of the surface. More of it adds copies and moves none. */
    density?: number;
    /** So many copies in all, in place of a density. Default 100. */
    count?: number;
    /** Another number is another arrangement. Default 1. */
    seed?: number;
    /** Only where the surface is no steeper than this, or between two slopes: 0 is level, 90 a wall, 180 its underside. */
    slope?: ScatterRange3D;
    /** Only between these heights. */
    height?: readonly [number, number];
    /** Only where this lets them; of a list, where each does. */
    mask?: ScatterMask3D | readonly ScatterMask3D[];
    /** How far the middle of a copy stays from the surface's edges: open ones, those it turns at within this far, sharp or eased, and the border of what `part` and `slope` leave of it. */
    edge?: number;
    /** How far apart copies are kept, whichever way they are turned: 0 lets them touch. Of one scatter; another makes room for it by a `mask` that is `near` it. Unset, they may overlap. */
    spacing?: number;
    /** How much they gather in clumps, 0 to 1, or that and how far a clump reaches. */
    clumps?: number | { amount?: number; size?: number };
    /** How far they have grown, each in its own time: 0 none, 1 all. Default 1. */
    grow?: number;
    wind?: number | ScatterWind3D;
    /** Copies along a line in place of all over: through these points, on the surface nearest to them if `on` gives one. It goes where the scatter's own `position`, `rotation` and `scale` put it. */
    along?: readonly Vector3Input[];
    /** How far apart they are along it, from middle to middle. Unset, `count` of them are spread over all of it, or without that they stand side by side, `spacing` apart. */
    every?: number;
}

/** A thing as it is recorded: its material made of the shorthand, like a mesh's. */
export interface ScatteredThing3D extends ScatterStance3D {
    geometry?: Geometry3D;
    src?: string;
    share?: number;
    material: Material3D;
    /** The model's materials are its own, but for `parts`. */
    parts?: MaterialParts3D;
    misfits?: Readonly<Record<string, unknown>>;
    /** What it was given that a thing hasn't, by name with what to write. */
    strays?: Readonly<Record<string, string>>;
}

/** Copies one scatter draws at the most: a density that asks for more gets those that come first. */
export const MOST_SCATTERED = 200_000;

/** The numbers of `resolveScatter3D`, all there. */
export interface ScatterPlan3D {
    density: number | undefined;
    count: number | undefined;
    seed: number;
    slope: readonly [number, number] | undefined;
    height: readonly [number, number] | undefined;
    masks: readonly ScatterMask3D[];
    edge: number;
    spacing: number | undefined;
    clumps: { amount: number; size: number } | undefined;
    grow: number;
    wind: Required<ScatterWind3D>;
    along: readonly (readonly [number, number, number])[] | undefined;
    every: number | undefined;
    things: readonly ScatterStancePlan3D[];
}

export interface ScatterStancePlan3D {
    share: number;
    size: readonly [number, number];
    turn: number;
    tilt: number;
    upright: number;
    sink: number;
    colors: readonly Color[];
    colorVariation: number;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pair = (v: unknown): v is readonly [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);
const rangeFit = (least: number, most: number, what: string): Fit3D => ({
    takes: (v) => (pair(v) ? v[0] <= v[1] : finite(v)) && [v].flat().every((n) => (n as number) >= least && (n as number) <= most),
    says: `${what}: a number${most < Infinity ? `, ${least} to ${most}` : `, ${least} or more`}, or two, the lower first`,
});
const listFit = (each: Fit3D, says: string): Fit3D => ({ takes: (v) => Array.isArray(v) && v.every(each.takes), says });

const STANCE: Fits3D = {
    size: rangeFit(0, Infinity, "how large copies are"),
    turn: numberFit({ least: 0, most: 360 }, "degrees"),
    tilt: numberFit({ least: 0, most: 180 }, "degrees"),
    upright: numberFit({ least: 0, most: 1 }),
    sink: numberFit({}, "metres"),
    colors: listFit(COLOR, "a list of colours"),
    colorVariation: numberFit({ least: 0, most: 1 }),
};
const THING: Fits3D = { ...STANCE, share: numberFit({ least: 0 }), src: TEXT };
const point: Fit3D = { takes: (v) => { try { const p = resolveVector3(v as Vector3Input); return finite(p.x) && finite(p.y) && finite(p.z); } catch { return false; } }, says: "a point" };
const OPTIONS: Fits3D = {
    ...STANCE,
    density: numberFit({ least: 0 }, "copies per square metre"),
    count: numberFit({ least: 0 }),
    seed: numberFit(),
    slope: rangeFit(0, 180, "degrees"),
    height: { takes: (v) => pair(v) && v[0] <= v[1], says: "two heights in metres, [from, to]" },
    edge: numberFit({ least: 0 }, "metres"),
    spacing: numberFit({}, "metres"),
    clumps: { takes: (v) => (finite(v) && v >= 0 && v <= 1) || (typeof v === "object" && v !== null), says: "a number, 0 to 1, or { amount, size }" },
    grow: numberFit(),
    wind: { takes: (v) => finite(v) || (typeof v === "object" && v !== null && !Array.isArray(v)), says: "a number, 0 to 1, or { strength, direction, speed, gust }" },
    along: listFit(point, "a list of points, [x, y, z] in metres"),
    every: numberFit({ above: 0 }, "metres"),
    // Each mask is looked at by itself.
    mask: { takes: () => true, says: "a mask" },
};
const WIND: Fits3D = { strength: numberFit({ least: 0 }), direction: numberFit({}, "degrees"), speed: numberFit({}, "metres a second"), gust: numberFit({ above: 0 }, "metres") };
const CLUMPS: Fits3D = { amount: numberFit({ least: 0, most: 1 }), size: numberFit({ above: 0 }, "metres") };

const spot: Fit3D = { takes: pair, says: "[x, z] in metres" };
const width: Fit3D = { takes: (v) => (finite(v) && v > 0) || (pair(v) && v[0] > 0 && v[1] > 0), says: "a number above 0, or [across, deep], in metres" };
const length = numberFit({ above: 0 }, "metres");
const SOFT: Fits3D = { soft: numberFit({ least: 0 }, "metres"), outside: FLAG };
const PICTURE: Fit3D = {
    takes: (v) => (typeof v === "string" && v !== "") || (Array.isArray(v) && v.length > 0 && v.every((row) => (typeof row === "string" ? /^[0-9]+$/.test(row) : Array.isArray(row) && row.length > 0 && row.every(finite)))),
    says: "a picture's file, or rows of digits (0 to 9) or numbers (0 to 1)",
};
/** By the key that says which mask it is, which each has to have. */
const MASKS: Readonly<Record<string, { needs: Fits3D; takes: Fits3D }>> = {
    picture: { needs: { picture: PICTURE }, takes: { size: width, center: spot, outside: FLAG } },
    noise: { needs: { noise: length }, takes: { ...SOFT, amount: numberFit({ least: 0, most: 1 }), seed: numberFit() } },
    circle: { needs: { circle: spot, radius: length }, takes: SOFT },
    sphere: { needs: { sphere: point, radius: length }, takes: SOFT },
    box: { needs: { box: spot, size: width }, takes: SOFT },
    near: { needs: { near: { takes: (v) => (typeof v === "string" && v !== "") || (typeof v === "object" && v !== null && "things" in v), says: "a node's id or key, or the options another scatter of this drawing was given" }, radius: numberFit({ least: 0 }, "metres") }, takes: SOFT },
    path: { needs: { path: { takes: (v) => Array.isArray(v) && v.length > 1 && v.every(pair), says: "two or more [x, z] points" }, width: length }, takes: SOFT },
};

type Say = (at: string, message: string) => void;

/** `given` without what doesn't fit, which is said, as is a key that isn't in `fits`: `what` is said to have none of that name. */
function checked<T extends object>(fits: Fits3D, given: T, at: string, say: Say, what?: string): T {
    for (const [key, value] of Object.entries(given)) {
        if (what !== undefined && value !== undefined && !Object.hasOwn(fits, key)) say(`${at}${key}`, `${what} has no \`${key}\`. It takes ${Object.keys(fits).map((k) => `\`${k}\``).join(", ")}.`);
        const wrong = misfit3D(fits[key], value);
        if (wrong) say(`${at}${key}`, `\`${at}${key}\` is ${shown3D(value)}, and has to be ${wrong}. It is left out.`);
    }
    return fitting3D(fits, given);
}

function maskOf(given: ScatterMask3D, at: string, say: Say): ScatterMask3D[] {
    if (typeof given === "object" && given !== null) {
        if ("any" in given && Array.isArray(given.any)) return [{ any: given.any.flatMap((m, i) => maskOf(m, `${at}.any[${i}]`, say)), ...(given.outside === true && { outside: true }) }];
        const kind = Object.keys(MASKS).find((key) => key in given);
        if (kind) {
            const { needs, takes } = MASKS[kind];
            for (const [key, fit] of Object.entries(needs)) {
                const value = (given as Record<string, unknown>)[key];
                if (value !== undefined && fit.takes(value)) continue;
                say(`${at}.${key}`, `\`${at}.${key}\` is ${shown3D(value)}, and has to be ${fit.says}. The mask is left out.`);
                return [];
            }
            return [checked({ ...needs, ...takes }, given, `${at}.`, say, `\`${at}\`, a mask by \`${kind}\`,`)];
        }
    }
    say(at, `\`${at}\` is ${shown3D(given)}, and has to have one of ${Object.keys(MASKS).map((k) => `\`${k}\``).join(", ")} or \`any\`. It is left out.`);
    return [];
}

/** All of `options` as numbers, and what is wrong with them, by where. */
export function resolveScatter3D(options: ScatterOptions3D, things: readonly ScatteredThing3D[], say: Say = () => { }): ScatterPlan3D {
    const o = checked(OPTIONS, options, "", say, "A scatter");
    const range = (v: ScatterRange3D | undefined, from: number | undefined): readonly [number, number] | undefined => (v === undefined ? undefined : typeof v === "number" ? [from ?? v, v] : v);
    const wind = typeof o.wind === "number" ? { strength: Math.max(o.wind, 0) } : o.wind ? checked(WIND, o.wind, "wind.", say, "`wind`") : { strength: 0 };
    const clumps = typeof o.clumps === "number" ? { amount: o.clumps } : o.clumps && checked(CLUMPS, o.clumps, "clumps.", say, "`clumps`");
    const given = o.mask === undefined || o.mask === null ? [] : Array.isArray(o.mask) ? o.mask : [o.mask as ScatterMask3D];
    const masks = given.flatMap((m: ScatterMask3D, i: number) => maskOf(m, given.length > 1 ? `mask[${i}]` : "mask", say));
    const along = o.along && o.along.length > 0 ? o.along.map((p) => { const { x, y, z } = resolveVector3(p); return [x, y, z] as const; }) : undefined;
    if (along && along.length < 2) say("along", "`along` is one point, and a line takes two or more: nothing is put along it.");
    if (along && o.density !== undefined) say("density", "`density` says nothing of copies along a line. Give `every`, or a `count`.");
    else if (o.density !== undefined && o.count !== undefined) say("count", "`count` and `density` say the same in two ways: the `density` is taken, and the `count` left out.");
    return {
        density: along ? undefined : o.density,
        count: along ? o.count : o.density !== undefined ? undefined : o.count ?? 100,
        seed: o.seed ?? 1,
        slope: range(o.slope, 0),
        height: o.height,
        masks,
        edge: o.edge ?? 0,
        spacing: o.spacing,
        clumps: clumps && (clumps.amount ?? 0.6) > 0 ? { amount: clumps.amount ?? 0.6, size: clumps.size ?? 1 } : undefined,
        grow: Math.min(Math.max(o.grow ?? 1, 0), 1),
        wind: { direction: 0, speed: 3, gust: 8, ...fitting3D(WIND, wind), strength: Math.min(wind.strength ?? 0.3, 1) } as Required<ScatterWind3D>,
        along,
        every: o.every,
        things: things.map((thing, i) => {
            const at = things.length > 1 ? `things[${i}].` : "things.";
            for (const key in thing.strays) say(`${at}${key}`, `${thing.strays[key]} It is left out.`);
            const t = { ...o, ...checked(THING, thing, at, say) } as ScatteredThing3D & ScatterStance3D;
            return {
                share: t.share ?? 1,
                size: range(t.size, undefined) ?? [1, 1],
                turn: t.turn ?? (along ? 0 : 360),
                tilt: t.tilt ?? 0,
                upright: t.upright ?? 0,
                sink: t.sink ?? 0,
                colors: t.colors ?? [],
                colorVariation: t.colorVariation ?? 0,
            };
        }),
    };
}

const givens = new WeakMap<readonly ScatteredThing3D[], object>();
/** Remembers the options a scatter was given, by which another names it. @internal */
export const rememberScatter3D = (things: readonly ScatteredThing3D[], options: object): void => { givens.set(things, options); };
/** Whether `op` is the scatter that was given `options`. @internal */
export const isScatterOf3D = (op: ScatterOp3D, options: object): boolean => givens.get(op.things) === options;

export interface ScatterOp3D {
    kind: "scatter";
    /** The surface; unset, what the node around draws. */
    on?: Geometry3D;
    /** Only this part of it. */
    part?: string;
    things: readonly ScatteredThing3D[];
    options: ScatterOptions3D;
    /** Where the surface stands. Its scale is the surface's, not the copies'. */
    transform?: Transform3D;
}

/** How far copies reach down, up and to the sides of where they stand, on a surface no steeper than `steep` degrees. */
function reaches(op: ScatterOp3D, plan: ScatterPlan3D, steep: number, measure: (geometry: Geometry3D) => Box3 | null): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0];
    op.things.forEach((thing, i) => {
        const box = thing.geometry && measure(thing.geometry);
        if (!box) return;
        const { size, sink, tilt, upright } = plan.things[i];
        const wide = Math.sqrt(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)) ** 2 + Math.max(Math.abs(box.min.z), Math.abs(box.max.z)) ** 2) * size[1], high = (box.max.y - box.min.y) * size[1], all = Math.sqrt(wide * wide + high * high);
        const lean = Math.min(leaning(steep, upright) + tilt, 180) * Math.PI / 180, aside = Math.sin(Math.min(lean, Math.PI / 2));
        const down = Math.max(sink, 0), up = Math.max(-sink, 0);
        out[0] = Math.max(out[0], (lean > Math.PI / 2 ? all + up : wide * aside) + down);
        out[1] = Math.max(out[1], Math.min(high + wide * aside, all) + (lean > Math.PI / 2 ? down : 0) + up);
        out[2] = Math.max(out[2], Math.min(wide + high * aside, all) + Math.abs(sink) * aside);
    });
    return out;
}

/** How far from upright a copy stands at the most, in degrees, on what is no steeper than `steep`. */
function leaning(steep: number, upright: number): number {
    if (upright >= 1) return 0;
    const a = steep * Math.PI / 180, own = Math.atan2(Math.sin(a) * (1 - upright), Math.cos(a) * (1 - upright) + upright) * 180 / Math.PI;
    return upright >= 0.5 && steep > 90 ? Math.asin((1 - upright) / upright) * 180 / Math.PI : own;
}

/** Outside of which a mask lets nothing stand, from above; `null` where it says nothing of that. */
function maskSpan(mask: ScatterMask3D): readonly [number, number, number, number] | null {
    if (mask.outside === true) return null;
    if ("any" in mask) {
        const all = mask.any.map(maskSpan);
        return all.length > 0 && all.every((s) => s !== null) ? [Math.min(...all.map((s) => s![0])), Math.min(...all.map((s) => s![1])), Math.max(...all.map((s) => s![2])), Math.max(...all.map((s) => s![3]))] : null;
    }
    if ("noise" in mask || "near" in mask) return null;
    const around = (x: number, z: number, w: number, d: number) => [x - w, z - d, x + w, z + d] as const;
    const sides = (v: number | readonly [number, number]) => (typeof v === "number" ? [v, v] : v);
    if ("picture" in mask) {
        if (mask.size === undefined) return null;
        const [w, d] = sides(mask.size), [x, z] = mask.center ?? [0, 0];
        return around(x, z, w / 2, d / 2);
    }
    const soft = (mask.soft ?? 0) / 2;
    if ("circle" in mask) return around(mask.circle[0], mask.circle[1], mask.radius + soft, mask.radius + soft);
    if ("sphere" in mask) {
        const { x, z } = resolveVector3(mask.sphere);
        return around(x, z, mask.radius + soft, mask.radius + soft);
    }
    if ("box" in mask) {
        const [w, d] = sides(mask.size);
        return around(mask.box[0], mask.box[1], w / 2 + soft, d / 2 + soft);
    }
    const xs = mask.path.map((p) => p[0]), zs = mask.path.map((p) => p[1]), wide = mask.width / 2 + soft;
    return [Math.min(...xs) - wide, Math.min(...zs) - wide, Math.max(...xs) + wide, Math.max(...zs) + wide];
}

/** The box around what `op` scatters, in the space it is drawn in: as much of the surface as its masks, heights and line leave, and how far a thing reaches from it. `null` where the surface can't be measured. `around`: what is drawn around it, for one that covers that. A thing that can't be measured (a model) is left out. */
export function scatterBounds3D(op: ScatterOp3D, measure: (geometry: Geometry3D) => Box3 | null = geometryBounds3D, around: Box3 | null = null): Box3 | null {
    const plan = resolveScatter3D(op.options, op.things), at = transformMatrix4(op.transform, null);
    const own = op.on ? measure(op.on) : null;
    let box = own ? transformBox3(own, at) : op.on || plan.along ? null : around;
    if (plan.along) {
        let line: Box3 | null = null, off = 0;
        for (const point of plan.along) {
            const p = applyMatrix4(at, { x: point[0], y: point[1], z: point[2] });
            line = unionBox3(line, { min: p, max: p });
            // A line runs along its surface, which reaches the sides of the box around it.
            if (box) off = Math.max(off, Math.min(...(["x", "y", "z"] as const).flatMap((c) => [Math.abs(p[c] - box!.min[c]), Math.abs(p[c] - box!.max[c])])));
        }
        box = box && line ? meet(box, grown(line, off, off, off)) : line;
    }
    if (!box) return null;
    if (plan.height) box = meet(box, { min: { x: -Infinity, y: plan.height[0], z: -Infinity }, max: { x: Infinity, y: plan.height[1], z: Infinity } });
    for (const mask of plan.masks) {
        const span = maskSpan(mask);
        if (span) box = meet(box, { min: { x: span[0], y: -Infinity, z: span[1] }, max: { x: span[2], y: Infinity, z: span[3] } });
    }
    const [down, up, aside] = reaches(op, plan, plan.slope ? plan.slope[1] : plan.along && !op.on ? 0 : 180, measure);
    return grown(box, down, up, aside);
}

const grown = ({ min, max }: Box3, down: number, up: number, aside: number): Box3 => ({
    min: { x: min.x - aside, y: min.y - down, z: min.z - aside },
    max: { x: max.x + aside, y: max.y + up, z: max.z + aside },
});

/** What two boxes share, or where they don't meet the nearest of `a` to `b`. */
function meet(a: Box3, b: Box3): Box3 {
    const within = (v: number, c: "x" | "y" | "z") => Math.min(Math.max(v, a.min[c]), a.max[c]);
    return {
        min: { x: within(b.min.x, "x"), y: within(b.min.y, "y"), z: within(b.min.z, "z") },
        max: { x: within(b.max.x, "x"), y: within(b.max.y, "y"), z: within(b.max.z, "z") },
    };
}

/** Simpler versions of a thing for farther off, each with how far (in metres) it is from the thing itself. A mesh or a model has none but for `Geo.grass`. */
export function scatterLevels3D(geometry: Geometry3D): { geometry: Solid | BufferGeometry3D; error: number }[] {
    if (geometry.type === "buffer") return plainer.get(geometry)?.() ?? [];
    if (geometry.type !== "solid") return [];
    const solid = solidOf(geometry), plain = solid.plain();
    const flat = plain && ["box", "plane", "circle", "ring"].includes(plain.shape.op) && !(plain.shape.op === "box" && plain.shape.cornerRadius > 0);
    const box = flat ? null : solid.bounds;
    if (!box) return [];
    const across = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    if (!(across > 0) || !Number.isFinite(across)) return [];
    // Few digits, so that a level is one recipe wherever it is asked for.
    return [0.005, 0.02, 0.07, 0.2].map((share) => {
        const error = Number((across * share).toPrecision(3));
        return { geometry: solid.simplify({ error }), error };
    });
}

/** A 32-bit mix of whole numbers, the same on every machine. */
export function hash3D(a: number, b: number, c: number, d: number): number {
    let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul((h ^ (h >>> 15)) + b | 0, 0xc2b2ae35);
    h = Math.imul((h ^ (h >>> 13)) + c | 0, 0x27d4eb2f);
    h = Math.imul((h ^ (h >>> 16)) + d | 0, 0x165667b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
}

/** Cosine and sine of `turns` whole turns, by sums and products alone: `Math.sin` differs in its last digits from one machine to the next. */
export function turned3D(turns: number): readonly [number, number] {
    const whole = turns - Math.floor(turns);
    const quarter = Math.floor(whole * 4 + 0.5);
    const x = (whole - quarter / 4) * 6.283185307179586, q = x * x;
    const sin = x * (1 - q / 6 * (1 - q / 20 * (1 - q / 42 * (1 - q / 72 * (1 - q / 110)))));
    const cos = 1 - q / 2 * (1 - q / 12 * (1 - q / 30 * (1 - q / 56 * (1 - q / 90 * (1 - q / 132)))));
    switch (quarter % 4) {
        case 0: return [cos, sin];
        case 1: return [-sin, cos];
        case 2: return [-cos, -sin];
        default: return [sin, -cos];
    }
}

export interface GrassOptions3D {
    /** How high the longest blades are, in metres. Default 0.08. */
    height?: number;
    /** How wide a blade is at its foot. Default 0.005. */
    width?: number;
    /** How many blades there are: 1 is one blade, and a lawn takes tufts of about 12. Default 12. */
    blades?: number;
    /** How far from the middle their feet are. Default 0.05, for one blade 0. */
    spread?: number;
    /** How far they hang over, 0 to 1. Default 0.5. */
    bend?: number;
    /** Lengths each is bent at. Default 3. */
    segments?: number;
    seed?: number;
}

/** How wide a blade is some way up, against its foot. */
const bladeWidth = (t: number) => (t >= 1 ? 0 : 1 - t * t * 0.7);
/** How much of its box a blade bent at so many places fills: with fewer it is wider, to look as thick. */
const bladeArea = (steps: number) => Array.from({ length: steps }, (_, i) => (bladeWidth(i / steps) + bladeWidth((i + 1) / steps)) / 2 / steps).reduce((a, b) => a + b, 0);
/** Of tufts: the places their blades are bent at, and how much of a tuft's width those would cover side by side. */
const bent = new WeakMap<BufferGeometry3D, { steps: number; full: number }>();
/** Fuller than this, the blades of a tuft lie over each other as they get wider, and cover no more. */
const FULL_TUFT = 0.35;

/** How much wider a blade is at its foot than all along it, for a tuft whose blades have room to get wider far off; else 0. */
export function bladeFoot3D(geometry: Geometry3D): number {
    const tuft = geometry.type === "buffer" ? bent.get(geometry) : undefined;
    return !tuft || tuft.full > FULL_TUFT ? 0 : 1 / bladeArea(tuft.steps);
}

const tufts = new Map<string, BufferGeometry3D>();
/** Tufts of the same blades bent at fewer places. */
const plainer = new WeakMap<BufferGeometry3D, () => { geometry: BufferGeometry3D; error: number }[]>();

/** One mesh of a tuft of grass, standing on y = 0. The same options give the same one. */
export function grassGeometry3D(options: GrassOptions3D = {}): BufferGeometry3D {
    const { blades = 12, height = 0.08, width = 0.005, spread = blades > 1 ? 0.05 : 0, bend = 0.5, segments = 3, seed = 1 } = options;
    const n = Math.min(Math.max(Math.round(blades), 1), 512), steps = Math.min(Math.max(Math.round(segments), 1), 16);
    const key = [n, height, width, spread, bend, steps, seed].join();
    const known = tufts.get(key);
    if (known) return known;
    const each = steps * 2 + 1;
    const position = new Float32Array(n * each * 3), normal = new Float32Array(n * each * 3), uv = new Float32Array(n * each * 2);
    const index: number[] = [];
    for (let b = 0; b < n; b++) {
        const random = (k: number) => hash3D(b, k, Math.trunc(seed), 71) / 4294967296;
        // Its foot, the way it leans, and the way across it.
        const [ax, az] = turned3D((b + random(0)) * 0.6180339887), out = spread * Math.sqrt((b + 0.5) / n);
        const [lx, lz] = turned3D(random(1) + (n > 1 ? 0 : 0.1)), over = bend * (0.35 + 0.65 * random(2));
        const long = height * (0.6 + 0.4 * random(3)), wide = width * (0.75 + 0.25 * random(4)) / 2;
        for (let v = 0; v < each; v++) {
            const step = Math.floor(v / 2), t = step / steps, side = v === each - 1 ? 0 : v % 2 === 0 ? -1 : 1;
            const across = wide * side * bladeWidth(t), lean = over * t * t * long * 0.8;
            const up = long * t * (1 - 0.35 * over * t), i = (b * each + v) * 3;
            position.set([ax * out + lx * lean - lz * across, up, az * out + lz * lean + lx * across], i);
            // Mostly up, as a lawn is lit, and a little round across the blade.
            const back = 0.35 + over * t * 0.5, round = side * 0.45;
            const nx = -lx * back - lz * round, nz = -lz * back + lx * round, l = Math.sqrt(nx * nx + 1 + nz * nz);
            normal.set([nx / l, 1 / l, nz / l], i);
            uv.set([side * 0.5 + 0.5, t], (b * each + v) * 2);
        }
        for (let s = 0; s < steps; s++) {
            const a = b * each + s * 2, faces = s === steps - 1 ? [[a, a + 1, a + 2]] : [[a, a + 1, a + 2], [a + 1, a + 3, a + 2]];
            // Both ways around, so that either side is lit as the one above.
            for (const [p, q, r] of faces) index.push(p, q, r, p, r, q);
        }
    }
    const made: BufferGeometry3D = { type: "buffer", position, normal, uv, index: new Uint32Array(index) };
    if (tufts.size >= 256) tufts.clear();
    tufts.set(key, made);
    const across = [0, 2].reduce((sum, axis) => { const all = position.filter((_, i) => i % 3 === axis); return sum + all.reduce((a, b) => Math.max(a, b)) - all.reduce((a, b) => Math.min(a, b)); }, 0) / 2;
    // The mean of what blades show of their width, turned any way: 2 / pi.
    bent.set(made, { steps, full: n * width * 0.875 * bladeArea(steps) * 0.6366 / Math.max(across, 1e-9) });
    // How far a blade's middle leaves the straight line, for one that hangs over as most do.
    const off = height * Math.max(bend * 0.1, 0.02);
    plainer.set(made, () => [2, 1].filter((k) => k < steps).map((k) => ({ geometry: grassGeometry3D({ blades: n, height, width: width * bladeArea(steps) / bladeArea(k), spread, bend, segments: k, seed }), error: off / (k * k) })));
    return made;
}
