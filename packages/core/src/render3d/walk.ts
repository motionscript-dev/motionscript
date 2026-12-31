/** Structural walks over a built {@link Graphics3D} or {@link Scene3D}: every texture ({@link forEachTexture3D}) and every GPU program ({@link forEachProgram3D}). Asset discovery sweeps for textures during precomp to decide what to load, and the renderer at paint time to find surface textures to rasterize first. One shared sweep stops the two drifting: a texture slot added to a material must be seen by both, or a map loads and never draws (or draws and never loads). */

import type { Geometry3D } from "./geometry";
import { isGpuBufferRef3D, isGpuTextureRef3D, type GpuBufferRef3D, type GpuProgram3D } from "./gpu";
import type { Graphics3D, MaterialParts3D } from "./graphics3d";
import { lightScripts3D } from "./light";
import type { ScatterMask3D } from "./scatter";
import type { Scene3D } from "./scene3d";
import type { Material3D, VolumeMaterial3D } from "./material";
import { lightingOf, type LightingData3D } from "./lighting";
import { maskScripts3D } from "./masks";
import { overSurface3D, texturesOfLit3D } from "./material-lit";
import type { ShaderInputs3D } from "./shader";
import type { Texture3D } from "./texture";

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
    seen: Set<GpuProgram3D> | undefined;
}

function walk(
    g3: Graphics3D | Scene3D,
    texture: (texture: Texture3D) => void,
    program: (program: GpuProgram3D, node: string, time: number | undefined) => void,
): void {
    // Structural, not `instanceof`: `scene3d` reads this module.
    const scene = "postEffects" in g3 ? g3 : null;
    const root: NodeScope = { node: "", time: scene?.elapsed, seen: undefined };
    const scopes: NodeScope[] = [root];
    let scope = root;

    const enter = (of: GpuProgram3D): void => {
        if (scope.seen?.has(of)) return;
        (scope.seen ??= new Set()).add(of);
        program(of, scope.node, scope.time);
        inputs(of.inputs);
        for (const pass of of.passes) if (pass.kind === "scene") material(pass.material);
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

    const lit = (value: LightingData3D | null | undefined): void => {
        if (value?.type === "shader") inputs(value);
    };
    const material = (value: Material3D | VolumeMaterial3D | undefined): void => {
        if (value === undefined) return;
        if ("lighting" in value) lit(lightingOf(value.lighting));
        if (value.type === undefined || value.type === "lit") texturesOfLit3D(value).forEach(texture);
        else if (value.type === "surface") texturesOfLit3D(overSurface3D(value)).forEach(texture);
        else if ("map" in value && value.map !== undefined) texture(value.map);
        if ("layers" in value && Array.isArray(value.layers)) for (const layer of value.layers) maskScripts3D(layer?.mask).forEach(inputs);
        inputs(value as ShaderInputs3D);
    };
    const parts = (value: MaterialParts3D | undefined): void => {
        for (const part in value) material(value[part]);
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

    for (const op of !scene || scene.reads() ? g3.ops() : []) {
        switch (op.kind) {
            case "push":
                scopes.push(scope = { node: op.transform?.key ?? "", time: op.transform?.time, seen: undefined });
                break;
            case "pop":
                if (scopes.length > 1) scopes.pop();
                scope = scopes[scopes.length - 1];
                break;
            case "mesh":
            case "instances":
                parts(op.parts);
                material(op.material);
                geometry(op.geometry);
                break;
            case "points":
            case "line":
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
                parts(op.parts);
                break;
            case "scatter":
                for (const thing of op.things) {
                    parts(thing.parts);
                    if (thing.src === undefined) material(thing.material);
                }
                [op.options.mask ?? []].flat().forEach(function picture(mask: ScatterMask3D): void {
                    if (typeof mask !== "object" || mask === null) return;
                    if ("any" in mask) mask.any?.forEach?.(picture);
                    else if ("picture" in mask && typeof mask.picture === "string" && mask.picture !== "") texture(mask.picture);
                });
                break;
            case "light":
                for (const script of Object.values(lightScripts3D(op.light))) inputs(script);
                break;
            // A camera references neither.
        }
    }

    // Only a whole scene has an air, a sky and a post chain. The environment's panorama isn't visited: the backend's HDR/EXR loader handles it, declared by `declareEnvironment`.
    if (!scene) return;
    scope = root;
    const lighting = scene.lightingDescriptor();
    if (lighting?.type === "toon" && lighting.ramp !== undefined) texture(lighting.ramp);
    lit(lighting);
    const air = scene.fogDescriptor();
    if (air?.type === "volume") inputs(air);
    const sky = scene.environmentDescriptor()?.shader;
    if (sky) inputs(sky);
    const tone = scene.toneSettings()?.mapping;
    if (tone?.type === "shader") inputs(tone);
    for (const effect of scene.postEffects()) {
        inputs(effect as ShaderInputs3D);
    }
}
