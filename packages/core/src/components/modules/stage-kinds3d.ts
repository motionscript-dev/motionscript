// The kinds a 3D stage's `environment`, `fog` and `post` take, and each one's own fields: a leaf module, so the document
// validator can check them without importing the entries that build them.

import type { Removed } from "@/document/prop-evolution";
import { CAMERA_FITS } from "@/render3d/camera";
import { COLOR, fitting3D, FLAG, misfit3D, namedFit, NODES, numberFit, POINT, shown3D, TEXT, type Fit3D, type Fits3D } from "@/render3d/fits3d";
import { lightingIssue3D } from "@/render3d/lighting";
import { isShadows3D, type Clock3D } from "@/render3d/scene-settings";
import { toneIssue3D } from "@/render3d/tone";
import { STUDIO_LAYOUT_NAMES, type StudioPanel3D } from "@/render3d/studio";

/** The kinds of environment a stage can have, in the order a host offers them; `null` is the lack of one. */
export const STAGE_ENVIRONMENT_TYPES = ["studio", "image", "shader"] as const;

/** The kinds of fog a stage can have, in the order a host offers them; `null` is the lack of one. */
export const STAGE_FOG_TYPES = ["distance", "thick", "volume"] as const;

/** The passes a stage can run, in the order a host offers them. */
export const STAGE_POST_TYPES = ["bloom", "outline", "ssr", "shader"] as const;

/** The fields every shader descriptor carries (`shaderSource3D`), plus a host's `shaderId`. */
const SHADER_FIELDS = ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"] as const;

/** Every environment kind's fields besides `type`; a shader sky also takes the shader's. */
export const STAGE_ENVIRONMENT_FIELDS: Readonly<Record<(typeof STAGE_ENVIRONMENT_TYPES)[number], readonly string[]>> = {
    studio: ["intensity", "rotation", "background", "blur", "layout", "panels", "floor", "backdrop"],
    image: ["intensity", "rotation", "background", "blur", "src", "faces", "sun"],
    shader: ["intensity", "rotation", "background", "blur", ...SHADER_FIELDS],
};

/** Every fog kind's fields besides `type`. */
export const STAGE_FOG_FIELDS: Readonly<Record<(typeof STAGE_FOG_TYPES)[number], readonly string[]>> = {
    distance: ["color", "near", "far"],
    thick: ["color", "density"],
    volume: ["steps", "reach", ...SHADER_FIELDS],
};

/** Each pass's own fields besides `type`. A shader pass takes a shader's. */
export const STAGE_POST_FIELDS: Readonly<Record<(typeof STAGE_POST_TYPES)[number], readonly string[]>> = {
    bloom: ["strength", "radius", "threshold"],
    outline: ["color", "weight", "edge", "crease", "only"],
    ssr: ["strength", "reach", "thickness", "rays"],
    shader: SHADER_FIELDS,
};

const AMOUNT = numberFit({ least: 0 }), LENGTH = numberFit({ least: 0 }, "metres"), SHARE = numberFit({ least: 0, most: 1 });

