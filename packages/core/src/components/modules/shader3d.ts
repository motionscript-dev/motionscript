import { lerpUniformRecord, normalizeUniforms, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import type { StageShader3D } from "@/render3d/shader";

export { hasSource, shaderOptions, type StageShader3D } from "@/render3d/shader";

export interface StageShaderResolved3D extends StageShader3D {
    uniforms: ShaderUniformRecord;
}

/** `shader` with its uniforms by name; the rest, a host's own keys among them, as written. */
export function resolveStageShader<S extends StageShader3D>(shader: S): S & StageShaderResolved3D {
    return { ...shader, uniforms: normalizeUniforms((shader.uniforms ?? {}) as ShaderUniformRecord) };
}

/** One program's uniforms blend; two programs swap at the end. */
export function lerpStageShader<S extends StageShaderResolved3D>(from: S, to: S, t: number): S {
    if (from.source !== to.source) return t < 1 ? from : to;
    return { ...to, uniforms: lerpUniformRecord(from.uniforms, to.uniforms, t) };
}
