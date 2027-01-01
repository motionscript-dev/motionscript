import type { Color } from "@/attributes/shape/fill/color/parser";
import type { ShaderSource3D } from "./shader";
import type { StudioData3D } from "./studio";
import type { ToneData3D } from "./tone";
import type { Vector3Input } from "./vector3";

/** Air that thickens from `near` metres away from the camera, unset what the camera looks at, to `far`, unset four times that. */
export interface DistanceFog3D {
    type: "distance";
    /** Unset, a stage's own background: fog of another colour reads as a wall, not distance. */
    color?: Color;
    near?: number;
    far?: number;
}

/** Air that thickens with the square of the distance; `density` unset leaves most of what the camera looks at. */
export interface ThickFog3D {
    type: "thick";
    /** As {@link DistanceFog3D}'s. */
    color?: Color;
    density?: number;
}

/** Air written in WGSL, `fn medium(in: VolumeIn) -> Medium`, lit and shadowed. */
export interface VolumeFog3D extends ShaderSource3D {
    type: "volume";
    /** Samples along each ray. Default 48. */
    steps?: number;
    /** How far from the camera it is marched, in metres. Default as far as the scene goes. */
    reach?: number;
}

/** A scene's air, which `Fog` builds: the same on `ctx.fog` and as a stage's `fog`. */
export type FogData3D = DistanceFog3D | ThickFog3D | VolumeFog3D;

const FOGS: readonly unknown[] = ["distance", "thick", "volume"] satisfies FogData3D["type"][];

export function isFog3D(value: unknown): value is FogData3D {
    return typeof value === "object" && value !== null && FOGS.includes((value as { type?: unknown }).type);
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

/** Scene-wide shadow settings; `null` or `false` is none. `quality` stands in for the map resolution and filter three exposes separately (`pcf`, `pcfSoft`, `vsm`, `mapSize`), which are chosen together and aren't design decisions. Lights soften their own shadow; objects opt out with `shadow: false`. Enabling shadows recompiles every receiving material, so treat it as setup, not something to animate. */
export interface ShadowSettings3D {
    /** Default `"medium"`. */
    quality?: "low" | "medium" | "high";
}

/** Shadows as written on a viewport: a switch, or the settings. */
export type Shadows3D = boolean | ShadowSettings3D;

const QUALITIES: readonly unknown[] = ["low", "medium", "high"] satisfies ShadowSettings3D["quality"][];

export function isShadows3D(value: unknown): value is Shadows3D | null {
    if (value === null || typeof value === "boolean") return true;
    return typeof value === "object" && Object.entries(value as object).every(([key, own]) => key === "quality" && (own === undefined || QUALITIES.includes(own)));
}

/** Normalize a viewport's `shadows` prop. */
export function resolveShadows3D(value: Shadows3D | null | undefined): ShadowSettings3D | null {
    return value === undefined || value === null || value === false ? null : value === true ? {} : value;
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
    /**
     * Whether rays look for it in the whole scene: what is behind the camera or around a corner lights it too, however far
     * off (`reach` is not used), and a room is lit by its window alone. Off, only what the picture shows counts. Default false.
     */
    rays?: boolean;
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

/**
 * A viewport's scene on steps, as stop motion is shot: between two of them it stands as it was at the last, all that
 * moves, comes and goes in it, its lights and its simulations. What is drawn over it goes on.
 */
export interface Clock3D {
    /** Steps a second, from when the viewport comes in: 12 is on twos at 24 frames a second. */
    fps: number;
    /** Whether the camera steps with the scene. Default false: it moves as it would. */
    camera?: boolean;
}

/** Tone mapping and exposure, as a viewport carries them. */
export interface ToneSettings3D {
    /** `Tone.agx()`. Default `Tone.neutral()`; `null` shows light as it is and clips what is brighter. Materials opt out with `toneMapped: false`. */
    mapping?: ToneData3D | null;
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
    /**
     * Lines over the finished picture. `edge` is where an object ends and another (or nothing) begins, `crease` a fold within one.
     * A kind that isn't named isn't drawn; with none named it is the edges. `weight` is in pixels of the viewport (default 2),
     * `color` black by default, and the pass' own are the defaults of its kinds. `only` are the nodes it draws, by their `key` or
     * `id`, each with all that is in it; what stands in front of those still hides their lines.
     */
    | { type: "outline"; color?: Color; weight?: number; edge?: { color?: Color; weight?: number }; crease?: { color?: Color; weight?: number }; only?: readonly string[] }
    /**
     * Screen-space reflections: glossy surfaces reflect what is on screen, and the environment where a reflected ray
     * leaves the picture or finds nothing. Blurred by each surface's `roughness`, faded out on rough ones and at the
     * picture's edges. `strength` 0–1 (default 1); `reach` how far a reflection is looked for, in metres (default
     * the scene's size); `thickness` how deep a surface on screen is taken to be (default 2% of `reach`). Glossy
     * surfaces are drawn once more, with a march for each of their pixels. A surface's own `mirror` wins over it.
     *
     * `rays` sends them through the whole scene instead: what is behind the camera, around a corner or out of the picture
     * is reflected too, lit as it is and by its own scripts, wherever a surface is smoother than about 0.4. `reach` is then as far as they go
     * (default without end), and `thickness` says nothing. Glass follows: it bends what is really behind it, so a marble turns the
     * scene over, a tumbler breaks a straw, and its tint is as deep as light goes in it. It takes a GPU of its own to be quick; a slow one draws the same picture.
     */
    | { type: "ssr"; strength?: number; reach?: number; thickness?: number; rays?: boolean }
    /** A pass over the whole frame in linear HDR, before tone mapping, written in WGSL as `fn post(in: PostIn) -> vec4f`. */
    | ({ type: "shader" } & ShaderSource3D);
