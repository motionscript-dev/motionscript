import { type Color, type NormalizedColor, parseColor } from "@/attributes/shape/fill/color/parser";
import { lerpColor } from "@/attributes/shape/fill/lerp";
import { didYouMean } from "@/util/nearest-word";
import { isNoiseTexture3D, type Texture3D } from "./texture";

/** Where on the surface a layer lands: everywhere, the rim the camera sees edge-on, what faces the camera, or the lower part of the mesh. */
export type MaterialLayerWhere3D = "all" | "rim" | "facing" | "bottom";

/** How a layer breaks up inside its region: evenly, by procedural noise, or by a picture's light and dark. */
export type MaterialLayerPattern3D = "even" | "noise" | "picture";

/** One slot a layer changes, by `amount` (0–1, default 1) where it lands. Each touches one slot. */
export type MaterialLayerChange3D =
    /** Moves the colour toward `color`. */
    | { slot: "color"; color: Color; amount?: number }
    /** Pushes roughness up toward fully rough. */
    | { slot: "roughness"; amount?: number }
    /** Pushes metalness up toward fully metal. */
    | { slot: "metal"; amount?: number };

/**
 * A partial change painted over a lit material: the material itself is the base and stays as
 * it is; a layer changes some of its slots where it lands. How much it changes a point is `strength` times its
 * region (`where`) times its pattern, times each change's `amount`.
 *
 *   { name: "Dirt", where: "bottom", pattern: "noise", changes: [{ slot: "color", color: "#3b2a1a", amount: 0.8 }, { slot: "roughness", amount: 0.6 }] }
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
    /** Default `"all"`. */
    where?: MaterialLayerWhere3D;
    /** 0–1: how far the region reaches (the rim's width, how much faces the camera, how high up the mesh), softly. Default 0.5. */
    spread?: number;
    /** Default `"even"`. */
    pattern?: MaterialLayerPattern3D;
    /** `"noise"`: features per unit of the mesh's own space, default 4. `"picture"`: tiles across the mesh's UVs, default 1. */
    scale?: number;
    /** `"noise"`: picks the pattern; tweening it makes the noise flow. */
    seed?: number;
    /** `"picture"`: an image whose light parts take the change and dark parts don't (luminance times alpha). Its `repeat`, `offset`, `flipY` and wraps apply; wraps default to `"repeat"`. */
    picture?: Texture3D;
}

/** The most layers a material takes. */
export const MAX_MATERIAL_LAYERS = 8;

const UNDRAWN = new Map<unknown, string>([
    ["crevices", 'has where "crevices", which the renderer does not draw yet'],
    ["edges", 'has where "edges": geometric edges are not drawn yet; use "rim" for the outline the camera sees edge-on'],
]);
const WHERE: readonly MaterialLayerWhere3D[] = ["all", "rim", "facing", "bottom"];
const PATTERN: readonly MaterialLayerPattern3D[] = ["even", "noise", "picture"];
const SLOTS = ["color", "roughness", "metal"] as const;

/** A drawn layer with every default filled in. */
export interface ResolvedMaterialLayer3D {
    strength: number;
    where: MaterialLayerWhere3D;
    spread: number;
    pattern: MaterialLayerPattern3D;
    scale: number;
    seed: number;
    picture?: Exclude<Texture3D, { noise: string }>;
    /** Gamma-encoded, as `parseColor` gives it, and how far toward it; unset is no colour change. */
    color?: { color: NormalizedColor; amount: number };
    /** 0 is no change. */
    roughness: number;
    metal: number;
}

/** A stack as it draws: the layers to paint, **bottom first**, and what was wrong with the rest. */
export interface CheckedMaterialLayers3D {
    layers: ResolvedMaterialLayer3D[];
    issues: string[];
}

const unit = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const finite = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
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

const LAYER_WORDS = ["name", "hidden", "strength", "changes", "where", "spread", "pattern", "scale", "seed", "picture"] as const satisfies readonly (keyof MaterialLayer3D)[];
const CHANGE_WORDS = ["slot", "color", "amount"] as const;

