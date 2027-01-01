import { didYouMean } from "@/util/nearest-word";
import type { LayerMaterial3D } from "./material";
import type { ResolvedLitMaterial3D } from "./material-lit";
import { bends, flatMasks, masksFolds, writtenMask, type FlatMask3D, type LayerPattern3D, type LayerRegion3D, type Mask3D, type StageShaderMask3D } from "./masks";
import { lerpScript3D, type ShaderSource3D } from "./shader";
import { isNoiseTexture3D, type Texture3D } from "./texture";

/**
 * A material that lies over a lit one, where its `mask` says. At each point there is `strength` times the mask of it.
 *
 * With a colour (`fill` or `maps.color`) it is a whole material: what it doesn't state has its default, as on a mesh, so
 * mud over a coated paint is dull. Without one it is a mark on what lies below, and changes only what it states: a wet
 * edge states a `coat`, scratches a `roughness`, and the colour under them shows.
 *
 *   { name: "Mud", mask: [Mask.bottom(), Mask.noise()], material: { fill: "#3b2a1a" } }
 *   { name: "Chipped", mask: Mask.edges({ width: 0.01 }), height: -0.0003, material: { fill: "#9a9a98", metalness: 1, roughness: 0.35 } }
 *   { name: "Scratches", mask: Mask.picture("scratches.png"), material: { roughness: 0.8 } }
 */
export interface MaterialLayer3D {
    /** For a host's list only. */
    name?: string;
    /** Not drawn, kept in the stack. */
    hidden?: boolean;
    /** 0–1, default 1. */
    strength?: number;
    /** What it is made of. */
    material: LayerMaterial3D;
    /** Where it lies: `Mask.edges({ width: 0.01 })`. In a list, where all of them say so. Unset or `null`, everywhere. */
    mask?: Mask3D | StageShaderMask3D | readonly (Mask3D | StageShaderMask3D)[] | null;
    /** How far the layer stands above the surface where its mask is whole, in metres: below 0 it is chipped into it, above it lies on it, as moss does. Only the light sees it, not the outline. Default 0. */
    height?: number;
}

/** The most layers a material takes. */
export const MAX_MATERIAL_LAYERS = 64;

/** What a layer has unless it says otherwise, where that hangs on the region. */
const REGION: Partial<Record<LayerRegion3D, { pattern: LayerPattern3D; softness: number; spread?: number }>> = {
    edges: { pattern: "noise", softness: 0.05, spread: 0.4 },
    creases: { pattern: "noise", softness: 0.6, spread: 0.6 },
    top: { pattern: "noise", softness: 0.3 },
};
const spreadOf = (where: unknown) => REGION[where as LayerRegion3D]?.spread ?? 0.5;
/** How wide a layer is on what is 1 metre large, unless it says so. */
const WIDTH = 0.02;
const patternOf = (l: { where?: unknown; pattern?: unknown }) => (l.pattern ?? REGION[l.where as LayerRegion3D]?.pattern ?? "even") as LayerPattern3D;
/** Features per metre, or below 0 as many as make them as large as the layer is wide. */
const scaleOf = (l: { where?: unknown; pattern?: unknown }) => (patternOf(l) === "picture" ? 1 : bends(l.where) ? -1 : 4);

/** What of a material a layer may state by itself. */
export const LAYER_STATES = ["roughness", "metalness", "ior", "emission", "coat", "sheen", "glass", "brushed", "film", "subsurface"] as const;
export type LayerState3D = (typeof LAYER_STATES)[number];

/** A mask with every default filled in. */
export interface ResolvedMask3D {
    where: LayerRegion3D;
    spread: number;
    /** Metres; 0 but on edges and creases. */
    width: number;
    /** How much of the width that suits the thing's size there is besides: 1 where none is given. */
    sized: number;
    softness: number;
    pattern: LayerPattern3D;
    /** Below 0, features as large as the layer is wide. */
    scale: number;
    seed: number;
    picture?: Exclude<Texture3D, { noise: string }>;
    shader?: ShaderSource3D;
}

