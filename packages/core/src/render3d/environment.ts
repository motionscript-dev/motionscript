import type { EnvironmentData3D } from "./scene-settings";
import { hasSource, shaderOptions, shaderSource3D, type StageShader3D } from "./shader";
import { studioData3D, type StudioOptions3D } from "./studio";
import type { Vector3Input } from "./vector3";

/** What every kind of surroundings says: the light it gives (1; a stage's own studio 0.35 beside lights of the scene's own), its turn about the vertical axis in **degrees**, or about all three, and whether (and how blurred, 0 to 1) it shows behind the scene. */
export interface EnvironmentLook3D {
    intensity?: number;
    rotation?: number | Vector3Input;
    background?: boolean;
    blur?: number;
}

/** A photo studio painted from panels of light: a named layout, or panels of its own. */
export interface StudioEnvironment3D extends EnvironmentLook3D, StudioOptions3D {
    type: "studio";
}

/** A 360° panorama: `.hdr` or `.exr` for real light, or a plain picture; or the six `faces` of a cube, +X, −X, +Y, −Y, +Z, −Z. */
export interface ImageEnvironment3D extends EnvironmentLook3D {
    type: "image";
    src?: string;
    faces?: readonly string[];
    /** Makes the picture's sun a light of its own, which casts shadows. */
    sun?: boolean;
}

/** A sky written in WGSL, `fn sky(dir: vec3f) -> vec3f`. */
export interface ShaderEnvironment3D extends EnvironmentLook3D, StageShader3D {
    type: "shader";
}

/** What is all around a scene and lights it, which `Env` builds: the same on `ctx.environment` and as a stage's `environment`. */
export type Environment3D = StudioEnvironment3D | ImageEnvironment3D | ShaderEnvironment3D;

/** A turn about all three axes, unless it is none. */
export function turnOf3D(rotation: number | Vector3Input | undefined): Vector3Input | undefined {
    return typeof rotation === "number" ? (rotation === 0 ? undefined : [0, rotation, 0]) : rotation;
}

/** `environment` as the renderer reads it, which it may be already, or `null` for one with nothing to show yet. */
export function environmentData3D(environment: Environment3D | EnvironmentData3D | null): EnvironmentData3D | null {
    if (environment === null || !("type" in environment)) return environment;
    const { intensity, background, blur } = environment, rotation = turnOf3D(environment.rotation);
    const look: EnvironmentData3D = {
        ...(intensity !== undefined && { intensity }), ...(background !== undefined && { background }), ...(blur !== undefined && { blur }), ...(rotation !== undefined && { rotation }),
    };
    if (environment.type === "studio") return { studio: studioData3D(environment), ...look };
    if (environment.type === "shader") return hasSource(environment) ? { shader: shaderSource3D("environment", environment.source, shaderOptions(environment)), ...look } : null;
    const sun = environment.sun ? { sun: true } : {};
    if (environment.src) return { src: environment.src, ...sun, ...look };
    return environment.faces?.length ? { faces: environment.faces, ...sun, ...look } : null;
}
