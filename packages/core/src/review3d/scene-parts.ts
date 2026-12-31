import { drawnAround3, geometryBounds3D, centeredBox3, corners3, transformBox3, unionBox3, type Box3 } from "@/render3d/bounds3d";
import type { CameraData3D, PerspectiveCameraData3D } from "@/render3d/camera";
import { placesOf3D } from "@/render3d/copies";
import { evaluateParametric, type BufferGeometry3D, type Geometry3D } from "@/render3d/geometry";
import type { Material3D } from "@/render3d/material";
import type { MaterialParts3D } from "@/render3d/graphics3d";
import { applyMatrix4, identity4, multiply4, transformMatrix4, type Matrix4 } from "@/render3d/matrix4";
import { drawnBox3D } from "@/render3d/place3d";
import type { Scene3D, Scene3DOp } from "@/render3d/scene3d";
import { solidOf, type Solid } from "@/render3d/solid/solid";
import type { Vector3 } from "@/render3d/vector3";

/** What a host knows of a model file that its descriptor does not say. */
export interface ModelInfo3D {
    /** At rest, in the model's own space. */
    bounds: Box3 | null;
    /** Every name a model op's `parts` need to repaint all of it, with the material each now has. */
    materials: Readonly<Record<string, Material3D>>;
    /** Its triangles at rest, without what bones or copies of it move: where each stands in the model, the name of {@link materials} it has, and the `key` by which `parts` reaches it alone where several have that name. */
    meshes?(): { name: string; key: string; mesh: BufferGeometry3D; world: Matrix4 }[];
    /** The names of {@link materials} with something in them that bones or copies move. */
    moved?: readonly string[];
}

export type ModelLookup3D = (src: string) => ModelInfo3D | null | undefined;
/** The vertices of a solid as it was built; without them it is measured by its steps, where what is cut away still counts. */
export type SolidLookup3D = (solid: Solid) => ArrayLike<number> | null | undefined;

export interface SceneLookups3D {
    models?: ModelLookup3D;
    solids?: SolidLookup3D;
}

/** One visible drawable of a recorded scene. */
export interface ScenePart3D {
    /** Its place in `scene.ops()`. */
    op: number;
    kind: string;
    /** The ids of the nodes it was drawn inside, outermost first. */
    nodes: readonly string[];
    /** In world space; `null` when it cannot be measured (particles, geometry made on the GPU, a model the host did not look up). */
    bounds: Box3 | null;
}

/** Every drawable that would show, with its world bounds. Lights, shadow catchers and hidden scopes are left out. */
export function sceneParts3D(scene: Scene3D, lookups: SceneLookups3D = {}): ScenePart3D[] {
    const parts: ScenePart3D[] = [];
    walk(scene, (op, index, nodes, world, scope) => parts.push({ op: index, kind: op.kind, nodes, bounds: op.kind === "scatter" ? drawnBox3D(op, scope) : boundsOf(op, world, lookups) }));
    return parts;
}

/** One drawable's geometry, and where it stands. */
export interface PartGeometry3D {
    /** From its own space to the world. Of instances, each one's. */
    worlds: readonly Matrix4[];
    solid: Solid | null;
    /** Its vertices in its own space, as far as they are known. */
    position: ArrayLike<number> | null;
    /** Its triangles, where they are known: a stage knows those of a {@link solid} too. */
    mesh: BufferGeometry3D | null;
    material: Material3D;
    /** What its named parts are made of. */
    parts: MaterialParts3D;
    /** The file, of a model's: it has no geometry here. */
    model?: string;
}

/** What the drawable at `op` of `scene.ops()` is made of; `null` where that has no surface. */
export function partGeometry3D(scene: Scene3D, op: number, { solids }: SceneLookups3D = {}): PartGeometry3D | null {
    let out: PartGeometry3D | null = null;
    walk(scene, (drawn, index, _, world) => {
        if (index !== op) return;
        if (drawn.kind === "model") out = { worlds: [world], solid: null, position: null, mesh: null, material: {}, parts: drawn.parts ?? {}, model: drawn.src };
        if (!("geometry" in drawn)) return;
        const source = sourceOf(drawn.geometry);
        out = {
            worlds: drawn.kind === "instances" ? placesOf3D(drawn.instances).map((instance) => multiply4(world, transformMatrix4(instance, null))) : [world],
            solid: source.type === "solid" ? solidOf(source) : null,
            position: positionsOf(source, solids),
            mesh: source.type === "buffer" ? source : source.type === "parametric" ? evaluateParametric(source) : null,
            material: "material" in drawn ? drawn.material as Material3D : {},
            parts: "parts" in drawn ? drawn.parts ?? {} : {},
        };
    });
    return out;
}

