import type { ShaderCode } from "@/attributes/shape/shaders/source";
import { didYouMean } from "@/util/nearest-word";
import { SCRIPT_FIELDS, script3D, shaderSource3D, type ShaderOptions3D, type ShaderSource3D, type StageShader3D } from "./shader";
import type { Texture3D } from "./texture";

/** Noise that moves a mask's border, instead of leaving holes in it. */
export interface MaskNoise3D {
    /** Features per metre of the mesh's own space. Default 4, or on edges and in creases as many as make them about as large as the mask is `width`. */
    scale?: number;
    /** Picks the pattern; tweening it makes the noise flow. */
    seed?: number;
}

/** What the camera sees edge-on, what faces it, or the lower part of the mesh. */
export interface RegionMask3D {
    type: "rim" | "facing" | "bottom";
    /** 0–1: how far it reaches, softly: the rim's width, how much faces the camera, how high up the mesh. Default 0.5. */
    spread?: number;
}

/** What faces up in the scene, where dust and snow lie. */
export interface TopMask3D {
    type: "top";
    /** 0–1: how steep a side it still covers. Default 0.5. */
    spread?: number;
    /** 0–1, from a sharp border to one as wide as the region. Default 0.3. */
    softness?: number;
    /** What moves its border: noise while unset, `null` for a clean one. */
    noise?: MaskNoise3D | null;
}

/**
 * The edges and corners that stick out, where paint chips, or the creases and corners that go in, where dirt gathers,
 * more on what faces the thing's own up than on its walls. Measured on triangles, so they draw on a `Solid`, a mesh or a
 * model, not on what a GPU program makes.
 */
export interface FoldMask3D {
    type: "edges" | "creases";
    /** How far from the edge it reaches at most, in metres of the thing's own size. Default a fiftieth of the thing's middle side, so 0.02 on what is 1 metre large; at most a twentieth of that side on edges, and half of it in creases. A curve rounder than about five times the width is no edge. */
    width?: number;
    /** 0–1: how much of the `width` is covered, and how much of an edge at all. Default 0.4 on edges, which leaves three quarters of them as they were, and 0.6 in creases. */
    spread?: number;
    /** 0–1, from a sharp border, as chipped paint has, to one as wide as the region. Default 0.05 on edges, 0.6 in creases, where it is thickest in the crease itself. */
    softness?: number;
    /** What moves its border: noise while unset, `null` for a clean one. */
    noise?: MaskNoise3D | null;
    /** @internal Of a tween, how much of the default width there is besides `width`. */
    sized?: number;
}

/** Procedural noise, which leaves holes. */
export interface NoiseMask3D extends MaskNoise3D {
    type: "noise";
}

/** A picture's light and dark: covered where it is light, not where it is dark (luminance times alpha). */
export interface PictureMask3D {
    type: "picture";
    /** Its `repeat`, `offset`, `flipY` and wraps apply; wraps default to `"repeat"`. */
    picture: Texture3D;
    /** Tiles across the mesh's UVs. Default 1. */
    scale?: number;
}

/** As its author wrote it, in WGSL: how much of the layer there is at a place, 0 to 1. */
export interface ShaderMask3D extends ShaderSource3D {
    type: "shader";
}

/** A {@link ShaderMask3D} as a document may hold it. */
export type StageShaderMask3D = StageShader3D & { type: "shader" };

/** Where on a surface something is, which {@link Mask} builds. */
export type Mask3D = RegionMask3D | TopMask3D | FoldMask3D | NoiseMask3D | PictureMask3D | ShaderMask3D;
export type MaskType3D = Mask3D["type"];

type Options<T extends Mask3D> = Omit<T, "type" | "sized">;

