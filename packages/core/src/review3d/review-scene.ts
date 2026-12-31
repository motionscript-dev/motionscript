import { Lighting } from "@/render3d/lighting";
import { cameraOrbit, orbitOf } from "@/attributes/render3d/orbit";
import { resolveCameraPlacement, type CameraData3D, type Lens3D } from "@/render3d/camera";
import { Graphics3D, type Graphics3DOp, type MaterialParts3D } from "@/render3d/graphics3d";
import { plain3D, type LitMaterial3D, type Material3D, type MaterialCommon3D } from "@/render3d/material";
import { isLitMaterial3D, partMaterial3D, resolveLitMaterial3D } from "@/render3d/material-lit";
import { applyMatrix4, transformMatrix4 } from "@/render3d/matrix4";
import { Scene3D, type Scene3DOp } from "@/render3d/scene3d";
import type { Vector3 } from "@/render3d/vector3";
import { sceneParts3D, type ModelLookup3D, type ScenePart3D } from "./scene-parts";

/**
 * How a review draws a scene: `real` as its author made it; `clay`, one matte material under a light that follows the
 * camera, so only the shape is judged; `wireframe`, its triangles with the hidden ones hidden; `parts`, a flat colour
 * per drawable and per named part of one on nothing, and `normals`, both for a program to find outlines in.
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
    /** `real` only: what a mesh is drawn in instead of its own, by its place in `scene.ops()`. */
    materials?: ReadonlyMap<number, { material: Material3D; parts?: MaterialParts3D }>;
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
        out.post(source.postEffects());
        const ground = source.groundLevel();
        if (ground !== null && !plain) out.ground(ground === "auto" ? true : ground);
    } else {
        // Exact colours: `parts` and `normals` are read back, and clay should not depend on a tone curve.
        out.tone({ mapping: null });
    }
    if (camera) out.camera(plain && camera.type === "perspective" ? { ...camera, fStop: undefined } : camera);
    if (look === "clay") for (const light of clayLights(camera)) out.light(light);

    const kept = new Map(sceneParts3D(source, { models }).map((part) => [part.op, part]));
    const numbers = numbersOf(source, [...kept.values()], options);
    source.ops().forEach((op, index) => {
        if (op.kind === "push") return out.begin({ id: op.transform?.key ?? "", transform: op.transform, time: op.transform?.time } as Parameters<Scene3D["begin"]>[0]);
        if (op.kind === "pop") return out.end();
        if (op.kind === "camera") return;
        if (op.kind === "light") {
            if (real) out.light(op.light);
            return;
        }
        const part = kept.get(index);
        // A shadow catcher is no part, and a real picture still wants its shadow.
        if (!part && !real) return;
        if (omit?.has(index) || (nodes && !(part && nodes.some((id) => part.nodes.includes(id))))) return;
        const drawn = real ? [{ ...op, ...options.materials?.get(index) } as typeof op] : inLook(op, look, numbers.get(index)!, models);
        if (drawn.length > 0) out.draw(new Recorded(drawn));
    });
    return out;
}

/** Each part that is drawn has a number, and after it one for each of its named parts. */
function numbersOf(source: Scene3D, parts: readonly ScenePart3D[], { nodes, omit }: Pick<ReviewSceneOptions3D, "nodes" | "omit">): Map<number, number> {
    const out = new Map<number, number>(), ops = source.ops();
    let count = 0;
    for (const { op: index, nodes: inside } of parts) {
        if (omit?.has(index) || (nodes && !nodes.some((id) => inside.includes(id)))) continue;
        const op = ops[index];
        out.set(index, ++count);
        if ("parts" in op && op.parts) count += Object.keys(op.parts).length;
    }
    return out;
}