/** A drawn layer with every default filled in, its first mask among them. */
export interface ResolvedMaterialLayer3D extends ResolvedMask3D {
    strength: number;
    height: number;
    /** The masks after its first. */
    also?: readonly ResolvedMask3D[];
    /** It has a colour, so all of `material` is what is there; else only what is in `states`, and its bumps. */
    whole: boolean;
    states: Readonly<Record<LayerState3D, boolean>>;
    material: ResolvedLitMaterial3D;
}

/** A stack as it draws: the layers to paint, **bottom first**, and what was wrong with the rest. */
export interface CheckedMaterialLayers3D {
    layers: ResolvedMaterialLayer3D[];
    /** Where each of `layers` is in the list given. */
    places: number[];
    issues: string[];
}

const unit = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a layer needs of a whole material, which has layers itself. */
export interface LayerMaterials {
    resolve(material: LayerMaterial3D): ResolvedLitMaterial3D;
    lerp(from: LayerMaterial3D, to: LayerMaterial3D, t: number): LayerMaterial3D;
}

/**
 * Checks a material's `layers` and resolves the ones that draw, bottom first. Never throws: a layer it can't
 * draw is left out and said why in `issues`, so a host or an agent can show the reason; past
 * {@link MAX_MATERIAL_LAYERS} the bottom ones are left out.
 */
export function checkLayers(layers: unknown, materials: LayerMaterials): CheckedMaterialLayers3D {
    const issues: string[] = [];
    if (layers === undefined || layers === null) return { layers: [], places: [], issues };
    if (!Array.isArray(layers)) return { layers: [], places: [], issues: ["`layers` is a list of layers, topmost first."] };
    let list = layers as unknown[];
    if (list.length > MAX_MATERIAL_LAYERS) {
        issues.push(`A material takes at most ${MAX_MATERIAL_LAYERS} layers; ${list.length - MAX_MATERIAL_LAYERS} at the bottom of its ${list.length} are not drawn.`);
        list = list.slice(0, MAX_MATERIAL_LAYERS);
    }
    const out: ResolvedMaterialLayer3D[] = [], places: number[] = [];
    list.forEach((raw, i) => {
        const layer = resolveLayer(raw, i, issues, materials);
        if (!layer) return;
        out.push(layer);
        places.push(i);
    });
    return { layers: out.reverse(), places: places.reverse(), issues };
}

export const LAYER_WORDS = ["name", "hidden", "strength", "material", "mask", "height"] as const satisfies readonly (keyof MaterialLayer3D)[];
const IN_MATERIAL = "it is what the layer is made of: write it in `material: { … }`.";
const IN_MASK = "it says where the layer is: write it in `mask`, as `Mask.edges({ width: 0.01 })` or `[Mask.bottom(), Mask.noise({ scale: 3 })]`.";
const ELSEWHERE: Readonly<Record<string, string>> = {
    ...Object.fromEntries(["where", "pattern", "spread", "width", "softness", "scale", "seed", "picture"].map((key) => [key, IN_MASK])),
    amount: "write `strength`, how much of the layer there is.",
    opacity: "write `strength`, how much of the layer there is.",
    changes: "a layer is a whole material now: write `material: { fill, roughness, metalness }`, and leave `fill` out to keep the colour under it.",
    ...Object.fromEntries(["fill", "roughness", "metalness", "emission", "maps", "coat", "sheen", "subsurface", "glass", "brushed", "film"].map((key) => [key, IN_MATERIAL])),
};
const MATERIAL_WORDS = ["fill", "fillSpan", "roughness", "metalness", "ior", "emission", "emissionStrength", "maps", "relief", "coat", "sheen", "subsurface", "glass", "brushed", "film"] as const satisfies readonly (keyof LayerMaterial3D)[];
const OF_THE_MESH = "it is the mesh's own, and the same all over: write it in the mesh's `material`.";
const NOT_OF_A_LAYER: Readonly<Record<string, string>> = {
    opacity: "write the layer's `strength`.",
    layers: "a layer has none of its own: put them all in one list, topmost first.",
    ...Object.fromEntries(["mirror", "lighting", "flat", "environment", "faces", "blend", "strength", "alphaTest", "transparent", "wireframe", "toneMapped", "depthWrite", "depthTest"].map((key) => [key, OF_THE_MESH])),
};
/** What of a group only the mesh's own material draws, and why. */
const NOT_IN_A_GROUP: Readonly<Record<string, string>> = {
    "relief.height": "moves the points of the mesh, which has one shape",
    "relief.level": "goes with `relief.height`, which is the mesh's own",
    "relief.by": "goes with `relief.height`, which is the mesh's own",
    "relief.occlusion": "goes with `maps.occlusion`, which is the mesh's own",
    "maps.height": "moves the points of the mesh, which has one shape",
    "maps.occlusion": "is drawn of the mesh's own material only",
    "maps.emission": "is drawn of the mesh's own material only",
    "brushed.map": "is drawn of the mesh's own material only",
    "film.map": "is drawn of the mesh's own material only",
};