/** Builds a {@link Mask3D}: where on a surface a layer of a material lies. In a list, all of them have to say so. */
export const Mask = {
    /** What the camera sees edge-on. */
    rim: (o?: Options<RegionMask3D>): RegionMask3D => ({ type: "rim", ...o }),
    /** What faces the camera. */
    facing: (o?: Options<RegionMask3D>): RegionMask3D => ({ type: "facing", ...o }),
    /** The lower part of the mesh. */
    bottom: (o?: Options<RegionMask3D>): RegionMask3D => ({ type: "bottom", ...o }),
    /** What faces up in the scene, where dust and snow lie. */
    top: (o?: Options<TopMask3D>): TopMask3D => ({ type: "top", ...o }),
    /** The edges and corners that stick out, where paint chips: `Mask.edges({ width: 0.01 })`. */
    edges: (o?: Options<FoldMask3D>): FoldMask3D => ({ type: "edges", ...o }),
    /** The creases and corners that go in, where dirt gathers. */
    creases: (o?: Options<FoldMask3D>): FoldMask3D => ({ type: "creases", ...o }),
    /** Procedural noise, which leaves holes. */
    noise: (o?: Options<NoiseMask3D>): NoiseMask3D => ({ type: "noise", ...o }),
    /** A picture's light and dark. */
    picture: (picture: Texture3D, o?: Omit<Options<PictureMask3D>, "picture">): PictureMask3D => ({ type: "picture", picture, ...o }),
    /**
     * Written in WGSL: `fn mask(in: SurfaceIn) -> f32`, 0 where the layer isn't and 1 where all of it is.
     *
     *   Mask.shader(RUST, { uniforms: { spread: s.spread } })
     */
    shader: (source: ShaderCode, o?: ShaderOptions3D): ShaderMask3D => ({ type: "shader", ...shaderSource3D("Mask.shader", source, o) }),
} as const;

/** What each kind takes besides its `type`. */
export const MASK_FIELDS: { readonly [K in MaskType3D]: readonly string[] } = {
    rim: ["spread"], facing: ["spread"], bottom: ["spread"],
    top: ["spread", "softness", "noise"],
    edges: ["width", "spread", "softness", "noise"], creases: ["width", "spread", "softness", "noise"],
    noise: ["scale", "seed"],
    picture: ["picture", "scale"],
    shader: SCRIPT_FIELDS,
};
/** The kinds of mask, in the order a host offers them. */
export const MASK_TYPES = Object.keys(MASK_FIELDS) as readonly MaskType3D[];

/** Where on the surface a layer lands, and how it breaks up there, as the renderer takes them. */
export type LayerRegion3D = "all" | "rim" | "facing" | "bottom" | "top" | "edges" | "creases";
export type LayerPattern3D = "even" | "noise" | "picture" | "shader";

