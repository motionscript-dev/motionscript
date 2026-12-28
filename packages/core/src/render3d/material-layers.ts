import { didYouMean } from "@/util/nearest-word";
import type { LayerMaterial3D } from "./material";
import type { ResolvedLitMaterial3D } from "./material-lit";
import { isNoiseTexture3D, type Texture3D } from "./texture";

/**
 * Where on the surface a layer lands: everywhere, the rim the camera sees edge-on, what faces the camera, the lower part
 * of the mesh, what faces up in the scene (dust, snow), the edges and corners that stick out (where paint chips), or the
 * creases and corners that go in (where dirt gathers, more on what faces the thing's own up than on its walls).
 */
export type MaterialLayerWhere3D = "all" | "rim" | "facing" | "bottom" | "top" | "edges" | "creases";

/** How a layer breaks up inside its region: evenly, by procedural noise, or by a picture's light and dark. */
export type MaterialLayerPattern3D = "even" | "noise" | "picture";

/**
 * A material that lies over a lit one, somewhere on it. At each point there is `strength` times its region (`where`)
 * times its pattern of it.
 *
 * With a colour (`fill` or `maps.color`) it is a whole material: what it doesn't state has its default, as on a mesh, so
 * mud over a coated paint is dull. Without one it is a mark on what lies below, and changes only what it states: a wet
 * edge states a `coat`, scratches a `roughness`, and the colour under them shows.
 *
 *   { name: "Mud", where: "bottom", pattern: "noise", material: { fill: "#3b2a1a" } }
 *   { name: "Chipped", where: "edges", width: 0.01, height: -0.0003, material: { fill: "#9a9a98", metalness: 1, roughness: 0.35 } }
 *   { name: "Scratches", pattern: "picture", picture: "scratches.png", material: { roughness: 0.8 } }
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
    /** Default `"all"`. `"edges"` and `"creases"` need triangles to be measured, so they draw on a `Solid`, a mesh or a model, not on what a GPU program makes. */
    where?: MaterialLayerWhere3D;
    /** 0–1: how far the region reaches (the rim's width, how much faces the camera, how high up the mesh, how steep a side `"top"` still covers), softly. On `"edges"` and `"creases"`, how much of the `width` is covered, and how much of an edge at all. Default 0.5, on `"edges"` 0.4, which leaves three quarters of them as they were, and in `"creases"` 0.6. */
    spread?: number;
    /** `"edges"`, `"creases"`: how far from the edge it reaches at most, in metres of the thing's own size. Default a fiftieth of the thing's middle side, so 0.02 on what is 1 metre large; at most a twentieth of that side on `"edges"`, and half of it in `"creases"`. A curve rounder than about five times the width is no edge. */
    width?: number;
    /** @internal Of a tween, how much of the default width there is besides `width`. */
    sized?: number;
    /** `"edges"`, `"creases"`, `"top"`: 0–1, from a sharp border, as chipped paint has, to one as wide as the region. Default 0.05 on edges, 0.6 in creases, where it is thickest in the crease itself, 0.3 on top. */
    softness?: number;
    /** `"edges"`, `"creases"`, `"top"`: how far the layer stands above the surface, in metres: below 0 it is chipped into it, above it lies on it, as moss does. Only the light sees it, not the outline. Default 0. */
    height?: number;
    /** Default `"even"`; on `"edges"`, `"creases"` and `"top"` `"noise"`, which moves the border there instead of leaving holes. */
    pattern?: MaterialLayerPattern3D;
    /** `"noise"`: features per metre of the mesh's own space, default 4, or on `"edges"` and `"creases"` as many as make them about as large as `width`. `"picture"`: tiles across the mesh's UVs, default 1. */
    scale?: number;
    /** `"noise"`: picks the pattern; tweening it makes the noise flow. */
    seed?: number;
    /** `"picture"`: an image whose light parts are covered and dark parts aren't (luminance times alpha). Its `repeat`, `offset`, `flipY` and wraps apply; wraps default to `"repeat"`. */
    picture?: Texture3D;
}

/** The most layers a material takes. */
export const MAX_MATERIAL_LAYERS = 8;