const LINE_FITS: Fits3D = { weight: AMOUNT, color: COLOR };
const LINE: Fit3D = {
    takes: (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.entries(v).every(([key, own]) => Object.hasOwn(LINE_FITS, key) && misfit3D(LINE_FITS[key], own) === undefined),
    says: "`{ weight, color }`: a weight in pixels, 0 or more, and a colour",
};

/** What each field of an environment, a fog or a post pass has to be; a name means one thing in all of them. */
export const STAGE_FIELD_FITS: Fits3D = {
    intensity: AMOUNT, strength: AMOUNT, radius: AMOUNT, threshold: AMOUNT, thickness: AMOUNT, weight: AMOUNT, density: AMOUNT,
    rotation: { takes: (v) => POINT.takes(v), says: "degrees about the vertical axis, or [x, y, z] about all three" },
    blur: SHARE,
    near: LENGTH, far: LENGTH,
    reach: numberFit({ above: 0 }, "metres"),
    steps: numberFit({ least: 1 }),
    background: FLAG, sun: FLAG, rays: FLAG,
    color: COLOR, floor: COLOR, backdrop: COLOR,
    edge: LINE, crease: LINE, only: NODES,
    faces: { takes: (v) => Array.isArray(v) && v.length === 6 && v.every(TEXT.takes), says: "the six pictures of a cube: +X, −X, +Y, −Y, +Z, −Z" },
    layout: namedFit(STUDIO_LAYOUT_NAMES),
    src: TEXT, source: TEXT,
};

/** What each field of a stage's indirect light has to be. */
export const INDIRECT_FITS: Fits3D = { strength: AMOUNT, reach: AMOUNT, bounce: AMOUNT, ownReach: AMOUNT, rays: FLAG };

const CLOCK_FITS: Fits3D = { fps: numberFit({ above: 0 }), camera: FLAG };

/** A stage's `clock` as it is written, `null` where that is none. */
export const clockOf = (value: Clock3D | null | undefined): Clock3D | null => (value && misfit3D(ENTRY_FITS.clock, value) === undefined ? value : null);

/** What each field of a studio's panel has to be. */
export const PANEL_FITS: Fits3D = {
    position: POINT,
    width: AMOUNT, height: AMOUNT, intensity: AMOUNT,
    color: COLOR,
    softness: SHARE,
};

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
export const ENTRY_FITS: Fits3D = {
    ...ALL_AROUND,
    lens: CAMERA_FITS.lens, sensor: CAMERA_FITS.sensor, fov: CAMERA_FITS.fov, fStop: CAMERA_FITS.fStop, frustumHeight: CAMERA_FITS.frustumHeight,
    focus: {
        takes: (v) => (typeof v === "string" ? v !== "" : CAMERA_FITS.focus.takes(v) || (v as { type?: unknown }).type === "pull"),
        says: "what is sharp: a distance in metres, above 0, a point, [x, y, z], or the `id` of a 3D node",
    },
    projection: namedFit(["perspective", "orthographic"]),
    shadows: { takes: isShadows3D, says: 'true, false or `{ quality: "low" }`, "medium" (the default) or "high"' },
    ground: { takes: (v) => typeof v === "boolean" || Number.isFinite(v), says: "true, false or the height it lies at, in metres" },
    indirect: {
        takes: (v) => typeof v === "boolean" || (typeof v === "object" && v !== null && Object.entries(v).every(([key, own]) => Object.hasOwn(INDIRECT_FITS, key) && misfit3D(INDIRECT_FITS[key], own) === undefined)),
        says: "true, false or `{ strength, reach, bounce }`: a strength and a bounce of 0 or more, 1 as it would be, and a reach of 0 or more, in metres",
    },
    clock: {
        takes: (v) => typeof v === "object" && v !== null && CLOCK_FITS.fps.takes((v as { fps?: unknown }).fps) && Object.entries(v).every(([key, own]) => Object.hasOwn(CLOCK_FITS, key) && misfit3D(CLOCK_FITS[key], own) === undefined),
        says: "`{ fps, camera }`: the steps a second, above 0, and whether the camera is on them too",
    },
    exposure: numberFit({ least: -10, most: 10 }, "stops, 1 twice as bright"),
    lights: { takes: Array.isArray, says: 'a list, `[{ type: "sun" }]`' },
};

const wrongEntry = (fit: Fit3D) => (value: unknown): string | undefined => {
    const wants = misfit3D(fit, value);
    return wants && `it is ${wants}, not ${shown3D(value)}.`;
};

/** What to write in place of a stage's `environment` or `fog` that is no object of a kind it knows, a colour say. */
const notOf = (types: readonly string[], instead: string) => (value: unknown): string | undefined => {
    const type = (value as { type?: unknown } | null)?.type as string;
    // A blend is a tween's own value.
    if (value === null || types.includes(type) || type === "blend") return undefined;
    if (type !== undefined && !/fill|gradient|solid|color/i.test(String(type))) return `its \`type\` is one of ${types.join(", ")}, not ${shown3D(type)}${type === "none" ? ": none is `null`" : ""}.`;
    return `it is an object with a \`type\`, one of ${types.join(", ")}: ${instead}.`;
};

/** The entries and values a 3D stage no longer takes: a spec's `removed`. */
export const STAGE_REMOVED: Readonly<Record<string, Removed>> = {
    ...Object.fromEntries(Object.entries(ENTRY_FITS).map(([key, fit]) => [key, wrongEntry(fit)])),
    aperture: "it is `fStop`, as a lens says it: 1.4 blurs all but the subject, 16 hardly anything.",
    lighting: lightingIssue3D,
    tone: toneIssue3D,
    environment: notOf(Object.keys(STAGE_ENVIRONMENT_FIELDS), '`{ type: "image", src: "sky.hdr" }` for a picture'),
    fog: notOf(Object.keys(STAGE_FOG_FIELDS), '`{ type: "distance", color: "#c8d4e0", near: 8, far: 30 }` for what a colour did'),
};