/** A mask as the renderer takes it: a region, and a pattern in it. */
export interface FlatMask3D {
    where: LayerRegion3D;
    /** Unset, as its region has it. */
    pattern?: LayerPattern3D;
    spread?: number;
    width?: number;
    sized?: number;
    softness?: number;
    scale?: number;
    seed?: number;
    picture?: Texture3D;
    shader?: ShaderSource3D;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const bends = (where: unknown): where is "edges" | "creases" => where === "edges" || where === "creases";
const isRegion = (type: MaskType3D): type is Exclude<MaskType3D, "noise" | "picture" | "shader"> => type !== "noise" && type !== "picture" && type !== "shader";
const isKind = (type: unknown): type is MaskType3D => typeof type === "string" && Object.hasOwn(MASK_FIELDS, type);

/** The masks of a layer's `mask`: none, one or a list of them. */
export const masksOf = (mask: unknown): readonly unknown[] => (mask === undefined || mask === null ? [] : Array.isArray(mask) ? mask : [mask]);

/** Whether a layer's `mask` as it is written lies on edges or in creases. */
export const masksFolds = (mask: unknown): boolean => masksOf(mask).some((each) => isObject(each) && bends(each.type));

/** The WGSL of a layer's `mask`, as its shaders are drawn; one that is wrong is left out. */
export const maskScripts3D = (mask: unknown): ShaderSource3D[] =>
    masksOf(mask).filter((each) => isObject(each) && each.type === "shader").map((each) => script3D("Mask.shader", each as StageShaderMask3D)).filter((made) => typeof made !== "string");

/**
 * A `mask` as those the renderer draws, or `null` where one can't be; `tell` hears why, and what is left out. The first region
 * and the first pattern are one, as a pattern moves its region's border. There is one at least.
 */
export function flatMasks(mask: unknown, tell: (message: string) => void = () => {}): FlatMask3D[] | null {
    const regions: FlatMask3D[] = [], patterns: FlatMask3D[] = [], scripts: FlatMask3D[] = [];
    for (const each of masksOf(mask)) {
        const type = isObject(each) ? each.type : undefined;
        if (!isObject(each) || !isKind(type)) {
            tell(`has the mask ${JSON.stringify(each)}, not one of ${MASK_TYPES.map((kind) => `\`Mask.${kind}\``).join(", ")}, in a document \`{ type: "edges" }\``);
            return null;
        }
        const fields = MASK_FIELDS[type];
        for (const key in each) {
            if (key === "type" || key === "sized" || each[key] === undefined || fields.includes(key)) continue;
            tell(`has a mask of type "${type}" with \`${key}\`: ${didYouMean(key, fields, `it takes ${fields.map((field) => `\`${field}\``).join(", ")}.`)}`);
        }
        if (type === "shader") {
            const shader = script3D("Mask.shader", each as unknown as StageShaderMask3D);
            if (typeof shader === "string") {
                tell(`has a wrong mask: ${shader.replace(/\.$/, "")}`);
                return null;
            }
            scripts.push({ where: "all", pattern: "shader", shader });
        } else if (isRegion(type)) {
            const { noise } = each as { noise?: MaskNoise3D | null };
            const own = !fields.includes("noise") || noise === undefined ? {} : noise === null ? { pattern: "even" as const } : { pattern: "noise" as const, ...pick(noise, ["scale", "seed"]) };
            regions.push({ where: type, ...pick(each, [...fields.filter((field) => field !== "noise"), "sized"]), ...own });
        } else {
            patterns.push({ where: "all", pattern: type, ...pick(each, fields) });
        }
    }
    if (regions.length > 0 && patterns.length > 0) {
        const { pattern: _pattern, scale: _scale, seed: _seed, ...region } = regions[0];
        regions[0] = { ...region, ...patterns.shift(), where: region.where };
    }
    const all = [...regions, ...patterns, ...scripts];
    return all.length > 0 ? all : [{ where: "all" }];
}

const fieldsOf = (where: LayerRegion3D): readonly string[] => (where === "all" ? [] : MASK_FIELDS[where]);

function pick(from: object, keys: readonly string[]): object {
    return Object.fromEntries(Object.entries(from).filter(([key, value]) => keys.includes(key) && value !== undefined));
}

/** `flats` as they are written: what {@link flatMasks} makes the same of. */
export function writtenMask(flats: readonly FlatMask3D[]): Mask3D | readonly Mask3D[] | undefined {
    const out = flats.flatMap(written);
    return out.length > 1 ? out : out[0];
}

function written({ where, pattern, spread, width, sized, softness, scale, seed, picture, shader }: FlatMask3D): Mask3D[] {
    const noise = pick({ scale, seed }, ["scale", "seed"]);
    const out: Mask3D[] = [];
    if (where !== "all") {
        const own = fieldsOf(where);
        out.push({
            type: where, ...pick({ width, sized, spread, softness }, [...own, "sized"]),
            ...(own.includes("noise") && pattern === "noise" && { noise }), ...(own.includes("noise") && pattern === "even" && { noise: null }),
        } as Mask3D);
    }
    if (pattern === "noise" && !fieldsOf(where).includes("noise")) out.push({ type: "noise", ...noise });
    if (pattern === "picture" && picture !== undefined) out.push({ type: "picture", picture, ...pick({ scale }, ["scale"]) } as PictureMask3D);
    if (shader) out.push({ type: "shader", ...shader });
    return out;
}
