import type { ShaderCode } from "@/attributes/shape/shaders/source";
import { orbitPosition } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { COLOR, FLAG, fitting3D, isComputed3D, misfit3D, numberFit, POINT, shown3D, type Fits3D } from "./fits3d";
import { SCRIPT_FIELDS, script3D, shaderSource3D, type ShaderOptions3D, type ShaderSource3D, type StageShader3D } from "./shader";
import { resolveVector3, type Vector3, type Vector3Input } from "./vector3";

/**
 * The lights of a scene, the same on a stage's `lights` and from a component's `ctx.light`.
 *
 * Every `intensity` is on one scale, where **1 lights a white card that faces the light to the white of a page**: a key of 1
 * with a fill of 0.3 is a well lit subject. It is what the light gives where it is meant to be judged, so numbers of
 * different kinds compare: a sun's, a sky's and an ambient light's anywhere, a spot's and a soft box's **at their
 * `target`**, however far off and however large they are, and a bare lamp's **one metre from it**. From there a spot, a
 * soft box and a lamp fall off with the square of the distance, as light does.
 *
 * Positions and lengths are in metres, in the space of the node that adds the light.
 */

/** What every light has. */
interface LightReach3D {
    /** The only nodes it lights, by their `key` or `id`, each with all that is in it: `["hero"]`. The others still cast their shadows in it. Unset or `null`, everything, and the air. */
    only?: readonly string[] | null;
}

/** What the light is coloured by, beside its strength. */
interface LightColor3D extends LightReach3D {
    /** Default white. A deep colour lets less light through. */
    color?: Color;
    /** The white of the light in **kelvin**, as a lamp's box says it: 2700 is a warm bulb, 3200 a studio lamp, 5600 daylight, 6500 plain white, 9000 shade. It changes the colour, not the brightness. */
    temperature?: number;
    intensity?: number;
}

/** What a shadow looks like, as its author wrote it in WGSL: `fn shadow`. */
export interface ShaderShadow3D extends ShaderSource3D {
    type: "shader";
}

/** The same light from every side. Cheap and flat; casts no shadow. */
export interface AmbientLight3D extends LightColor3D {
    type: "ambient";
}

/** Parallel light from far away, aimed by two angles: `orbit` about the vertical axis, measured as the stage's camera is, and `elevation` above the ground, in **degrees**. */
export interface SunLight3D extends LightColor3D {
    type: "sun";
    orbit?: number;
    elevation?: number;
    /** How wide it looks, in **degrees**: what makes its shadows soft. The real sun is 0.53, a hazy one 5, an overcast sky's bright patch 20. */
    size?: number;
    shadow?: boolean | ShaderShadow3D;
}

/** One colour from above and another from below: a sky, and the ground it lights. */
export interface SkyLight3D extends LightReach3D {
    type: "sky";
    sky?: Color;
    ground?: Color;
    intensity?: number;
}

/** A bare bulb, lighting every way. `intensity` is what it gives a metre away, a ninth of which is left at three. */
export interface LampLight3D extends LightColor3D {
    type: "lamp";
    position?: Vector3Input;
    /** Where its light ends, faded out before; 0 (the default) is nowhere. */
    distance?: number;
    /** How wide the bulb is, in metres: what makes its shadows soft. */
    size?: number;
    shadow?: boolean | ShaderShadow3D;
}

/** A cone of light from `position` onto `target`, where `intensity` is measured. */
export interface SpotLight3D extends LightColor3D {
    type: "spot";
    position?: Vector3Input;
    target?: Vector3Input;
    /** Half the angle of the cone, in **degrees**. */
    angle?: number;
    /** How much of the cone is its soft edge, 0–1. */
    penumbra?: number;
    /** Where its light ends, faded out before; 0 (the default) is nowhere. */
    distance?: number;
    /** How wide the lamp is, in metres: what makes its shadows soft. */
    size?: number;
    shadow?: boolean | ShaderShadow3D;
}

/**
 * A glowing rectangle, `width` by `height` metres, at `position` and facing `target`, where `intensity` is measured: twice as
 * large is as bright there, and softer. It shows as a rectangle in whatever shines, blurred as the surface is rough, and lights
 * nothing behind it. The camera doesn't see the panel itself: draw a plane with `emission` where it should.
 */
export interface SoftBoxLight3D extends LightColor3D {
    type: "softBox";
    position?: Vector3Input;
    target?: Vector3Input;
    width?: number;
    height?: number;
    shadow?: boolean | ShaderShadow3D;
}

/**
 * A light as its author wrote it, in WGSL: `fn light` says what gets to a point, `fn shadow` what is left of it in the shadow.
 * All else is as in a spot, and what `fn light` is given is a spot's light there. With an `orbit` or an `elevation` in place of
 * a `position` it is parallel, as a sun's.
 */