function walk(scene: Scene3D, visit: (op: Drawn3D, index: number, nodes: readonly string[], world: Matrix4, scope: Matrix4) => void): void {
    const scopes: { matrix: Matrix4; visible: boolean; id: string | undefined }[] = [{ matrix: identity4(), visible: true, id: undefined }];
    scene.ops().forEach((op, index) => {
        const scope = scopes[scopes.length - 1];
        if (op.kind === "push") {
            scopes.push({
                matrix: multiply4(scope.matrix, transformMatrix4(op.transform, scope.matrix)),
                visible: scope.visible && op.transform?.visible !== false,
                id: op.transform?.key,
            });
        } else if (op.kind === "pop") {
            if (scopes.length > 1) scopes.pop();
        } else if (op.kind !== "light" && op.kind !== "camera") {
            if (!scope.visible || op.transform?.visible === false || !shows(op)) return;
            const nodes = scopes.flatMap((s) => s.id ?? []);
            visit(op, index, nodes, multiply4(scope.matrix, transformMatrix4(op.transform, scope.matrix)), scope.matrix);
        }
    });
}

type Drawn3D = Exclude<Scene3DOp, { kind: "push" | "pop" | "light" | "camera" }>;

function shows(op: Scene3DOp): boolean {
    if (!("material" in op)) return true;
    const materials: Material3D[] = [op.material as Material3D, ...("parts" in op ? Object.values(op.parts ?? {}) : [])];
    return materials.some((m) => m.type !== "shadow" && m.visible !== false);
}

function boundsOf(op: Scene3DOp, world: Matrix4, { models, solids }: SceneLookups3D): Box3 | null {
    if (op.kind === "model") {
        const box = models?.(op.src)?.bounds;
        return box ? transformBox3(box, world) : null;
    }
    if (op.kind === "sprite") return transformBox3(centeredBox3(0.5, 0.5, 0), world);
    if (op.kind === "volume") return transformBox3(centeredBox3(op.width / 2, op.height / 2, op.depth / 2), world);
    if (op.kind === "particles" || !("geometry" in op)) return null;
    if (op.kind === "instances") {
        let box: Box3 | null = null;
        for (const instance of placesOf3D(op.instances)) box = unionBox3(box, geometryBox(op.geometry, multiply4(world, transformMatrix4(instance, null)), solids));
        return box;
    }
    const at = geometryBox(op.geometry, world, solids);
    return at && drawnAround3(at, op);
}

/** Around the vertices where there are some: the box of a turned box is too big to frame by. */
function geometryBox(geometry: Geometry3D, world: Matrix4, solids?: SolidLookup3D): Box3 | null {
    const source = sourceOf(geometry);
    const position = positionsOf(source, solids);
    if (!position || position.length === 0) {
        const local = geometryBounds3D(source);
        return local && transformBox3(local, world);
    }
    const points: Vector3[] = [];
    for (let i = 0; i + 2 < position.length; i += 3) points.push({ x: position[i], y: position[i + 1], z: position[i + 2] });
    return boxAround(points.map((p) => applyMatrix4(world, p)));
}

const sourceOf = (geometry: Geometry3D): Geometry3D => (geometry.type === "edges" || geometry.type === "wireframe" ? sourceOf(geometry.source) : geometry);

function positionsOf(geometry: Geometry3D, solids?: SolidLookup3D): ArrayLike<number> | null {
    return geometry.type === "buffer" ? geometry.position
        : geometry.type === "parametric" ? evaluateParametric(geometry).position
            : geometry.type === "solid" ? solids?.(solidOf(geometry)) ?? null : null;
}

function boxAround(points: readonly Vector3[]): Box3 | null {
    if (points.length === 0) return null;
    const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const p of points) {
        for (const k of ["x", "y", "z"] as const) {
            if (p[k] < min[k]) min[k] = p[k];
            if (p[k] > max[k]) max[k] = p[k];
        }
    }
    return { min, max };
}

/** The corners of each part's own box. */
export function partsOutline3D(parts: readonly ScenePart3D[]): Vector3[] {
    return parts.flatMap((part) => (part.bounds ? corners3(part.bounds) : []));
}

export function partsBounds3D(parts: readonly ScenePart3D[]): Box3 | null {
    return parts.reduce<Box3 | null>((box, part) => unionBox3(box, part.bounds), null);
}

/** Thinner than this fraction of its width, a part is a sheet. */
const SHEET = 0.04;
/** A sheet reaching across this much of everything is what the model stands on or in front of. */
const ACROSS = 0.6;

/**
 * The parts that are a set and not the subject: a ground, a tabletop, a backdrop. Each is a thin sheet across most of
 * the scene, found widest first, so a table on a ground is one too. A guess from sizes, which a host should report.
 */
export function backdropParts3D(parts: readonly ScenePart3D[]): ScenePart3D[] {
    let rest = parts.filter((part) => part.bounds);
    const out: ScenePart3D[] = [];
    for (;;) {
        const all = partsBounds3D(rest);
        if (!all || rest.length < 2) return out;
        const reach = Math.max(...sizeOf(all));
        const found = rest
            .filter((part) => {
                const [thin, , wide] = sizeOf(part.bounds!).sort((a, b) => a - b);
                return part.kind === "mesh" && thin <= SHEET * wide && wide >= ACROSS * reach && isBroad(part.bounds!, wide);
            })
            .sort((a, b) => Math.max(...sizeOf(b.bounds!)) - Math.max(...sizeOf(a.bounds!)))[0];
        if (!found) return out;
        out.push(found);
        rest = rest.filter((part) => part !== found);
    }
}

