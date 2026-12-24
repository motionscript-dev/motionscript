import { cameraOrbit } from "@/attributes/render3d/orbit";
import { resolveCameraPlacement, type CameraData3D } from "@/render3d/camera";
import { Graphics3D, resolveMaterialShorthand3D, type Graphics3DOp } from "@/render3d/graphics3d";
import type { Material3D, StandardMaterial3D } from "@/render3d/material";
import { applyMatrix4, transformMatrix4 } from "@/render3d/matrix4";
import { Scene3D, type Scene3DOp } from "@/render3d/scene3d";
import type { Vector3 } from "@/render3d/vector3";
import { sceneParts3D, type ModelLookup3D } from "./scene-parts";

/**
 * How a review draws a scene: `real` as its author made it; `clay`, one matte material under a light that follows the
 * camera, so only the shape is judged; `wireframe`, its triangles with the hidden ones hidden; `parts`, a flat colour
 * per drawable on nothing, and `normals`, both for a program to find outlines in.
 */
export type SceneLook3D = "real" | "clay" | "wireframe" | "parts" | "normals";

export interface ReviewSceneOptions3D {
    look: SceneLook3D;
    /** Defaults to the scene's own. */
    camera?: CameraData3D | null;
    /** Draw only what is inside these nodes. */
    nodes?: readonly string[];
    /** Places in `scene.ops()` to leave out. */
    omit?: ReadonlySet<number>;
    /** `real` only: without the fog, the lens blur and the sky behind, which belong to the shot and not the model. */
    plain?: boolean;
    models?: ModelLookup3D;
}

const CLAY = "#b9aea2";
const WIRE = "#20242c";
const WIRE_BODY = "#f1f1f2";

/** A drawable list as a `Graphics3D`: the recorded ops are kept as they are, not recorded again. */
class Recorded extends Graphics3D {
    constructor(private readonly list: readonly Graphics3DOp[]) {
        super();
    }

    override ops(): readonly Graphics3DOp[] {
        return this.list;
    }
}

/** `source` recorded again in another look, from another camera, or in part. */
export function reviewScene3D(source: Scene3D, options: ReviewSceneOptions3D): Scene3D {
    const { look, nodes, omit, plain = false, models } = options;
    const camera = options.camera ?? source.cameraDescriptor();
    const out = new Scene3D();
    out.elapsed = source.elapsed;
    const real = look === "real";
    if (real) {
        const sky = source.environmentDescriptor();
        const tone = source.toneSettings();
        const shadows = source.shadowSettings();
        const fog = source.fogDescriptor();
        out.environment(sky && plain ? { ...sky, background: false } : sky);
        if (tone) out.tone(tone);
        if (shadows) out.shadows(shadows);
        if (fog && !plain) out.fog(fog);
        out.post(source.postEffects().filter((effect) => !(plain && effect.type === "dof")));
    } else {
        // Exact colours: `parts` and `normals` are read back, and clay should not depend on a tone curve.
        out.tone({ mapping: "none" });
    }
    if (camera) out.camera(camera);
    if (look === "clay") for (const light of clayLights(camera)) out.light(light.light, light.transform);

    const kept = new Map(sceneParts3D(source, { models }).map((part) => [part.op, part]));
    let count = 0;
    source.ops().forEach((op, index) => {
        if (op.kind === "push") return out.begin({ id: op.transform?.key ?? "", transform: op.transform, time: op.transform?.time } as Parameters<Scene3D["begin"]>[0]);
        if (op.kind === "pop") return out.end();
        if (op.kind === "camera") return;
        if (op.kind === "light") {
            if (real) out.light(op.light, op.transform);
            return;
        }
        const part = kept.get(index);
        // A shadow catcher is no part, and a real picture still wants its shadow.
        if (!part && !real) return;
        if (omit?.has(index) || (nodes && !(part && nodes.some((id) => part.nodes.includes(id))))) return;
        count++;
        const drawn = real ? [op] : inLook(op, look, count, models);
        if (drawn.length > 0) out.draw(new Recorded(drawn));
    });
    return out;
}

/** The kinds a look other than `real` cannot show: they have no surface to shade. */
export function unshapedKinds3D(source: Scene3D): string[] {
    const kinds = new Set(sceneParts3D(source).filter((part) => part.kind === "sprite" || part.kind === "particles" || part.kind === "volume").map((part) => part.kind));
    return [...kinds];
}

function inLook(op: Exclude<Scene3DOp, { kind: "push" | "pop" | "light" | "camera" }>, look: Exclude<SceneLook3D, "real">, index: number, models?: ModelLookup3D): Graphics3DOp[] {
    switch (op.kind) {
        case "mesh":
        case "instances": {
            const list = (Array.isArray(op.material) ? op.material : [op.material]) as readonly Material3D[];
            const parts = op.kind === "mesh" ? op.parts : undefined;
            return lookMaterials(look, index).map((make) => {
                const materials = list.map(make);
                if (op.kind === "instances") return { ...op, material: materials[0], colors: undefined };
                return {
                    ...op,
                    material: Array.isArray(op.material) ? materials : materials[0],
                    ...(parts && { parts: Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, { material: make({ ...list[0], ...resolveMaterialShorthand3D(part) } as Material3D) }])) }),
                };
            });
        }
        case "model": {
            const materials = Object.entries(models?.(op.src)?.materials ?? {});
            return lookMaterials(look, index).map((make) => ({ ...op, override: Object.fromEntries(materials.map(([name, material]) => [name, make(material)])) }));
        }
        case "line":
        case "points":
            return look === "normals" ? [] : [{ ...op, material: { ...op.material, color: look === "parts" ? partColor(index) : WIRE, vertexColors: false, toneMapped: false } as Material3D }];
        default:
            return [];
    }
}

