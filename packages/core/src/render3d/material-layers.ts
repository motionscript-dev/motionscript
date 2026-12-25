import { type Color, type NormalizedColor, parseColor } from "@/attributes/shape/fill/color/parser";
import { lerpColor } from "@/attributes/shape/fill/lerp";
import { didYouMean } from "@/util/nearest-word";
import { isNoiseTexture3D, type Texture3D } from "./texture";

/**
 * Where on the surface a layer lands: everywhere, the rim the camera sees edge-on, what faces the camera, the lower part
 * of the mesh, what faces up in the scene (dust, snow), the edges and corners that stick out (where paint chips), or the
 * creases and corners that go in (where dirt gathers, more on what faces the thing's own up than on its walls).
 */
export type MaterialLayerWhere3D = "all" | "rim" | "facing" | "bottom" | "top" | "edges" | "creases";

/** How a layer breaks up inside its region: evenly, by procedural noise, or by a picture's light and dark. */
export type MaterialLayerPattern3D = "even" | "noise" | "picture";

/** One slot a layer changes, by `amount` (0–1, default 1) where it lands. Each touches one slot. */
export type MaterialLayerChange3D =
    /** Moves the colour toward `color`. */
    | { slot: "color"; color: Color; amount?: number }
    /** Moves roughness toward `to`, by default 1, fully rough. */
    | { slot: "roughness"; amount?: number; to?: number }
    /** Moves metalness toward `to`, by default 1, fully metal. */
    | { slot: "metal"; amount?: number; to?: number };

/**
 * A partial change painted over a lit material: the material itself is the base and stays as
 * it is; a layer changes some of its slots where it lands. How much it changes a point is `strength` times its
 * region (`where`) times its pattern, times each change's `amount`.
 *
 *   { name: "Dirt", where: "bottom", pattern: "noise", changes: [{ slot: "color", color: "#3b2a1a", amount: 0.8 }, { slot: "roughness", amount: 0.6 }] }
 *   { name: "Chipped", where: "edges", width: 0.01, height: -0.0003, changes: [{ slot: "color", color: "#9a9a98" }, { slot: "metal" }, { slot: "roughness", to: 0.35 }] }
 */
export interface MaterialLayer3D {
    /** For a host's list only. */
    name?: string;
    /** Not drawn, kept in the stack. */
    hidden?: boolean;
    /** 0–1, default 1. */
    strength?: number;
    /** At most one per slot. */
    changes: readonly MaterialLayerChange3D[];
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
    /** `"picture"`: an image whose light parts take the change and dark parts don't (luminance times alpha). Its `repeat`, `offset`, `flipY` and wraps apply; wraps default to `"repeat"`. */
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
const SLOTS = ["color", "roughness", "metal"] as const;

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
    /** Gamma-encoded, as `parseColor` gives it, and how far toward it; unset is no colour change. */
    color?: { color: NormalizedColor; amount: number };
    /** How far toward `to`; 0 is no change. */
    roughness: number;
    metal: number;
    to: { roughness: number; metal: number };
}

/** A stack as it draws: the layers to paint, **bottom first**, and what was wrong with the rest. */
export interface CheckedMaterialLayers3D {
    layers: ResolvedMaterialLayer3D[];
    issues: string[];
}

const unit = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const isColor = (v: unknown): v is Color => typeof v === "string" || (Array.isArray(v) && v.length === 4 && v.every((c) => typeof c === "number"));

/**
 * Checks a material's `layers` and resolves the ones that draw, bottom first. Never throws: a layer or change it can't
 * draw is left out and said why in `issues`, so a host or an agent can show the reason; past
 * {@link MAX_MATERIAL_LAYERS} the bottom ones are left out.
 */
export function checkMaterialLayers3D(layers: unknown): CheckedMaterialLayers3D {
    const issues: string[] = [];
    if (layers === undefined || layers === null) return { layers: [], issues };
    if (!Array.isArray(layers)) return { layers: [], issues: ["`layers` is a list of layers, topmost first."] };
    let list = layers as unknown[];
    if (list.length > MAX_MATERIAL_LAYERS) {
        issues.push(`A material takes at most ${MAX_MATERIAL_LAYERS} layers; ${list.length - MAX_MATERIAL_LAYERS} at the bottom of its ${list.length} are not drawn.`);
        list = list.slice(0, MAX_MATERIAL_LAYERS);
    }
    const out: ResolvedMaterialLayer3D[] = [];
    list.forEach((raw, i) => {
        const layer = resolveLayer(raw, i, issues);
        if (layer) out.push(layer);
    });
    return { layers: out.reverse(), issues };
}