export interface ShaderLight3D extends LightColor3D, ShaderSource3D {
    type: "shader";
    position?: Vector3Input;
    target?: Vector3Input;
    orbit?: number;
    elevation?: number;
    /** Half the angle of the cone, in **degrees**; 180 is every way. */
    angle?: number;
    /** How much of the cone is its soft edge, 0–1. */
    penumbra?: number;
    /** Where its light ends, faded out before; 0 (the default) is nowhere. */
    distance?: number;
    /** What makes its shadows soft: how wide the lamp is, in metres, or for a parallel one the degrees across the sky it is. */
    size?: number;
    shadow?: boolean | ShaderShadow3D;
}

/** A {@link ShaderLight3D} as a document may hold it. */
export type StageShaderLight3D = Omit<ShaderLight3D, keyof ShaderSource3D> & StageShader3D;

/** Every light a scene can have. */
export type LightData3D = AmbientLight3D | SunLight3D | SkyLight3D | LampLight3D | SpotLight3D | SoftBoxLight3D | ShaderLight3D;
export type LightType3D = LightData3D["type"];

/** The kinds of light, in the order a host offers them. */
export const LIGHT_TYPES: readonly LightType3D[] = ["ambient", "sun", "sky", "lamp", "spot", "softBox", "shader"];

/** Builds a light that is written in WGSL; the others are objects, `{ type: "sun" }`. */
export const Light = {
    /**
     * `fn light(in: LightIn) -> Light` is what gets to a point: its shape, colour and falloff, from `new_light(in)`, a spot's.
     * `fn shadow(in: ShadowIn) -> vec3f` is what is left of it there, `in.lit` where nothing is written. Either, or both.
     *
     *   lights: [Light.shader(PROJECTOR, { position: [0, 3, 4], intensity: 2, textures: { slide } })]
     *
     * With `fn shadow` alone it is also what another light's shadow looks like: `{ type: "sun", shadow: Light.shader(INK) }`.
     */
    shader: (source: ShaderCode, o: ShaderOptions3D & Omit<ShaderLight3D, "type" | keyof ShaderSource3D> = {}): ShaderLight3D => {
        const { uniforms, textures, buffers, ...light } = o;
        return { type: "shader", ...light, ...shaderSource3D("Light.shader", source, { uniforms, textures, buffers }) };
    },
} as const;

/** What each light is until told otherwise. No `temperature` is the `color` as it is, no `only` is everything, and a script has no default. */
export const LIGHT_DEFAULTS: { readonly [T in LightType3D]: Required<Omit<Extract<LightData3D, { type: T }>, "temperature" | "only" | (T extends "shader" ? keyof ShaderSource3D | "orbit" | "elevation" : never)>> } = {
    ambient: { type: "ambient", color: "#ffffff", intensity: 0.3 },
    sun: { type: "sun", color: "#ffffff", intensity: 1, orbit: 36.87, elevation: 50.19, size: 2, shadow: true },
    sky: { type: "sky", sky: "#ffffff", ground: "#807a70", intensity: 0.4 },
    lamp: { type: "lamp", color: "#ffffff", intensity: 10, position: [2, 3, 2], distance: 0, size: 0.1, shadow: true },
    spot: { type: "spot", color: "#ffffff", intensity: 1, position: [3, 5, 3], target: [0, 0, 0], angle: 30, penumbra: 0.3, distance: 0, size: 0.1, shadow: true },
    softBox: { type: "softBox", color: "#ffffff", intensity: 1, position: [0, 4, 3], target: [0, 0, 0], width: 3, height: 2, shadow: true },
    shader: { type: "shader", color: "#ffffff", intensity: 1, position: [3, 5, 3], target: [0, 0, 0], angle: 30, penumbra: 0.3, distance: 0, size: 0.1, shadow: true },
};

/** Whether a light's rays are parallel, `orbit` and `elevation` saying where from. */
export const isParallel3D = (light: LightData3D): light is SunLight3D | ShaderLight3D =>
    light.type === "sun" || light.type === "shader" && (light.orbit !== undefined || light.elevation !== undefined);

/** `light` with all it has no word on. */
export function wholeLight3D(light: LightData3D): Record<string, unknown> {
    const { orbit, elevation, size } = LIGHT_DEFAULTS.sun;
    return { ...LIGHT_DEFAULTS[light.type], ...(light.type === "shader" && isParallel3D(light) && { orbit, elevation, size }), ...light };
}