function unknownWords(name: string, given: Record<string, unknown>, words: readonly string[], issues: string[]): void {
    for (const key in given) if (given[key] !== undefined && !words.includes(key)) issues.push(`${name} has no \`${key}\`: ${didYouMean(key, words, `it has ${words.join(", ")}.`)}`);
}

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
    unknownWords(name, l, LAYER_WORDS, issues);
    const where = (l.where ?? "all") as MaterialLayerWhere3D;
    if (!WHERE.includes(where)) {
        return fail(UNDRAWN.get(l.where) ?? `has where ${JSON.stringify(l.where)}, not one of ${WHERE.join(", ")}`);
    }
    const pattern = (l.pattern ?? "even") as MaterialLayerPattern3D;
    if (!PATTERN.includes(pattern)) return fail(`has pattern ${JSON.stringify(l.pattern)}, not one of ${PATTERN.join(", ")}`);
    const picture = l.picture as Texture3D | undefined;
    if (pattern === "picture") {
        if (picture === undefined || picture === null || picture === "") return fail('has pattern "picture" and no picture');
        if (isNoiseTexture3D(picture)) return fail('has a noise as its picture: use pattern "noise" instead');
    }
    if (!Array.isArray(l.changes)) return fail("has no `changes` list");

    const resolved: ResolvedMaterialLayer3D = {
        strength: unit(l.strength, 1),
        where,
        spread: unit(l.spread, 0.5),
        pattern,
        scale: Math.max(0, finite(l.scale, pattern === "picture" ? 1 : 4)),
        seed: finite(l.seed, 0),
        roughness: 0,
        metal: 0,
    };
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
        const amount = unit(change.amount, 1);
        if (slot === "color") {
            if (!isColor(change.color)) {
                issues.push(`${at} changes color with no colour; it is not drawn.`);
                return;
            }
            resolved.color = { color: typeof change.color === "string" ? parseColor(change.color) : change.color, amount };
        } else {
            if (change.color !== undefined) issues.push(`${at} changes ${slot}, which takes no colour; the colour is ignored.`);
            resolved[slot] = amount;
        }
        any = true;
    });
    return any ? resolved : null;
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
    if ((a.where ?? "all") !== (b.where ?? "all") || (a.pattern ?? "even") !== (b.pattern ?? "even") || !!a.hidden !== !!b.hidden) return false;
    if (a.picture !== b.picture && JSON.stringify(a.picture) !== JSON.stringify(b.picture)) return false;
    return a.changes.length === b.changes.length && a.changes.every((c, i) => c && c.slot === b.changes[i]?.slot);
}

function lerpLayer(a: MaterialLayer3D, b: MaterialLayer3D, t: number): MaterialLayer3D {
    if (!sameShape(a, b)) return t < 1 ? a : b;
    const num = (x: number | undefined, y: number | undefined, fallback: number) => {
        const p = x ?? fallback;
        return p + ((y ?? fallback) - p) * t;
    };
    const pattern = a.pattern ?? "even";
    const scale = pattern === "picture" ? 1 : 4;
    return {
        ...b,
        strength: num(a.strength, b.strength, 1),
        spread: num(a.spread, b.spread, 0.5),
        scale: num(a.scale, b.scale, scale),
        seed: num(a.seed, b.seed, 0),
        changes: a.changes.map((c, i) => {
            const d = b.changes[i];
            const amount = num(c.amount, d.amount, 1);
            if (c.slot === "color" && d.slot === "color" && isColor(c.color) && isColor(d.color)) {
                return { slot: "color", amount, color: lerpColor(normalize(c.color), normalize(d.color), t) };
            }
            return { ...d, amount } as MaterialLayerChange3D;
        }),
    };
}

function normalize(color: Color): NormalizedColor {
    return typeof color === "string" ? parseColor(color) : color;
}