function lookMaterials(look: Exclude<SceneLook3D, "real">, index: number): ((source: Material3D) => Material3D)[] {
    if (look === "clay") return [(source) => ({ type: "standard", color: CLAY, roughness: 0.85, metalness: 0, ...shapeOf(source) }) as Material3D];
    if (look === "normals") return [(source) => ({ type: "normal", ...shapeOf(source), toneMapped: false }) as Material3D];
    if (look === "parts") return [(source) => ({ type: "basic", color: partColor(index), ...shapeOf(source), toneMapped: false }) as Material3D];
    return [
        (source) => ({ type: "basic", color: WIRE_BODY, ...shapeOf(source), toneMapped: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }) as Material3D,
        (source) => ({ type: "basic", color: WIRE, ...shapeOf(source), toneMapped: false, wireframe: true, opacity: 0.55, depthWrite: false }) as Material3D,
    ];
}

/** What of a material changes the outline, not the colour: its cut-outs, displacement, faces and facets. */
function shapeOf(source: Material3D): Partial<StandardMaterial3D> {
    const m = source as StandardMaterial3D;
    const out: Record<string, unknown> = {};
    for (const key of ["faces", "shading", "visible", "alphaMap", "alphaTest", "displacementMap", "displacementScale", "displacementBias"] as const) {
        if (m[key] !== undefined) out[key] = m[key];
    }
    // A cut-out is in its picture's alpha, so its colours come along and tint the look.
    if (m.alphaTest !== undefined && m.map !== undefined) out.map = m.map;
    return out;
}

/** Apart from its neighbours by far more than a rounding error, and never black. */
function partColor(index: number): string {
    const level = (n: number) => ((n % 8) * 32).toString(16).padStart(2, "0");
    return `#${level(index)}${level(Math.floor(index / 8))}${(255 - (Math.floor(index / 64) % 8) * 16).toString(16)}`;
}

/** A key over the camera's left shoulder, a weak fill from its right and a sky, so every side reads alike. */
function clayLights(camera: CameraData3D | null) {
    const { eye, target, right, up } = basisOf(camera);
    const at = (r: number, u: number, back: number) => ({
        x: target.x + right.x * r + up.x * u + eye.x * back,
        y: target.y + right.y * r + up.y * u + eye.y * back,
        z: target.z + right.z * r + up.z * u + eye.z * back,
    });
    return [
        { light: { type: "hemisphere" as const, sky: "#ffffff", ground: "#8d8a88", intensity: 0.9 }, transform: undefined },
        { light: { type: "directional" as const, color: "#ffffff", intensity: 2.1, target }, transform: { position: at(-7, 8, 7) } },
        { light: { type: "directional" as const, color: "#ffffff", intensity: 0.5, target }, transform: { position: at(9, 1, 5) } },
    ];
}

/** The camera's axes in the world, `eye` pointing from the subject to it. */
function basisOf(camera: CameraData3D | null): { eye: Vector3; target: Vector3; right: Vector3; up: Vector3 } {
    const { position, lookAt } = camera ? resolveCameraPlacement(camera) : { position: { x: 0, y: 0, z: 5 }, lookAt: { x: 0, y: 0, z: 0 } };
    if (camera && !lookAt) {
        const m = transformMatrix4({ ...camera, position }, null);
        const axis = (c: number) => ({ x: m[c * 4], y: m[c * 4 + 1], z: m[c * 4 + 2] });
        const ahead = applyMatrix4(m, { x: 0, y: 0, z: -1 });
        return { eye: axis(2), target: { x: ahead.x, y: ahead.y, z: ahead.z }, right: axis(0), up: axis(1) };
    }
    const target = lookAt ?? { x: 0, y: 0, z: 0 };
    const eye = unit({ x: position.x - target.x, y: position.y - target.y, z: position.z - target.z });
    const right = unit({ x: eye.z, y: 0, z: -eye.x });
    const up = { x: eye.y * right.z - eye.z * right.y, y: eye.z * right.x - eye.x * right.z, z: eye.x * right.y - eye.y * right.x };
    return { eye, target, right, up };
}

function unit(v: Vector3): Vector3 {
    const l = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / l, y: v.y / l, z: v.z / l };
}

/** A 3D stage's props (`orbit` from +x) as the camera it makes. */
export function stageCamera3D(stage: { orbit: number; elevation: number; zoom: number; target?: Vector3 | readonly [number, number, number]; fov?: number }): CameraData3D {
    return { type: "perspective", orbit: cameraOrbit(stage.orbit), elevation: stage.elevation, distance: stage.zoom, target: stage.target, fov: stage.fov };
}
