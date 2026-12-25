// The kinds a 3D stage's `environment`, `fog` and `post` take, and each one's own fields: a leaf module, so the document
// validator can check them without importing the entries that build them.

import type { Removed } from "@/document/prop-evolution";
import { CAMERA_FITS } from "@/render3d/camera";
import { COLOR, fitting3D, FLAG, misfit3D, namedFit, numberFit, POINT, shown3D, TEXT, type Fit3D, type Fits3D } from "@/render3d/fits3d";
import { STUDIO_LAYOUT_NAMES, type StudioPanel3D } from "@/render3d/studio";

/** The kinds of environment a stage can have, in the order a host offers them. `none` is the lack of one. */
export const STAGE_ENVIRONMENT_TYPES = ["studio", "image", "shader"] as const;

/** The kinds of fog a stage can have, in the order a host offers them. `none` is the lack of one. */
export const STAGE_FOG_TYPES = ["distance", "thick", "volume"] as const;

/** The passes a stage can run, in the order a host offers them. */
export const STAGE_POST_TYPES = ["bloom", "outline", "ssr", "shader"] as const;

/** The fields every shader descriptor carries (`shaderSource3D`), plus a host's `shaderId`. */
const SHADER_FIELDS = ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"] as const;

/** Every environment kind's fields besides `type`; a shader sky also takes the shader's. */
export const STAGE_ENVIRONMENT_FIELDS: Readonly<Record<(typeof STAGE_ENVIRONMENT_TYPES)[number] | "none", readonly string[]>> = {
    studio: ["intensity", "rotation", "background", "blur", "layout", "panels", "floor", "backdrop"],
    image: ["intensity", "rotation", "background", "blur", "src", "sun"],
    shader: ["intensity", "rotation", "background", "blur", ...SHADER_FIELDS],
    none: [],
};

/** Every fog kind's fields besides `type`. */
export const STAGE_FOG_FIELDS: Readonly<Record<(typeof STAGE_FOG_TYPES)[number] | "none", readonly string[]>> = {
    distance: ["color", "near", "far"],
    thick: ["color", "density"],
    volume: ["steps", "reach", ...SHADER_FIELDS],
    none: [],
};

/** Each pass's own fields besides `type`. A shader pass takes a shader's. */
export const STAGE_POST_FIELDS: Readonly<Record<(typeof STAGE_POST_TYPES)[number], readonly string[]>> = {
    bloom: ["strength", "radius", "threshold"],
    outline: ["color", "thickness"],
    ssr: ["strength", "reach", "thickness"],
    shader: SHADER_FIELDS,
};

const AMOUNT = numberFit({ least: 0 }), LENGTH = numberFit({ least: 0 }, "metres"), SHARE = numberFit({ least: 0, most: 1 });

/** What each field of an environment, a fog or a post pass has to be; a name means one thing in all of them. */
export const STAGE_FIELD_FITS: Fits3D = {
    intensity: AMOUNT, strength: AMOUNT, radius: AMOUNT, threshold: AMOUNT, thickness: AMOUNT, density: AMOUNT,
    rotation: numberFit({}, "degrees"),
    blur: SHARE,
    near: LENGTH, far: LENGTH,
    reach: numberFit({ above: 0 }, "metres"),
    steps: numberFit({ least: 1 }),
    background: FLAG, sun: FLAG,
    color: COLOR, floor: COLOR, backdrop: COLOR,
    layout: namedFit(STUDIO_LAYOUT_NAMES),
    src: TEXT, source: TEXT,
};

/** What each field of a stage's indirect light has to be. */
export const INDIRECT_FITS: Fits3D = { strength: AMOUNT, reach: AMOUNT, bounce: AMOUNT, ownReach: AMOUNT };

/** What each field of a studio's panel has to be. */
export const PANEL_FITS: Fits3D = {
    position: POINT,
    width: AMOUNT, height: AMOUNT, intensity: AMOUNT,
    color: COLOR,
    softness: SHARE,
};

const SHADOWS = ["off", "low", "medium", "high"];
const ALL_AROUND = { orbit: CAMERA_FITS.orbit, elevation: CAMERA_FITS.elevation, distance: CAMERA_FITS.distance, target: CAMERA_FITS.target };

/** `panels` as a studio paints them: without those that have no place or size, and with the defaults of what is written wrong. */
export function fittingPanels3D(panels: unknown): StudioPanel3D[] | undefined {
    if (!Array.isArray(panels)) return undefined;
    return panels.flatMap((panel: unknown) => {
        const own = typeof panel === "object" && panel !== null ? fitting3D(PANEL_FITS, panel as StudioPanel3D) : undefined;
        return own?.position === undefined || own.width === undefined || own.height === undefined ? [] : [own];
    });
}

