import type { Color } from "@/attributes/shape/fill/color/parser";
import type { ShaderSource3D } from "./shader";
import type { StudioData3D } from "./studio";
import type { Vector3Input } from "./vector3";

/** Depth haze fading distant geometry toward a colour, or air written in WGSL. {@link shader} is a volume marched through the scene, {@link density} exponential fog, {@link near}/{@link far} linear; `Fog` builds each. `color` is derived from the viewport's own fill when omitted; fog that doesn't match what is behind it reads as a grey wall, not distance. */
export interface FogData3D {
    color?: Color;
    /** Linear fog: distance at which fog begins. Default what the camera looks at. */
    near?: number;
    /** Linear fog: distance at which fog is total. Default four times as far as what the camera looks at. */
    far?: number;
    /** Exponential-squared falloff. Wins over {@link near}/{@link far}. */
    density?: number;
    /** The scene's air as `fn medium(in: VolumeIn) -> Medium`, lit and shadowed. Wins over the rest. */
    shader?: ShaderSource3D;
    /** With {@link shader}: samples along each ray. Default 48. */
    steps?: number;
    /** With {@link shader}: how far from the camera the air is marched. Default as far as the scene goes. */
    reach?: number;
}

/** What a fog that names no lengths takes where the camera looks at something `looks` away: clear up to there and gone at four times that, or 15% of it gone there. */
export function fogLengths3D(looks: number): { near: number; far: number; density: number } {
    return { near: looks, far: looks * 4, density: Math.sqrt(-Math.log(0.85)) / looks };
}

/**
 * Image-based lighting and the sky it comes from, one control because an HDRI that lights a scene is the same
 * panorama seen behind it. A solid colour, gradient or flat image behind the scene is a **2D fill** on the
 * `Canvas3D`; only a sky that *reprojects* as the camera turns needs the 3D pass.
 *
 * One source: {@link shader}, {@link src}, {@link faces} or {@link studio}, the first of them set.
 */
export interface EnvironmentData3D {
    /** A 360° equirectangular panorama: `.hdr` or `.exr` for real light, or a plain image. */
    src?: string;
    /** Six square faces (any of the kinds `src` takes) in three's order: +X, −X, +Y, −Y, +Z, −Z. */
    faces?: readonly string[];
    /** A photo studio painted from panels of light. Needs no asset: the fastest way to good metal and glass. */
    studio?: StudioData3D;
    /**
     * With {@link src} or {@link faces}: takes the sun out of the picture and lights the scene with it as a light of its
     * own, as bright as what was removed, which casts a shadow where the scene has shadows. A sky without a clear sun
     * (overcast, most nights) is left as it is, with a render issue that says so. Not for interiors: a small bright bulb
     * looks like a sun.
     */
    sun?: boolean;
    /** A sky written in WGSL, `fn sky(dir: vec3f) -> vec3f`: what lit materials reflect, and the background when {@link background}. Wins over the rest. */
    shader?: ShaderSource3D;
    /** Multiplies the light received. Default 1. */
    intensity?: number;
    /** Turns the environment, in **degrees**. */
    rotation?: Vector3Input;
    /** Also draw it behind the scene, as an infinitely distant sky. */
    background?: boolean;
    /** Blur applied to the background only, 0–1. Leaves the lighting sharp. */
    blur?: number;
    /** How much of its shadow a {@link studio}'s main panel casts, 0–1: a stage's studio leaves it to the lights of the stage's own as those come. Default 1. */
    shadow?: number;
    /** The environment this one is taking over from; `amount`, 0–1, is how much of the light is already this one's. */
    blend?: { from: Omit<EnvironmentData3D, "blend">; amount: number };
}

/** Scene-wide shadow settings. `quality` stands in for the map resolution and filter three exposes separately (`pcf`, `pcfSoft`, `vsm`, `mapSize`), which are chosen together and aren't design decisions. Lights soften their own shadow; objects opt out with `shadow={false}`. Enabling shadows recompiles every receiving material, so treat it as setup, not something to animate. */
export interface ShadowSettings3D {
    enabled?: boolean;
    /** Default `"medium"`. */
    quality?: "low" | "medium" | "high";
}

/** Shadows as written on a viewport: a switch, a quality by name, or the settings. */
export type Shadows3D = boolean | "off" | "low" | "medium" | "high" | ShadowSettings3D;

