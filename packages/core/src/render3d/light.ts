import { orbitPosition } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { COLOR, FLAG, fitting3D, isComputed3D, misfit3D, numberFit, POINT, shown3D, type Fits3D } from "./fits3d";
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

/** What the light is coloured by, beside its strength. */
interface LightColor3D {
    /** Default white. A deep colour lets less light through. */
    color?: Color;
    /** The white of the light in **kelvin**, as a lamp's box says it: 2700 is a warm bulb, 3200 a studio lamp, 5600 daylight, 6500 plain white, 9000 shade. It changes the colour, not the brightness. */
    temperature?: number;
    intensity?: number;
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
    shadow?: boolean;
}

/** One colour from above and another from below: a sky, and the ground it lights. */
export interface SkyLight3D {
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
    shadow?: boolean;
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
    shadow?: boolean;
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
    shadow?: boolean;
}

/** Every light a scene can have. */
export type LightData3D = AmbientLight3D | SunLight3D | SkyLight3D | LampLight3D | SpotLight3D | SoftBoxLight3D;
export type LightType3D = LightData3D["type"];

/** The kinds of light, in the order a host offers them. */
export const LIGHT_TYPES: readonly LightType3D[] = ["ambient", "sun", "sky", "lamp", "spot", "softBox"];

/** What each light is until told otherwise. No `temperature` is the `color` as it is. */
export const LIGHT_DEFAULTS: { readonly [T in LightType3D]: Required<Omit<Extract<LightData3D, { type: T }>, "temperature">> } = {
    ambient: { type: "ambient", color: "#ffffff", intensity: 0.3 },
    sun: { type: "sun", color: "#ffffff", intensity: 1, orbit: 36.87, elevation: 50.19, size: 2, shadow: true },
    sky: { type: "sky", sky: "#ffffff", ground: "#807a70", intensity: 0.4 },
    lamp: { type: "lamp", color: "#ffffff", intensity: 10, position: [2, 3, 2], distance: 0, size: 0.1, shadow: true },
    spot: { type: "spot", color: "#ffffff", intensity: 1, position: [3, 5, 3], target: [0, 0, 0], angle: 30, penumbra: 0.3, distance: 0, size: 0.1, shadow: true },
    softBox: { type: "softBox", color: "#ffffff", intensity: 1, position: [0, 4, 3], target: [0, 0, 0], width: 3, height: 2, shadow: true },
};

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
};

/** `light` with its defaults for what is written wrong, which {@link lightIssues3D} says. */
export function fitLight3D<L extends LightData3D>(light: L): L {
    return fitting3D(FITS, light);
}

/** The lights of other engines, and what each is called here. */
const MOVED: Readonly<Record<string, LightType3D>> = { directional: "sun", hemisphere: "sky", point: "lamp", area: "softBox" };

/** Fields lights had, and what says it now. */
const MOVED_FIELDS: Readonly<Record<string, string>> = {
    decay: "light falls off with the square of the distance; `distance` says where it ends",
    params: "nothing ever read it",
};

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
    const takes = [...Object.keys(LIGHT_DEFAULTS[type as LightType3D]), ...(type === "sky" ? [] : ["temperature"])];
    const out: string[] = [];
    for (const [key, value] of Object.entries(light)) {
        if (value === undefined) continue;
        if (!takes.includes(key)) {
            const why = Object.hasOwn(MOVED_FIELDS, key) ? ` (${MOVED_FIELDS[key]})`
                : type === "sun" && (key === "position" || key === "target") ? " (it is aimed with `orbit` and `elevation`)" : "";
            out.push(`A \`${type}\` light has no \`${key}\`${why}. It takes ${takes.filter((k) => k !== "type").join(", ")}.`);
        } else if (key === "shadow" && typeof value === "object" && value !== null) {
            out.push("A light's `shadow` is true or false, not options: `size` says how soft it is, and the rest is worked out.");
        } else if (!isComputed3D(value, computed)) {
            const wants = misfit3D(FITS[key], value);
            const stays = key === "temperature" ? undefined : (LIGHT_DEFAULTS[type as LightType3D] as unknown as Record<string, unknown>)[key];
            if (wants) out.push(`A \`${type}\` light's \`${key}\` is ${wants}, not ${shown3D(value)}. ${stays === undefined ? "It is left out" : `It stays ${shown3D(stays)}`}.`);
        }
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