const WHERE: readonly MaterialLayerWhere3D[] = ["all", "rim", "facing", "bottom", "top", "edges", "creases"];
/** What a layer has unless it says otherwise, where that hangs on the region. */
const REGION: Partial<Record<MaterialLayerWhere3D, { pattern: MaterialLayerPattern3D; softness: number; spread?: number }>> = {
    edges: { pattern: "noise", softness: 0.05, spread: 0.4 },
    creases: { pattern: "noise", softness: 0.6, spread: 0.6 },
    top: { pattern: "noise", softness: 0.3 },
};
const spreadOf = (where: unknown) => REGION[where as MaterialLayerWhere3D]?.spread ?? 0.5;
/** How wide a layer is on what is 1 metre large, unless it says so. */
const WIDTH = 0.02;
const patternOf = (l: { where?: unknown; pattern?: unknown }) => (l.pattern ?? REGION[l.where as MaterialLayerWhere3D]?.pattern ?? "even") as MaterialLayerPattern3D;
const bends = (where: unknown) => where === "edges" || where === "creases";
/** Features per metre, or below 0 as many as make them as large as the layer is wide. */
const scaleOf = (l: { where?: unknown; pattern?: unknown }) => (patternOf(l) === "picture" ? 1 : bends(l.where) ? -1 : 4);
const PATTERN: readonly MaterialLayerPattern3D[] = ["even", "noise", "picture"];

/** What of a material a layer may state by itself. */
export const LAYER_STATES = ["roughness", "metalness", "ior", "emission", "coat", "sheen", "glass", "brushed", "film", "subsurface"] as const;
export type LayerState3D = (typeof LAYER_STATES)[number];