/** A sheet, not a rod. */
const isBroad = (box: Box3, wide: number) => sizeOf(box).sort((a, b) => a - b)[1] >= 0.25 * wide;

const sizeOf = ({ min, max }: Box3): number[] => [max.x - min.x, max.y - min.y, max.z - min.z];

export type ReviewAngle3D = "front" | "back" | "left" | "right" | "top" | "bottom" | "three-quarter";

/** Each angle as a camera's orbit and elevation. `right` stands at +x: it shows the side on the right of the front view. */
const ANGLES: Record<ReviewAngle3D, { orbit: number; elevation: number }> = {
    "front": { orbit: 0, elevation: 0 },
    "back": { orbit: 180, elevation: 0 },
    "left": { orbit: -90, elevation: 0 },
    "right": { orbit: 90, elevation: 0 },
    "top": { orbit: 0, elevation: 90 },
    "bottom": { orbit: 0, elevation: -90 },
    "three-quarter": { orbit: 35, elevation: 25 },
};

export const REVIEW_ANGLES_3D = Object.keys(ANGLES) as ReviewAngle3D[];

const MARGIN = 1.08;
const THREE_QUARTER_FOV = 30;

/**
 * A camera per angle that fits `box` into a picture of `aspect` (width over height). The flat views have parallel rays
 * and one scale between them, so a height in one can be read off against the same height in another; the three-quarter
 * view has a lens, and closes in on `outline` (points around what is drawn, tighter than the box) where given. `scene`
 * is everything drawn, which the cameras stand clear of.
 */
export function reviewCameras3D(box: Box3, aspect: number, scene: Box3 = box, outline?: readonly Vector3[]): Record<ReviewAngle3D, CameraData3D> {
    const target = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
    const [w, h, d] = sizeOf(box).map((v) => Math.max(v, 1e-6));
    const frustumHeight = MARGIN * Math.max(h, w / aspect, d / aspect, d);
    const clear = Math.max(...corners3(scene).map((p) => Math.hypot(p.x - target.x, p.y - target.y, p.z - target.z)), 1e-3) * 1.5;

    const { orbit, elevation } = ANGLES["three-quarter"];
    const perspective = { orbit, elevation, fov: THREE_QUARTER_FOV, ...fitted(outline ?? corners3(box), target, orbit, elevation, aspect) };
    return Object.fromEntries(REVIEW_ANGLES_3D.map((name): [ReviewAngle3D, CameraData3D] => {
        if (name === "three-quarter") return [name, { type: "perspective", ...perspective } satisfies PerspectiveCameraData3D];
        return [name, { type: "orthographic", target, ...ANGLES[name], distance: clear, frustumHeight }];
    })) as Record<ReviewAngle3D, CameraData3D>;
}

/** Where a camera at this angle stands, and what it looks at, for `points` to fill the picture and sit in its middle. */
function fitted(points: readonly Vector3[], around: Vector3, orbit: number, elevation: number, aspect: number): { target: Vector3; distance: number } {
    const half = Math.tan((THREE_QUARTER_FOV * Math.PI) / 360);
    const a = (orbit * Math.PI) / 180, e = (elevation * Math.PI) / 180;
    const right = { x: Math.cos(a), y: 0, z: -Math.sin(a) };
    const up = { x: -Math.sin(a) * Math.sin(e), y: Math.cos(e), z: -Math.cos(a) * Math.sin(e) };
    const toward = { x: Math.sin(a) * Math.cos(e), y: Math.sin(e), z: Math.cos(a) * Math.cos(e) };
    const along = (p: Vector3, axis: Vector3) => (p.x - around.x) * axis.x + (p.y - around.y) * axis.y + (p.z - around.z) * axis.z;
    const seen = points.map((p) => ({ x: along(p, right), y: along(p, up), z: along(p, toward) }));
    let x = 0, y = 0, distance = 1e-3;
    // The middle of the picture moves as the camera closes in, so by turns.
    for (let i = 0; i < 12; i++) {
        distance = Math.max(1e-3, ...seen.map((p) => p.z + (Math.max(Math.abs(p.x - x) / aspect, Math.abs(p.y - y)) * MARGIN) / half));
        const middle = (of: (p: Vector3) => number) => {
            const shown = seen.map((p) => of(p) / (distance - p.z));
            return (Math.min(...shown) + Math.max(...shown)) / 2;
        };
        x += middle((p) => p.x - x) * distance * 0.8;
        y += middle((p) => p.y - y) * distance * 0.8;
    }
    distance = Math.max(1e-3, ...seen.map((p) => p.z + (Math.max(Math.abs(p.x - x) / aspect, Math.abs(p.y - y)) * MARGIN) / half));
    return {
        target: { x: around.x + right.x * x + up.x * y, y: around.y + up.y * y, z: around.z + right.z * x + up.z * y },
        distance,
    };
}