/** Normalize a viewport's `shadows` prop. */
export function resolveShadows3D(value: Shadows3D | undefined): ShadowSettings3D | null {
    if (value === undefined || value === false || value === "off") return null;
    if (value === true) return { enabled: true };
    if (typeof value === "string") return { enabled: true, quality: value };
    return { enabled: true, ...value };
}

/**
 * The light that reaches a surface from all around: how much of it what stands near keeps away, so that creases and
 * corners darken, and what comes back off those things in their own colours. Lights themselves are not dimmed; their
 * shadows are theirs.
 */
export interface IndirectSettings3D {
    /** How dark a crease gets: 0 not at all, 1 as it would be. Default 1. */
    strength?: number;
    /** How far off a surface something still counts, in metres. Default a fifth of what the picture is high where the camera looks. */
    reach?: number;
    /** How much of the light on what stands near comes back off it: 0 none, which is cheaper, 1 as it would be. Default 1. */
    bounce?: number;
}

/** The same on its way between a reach that is written and the renderer's own, which only it can put in metres. */
export interface MovingIndirect3D extends IndirectSettings3D {
    /** How much of the renderer's own reach there is on top of `reach`. */
    ownReach?: number;
}

/** Indirect light as written on a viewport: a switch, or its settings. */
export type Indirect3D = boolean | IndirectSettings3D;

/** Normalize a viewport's `indirect` prop. */
export function resolveIndirect3D(value: Indirect3D | null | undefined): MovingIndirect3D | null {
    if (value === undefined || value === null || value === false) return null;
    return value === true ? {} : value;
}

/** How light brighter than a screen is brought onto one: `"neutral"` (the default) keeps colours as they are written and lets only what is near white and over it fade to white; `"agx"` is softer and paler all through, as film is; `"aces"` has more contrast and stronger colours; `"none"` shows light as it is and clips what is brighter. Materials opt out with `toneMapped: false`. */
export type ToneMapping3D =
    | "none"
    | "linear"
    | "reinhard"
    | "cineon"
    | "aces"
    | "agx"
    | "neutral";

/** Tone mapping and exposure, as a viewport carries them. */
export interface ToneSettings3D {
    mapping?: ToneMapping3D;
    /** In **stops**: +1 is twice as bright, −1 half. Default 0. */
    exposure?: number;
}

/**
 * A full-frame post-processing pass after the scene renders. Short on purpose: a `Canvas3D` is a `Node2D`, so its
 * `effects` chain (vignette, grain, grading, blur, chromatic aberration) already runs over the composited result, and
 * viewport `antialias` does MSAA. What remains needs the 3D pass: `outline` reads object
 * ids, `bloom` reads **HDR radiance before tone mapping** (an emissive surface blooms here and merely brightens in 2D),
 * `ssr` reads the scene's own picture, and `shader` is a pass of your own. Each costs its own passes, and
 * `bloom` and `shader` work on the scene's averaged samples, which takes one more.
 *
 * They run in the order given, except `outline`, which is drawn over the tone-mapped picture so its colour is exact,
 * and `ssr`, which is shaded with the surfaces themselves. `Post` builds each. Blur out of focus is the camera's (`fStop`), and comes before them.
 */
export type PostEffect3D =
    /** Bleeds light from bright pixels, in HDR. What makes `emission` actually glow. */
    | { type: "bloom"; strength?: number; radius?: number; threshold?: number }
    /** A line around each object, where one ends and another (or nothing) begins. `thickness` in pixels of the viewport (default 2), black by default. */
    | { type: "outline"; color?: Color; thickness?: number }
    /**
     * Screen-space reflections: glossy surfaces reflect what is on screen, and the environment where a reflected ray
     * leaves the picture or finds nothing. Blurred by each surface's `roughness`, faded out on rough ones and at the
     * picture's edges. `strength` 0–1 (default 1); `reach` how far a reflection is looked for, in metres (default
     * the scene's size); `thickness` how deep a surface on screen is taken to be (default 2% of `reach`). Glossy
     * surfaces are drawn once more, with a march for each of their pixels. A surface's own `mirror` wins over it.
     */
    | { type: "ssr"; strength?: number; reach?: number; thickness?: number }
    /** A pass over the whole frame in linear HDR, before tone mapping, written in WGSL as `fn post(in: PostIn) -> vec4f`. */
    | ({ type: "shader" } & ShaderSource3D);