/** A drawn layer with every default filled in. */
export interface ResolvedMaterialLayer3D {
    strength: number;
    where: MaterialLayerWhere3D;
    spread: number;
    /** Metres; 0 but on edges and creases. */
    width: number;
    /** How much of the width that suits the thing's size there is besides: 1 where none is given. */
    sized: number;
    softness: number;
    height: number;
    pattern: MaterialLayerPattern3D;
    /** Below 0, features as large as the layer is wide. */
    scale: number;
    seed: number;
    picture?: Exclude<Texture3D, { noise: string }>;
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

const LAYER_WORDS = ["name", "hidden", "strength", "material", "where", "spread", "pattern", "scale", "seed", "picture", "width", "softness", "height"] as const satisfies readonly (keyof MaterialLayer3D)[];
const IN_MATERIAL = "it is what the layer is made of: write it in `material: { … }`.";
const ELSEWHERE: Readonly<Record<string, string>> = {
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
    ...Object.fromEntries(["mirror", "shading", "ramp", "flat", "environment", "faces", "blend", "strength", "alphaTest", "transparent", "wireframe", "vertexColors", "toneMapped", "depthWrite", "depthTest"].map((key) => [key, OF_THE_MESH])),
};
/** What of a group only the mesh's own material draws, and why. */
const NOT_IN_A_GROUP: Readonly<Record<string, string>> = {
    "relief.height": "moves the points of the mesh, which has one shape",
    "relief.level": "goes with `relief.height`, which is the mesh's own",
    "relief.occlusion": "goes with `maps.occlusion`, which is the mesh's own",
    "maps.height": "moves the points of the mesh, which has one shape",
    "maps.occlusion": "is drawn of the mesh's own material only",
    "maps.emission": "is drawn of the mesh's own material only",
    "brushed.map": "is drawn of the mesh's own material only",
    "film.map": "is drawn of the mesh's own material only",
};

function unknownWords(name: string, given: Record<string, unknown>, words: readonly string[], issues: string[], elsewhere: Readonly<Record<string, string>> = {}): void {
    for (const key in given) {
        if (given[key] === undefined || words.includes(key) || key === "sized") continue;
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
    const where = (l.where ?? "all") as MaterialLayerWhere3D;
    if (!WHERE.includes(where)) {
        return fail(`has where ${JSON.stringify(l.where)}, not one of ${WHERE.join(", ")}`);
    }
    const pattern = patternOf(l);
    if (!PATTERN.includes(pattern)) return fail(`has pattern ${JSON.stringify(l.pattern)}, not one of ${PATTERN.join(", ")}`);
    const picture = l.picture as Texture3D | undefined;
    if (pattern === "picture") {
        if (picture === undefined || picture === null || picture === "") return fail('has pattern "picture" and no picture');
        if (isNoiseTexture3D(picture)) return fail('has a noise as its picture: use pattern "noise" instead');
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

    const own = REGION[where];
    const read = (key: "strength" | "spread" | "width" | "softness" | "height" | "scale" | "seed", fallback: number, range?: readonly [number, number], metres = false) => number(name, key, l[key], fallback, issues, range, metres);
    const sized = bends(where) ? unit(l.sized, 0) : 0;
    const width = bends(where) ? read("width", -1, SIZE, true) : 0;
    const resolved: ResolvedMaterialLayer3D = {
        strength: read("strength", 1, SHARE),
        where,
        spread: read("spread", spreadOf(where), SHARE),
        width: Math.max(0, width),
        sized: width < 0 ? 1 : sized,
        softness: own ? read("softness", own.softness, SHARE) : 0,
        height: own ? read("height", 0, undefined, true) : 0,
        pattern,
        scale: read("scale", scaleOf(l), SIZE),
        seed: read("seed", 0),
        whole,
        states,
        material,
    };
    for (const key of ["width", "softness", "height"] as const) {
        if (l[key] === undefined || (key === "width" ? bends(where) : own)) continue;
        issues.push(`${name} has \`${key}\`, which only ${key === "width" ? "" : '"top", '}"edges" and "creases" take; it is ignored.`);
    }
    if (pattern === "picture") resolved.picture = picture as ResolvedMaterialLayer3D["picture"];
    // An edge no wider than nothing has nothing on it.
    return !(bends(where) && resolved.width === 0 && resolved.sized === 0) ? resolved : null;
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

/** Whether a layer lies on edges or in creases. */
export const liesOnFolds = (layer: { readonly where?: unknown } | null | undefined): boolean => bends(layer?.where);

/** Tweens a stack: layers at the same place with the same region, pattern and picture, both whole or both marks, blend their numbers and materials; a layer only one side has fades from or to strength 0; anything else switches at the end. */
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
    if ((a.where ?? "all") !== (b.where ?? "all") || patternOf(a) !== patternOf(b) || !!a.hidden !== !!b.hidden) return false;
    if (a.picture !== b.picture && JSON.stringify(a.picture) !== JSON.stringify(b.picture)) return false;
    return true;
}

const hasColor = ({ fill, maps }: LayerMaterial3D) => fill !== undefined || maps?.color !== undefined;

function lerpLayer(a: MaterialLayer3D, b: MaterialLayer3D, t: number, materials: LayerMaterials): MaterialLayer3D {
    if (!sameShape(a, b)) return t < 1 ? a : b;
    const num = (x: number | undefined, y: number | undefined, fallback: number) => {
        const p = x ?? fallback;
        return p + ((y ?? fallback) - p) * t;
    };
    const own = REGION[a.where ?? "all"];
    // A scale nobody gives follows the width, and a width nobody gives the thing's size.
    const scales = a.scale !== undefined || b.scale !== undefined || !bends(a.where);
    const about = (l: MaterialLayer3D) => l.scale ?? (bends(l.where) && patternOf(l) !== "picture" ? 1 / Math.max(l.width ?? WIDTH, 1e-6) : scaleOf(l));
    const sizes = (l: MaterialLayer3D) => l.sized ?? (l.width === undefined ? 1 : 0);
    const widths = bends(a.where) && (a.width !== undefined || b.width !== undefined);
    return {
        ...b,
        strength: num(a.strength, b.strength, 1),
        spread: num(a.spread, b.spread, spreadOf(a.where)),
        ...(widths && { width: num(a.width, b.width, 0), ...((sizes(a) || sizes(b)) && { sized: num(sizes(a), sizes(b), 0) }) }),
        ...(own && { softness: num(a.softness, b.softness, own.softness), height: num(a.height, b.height, 0) }),
        ...(scales && { scale: num(about(a), about(b), 0) }),
        seed: num(a.seed, b.seed, 0),
        material: materials.lerp(a.material, b.material, t),
    };
}
