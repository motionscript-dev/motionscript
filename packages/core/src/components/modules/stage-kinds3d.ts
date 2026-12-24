// The kinds a 3D stage's `environment`, `fog` and `post` take, and each one's own fields: a leaf module, so the document
// validator can check them without importing the entries that build them.

/** The kinds a stage's environment can be, in the order a host offers them. */
export const STAGE_ENVIRONMENT_TYPES = ["studio", "image", "shader", "none"] as const;

/** The kinds a stage's fog can be, in the order a host offers them. */
export const STAGE_FOG_TYPES = ["distance", "thick", "volume", "none"] as const;

/** The passes a stage can run, in the order a host offers them. */
export const STAGE_POST_TYPES = ["bloom", "ssao", "outline", "ssr", "shader"] as const;

/** The fields every shader descriptor carries (`shaderSource3D`), plus a host's `shaderId`. */
const SHADER_FIELDS = ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"] as const;

/** Every environment kind's fields besides `type`; a shader sky also takes the shader's. */
export const STAGE_ENVIRONMENT_FIELDS: Readonly<Record<(typeof STAGE_ENVIRONMENT_TYPES)[number], readonly string[]>> = {
    studio: ["intensity", "rotation", "background", "blur", "layout", "panels", "floor", "backdrop"],
    image: ["intensity", "rotation", "background", "blur", "src", "sun"],
    shader: ["intensity", "rotation", "background", "blur", ...SHADER_FIELDS],
    none: [],
};

/** Every fog kind's fields besides `type`. */
export const STAGE_FOG_FIELDS: Readonly<Record<(typeof STAGE_FOG_TYPES)[number], readonly string[]>> = {
    distance: ["color", "near", "far"],
    thick: ["color", "density"],
    volume: ["steps", "reach", ...SHADER_FIELDS],
    none: [],
};

/** Each pass's own fields besides `type`. A shader pass takes a shader's. */
export const STAGE_POST_FIELDS: Readonly<Record<(typeof STAGE_POST_TYPES)[number], readonly string[]>> = {
    bloom: ["strength", "radius", "threshold"],
    ssao: ["radius", "intensity"],
    outline: ["color", "thickness"],
    ssr: ["strength", "reach", "thickness"],
    shader: SHADER_FIELDS,
};

/** What to write in place of a stage's `environment` or `fog` that is no object of a kind it knows, as a fill list was in engine 1. */
const notOf = (entry: string, types: readonly string[], instead: string) => (value: unknown): string | undefined => {
    const type = (value as { type?: unknown } | null)?.type as string;
    // A blend is a tween's own value.
    if (value === null || types.includes(type) || type === "blend") return undefined;
    return `the ${entry} is an object with a \`type\`, one of ${types.join(", ")}: ${instead}.`;
};

/** The entries and values a 3D stage no longer takes: a spec's `removed`. */
export const STAGE_REMOVED = {
    zoom: "how far off the camera is, in metres, is `distance`; a longer `lens` sees less.",
    fogNear: "it is the `near` of a fog, `fog: { type: \"distance\", near, far }`.",
    fogFar: "it is the `far` of a fog, `fog: { type: \"distance\", near, far }`.",
    environment: notOf("environment", STAGE_ENVIRONMENT_TYPES, '`{ type: "image", src: "sky.hdr" }` for a picture'),
    fog: notOf("fog", STAGE_FOG_TYPES, '`{ type: "distance", color: "#c8d4e0", near: 8, far: 30 }` for what a colour did'),
};
