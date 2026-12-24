/** Asset discovery for 3D scenes: walks a {@link Graphics3D}'s or {@link Scene3D}'s descriptors for referenced resources and declares them into an {@link AssetScope}, so the asset timeline to `AssetManager.loadAt` chain has them resident before the frame renders, which keeps the 3D draw synchronous. It runs off the same descriptors the render consumes (the node builds its `Graphics3D` through one method both paths call), so what loads can't drift from what draws. */

import type { AssetScope } from "@/assets/scope";
import type { LoaderFn } from "@/assets/record";
import type { Graphics3D } from "./graphics3d";
import { Scene3D } from "./scene3d";
import type { Geometry3D } from "./geometry";
import type { EnvironmentData3D } from "./scene-settings";
import { isSurfaceTexture3D, resolveSurfaceSource, texture3DSource } from "./texture";
import {
    canvas3DResourceKey, canvas3DResourceLoader,
    type Canvas3DResourceKind, type Canvas3DResourceLoader,
} from "./resources";
import { looksOf3D, type Look3D } from "./looks";
import { forEachTexture3D } from "./walk";
import { fillOps } from "@/attributes/shape/fill/registry";
import { strokeOps } from "@/attributes/shape/stroke/stroke";
import type { Graphics2D } from "@/render/graphics2d";

/** Declares every asset a 3D scene or drawable list needs: textures (a shader's and a GPU program's included) as images, models and environment panoramas through the backend's loader, each `Tex.surface` node source as a subtree of the declaring node, and what a `Graphics2D` surface source's fills and strokes paint with (a mesh's rasterized fill); and what the renderer has to compile for it. */
export function declare3DResources(g3: Graphics3D | Scene3D, assets: AssetScope): void {
    forEachTexture3D(g3, (value) => {
        if (isSurfaceTexture3D(value)) {
            const source = resolveSurfaceSource(value.source);
            if (source.kind === "node") assets.subtree(source.node);
            else declarePaints(source.graphics, assets);
            return;
        }
        const src = texture3DSource(value);
        if (src !== null) assets.image(src);
    });

    const geometry = (value: Geometry3D | undefined): void => {
        if (value === undefined) return;
        if (value.type === "modelGeometry") {
            declareLoader("gltf", value.src, assets);
        } else if (value.type === "edges" || value.type === "wireframe") {
            geometry(value.source);
        }
    };

    for (const op of g3.ops()) {
        switch (op.kind) {
            case "mesh":
            case "points":
            case "line":
            case "instances":
            case "particles":
                geometry(op.geometry);
                break;
            case "model":
                declareLoader("gltf", op.src, assets);
                break;
        }
    }

    if (g3 instanceof Scene3D) declareEnvironment(g3.environmentDescriptor(), assets);
    for (const look of looksOf3D(g3)) declareLook(look, assets);
}

/** An environment's panoramas, and those of the one it takes over from. A studio is painted and needs nothing. */
export function declareEnvironment(
    environment: Pick<EnvironmentData3D, "src" | "faces" | "blend"> | null,
    assets: AssetScope,
): void {
    if (environment === null) return;
    if (environment.src !== undefined) declareLoader(hdrKind(environment.src), environment.src, assets);
    for (const face of environment.faces ?? []) declareLoader(hdrKind(face), face, assets);
    if (environment.blend) declareEnvironment(environment.blend.from, assets);
}

// Stable per backend loader and key, so declaring a resource again hands the scope
// the same function rather than tripping its conflicting-loader check.
const resourceLoads = new WeakMap<Canvas3DResourceLoader, Map<string, LoaderFn>>();
const adapterLoads = new Map<string, LoaderFn>();

/** A resource a registered loader loads, else the storage adapter whose frames need it. */
function declareLoader(kind: Canvas3DResourceKind, src: string, assets: AssetScope): void {
    const load = canvas3DResourceLoader();
    const key = canvas3DResourceKey(kind, src);
    let byKey = adapterLoads;
    if (load) {
        byKey = resourceLoads.get(load) ?? new Map();
        resourceLoads.set(load, byKey);
    }
    let fn = byKey.get(key);
    if (!fn) byKey.set(key, (fn = load ? () => load(kind, src) : async (storage) => storage?.loadResource3D(kind, src)));
    assets.loader(key, fn);
}

const lookLoads = new Map<string, LoaderFn>();

/** A frame can be drawn before it is in, at the cost of compiling while it does. */
function declareLook(look: Look3D, assets: AssetScope): void {
    // A registered loader keeps the file to itself.
    if (look.kind === "model" && canvas3DResourceLoader()) return;
    const key = `look3d:${JSON.stringify(look)}`;
    let fn = lookLoads.get(key);
    if (!fn) lookLoads.set(key, (fn = async (storage) => storage?.prepare3D(look)));
    assets.loader(key, fn, { gate: "export" });
}

function hdrKind(src: string): Canvas3DResourceKind {
    const lower = src.toLowerCase();
    if (lower.endsWith(".exr")) return "exr";
    return "hdr";
}

/** The pictures and fonts a recorded `Graphics2D` paints with, declared as a 2D entry's would be. */
function declarePaints(graphics: Graphics2D, assets: AssetScope): void {
    for (const op of graphics.ops()) {
        if (op.kind === "fill") assets.fill(fillOps.resolve(op.fills));
        else if (op.kind === "stroke") for (const stroke of strokeOps.resolve(op.strokes)) assets.fill(stroke.fill);
    }
}
