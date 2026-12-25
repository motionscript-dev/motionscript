/** Asset discovery for 3D scenes: walks a {@link Graphics3D}'s or {@link Scene3D}'s descriptors for referenced resources and declares them into an {@link AssetScope}, so the asset timeline to `AssetManager.loadAt` chain has them resident before the frame renders, which keeps the 3D draw synchronous. It runs off the same descriptors the render consumes (the node builds its `Graphics3D` through one method both paths call), so what loads can't drift from what draws. */

import type { AssetScope } from "@/assets/scope";
import type { LoaderFn } from "@/assets/record";
import type { Graphics3D, MaterialParts3D } from "./graphics3d";
import { Scene3D } from "./scene3d";
import type { Geometry3D } from "./geometry";
import type { EnvironmentData3D } from "./scene-settings";
import { isSurfaceTexture3D, resolveSurfaceSource, texture3DSource } from "./texture";
import { canvas3DResourceKey, type Canvas3DResourceKind } from "./resources";
import { looksOf3D, type Look3D } from "./looks";
import { scatterLevels3D } from "./scatter";
import { forEachTexture3D } from "./walk";
import { fillOps } from "@/attributes/shape/fill/registry";
import { strokeOps } from "@/attributes/shape/stroke/stroke";
import type { Graphics2D } from "@/render/graphics2d";
import { solidOf, type Solid } from "./solid/solid";
import { wearWidths3D, type WearWidths3D } from "./material-layers";
import { partMaterial3D } from "./material-lit";
import type { Material3D } from "./material";