/** Whose a colour of the `parts` look is: the drawable's place in `scene.ops()`, and the named part of it. */
export function partColors3D(source: Scene3D, options: Pick<ReviewSceneOptions3D, "nodes" | "omit" | "models"> = {}): { op: number; part?: string; color: readonly [number, number, number] }[] {
    const ops = source.ops();
    const rgb = (index: number) => { const hex = parseInt(partColor(index).slice(1), 16); return [hex >> 16, (hex >> 8) & 255, hex & 255] as const; };
    return [...numbersOf(source, sceneParts3D(source, { models: options.models }), options)].flatMap(([op, first]) => {
        const drawn = ops[op];
        const names = "parts" in drawn && drawn.kind !== "model" && drawn.parts ? Object.keys(drawn.parts) : [];
        return [{ op, color: rgb(first) }, ...names.map((part, i) => ({ op, part, color: rgb(first + 1 + i) }))];
    });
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
            const parts = Object.entries(op.parts ?? {}).map(([name, part], n) => ({ name, material: partMaterial3D(op.material, part), looks: lookMaterials(look, index + 1 + n) }));
            return lookMaterials(look, index).map((make, pass) => ({
                ...op,
                material: make(op.material),
                parts: op.parts && Object.fromEntries(parts.map(({ name, material, looks }) => [name, looks[pass](material)])),
                ...(op.kind === "instances" && { colors: undefined }),
            }));
        }
        case "scatter":
            return lookMaterials(look, index).map((make) => ({
                ...op,
                options: { ...op.options, colors: undefined, colorVariation: 0 },
                things: op.things.map((thing) => ({
                    ...thing,
                    colors: undefined,
                    colorVariation: 0,
                    material: make(thing.material),
                    parts: Object.fromEntries((thing.src !== undefined
                        ? Object.entries(models?.(thing.src)?.materials ?? {})
                        : Object.entries(thing.parts ?? {}).map(([name, part]) => [name, partMaterial3D(thing.material, part)] as const)
                    ).map(([name, material]) => [name, make(material)])),
                })),
            }));
        case "model": {
            const materials = Object.entries(models?.(op.src)?.materials ?? {});
            return lookMaterials(look, index).map((make) => ({ ...op, parts: Object.fromEntries(materials.map(([name, material]) => [name, make(material)])) }));
        }
        case "line":
        case "points":
            // A line in metres is a surface.
            if (op.kind === "line" && op.shape.weightUnit === "m") return lookMaterials(look, index).map((make) => ({ ...op, material: make(op.material) }));
            return look === "normals" ? [] : [{ ...op, material: plain3D({ ...(op.material.type === "lit" ? { type: "lineBasic" } : op.material), color: look === "parts" ? partColor(index) : WIRE, toneMapped: false }) }];
        default:
            return [];
    }
}

function lookMaterials(look: Exclude<SceneLook3D, "real">, index: number): ((source: Material3D) => Material3D)[] {
    if (look === "clay") return [(source) => plain3D({ type: "lit", fill: CLAY, roughness: 0.85, metalness: 0, ...shapeOf(source) })];
    if (look === "normals") return [(source) => ({ type: "normal", ...pick(shapeOf(source), ["faces", "flat", "visible", "alphaTest"]), toneMapped: false }) as Material3D];
    if (look === "parts") return [(source) => plain3D({ type: "lit", lighting: Lighting.unlit(), fill: partColor(index), ...shapeOf(source), toneMapped: false })];
    return [
        (source) => plain3D({ type: "lit", lighting: Lighting.unlit(), fill: WIRE_BODY, ...shapeOf(source), toneMapped: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
        (source) => plain3D({ type: "lit", lighting: Lighting.unlit(), fill: WIRE, ...shapeOf(source), toneMapped: false, wireframe: true, opacity: 0.55, depthWrite: false }),
    ];
}

/** What of a material changes the outline, not the colour: its cut-outs, displacement, faces and facets. */
function shapeOf(source: Material3D): Partial<LitMaterial3D> {
    if (!isLitMaterial3D(source)) return pick(source as MaterialCommon3D, ["faces", "visible", "alphaTest"]);
    const maps = pick(source.maps ?? {}, ["opacity", "height", "size", "repeat", "offset", "rotation", "projection", "sharpness"]);
    const out: LitMaterial3D = pick(source, ["faces", "flat", "visible", "alphaTest"]);
    if (maps.height !== undefined && source.relief) out.relief = pick(source.relief, ["height", "level", "by"]);
    // A cut-out is in its picture's alpha, so its colours come along and tint the look.
    if (source.alphaTest !== undefined) maps.color = resolveLitMaterial3D(source).maps.color;
    return Object.keys(maps).length > 0 ? { ...out, maps } : out;
}

function pick<T extends object>(from: T, keys: readonly (keyof T)[]): Partial<T> {
    const out: Partial<T> = {};
    for (const key of keys) if (from[key] !== undefined) out[key] = from[key];
    return out;
}

/** Apart from its neighbours by far more than a rounding error, and never black. */
function partColor(index: number): string {
    const level = (n: number) => ((n % 8) * 32).toString(16).padStart(2, "0");
    return `#${level(index)}${level(Math.floor(index / 8))}${(255 - (Math.floor(index / 64) % 8) * 16).toString(16)}`;
}

/** A key over the camera's left shoulder, a weak fill from its right and a sky, so every side reads alike. */
function clayLights(camera: CameraData3D | null) {
    const { eye, right, up } = basisOf(camera);
    const at = (r: number, u: number, back: number) => ({
        x: right.x * r + up.x * u + eye.x * back,
        y: right.y * r + up.y * u + eye.y * back,
        z: right.z * r + up.z * u + eye.z * back,
    });
    return [
        { type: "sky" as const, sky: "#ffffff", ground: "#8d8a88", intensity: 0.286 },
        { type: "sun" as const, intensity: 0.668, ...orbitOf(at(-7, 8, 7)) },
        { type: "sun" as const, intensity: 0.159, ...orbitOf(at(9, 1, 5)) },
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
export function stageCamera3D({ orbit, elevation, distance, target, ...lens }: { orbit: number; elevation: number; distance: number; target?: Vector3 | readonly [number, number, number] } & Pick<Lens3D, "lens" | "sensor" | "fov">): CameraData3D {
    return { type: "perspective", orbit: cameraOrbit(orbit), elevation, distance, target, ...lens };
}
