import type { Color } from "@/attributes/shape/fill/color/parser";
import { geometryBounds3D, transformBox3, unionBox3, type Box3 } from "./bounds3d";
import { COLOR, FLAG, fitting3D, misfit3D, numberFit, shown3D, TEXT, type Fit3D, type Fits3D } from "./fits3d";
import type { BufferGeometry3D, Geometry3D } from "./geometry";
import type { MaterialParts3D, MaterialShorthand3D } from "./graphics3d";
import type { Material3D } from "./material";
import { transformMatrix4 } from "./matrix4";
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
    /** Where any of these does. */
    | { any: readonly ScatterMask3D[]; outside?: boolean };

/** Wind over copies, each bent more the higher up. */
export interface ScatterWind3D {
    /** 0 none, 0.3 a breeze, 1 a storm. Default 0.3. */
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
    /** How far to stay from the surface's edges: its open ones, its sharp ones and those of the `part`. */
    edge?: number;
    /** How far apart copies are kept, from side to side: 0 lets them touch. Unset, they may overlap. */
    spacing?: number;
    /** How much they gather in clumps, 0 to 1, or that and how far a clump reaches. */
    clumps?: number | { amount?: number; size?: number };
    /** How far they have grown, each in its own time: 0 none, 1 all. Default 1. */
    grow?: number;
    wind?: number | ScatterWind3D;
    /** Copies along a line in place of all over: through these points, on the surface nearest to them if there is one. */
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
    path: { needs: { path: { takes: (v) => Array.isArray(v) && v.length > 1 && v.every(pair), says: "two or more [x, z] points" }, width: length }, takes: SOFT },
};

type Say = (at: string, message: string) => void;

function checked<T extends object>(fits: Fits3D, given: T, at: string, say: Say): T {
    for (const [key, value] of Object.entries(given)) {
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
            return [checked(takes, given, `${at}.`, say)];
        }
    }
    say(at, `\`${at}\` is ${shown3D(given)}, and has to have one of ${Object.keys(MASKS).map((k) => `\`${k}\``).join(", ")} or \`any\`. It is left out.`);
    return [];
}

/** All of `options` as numbers, and what is wrong with them, by where. */
export function resolveScatter3D(options: ScatterOptions3D, things: readonly ScatteredThing3D[], say: Say = () => { }): ScatterPlan3D {
    const o = checked(OPTIONS, options, "", say);
    const range = (v: ScatterRange3D | undefined, from: number | undefined): readonly [number, number] | undefined => (v === undefined ? undefined : typeof v === "number" ? [from ?? v, v] : v);
    const wind = typeof o.wind === "number" ? { strength: Math.max(o.wind, 0) } : o.wind ? checked(WIND, o.wind, "wind.", say) : { strength: 0 };
    const clumps = typeof o.clumps === "number" ? { amount: o.clumps } : o.clumps && checked(CLUMPS, o.clumps, "clumps.", say);
    const given = o.mask === undefined || o.mask === null ? [] : Array.isArray(o.mask) ? o.mask : [o.mask as ScatterMask3D];
    const masks = given.flatMap((m: ScatterMask3D, i: number) => maskOf(m, given.length > 1 ? `mask[${i}]` : "mask", say));
    const along = o.along && o.along.length > 0 ? o.along.map((p) => { const { x, y, z } = resolveVector3(p); return [x, y, z] as const; }) : undefined;
    return {
        density: o.count === undefined || o.density !== undefined ? o.density : undefined,
        count: o.density !== undefined ? undefined : o.count ?? (along ? undefined : 100),
        seed: o.seed ?? 1,
        slope: range(o.slope, 0),
        height: o.height,
        masks,
        edge: o.edge ?? 0,
        spacing: o.spacing,
        clumps: clumps && (clumps.amount ?? 0.6) > 0 ? { amount: clumps.amount ?? 0.6, size: clumps.size ?? 1 } : undefined,
        grow: Math.min(Math.max(o.grow ?? 1, 0), 1),
        wind: { strength: wind.strength ?? 0.3, direction: 0, speed: 3, gust: 8, ...fitting3D(WIND, wind) } as Required<ScatterWind3D>,
        along,
        every: o.every,
        things: things.map((thing, i) => {
            const t = { ...o, ...checked(THING, thing, things.length > 1 ? `things[${i}].` : "things.", say) } as ScatteredThing3D & ScatterStance3D;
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

/** How far a thing reaches from the middle of its foot, at its own size. */
function reachOf(box: Box3): number {
    const x = Math.max(Math.abs(box.min.x), Math.abs(box.max.x)), z = Math.max(Math.abs(box.min.z), Math.abs(box.max.z)), y = box.max.y - box.min.y;
    return Math.sqrt(x * x + y * y + z * z);
}

/** How far copies of `op` reach from where they stand. */
export function scatterReach3D(op: ScatterOp3D, measure: (geometry: Geometry3D) => Box3 | null = geometryBounds3D): number {
    const { things } = resolveScatter3D(op.options, op.things);
    return op.things.reduce((most, thing, i) => {
        const of = thing.geometry && measure(thing.geometry);
        return of ? Math.max(most, reachOf(of) * things[i].size[1] + Math.abs(things[i].sink)) : most;
    }, 0);
}

/** The box around what `op` scatters, in the space it is drawn in, and never too small; `null` where its surface can't be measured. A thing that can't (a model) is left out of it. */
export function scatterBounds3D(op: ScatterOp3D, measure: (geometry: Geometry3D) => Box3 | null = geometryBounds3D): Box3 | null {
    const plan = resolveScatter3D(op.options, op.things);
    const at = transformMatrix4(op.transform, null);
    const own = op.on ? measure(op.on) : null;
    let box = own && transformBox3(own, at);
    if (plan.along && !box) for (const [x, y, z] of plan.along) box = unionBox3(box, { min: { x, y, z }, max: { x, y, z } });
    if (!box) return null;
    const reach = scatterReach3D(op, measure);
    return {
        min: { x: box.min.x - reach, y: box.min.y - reach, z: box.min.z - reach },
        max: { x: box.max.x + reach, y: box.max.y + reach, z: box.max.z + reach },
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
    const made: BufferGeometry3D = { type: "buffer", position, normal, uv, index: new Uint32Array(index), staticData: true };
    if (tufts.size >= 256) tufts.clear();
    tufts.set(key, made);
    // How far a blade's middle leaves the straight line, for one that hangs over as most do.
    const off = height * Math.max(bend * 0.1, 0.02);
    plainer.set(made, () => [2, 1].filter((k) => k < steps).map((k) => ({ geometry: grassGeometry3D({ blades: n, height, width: width * bladeArea(steps) / bladeArea(k), spread, bend, segments: k, seed }), error: off / (k * k) })));
    return made;
}