/** What each entry of a stage that is one plain value has to be. */
const ENTRY_FITS: Fits3D = {
    ...ALL_AROUND,
    lens: CAMERA_FITS.lens, sensor: CAMERA_FITS.sensor, fov: CAMERA_FITS.fov, fStop: CAMERA_FITS.fStop, frustumHeight: CAMERA_FITS.frustumHeight,
    focus: {
        takes: (v) => (typeof v === "string" ? v !== "" : CAMERA_FITS.focus.takes(v) || (v as { type?: unknown }).type === "pull"),
        says: "what is sharp: a distance in metres, above 0, a point, [x, y, z], or the `id` of a 3D node",
    },
    projection: namedFit(["perspective", "orthographic"]),
    shadows: {
        takes: (v) => typeof v === "boolean" || SHADOWS.includes(v as string) || (typeof v === "object" && Object.entries(v as object).every(([key, own]) => key === "enabled" || (key === "quality" && SHADOWS.slice(1).includes(own)))),
        says: `true, false or ${namedFit(SHADOWS).says}`,
    },
    ground: { takes: (v) => typeof v === "boolean" || Number.isFinite(v), says: "true, false or the height it lies at, in metres" },
    indirect: {
        takes: (v) => typeof v === "boolean" || (typeof v === "object" && v !== null && Object.entries(v).every(([key, own]) => Object.hasOwn(INDIRECT_FITS, key) && misfit3D(INDIRECT_FITS[key], own) === undefined)),
        says: "true, false or `{ strength, reach, bounce }`: a strength and a bounce of 0 or more, 1 as it would be, and a reach of 0 or more, in metres",
    },
    tone: namedFit(["neutral", "agx", "aces", "reinhard", "cineon", "linear", "none"]),
    exposure: numberFit({ least: -10, most: 10 }, "stops, 1 twice as bright"),
    shutter: numberFit({ least: 0, most: 720 }, "degrees, 180 a film camera's"),
    lights: { takes: Array.isArray, says: 'a list, `[{ type: "sun" }]`' },
};

const wrongEntry = (fit: Fit3D) => (value: unknown): string | undefined => {
    const wants = misfit3D(fit, value);
    return wants && `it is ${wants}, not ${shown3D(value)}.`;
};

/** What to write in place of a stage's `environment` or `fog` that is no object of a kind it knows, as a fill list was in engine 1. */
const notOf = (types: readonly string[], instead: string) => (value: unknown): string | undefined => {
    const type = (value as { type?: unknown } | null)?.type as string;
    // A blend is a tween's own value.
    if (value === null || types.includes(type) || type === "blend") return undefined;
    if ((value as { preset?: unknown }).preset === "studio") return `it has no \`preset\` any more: write \`{ type: "studio" }\`.`;
    if (type !== undefined && !/fill|gradient|solid|color/i.test(String(type))) return `its \`type\` is one of ${types.join(", ")}, not ${shown3D(type)}.`;
    return `it is an object with a \`type\`, one of ${types.join(", ")}: ${instead}.`;
};

/** The entries and values a 3D stage no longer takes: a spec's `removed`. */
export const STAGE_REMOVED: Readonly<Record<string, Removed>> = {
    ...Object.fromEntries(Object.entries(ENTRY_FITS).map(([key, fit]) => [key, wrongEntry(fit)])),
    zoom: "how far off the camera is, in metres, is `distance`; a longer `lens` sees less.",
    aperture: "it is `fStop`, as a lens says it: 1.4 blurs all but the subject, 16 hardly anything.",
    ambientIntensity: "it is the `intensity` of an `ambient` light in `lights`: `{ type: \"ambient\", intensity: 0.15 }`.",
    ambientColor: "it is the `color` of an `ambient` light in `lights`.",
    keyIntensity: "it is the `intensity` of a `sun` in `lights`: `{ type: \"sun\", intensity: 0.8 }`.",
    keyColor: "it is the `color` of a `sun` in `lights`.",
    fogNear: "it is the `near` of a fog, `fog: { type: \"distance\", near, far }`.",
    fogFar: "it is the `far` of a fog, `fog: { type: \"distance\", near, far }`.",
    environment: notOf(Object.keys(STAGE_ENVIRONMENT_FIELDS), '`{ type: "image", src: "sky.hdr" }` for a picture'),
    fog: notOf(Object.keys(STAGE_FOG_FIELDS), '`{ type: "distance", color: "#c8d4e0", near: 8, far: 30 }` for what a colour did'),
};