function unknownWords(name: string, given: Record<string, unknown>, words: readonly string[], issues: string[], elsewhere: Readonly<Record<string, string>> = {}): void {
    for (const key in given) {
        if (given[key] === undefined || words.includes(key)) continue;
        issues.push(`${name} has no \`${key}\`: ${Object.hasOwn(elsewhere, key) ? elsewhere[key] : didYouMean(key, words, `it has ${words.join(", ")}.`)}`);
    }
}

/** What number `value` is drawn as, and why not as it is. */
function number(name: string, key: string, value: unknown, fallback: number, issues: string[], [min, max]: readonly [number, number] = [-Infinity, Infinity], metres = false): number {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push(`${name} has ${key} ${typeof value === "number" ? value : JSON.stringify(value)}, not a number${metres ? " of metres, as 0.02 for 2 cm" : ""}; it is drawn as if it were left out.`);
        return fallback;
    }
    const kept = Math.min(max, Math.max(min, value));
    if (kept !== value) issues.push(`${name} has ${key} ${value}, which goes ${max === Infinity ? `from ${min} up` : `from ${min} to ${max}`}; it is drawn as ${kept}.`);
    return kept;
}
const SHARE = [0, 1] as const, SIZE = [0, Infinity] as const;

function resolveLayer(raw: unknown, index: number, issues: string[], materials: LayerMaterials): ResolvedMaterialLayer3D | null {
    const name = typeof raw === "object" && raw !== null && typeof (raw as MaterialLayer3D).name === "string" && (raw as MaterialLayer3D).name
        ? `Layer ${index + 1} ("${(raw as MaterialLayer3D).name}")`
        : `Layer ${index + 1}`;
    const fail = (why: string) => {
        issues.push(`${name} ${why}; it is not drawn.`);
        return null;
    };
    if (typeof raw !== "object" || raw === null) return fail("is not a layer object");
    const l = raw as Record<string, unknown>;
    if (l.hidden === true) return null;
    unknownWords(name, l, LAYER_WORDS, issues, ELSEWHERE);
    const told: string[] = [];
    const flat = flatMasks(l.mask, (message) => told.push(message));
    if (!flat) return fail(told[told.length - 1]!);
    issues.push(...told.map((message) => `${name} ${message}`));
    for (const { pattern, picture } of flat) {
        if (pattern !== "picture") continue;
        if (picture === undefined || picture === null || picture === "") return fail("has a picture mask and no picture");
        if (isNoiseTexture3D(picture)) return fail("has a noise as its mask's picture: use `Mask.noise` instead");
    }
    if (l.material === undefined && l.changes !== undefined) return null;
    if (!isObject(l.material)) return fail("has no `material`, what it is made of, as `material: { fill: \"#3b2a1a\" }`");
    const given = layerMaterial(name, l.material, issues);
    const material = materials.resolve(given);
    for (const { at, message } of material.issues) issues.push(`${name}, \`material.${at}\`: ${message}`);
    const { maps } = material;
    const whole = given.fill !== undefined || maps.color !== undefined;
    const states = Object.fromEntries(LAYER_STATES.map((key) => [key, whole || given[key] !== undefined || ((key === "roughness" || key === "metalness") && maps[key] !== undefined)])) as Record<LayerState3D, boolean>;
    if (!Object.values(states).some(Boolean) && !maps.normal) {
        return fail("has a `material` that states nothing: give it a `fill`, or what it changes of the material under it");
    }

    const strength = number(name, "strength", l.strength, 1, issues, SHARE);
    const [first, ...also] = flat.map((mask) => resolveMask(name, mask, issues));
    const stands = first.where !== "all" || first.pattern !== "even";
    if (l.height && !stands) issues.push(`${name} has \`height\` and no \`mask\`, so it has no border to stand out at; it is ignored.`);
    // An edge no wider than nothing has nothing on it.
    if ([first, ...also].some((mask) => bends(mask.where) && mask.width === 0 && mask.sized === 0)) return null;
    return { strength, ...first, height: stands ? number(name, "height", l.height, 0, issues, undefined, true) : 0, ...(also.length > 0 && { also }), whole, states, material };
}