const FITS: Fits3D = {
    color: COLOR, sky: COLOR, ground: COLOR,
    temperature: numberFit({ least: 1000 }, "the light's white in kelvin, 2700 a warm bulb and 6500 plain white"),
    intensity: numberFit({ least: 0 }),
    orbit: numberFit({}, "degrees"),
    elevation: numberFit({}, "degrees"),
    position: POINT, target: POINT,
    distance: numberFit({ least: 0 }, "metres"),
    angle: numberFit({ above: 0, most: 90 }, "half the angle of the cone, in degrees"),
    penumbra: numberFit({ least: 0, most: 1 }),
    size: numberFit({ least: 0 }),
    width: numberFit({ above: 0 }, "metres"),
    height: numberFit({ above: 0 }, "metres"),
    shadow: FLAG,
    only: { takes: (v) => Array.isArray(v) && v.every((name) => typeof name === "string"), says: 'a list of nodes by their `key` or `id`, `["hero"]`' },
};

/** What each field of a light has to be. */
export const lightFits3D = (type: LightType3D): Fits3D => (type === "shader" ? WRITTEN_FITS : FITS);
/** A light that has an author's lights every way with an angle of 180. */
const WRITTEN_FITS: Fits3D = { ...FITS, angle: numberFit({ above: 0, most: 180 }, "half the angle of the cone, in degrees, 180 for every way") };

/** `light` with its defaults for what is written wrong, which {@link lightIssues3D} says. */
export function fitLight3D<L extends LightData3D>(light: L): L {
    const { shadow } = light as { shadow?: unknown };
    if (!isScript(shadow)) return fitting3D(lightFits3D(light.type), light);
    return { ...fitting3D(lightFits3D(light.type), { ...light, shadow: true }), shadow };
}

const isScript = (value: unknown): value is StageShader3D => typeof value === "object" && value !== null && (value as { type?: unknown }).type === "shader";

/** What an author wrote of `light`: the light itself, and what its shadow looks like where that is another script. */
export function lightScripts3D(light: LightData3D): { light?: ShaderSource3D; shadow?: ShaderSource3D } {
    const own = light.type === "shader" ? script3D("Light.shader", light) : undefined;
    const { shadow } = light as { shadow?: unknown };
    const cast = isScript(shadow) ? script3D("Light.shader", shadow) : undefined;
    return { ...(typeof own === "object" && { light: own }), ...(typeof cast === "object" && { shadow: cast }) };
}

/** The lights of other engines, and what each is called here. */
const MOVED: Readonly<Record<string, LightType3D>> = { directional: "sun", hemisphere: "sky", point: "lamp", area: "softBox" };

/** Fields lights had, and what says it now. */
const MOVED_FIELDS: Readonly<Record<string, string>> = {
    decay: "light falls off with the square of the distance; `distance` says where it ends",
    params: "nothing ever read it",
};

/** What a light of `type` takes besides it, and besides its script. */
export function lightFields3D(type: LightType3D): string[] {
    const { type: _type, ...own } = LIGHT_DEFAULTS[type];
    return [...Object.keys(own), ...(type === "shader" ? ["orbit", "elevation"] : []), ...(type === "sky" ? [] : ["temperature"]), "only"];
}

