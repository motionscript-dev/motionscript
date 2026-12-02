/** Structural walks over a built {@link Graphics3D} or {@link Scene3D}: every texture ({@link forEachTexture3D}) and every GPU program ({@link forEachProgram3D}). Asset discovery sweeps for textures during precomp to decide what to load, and the renderer at paint time to find surface textures to rasterize first. One shared sweep stops the two drifting: a texture slot added to a material must be seen by both, or a map loads and never draws (or draws and never loads). */

import type { Geometry3D } from "./geometry";
import { isGpuBufferRef3D, isGpuTextureRef3D, type GpuBufferRef3D, type GpuProgram3D } from "./gpu";
import type { Graphics3D } from "./graphics3d";
import type { Scene3D } from "./scene3d";
import type { Material3D, VolumeMaterial3D } from "./material";
import type { ShaderInputs3D } from "./shader";
import { looksLikeAssetPath, type Texture3D } from "./texture";

/** Material fields that hold a {@link Texture3D}. */
export const TEXTURE_KEYS: readonly string[] = [
    "map", "alphaMap", "aoMap", "normalMap", "displacementMap", "envMap",
    "lightMap", "emissionMap", "roughnessMap", "metalnessMap", "specularMap",
    "gradientMap", "matcap", "clearcoatMap", "clearcoatNormalMap",
    "clearcoatRoughnessMap", "transmissionMap", "thicknessMap",
];

/** True for a texture descriptor object (vs. a plain uniform value). Structural, as {@link Texture3D} has no `type` discriminant: each member is branded by its own payload key. */
export function isTextureLike(value: unknown): boolean {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return "src" in value || "data" in value || "source" in value;
}

/** Visits every {@link Texture3D} a scene references (material map slots, what shaders and post passes read, the images a GPU program takes in), duplicates included. Does **not** cover model/environment resources, which go through the backend's loader (see `declare3DResources`). */
export function forEachTexture3D(g3: Graphics3D | Scene3D, visit: (texture: Texture3D) => void): void {
    walk(g3, visit, () => { });
}

/** Visits every GPU program a scene reads, once per node that reads it, those behind another program's inputs included. `node` is the id of the node that drew it, `""` for a scene-wide shader or a drawable outside any node. */
export function forEachProgram3D(
    g3: Graphics3D | Scene3D,
    visit: (program: GpuProgram3D, node: string, time: number | undefined) => void,
): void {
    walk(g3, () => { }, visit);
}

interface NodeScope {
    readonly node: string;
    readonly time: number | undefined;
    readonly seen: Set<GpuProgram3D>;
}

function walk(
    g3: Graphics3D | Scene3D,
    texture: (texture: Texture3D) => void,
    program: (program: GpuProgram3D, node: string, time: number | undefined) => void,
): void {
    // Structural, not `instanceof`: `scene3d` reads this module.
    const scene = "postEffects" in g3 ? g3 : null;
    const root: NodeScope = { node: "", time: scene?.elapsed, seen: new Set() };
    const scopes: NodeScope[] = [root];
    let scope = root;

    const enter = (of: GpuProgram3D): void => {
        if (scope.seen.has(of)) return;
        scope.seen.add(of);
        program(of, scope.node, scope.time);
        inputs(of.inputs);
    };
    const ref = (value: GpuBufferRef3D | undefined): void => {
        if (isGpuBufferRef3D(value)) enter(value.program);
    };
    const inputs = (from: Pick<ShaderInputs3D, "textures" | "buffers">): void => {
        for (const name in from.textures) {
            const value = from.textures[name];
            if (isGpuTextureRef3D(value)) enter(value.program);
            else texture(value);
        }
        for (const name in from.buffers) ref(from.buffers[name]);
    };

    const uniforms = (bag: Record<string, unknown> | undefined): void => {
        if (!bag) return;
        for (const key in bag) {
            const value = bag[key];
            // A bare string is a texture path only when it looks like one; any other string is a colour uniform.
            if ((typeof value === "string" && looksLikeAssetPath(value)) || isTextureLike(value)) {
                texture(value as Texture3D);
            }
        }
    };

    const material = (value: Material3D | VolumeMaterial3D | readonly Material3D[] | undefined): void => {
        if (value === undefined) return;
        const list = Array.isArray(value) ? (value as readonly Material3D[]) : [value as Material3D | VolumeMaterial3D];
        for (const entry of list) {
            const bag = entry as unknown as Record<string, unknown>;
            for (const key of TEXTURE_KEYS) {
                if (bag[key] !== undefined) texture(bag[key] as Texture3D);
            }
            // An old GLSL shader's uniforms can hold textures; a WGSL one's are in `textures`.
            uniforms(bag.uniforms as Record<string, unknown> | undefined);
            inputs(entry as ShaderInputs3D);
        }
    };

    const geometry = (value: Geometry3D): void => {
        if (value.type === "gpu") {
            ref(value.vertices);
            ref(value.indices);
            ref(value.indirect);
        } else if (value.type === "edges" || value.type === "wireframe") {
            geometry(value.source);
        }
    };

    for (const op of g3.ops()) {
        switch (op.kind) {
            case "push":
                scopes.push(scope = { node: op.transform?.key ?? "", time: op.transform?.time, seen: new Set() });
                break;
            case "pop":
                if (scopes.length > 1) scopes.pop();
                scope = scopes[scopes.length - 1];
                break;
            case "mesh":
            case "points":
            case "line":
            case "instances":
                material(op.material);
                geometry(op.geometry);
                break;
            case "particles":
                material(op.material);
                geometry(op.geometry);
                ref(op.from);
                ref(op.indirect);
                break;
            case "sprite":
            case "volume":
                material(op.material);
                break;
            case "model":
                if (op.override) {
                    for (const key in op.override) material(op.override[key]);
                }
                break;
            // light/camera reference neither.
        }
    }

    // Only a whole scene has an air, a sky and a post chain. The environment's panorama isn't visited: the backend's HDR/EXR loader handles it, declared by `declareEnvironment`.
    if (!scene) return;
    scope = root;
    const air = scene.fogDescriptor()?.shader;
    if (air) inputs(air);
    const sky = scene.environmentDescriptor()?.shader;
    if (sky) inputs(sky);
    for (const effect of scene.postEffects()) {
        uniforms((effect as { uniforms?: Record<string, unknown> }).uniforms);
        inputs(effect as ShaderInputs3D);
    }
}
