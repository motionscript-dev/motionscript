// The kinds a 3D stage's `environment` and `post` take, and each pass's own fields: a leaf module, so the document
// validator can check them without importing the entries that build them.

/** The kinds a stage's environment can be, in the order a host offers them. */
export const STAGE_ENVIRONMENT_TYPES = ["studio", "image", "shader"] as const;

/** The passes a stage can run, in the order a host offers them. */
export const STAGE_POST_TYPES = ["bloom", "ssao", "dof", "outline", "ssr", "shader"] as const;

/** The fields every shader descriptor carries (`shaderSource3D`), plus a host's `shaderId`. */
const SHADER_FIELDS = ["source", "language", "contract", "uniforms", "textures", "buffers", "shaderId"] as const;

/** Every environment kind's fields besides `type`; a shader sky also takes the shader's. */
export const STAGE_ENVIRONMENT_FIELDS: Readonly<Record<(typeof STAGE_ENVIRONMENT_TYPES)[number], readonly string[]>> = {
    studio: ["intensity", "rotation", "background", "blur", "layout", "panels", "floor", "backdrop"],
    image: ["intensity", "rotation", "background", "blur", "src", "sun"],
    shader: ["intensity", "rotation", "background", "blur", ...SHADER_FIELDS],
};

/** Each pass's own fields besides `type` (and `params`, which is not applied). A shader pass takes a shader's. */
export const STAGE_POST_FIELDS: Readonly<Record<(typeof STAGE_POST_TYPES)[number], readonly string[]>> = {
    bloom: ["strength", "radius", "threshold"],
    ssao: ["radius", "intensity"],
    dof: ["focus", "aperture", "maxBlur"],
    outline: ["color", "thickness"],
    ssr: ["strength", "reach", "thickness"],
    shader: SHADER_FIELDS,
};
