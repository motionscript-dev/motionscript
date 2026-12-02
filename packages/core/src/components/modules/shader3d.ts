import type { ShaderTexture } from "@/attributes/shape/fill/implementations/shader";
import { lerpUniformRecord, normalizeUniforms, type ShaderUniform, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import type { ShaderOptions3D } from "@/render3d/shader";

/**
 * A WGSL program as a 3D entry holds it, in the shape a shader fill has: the source, its uniforms, the images it
 * samples by name, and the library row it came from (carried, never read). Each entry says which function it defines.
 */
export interface StageShader3D {
    source: string;
    uniforms?: ShaderUniformRecord | readonly ShaderUniform[];
    textures?: readonly ShaderTexture[];
    shaderId?: string;
}

export interface StageShaderResolved3D extends StageShader3D {
    uniforms: ShaderUniformRecord;
}

/** `shader` with its uniforms by name; the rest, a host's own keys among them, as written. */
export function resolveStageShader<S extends StageShader3D>(shader: S): S & StageShaderResolved3D {
    return { ...shader, uniforms: normalizeUniforms(shader.uniforms ?? {}) };
}

/** One program's uniforms blend; two programs swap at the end. */
export function lerpStageShader<S extends StageShaderResolved3D>(from: S, to: S, t: number): S {
    if (from.source !== to.source) return t < 1 ? from : to;
    return { ...to, uniforms: lerpUniformRecord(from.uniforms, to.uniforms, t) };
}

/** What a 3D builder takes beside the source. */
export function shaderOptions(shader: StageShader3D): ShaderOptions3D {
    const textures = shader.textures?.filter(({ name, src }) => name && src);
    return {
        uniforms: normalizeUniforms(shader.uniforms ?? {}),
        ...(textures?.length ? { textures: Object.fromEntries(textures.map(({ name, src }) => [name, src])) } : {}),
    };
}

export function hasSource(shader: { readonly source?: unknown }): boolean {
    return typeof shader.source === "string" && shader.source.trim() !== "";
}