const LAYER_WORDS = ["name", "hidden", "strength", "changes", "where", "spread", "pattern", "scale", "seed", "picture", "width", "softness", "height"] as const satisfies readonly (keyof MaterialLayer3D)[];
const ELSEWHERE: Readonly<Record<string, string>> = { amount: "write it in a change, as `changes: [{ slot: \"metal\", amount: 0.5 }]`, or `strength` for the whole layer." };
const CHANGE_WORDS = ["slot", "color", "to", "amount"] as const;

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

function resolveLayer(raw: unknown, index: number, issues: string[]): ResolvedMaterialLayer3D | null {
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
    if (!Array.isArray(l.changes)) return fail("has no `changes` list");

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
        roughness: 0,
        metal: 0,
        to: { roughness: 1, metal: 1 },
    };
    for (const key of ["width", "softness", "height"] as const) {
        if (l[key] === undefined || (key === "width" ? bends(where) : own)) continue;
        issues.push(`${name} has \`${key}\`, which only ${key === "width" ? "" : '"top", '}"edges" and "creases" take; it is ignored.`);
    }
    if (pattern === "picture") resolved.picture = picture as ResolvedMaterialLayer3D["picture"];
    const seen = new Set<string>();
    let any = false;
    (l.changes as unknown[]).forEach((c, k) => {
        const at = `${name}, change ${k + 1}`;
        if (typeof c !== "object" || c === null) {
            issues.push(`${at} is not a change object; it is not drawn.`);
            return;
        }
        const change = c as Record<string, unknown>;
        unknownWords(at, change, CHANGE_WORDS, issues);
        const slot = change.slot as (typeof SLOTS)[number];
        if (!SLOTS.includes(slot)) {
            issues.push(`${at} has slot ${JSON.stringify(change.slot)}, not one of ${SLOTS.join(", ")}; it is not drawn.`);
            return;
        }
        if (seen.has(slot)) {
            issues.push(`${at} changes ${slot} again: a layer changes each slot once, so only the first is drawn.`);
            return;
        }
        seen.add(slot);
        const amount = number(at, "amount", change.amount, 1, issues, SHARE);
        if (slot === "color") {
            if (!isColor(change.color)) {
                issues.push(`${at} changes color with no colour; it is not drawn.`);
                return;
            }
            resolved.color = { color: typeof change.color === "string" ? parseColor(change.color) : change.color, amount };
        } else {
            if (change.color !== undefined) issues.push(`${at} changes ${slot}, which takes no colour; the colour is ignored.`);
            resolved[slot] = amount;
            resolved.to[slot] = number(at, "to", change.to, 1, issues, SHARE);
        }
        any = true;
    });
    // An edge no wider than nothing has nothing on it.
    return any && !(bends(where) && resolved.width === 0 && resolved.sized === 0) ? resolved : null;
}

/** Whether something of a material lies on a mesh's edges or in its creases. */
export function onFolds3D(material: unknown): boolean {
    const layers = (material as { layers?: unknown } | null | undefined)?.layers;
    return Array.isArray(layers) && layers.some((l) => bends((l as MaterialLayer3D | null)?.where)) && checkMaterialLayers3D(layers).layers.some((l) => bends(l.where));
}

/** Tweens a stack: layers at the same place with the same region, pattern, picture and slots blend their numbers and colours; a layer only one side has fades from or to strength 0; anything else switches at the end. */
export function lerpMaterialLayers3D(
    from: readonly MaterialLayer3D[] | undefined,
    to: readonly MaterialLayer3D[] | undefined,
    t: number,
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
        out.push(lerpLayer(x, y, t));
    }
    return out;
}

function sameShape(a: MaterialLayer3D | null | undefined, b: MaterialLayer3D | null | undefined): boolean {
    if (!Array.isArray(a?.changes) || !Array.isArray(b?.changes)) return false;
    if ((a.where ?? "all") !== (b.where ?? "all") || patternOf(a) !== patternOf(b) || !!a.hidden !== !!b.hidden) return false;
    if (a.picture !== b.picture && JSON.stringify(a.picture) !== JSON.stringify(b.picture)) return false;
    return a.changes.length === b.changes.length && a.changes.every((c, i) => c && c.slot === b.changes[i]?.slot);
}

function lerpLayer(a: MaterialLayer3D, b: MaterialLayer3D, t: number): MaterialLayer3D {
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
        changes: a.changes.map((c, i) => {
            const d = b.changes[i];
            const amount = num(c.amount, d.amount, 1);
            if (c.slot === "color" && d.slot === "color" && isColor(c.color) && isColor(d.color)) {
                return { slot: "color", amount, color: lerpColor(normalize(c.color), normalize(d.color), t) };
            }
            const to = c.slot !== "color" && d.slot !== "color" && (c.to !== undefined || d.to !== undefined) ? { to: num(c.to, d.to, 1) } : {};
            return { ...d, amount, ...to } as MaterialLayerChange3D;
        }),
    };
}

function normalize(color: Color): NormalizedColor {
    return typeof color === "string" ? parseColor(color) : color;
}