function resolveMask(name: string, mask: FlatMask3D, issues: string[]): ResolvedMask3D {
    const { where, picture, shader } = mask, own = REGION[where], pattern = patternOf(mask);
    const read = (key: "spread" | "width" | "softness" | "scale" | "seed", fallback: number, range?: readonly [number, number], metres = false) => number(name, key, mask[key], fallback, issues, range, metres);
    const sized = bends(where) ? unit(mask.sized, 0) : 0;
    const width = bends(where) ? read("width", -1, SIZE, true) : 0;
    return {
        where,
        spread: read("spread", spreadOf(where), SHARE),
        width: Math.max(0, width),
        sized: width < 0 ? 1 : sized,
        softness: own ? read("softness", own.softness, SHARE) : 0,
        pattern,
        scale: read("scale", scaleOf(mask), SIZE),
        seed: read("seed", 0),
        ...(pattern === "picture" && { picture: picture as ResolvedMask3D["picture"] }),
        ...(shader && { shader }),
    };
}

/** Without what only a mesh's own material has, each told of. */
function layerMaterial(name: string, given: Record<string, unknown>, issues: string[]): LayerMaterial3D {
    const at = `${name}, \`material\``;
    unknownWords(at, given, [...MATERIAL_WORDS, "type"], issues, NOT_OF_A_LAYER);
    const out: Record<string, unknown> = {};
    for (const key of MATERIAL_WORDS) if (given[key] !== undefined) out[key] = given[key];
    for (const [path, why] of Object.entries(NOT_IN_A_GROUP)) {
        const [group, key] = path.split(".");
        const values = out[group];
        if (!isObject(values) || values[key] === undefined) continue;
        issues.push(`${at} has \`${path}\`, which ${why}; it is ignored.`);
        const { [key]: _left, ...rest } = values;
        out[group] = rest;
    }
    return out as LayerMaterial3D;
}

/** Whether a layer as it is written lies on edges or in creases. */
export const liesOnFolds = (layer: { readonly mask?: unknown } | null | undefined): boolean => masksFolds(layer?.mask);

/** All of a layer's masks. */
export const masksOfLayer = (layer: ResolvedMaterialLayer3D): readonly ResolvedMask3D[] => (layer.also ? [layer, ...layer.also] : [layer]);

/** Whether a layer that draws does. */
export const drawsOnFolds = (layer: ResolvedMaterialLayer3D): boolean => masksOfLayer(layer).some((mask) => bends(mask.where));