/** What is wrong with how `light` is written, each with what to write instead; a value `computed` is true for is not known yet. */
export function lightIssues3D(light: unknown, computed: (value: unknown) => boolean = () => false): string[] {
    if (typeof light !== "object" || light === null || Array.isArray(light)) return [`A light is an object with a \`type\`: ${LIGHT_TYPES.join(", ")}.`];
    const { type } = light as { type?: unknown };
    if (typeof type !== "string" || !(LIGHT_TYPES as readonly string[]).includes(type)) {
        const now = typeof type === "string" && Object.hasOwn(MOVED, type) ? MOVED[type] : undefined;
        return [now
            ? `A light of type "${type}" is a \`${now}\` now, and 1 is a well lit subject on its scale: \`{ type: "${now}", … }\`${now === "sun" ? ", aimed with `orbit` and `elevation`" : ""}.`
            : `There is no light of type ${JSON.stringify(type)}. It can be ${LIGHT_TYPES.join(", ")}.`];
    }
    const takes = ["type", ...lightFields3D(type as LightType3D)];
    const out: string[] = [];
    const wrong = type === "shader" && !isComputed3D((light as { source?: unknown }).source, computed) ? script3D("Light.shader", light as StageShader3D) : undefined;
    if (typeof wrong === "string") out.push(wrong);
    for (const [key, value] of Object.entries(light)) {
        if (value === undefined || type === "shader" && SCRIPT_FIELDS.includes(key)) continue;
        if (!takes.includes(key)) {
            const why = Object.hasOwn(MOVED_FIELDS, key) ? ` (${MOVED_FIELDS[key]})`
                : type === "sun" && (key === "position" || key === "target") ? " (it is aimed with `orbit` and `elevation`)" : "";
            out.push(`A \`${type}\` light has no \`${key}\`${why}. It takes ${takes.filter((k) => k !== "type").join(", ")}.`);
        } else if (key === "shadow" && isScript(value)) {
            const cast = isComputed3D(value.source, computed) ? undefined : script3D("Light.shader", value);
            const beside = Object.keys(value).filter((k) => k !== "type" && !SCRIPT_FIELDS.includes(k) && (value as unknown as Record<string, unknown>)[k] !== undefined);
            if (typeof cast === "string") out.push(cast);
            else if (beside.length) out.push(`A \`shadow\` that is a script only says what the shadow looks like, so ${beside.map((k) => `\`${k}\``).join(", ")} of it does nothing: it goes with the light.`);
        } else if (key === "shadow" && typeof value === "object" && value !== null) {
            out.push("A light's `shadow` is true, false or a `Light.shader(SOURCE)` with a `fn shadow`, not options: `size` says how soft it is, and the rest is worked out.");
        } else if (!isComputed3D(value, computed)) {
            const wants = misfit3D(lightFits3D(type as LightType3D)[key], value);
            const stays = key === "temperature" || key === "only" ? undefined : (LIGHT_DEFAULTS[type as LightType3D] as unknown as Record<string, unknown>)[key];
            if (wants) out.push(`A \`${type}\` light's \`${key}\` is ${wants}, not ${shown3D(value)}. ${stays === undefined ? "It is left out" : `It stays ${shown3D(stays)}`}.`);
        }
    }
    if (type === "shader" && isParallel3D(light as LightData3D)) {
        const both = ["position", "target"].filter((key) => (light as Record<string, unknown>)[key] !== undefined);
        if (both.length) out.push(`A \`shader\` light with an \`orbit\` or an \`elevation\` is parallel, as a sun, so ${both.map((k) => `\`${k}\``).join(" and ")} does nothing: keep one or the other.`);
        return out;
    }
    const { position, target } = { ...LIGHT_DEFAULTS[type as LightType3D], ...fitLight3D(light as LightData3D) } as { position?: Vector3Input; target?: Vector3Input };
    if (out.length === 0 && target !== undefined && !["position", "target"].some((key) => isComputed3D((light as Record<string, unknown>)[key], computed))) {
        const [a, b] = [resolveVector3(position), resolveVector3(target)];
        if (a.x === b.x && a.y === b.y && a.z === b.z) out.push(`A \`${type}\` light's \`position\` and \`target\` are one point, ${shown3D([a.x, a.y, a.z])}, so it shines nowhere: say where it stands and what it is aimed at.`);
    }
    return out;
}

const D65 = planck(6500);

/** The colour of a white at `kelvin`, linear and as bright as white: 6500 is white itself. */
export function kelvin3D(kelvin: number): readonly [number, number, number] {
    const [r, g, b] = planck(kelvin).map((v, i) => Math.max(v / D65[i], 0));
    const bright = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return [r / bright, g / bright, b / bright];
}

/** A glowing body's colour (Kim and others' fit of the Planckian locus), in linear sRGB. */
function planck(kelvin: number): number[] {
    const t = Math.min(Math.max(kelvin, 1667), 25000);
    const k = 1000 / t;
    const x = t <= 4000
        ? ((-0.2661239 * k - 0.2343589) * k + 0.8776956) * k + 0.17991
        : ((-3.0258469 * k + 2.1070379) * k + 0.2226347) * k + 0.24039;
    const y = t <= 2222 ? ((-1.1063814 * x - 1.3481102) * x + 2.18555832) * x - 0.20219683
        : t <= 4000 ? ((-0.9549476 * x - 1.37418593) * x + 2.09137015) * x - 0.16748867
        : ((3.081758 * x - 5.8733867) * x + 3.75112997) * x - 0.37001483;
    const [X, Z] = [x / y, (1 - x - y) / y];
    return [
        3.2404542 * X - 1.5371385 - 0.4985314 * Z,
        -0.969266 * X + 1.8760108 + 0.041556 * Z,
        0.0556434 * X - 0.2040259 + 1.0572252 * Z,
    ];
}

/** `color` seen in a light of `kelvin`, linear: what a renderer multiplies by the light's strength. */
export function lightColor3D(color: NormalizedColor, kelvin?: number): [number, number, number] {
    const warm = kelvin === undefined ? [1, 1, 1] : kelvin3D(kelvin);
    return [0, 1, 2].map((i) => {
        const c = color[i];
        return (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * warm[i];
    }) as [number, number, number];
}

/** @internal Where a sun shines from, one metre off. */
export const sunPlace3D = (orbit: number, elevation: number): Vector3 => orbitPosition({ orbit, elevation, distance: 1 });