/** Declares every asset a 3D scene or drawable list needs: textures (a shader's and a GPU program's included) as images, models and environment panoramas through the backend's loader, each `Tex.surface` node source as a subtree of the declaring node, and what a `Graphics2D` surface source's fills and strokes paint with (a mesh's rasterized fill); and what the renderer has to compile for it. `owner` is the node that draws them. */
export function declare3DResources(g3: Graphics3D | Scene3D, assets: AssetScope, owner = ""): void {
    forEachTexture3D(g3, (value) => {
        if (isSurfaceTexture3D(value)) {
            const source = resolveSurfaceSource(value.source);
            if (source.kind === "node") assets.subtree(source.node);
            else declarePaints(source.graphics, assets);
            return;
        }
        const src = texture3DSource(value);
        if (src !== null) declarePicture(src, assets);
    });

    let nth = 0;
    const geometry = (value: Geometry3D | undefined, wear: WearWidths3D | null = null): void => {
        if (value === undefined) return;
        // Edges are found by what makes solids, on any mesh.
        if (wear && value.type !== "solid") assets.loader(MODELER, loadModeler);
        if (value.type === "solid") {
            declareSolid(solidOf(value), assets, `${owner}|${nth++}`, false, wear);
        } else if (value.type === "modelGeometry") {
            declareLoader("gltf", value.src, assets);
        } else if (value.type === "edges" || value.type === "wireframe") {
            geometry(value.source);
        }
    };

    // Copies are put on a mesh, and by one, so that of a plain shape is asked for too.
    const scattered = (value: Geometry3D | undefined): void => {
        if (value?.type === "solid") declareSolid(solidOf(value), assets, `${owner}|${nth++}`, true);
        else geometry(value);
    };

    // What the node around draws may be what this one is scattered on, and only the frame knows.
    if (g3.ops().some((op) => op.kind === "scatter")) assets.loader(MODELER, loadModeler);
    for (const op of g3.ops()) {
        switch (op.kind) {
            case "mesh":
            case "instances":
                geometry(op.geometry, wearOf(op.material, op.parts));
                break;
            case "points":
            case "line":
            case "particles":
                geometry(op.geometry);
                break;
            case "model":
                declareLoader("gltf", op.src, assets);
                if (op.parts && wearWidths3D(...Object.values(op.parts))) {
                    assets.loader(MODELER, loadModeler);
                    declareWear(op.src, op.parts, assets);
                }
                break;
            case "scatter":
                scattered(op.on);
                for (const thing of op.things) {
                    if (thing.src !== undefined) declareLoader("gltf", thing.src, assets);
                    else if (thing.geometry) {
                        scattered(thing.geometry);
                        for (const level of scatterLevels3D(thing.geometry)) scattered(level.geometry);
                    }
                }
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

const because = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

// By key, so that a file declared again hands the scope the same function.
const fileLoads = new Map<string, LoaderFn>();

/** A picture a mesh can be drawn without: one that doesn't load costs its own surface, where a 2D image, which is all its node draws, fails the frame. */
function declarePicture(src: string, assets: AssetScope): void {
    if (!src) return;
    const key = `3d:image:${src}`;
    let fn = fileLoads.get(key);
    if (!fn) {
        fileLoads.set(key, (fn = async (storage, report) => {
            try {
                await storage?.loadAsset(src, { type: "image", src, startFrame: 0, endFrame: 0 });
            } catch (cause) {
                report?.({ feature: key, lacks: "detail", message: `The picture "${src}" could not be loaded (${because(cause)}), so what it is on is drawn without it.` });
            }
        }));
    }
    assets.loader(key, fn);
}

const LOST: Record<Canvas3DResourceKind, readonly [string, string]> = {
    gltf: ["model", "it is left out"],
    hdr: ["sky", "a studio lights the scene in its place"],
    exr: ["sky", "a studio lights the scene in its place"],
};

function declareLoader(kind: Canvas3DResourceKind, src: string, assets: AssetScope): void {
    const key = canvas3DResourceKey(kind, src);
    let fn = fileLoads.get(key);
    if (!fn) {
        const [what, instead] = LOST[kind];
        fileLoads.set(key, (fn = async (storage, report) => {
            try {
                return await storage?.loadResource3D(kind, src);
            } catch (cause) {
                report?.({ feature: `3d:${what}:${src}`, lacks: kind === "gltf" ? "object" : "detail", message: `The ${what} "${src}" could not be loaded (${because(cause)}), so ${instead}.` });
            }
        }));
    }
    assets.loader(key, fn);
}

const MODELER = "3d:modeler";
/** The frame waits for the modeler, never for a mesh: what is not made ahead is made where it is drawn. */
const loadModeler: LoaderFn = async (storage, report) => {
    try {
        await storage?.loadModeler?.();
    } catch (cause) {
        report?.({ feature: "3d:modeler", lacks: "object", message: `Solids that are more than a plain shape are left out: the modeler did not load (${because(cause)}).` });
    }
};
// By key, so that a solid declared again hands the scope the same function.
const preparations = new Map<string, LoaderFn>();
const MOST_PREPARATIONS = 512;

const wearOf = (material: Material3D, parts?: MaterialParts3D) => wearWidths3D(material, ...Object.values(parts ?? {}).map((part) => partMaterial3D(material, part)));

/** Before the frame that draws the model, as its own load is. */
function declareWear(src: string, parts: MaterialParts3D, assets: AssetScope): void {
    const key = `3d:wear:${src}:${JSON.stringify(Object.entries(parts).map(([name, part]) => [name, wearWidths3D(part)]))}`;
    let prepare = preparations.get(key);
    if (!prepare) {
        if (preparations.size >= MOST_PREPARATIONS) preparations.clear();
        // Why a file or the modeler isn't there is said by their own loads.
        preparations.set(key, (prepare = async (storage) => storage?.prepareWear?.(src, parts).catch(() => {})));
    }
    assets.loader(key, prepare);
}

function declareSolid(solid: Solid, assets: AssetScope, slot: string, meshed = false, wear: WearWidths3D | null = null): void {
    if (!meshed && !wear && solid.plain()) return;
    assets.loader(MODELER, loadModeler);
    for (const text of solid.texts) assets.font(text.fontFamily, text.fontWeight);
    const key = `3d:solid:${slot}:${solid.key}${wear ? `:${wear.edges},${wear.creases}` : ""}`;
    let prepare = preparations.get(key);
    if (!prepare) {
        if (preparations.size >= MOST_PREPARATIONS) preparations.clear();
        preparations.set(key, (prepare = async (storage) => storage?.prepareSolid?.(solid, slot, wear)));
    }
    assets.loader(key, prepare);
}

const lookLoads = new Map<string, LoaderFn>();

/** A frame can be drawn before it is in, at the cost of compiling while it does. */
function declareLook(look: Look3D, assets: AssetScope): void {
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

/** The pictures and fonts a recorded `Graphics2D` paints with, declared as a 2D entry's would be, but for what a missing image costs. */
function declarePaints(graphics: Graphics2D, scope: AssetScope): void {
    const assets: AssetScope = Object.create(scope, { image: { value: (src: string) => declarePicture(src, scope) } });
    for (const op of graphics.ops()) {
        if (op.kind === "fill") assets.fill(fillOps.resolve(op.fills));
        else if (op.kind === "stroke") for (const stroke of strokeOps.resolve(op.strokes)) assets.fill(stroke.fill);
    }
}