/** Tweens a stack: layers at the same place with masks of the same region, pattern, picture and WGSL, both whole or both marks, blend their numbers and materials; a layer only one side has fades from or to strength 0; anything else switches at the end. */
export function lerpLayers(
    from: readonly MaterialLayer3D[] | undefined,
    to: readonly MaterialLayer3D[] | undefined,
    t: number,
    materials: LayerMaterials,
): readonly MaterialLayer3D[] | undefined {
    if (t >= 1) return to;
    if (t <= 0) return from;
    const a = from ?? [];
    const b = to ?? [];
    // What is no stack is told of where it is drawn (`checkMaterialLayers3D`), never thrown on.
    if (!Array.isArray(a) || !Array.isArray(b)) return from;
    const out: MaterialLayer3D[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i] ?? (b[i] && { ...b[i], strength: 0 });
        const y = b[i] ?? (a[i] && { ...a[i], strength: 0 });
        out.push(lerpLayer(x, y, t, materials));
    }
    return out;
}

function sameShape(a: MaterialLayer3D | null | undefined, b: MaterialLayer3D | null | undefined): boolean {
    if (!isObject(a?.material) || !isObject(b?.material) || hasColor(a.material) !== hasColor(b.material)) return false;
    const x = flatMasks(a.mask), y = flatMasks(b.mask);
    return !!x && !!y && !!a.hidden === !!b.hidden && x.length === y.length && x.every((mask, i) => sameMask(mask, y[i]));
}

function sameMask(x: FlatMask3D, y: FlatMask3D): boolean {
    if (x.where !== y.where || patternOf(x) !== patternOf(y) || x.shader?.source !== y.shader?.source) return false;
    return x.picture === y.picture || JSON.stringify(x.picture) === JSON.stringify(y.picture);
}

const hasColor = ({ fill, maps }: LayerMaterial3D) => fill !== undefined || maps?.color !== undefined;

const blend = (x: number | undefined, y: number | undefined, fallback: number, t: number) => {
    const p = x ?? fallback;
    return p + ((y ?? fallback) - p) * t;
};

function lerpLayer(a: MaterialLayer3D, b: MaterialLayer3D, t: number, materials: LayerMaterials): MaterialLayer3D {
    if (!sameShape(a, b)) return t < 1 ? a : b;
    const masks = flatMasks(b.mask)!;
    const mask = writtenMask(flatMasks(a.mask)!.map((x, i) => lerpMask(x, masks[i], t)));
    return {
        ...b,
        strength: blend(a.strength, b.strength, 1, t),
        ...(mask !== undefined && { mask }),
        ...((a.height !== undefined || b.height !== undefined) && { height: blend(a.height, b.height, 0, t) }),
        material: materials.lerp(a.material, b.material, t),
    };
}

function lerpMask(x: FlatMask3D, y: FlatMask3D, t: number): FlatMask3D {
    const { where } = x;
    const num = (a: number | undefined, b: number | undefined, fallback: number) => blend(a, b, fallback, t);
    const own = REGION[where], pattern = patternOf(x);
    // A scale nobody gives follows the width, and a width nobody gives the thing's size.
    const scales = pattern !== "even" && (x.scale !== undefined || y.scale !== undefined || !bends(where));
    const about = (l: FlatMask3D) => l.scale ?? (bends(where) && pattern !== "picture" ? 1 / Math.max(l.width ?? WIDTH, 1e-6) : scaleOf(l));
    const sizes = (l: FlatMask3D) => l.sized ?? (l.width === undefined ? 1 : 0);
    const widths = bends(where) && (x.width !== undefined || y.width !== undefined);
    return {
        where, pattern,
        ...(y.picture !== undefined && { picture: y.picture }),
        spread: num(x.spread, y.spread, spreadOf(where)),
        ...(widths && { width: num(x.width, y.width, 0), ...((sizes(x) || sizes(y)) && { sized: num(sizes(x), sizes(y), 0) }) }),
        ...(own && { softness: num(x.softness, y.softness, own.softness) }),
        ...(scales && { scale: num(about(x), about(y), 0) }),
        ...(pattern === "noise" && { seed: num(x.seed, y.seed, 0) }),
        ...(x.shader && y.shader && { shader: lerpScript3D(x.shader, y.shader, t) }),
    };
}
