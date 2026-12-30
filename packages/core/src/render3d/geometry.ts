import { type Color, parseColor } from "@/attributes/shape/fill/color/parser";
import type { Box3 } from "./bounds3d";
import type { GpuBufferRef3D } from "./gpu";
import type { Vector3 } from "./vector3";
import type { Segments3D } from "./segments";
import type { Solid } from "./solid/solid";
import type { SolidData3D } from "./solid/steps";

/**
 * Raw vertex buffers: the escape hatch that makes any computable mesh expressible as pure data. Only `position` is
 * required; `index` shares vertices between faces.
 *
 * The same arrays are the same mesh, sent to the GPU once: give new ones when they change, or a new {@link revision}.
 */
export interface BufferGeometry3D {
    type: "buffer";
    /** Flat `xyz` triples. */
    position: ArrayLike<number>;
    /** Flat `xyz` triples. Left out, they are worked out: smooth where triangles share a vertex by {@link index}, flat where they don't. */
    normal?: ArrayLike<number>;
    /** Flat `uv` pairs. */
    uv?: ArrayLike<number>;
    /** Flat linear `rgb` triples, which the material's own colour is multiplied by. */
    color?: ArrayLike<number>;
    /** Triangle indices into the arrays above. */
    index?: ArrayLike<number>;
    /** Which indices are which named part, in whole triangles: `parts` of a mesh gives each a material. */
    parts?: readonly { readonly name: string; readonly start: number; readonly count: number }[];
    /** For arrays that are written to **in place**, the fast way to animate a mesh: a new number each time they were. */
    revision?: number;
    /** The box of what is seen of it, in its own space, for picking and measuring. Default the box of all its vertices, whether a triangle has them or not. */
    bounds?: Box3;
}

/** One evaluated vertex of a {@link ParametricGeometry3D} surface. */
export type ParametricVertex3D = Vector3 | readonly [number, number, number];

/**
 * A surface sampled over a `[0,1] x [0,1]` grid: the ergonomic form of {@link BufferGeometry3D} for procedural meshes.
 *
 *   Geo.parametric({
 *       segments: 70,
 *       changes: [s.height],
 *       vertex: (u, v) => ({ x: (u - 0.5) * 20, y: s.height * hills(u, v), z: (v - 0.5) * 20 }),
 *   })
 */
export interface ParametricGeometry3D {
    type: "parametric";
    /** Grid resolution as `[u, v]`, or one number for both. */
    segments: Segments3D;
    /** Position for grid coordinate `(u, v)`, both in `[0, 1]`. */
    vertex: (u: number, v: number) => ParametricVertex3D;
    /** Optional per-vertex colour, which the material's own is multiplied by. */
    color?: (u: number, v: number, position: Vector3) => Color;
    /**
     * Every value {@link vertex} and {@link color} read that can change. With it the surface is worked out only when one
     * of them does, and can be measured; without it on every frame, which is what one that moves with time wants
     * (`segments: 80` is 6,561 calls). Values are compared as `===` does, so an array built anew each frame always differs.
     */
    changes?: readonly unknown[];
}

/** The hard edges of another geometry as line segments, for a clean wireframe without triangulation diagonals. Draw with `Graphics3D.line({ segments: true })`. */
export interface EdgesGeometry3D {
    type: "edges";
    source: Geometry3D;
    /** Minimum dihedral angle in **degrees** for an edge to count. Default 1. */
    thresholdAngle?: number;
}

/** Every triangle edge of another geometry, as line segments. */
export interface WireframeGeometry3D {
    type: "wireframe";
    source: Geometry3D;
}

/** Geometry taken from a loaded model file, by node name. */
export interface ModelGeometry3D {
    type: "modelGeometry";
    src: string;
    /** Which node of the model to take. Defaults to the first mesh found. */
    node?: string;
}

/** Geometry a program computed: no vertex is encoded on the CPU. */
export interface GpuGeometry3D {
    type: "gpu";
    /** Elements with a `position: vec3f` and, when they have them, a `normal: vec3f` and a `uv: vec2f`. */
    vertices: GpuBufferRef3D;
    /** Triangle indices, as `u32`. */
    indices?: GpuBufferRef3D;
    /** Draw arguments, as WebGPU lays them out; `count` is not read then. */
    indirect?: GpuBufferRef3D;
    /** How many vertices (or indices) to draw. Default all. */
    count?: number;
    /** The box its vertices stay in, in its own space. Only the program knows, and without it shadows are fitted to the rest of the scene: what lies outside that casts and takes none. */
    bounds?: Box3;
}

/** A surface that was worked out, for as long as something still draws it. */
interface Evaluated {
    readonly changes: readonly unknown[];
    readonly made: WeakRef<BufferGeometry3D>;
}

/** What was worked out, by the code it was worked out with and its grid. */
const evaluated = new Map<string, Evaluated[]>();

/** Where in the grid a surface is looked at again, to see that it is still the one its code gives. */
const PROBES = [[0, 0], [0.3, 0.7], [0.5, 0.5], [0.8, 0.2], [1, 1]] as const;

/**
 * Evaluates a {@link ParametricGeometry3D} into vertex buffers. In core so the grid/winding maths is backend-agnostic and unit-testable without a GPU; the renderer calls it at draw time (not record time), so the cost is paid only when rasterized, never during the asset-tracking replay. The grid is `(segments + 1)²` vertices wound counter-clockwise, so front faces point along +Y for a surface in the XZ plane.
 *
 * With the same `changes` it gives the same buffers back, not to be written to. A few of their points are worked out
 * again each time: two surfaces of one component may list the same values, and code that is edited has the same list too.
 */
export function evaluateParametric(geometry: ParametricGeometry3D): BufferGeometry3D {
    const { changes } = geometry;
    const [uCount, vCount] = gridOf(geometry);
    if (changes === undefined) return evaluateGrid(geometry, uCount, vCount);

    const key = `${uCount}x${vCount}|${String(geometry.vertex)}|${String(geometry.color)}`;
    const known = (evaluated.get(key) ?? []).filter(({ made }) => made.deref() !== undefined);
    for (const { changes: before, made } of known) {
        const mesh = made.deref();
        if (mesh && before.length === changes.length && before.every((v, i) => Object.is(v, changes[i])) && stillGives(geometry, mesh, uCount, vCount)) return mesh;
    }
    const mesh = evaluateGrid(geometry, uCount, vCount);
    known.push({ changes: [...changes], made: new WeakRef(mesh) });
    evaluated.delete(key);
    evaluated.set(key, known);
    if (evaluated.size > 256) for (const [k, all] of evaluated) if (all.every(({ made }) => made.deref() === undefined)) evaluated.delete(k);
    return mesh;
}

/** How many vertices a surface has each way. */
function gridOf({ segments }: ParametricGeometry3D): [number, number] {
    const [u, v] = typeof segments === "number" ? [segments, segments] : [segments[0] ?? 1, segments[1] ?? segments[0] ?? 1];
    return [Math.max(1, Math.floor(u)) + 1, Math.max(1, Math.floor(v)) + 1];
}

/** Whether `geometry` gives what `mesh` holds, at the {@link PROBES}. */
function stillGives(geometry: ParametricGeometry3D, mesh: BufferGeometry3D, uCount: number, vCount: number): boolean {
    const at: Vector3 = { x: 0, y: 0, z: 0 };
    const holds = (list: ArrayLike<number>, i: number, x: number, y: number, z: number) =>
        Object.is(list[i], Math.fround(x)) && Object.is(list[i + 1], Math.fround(y)) && Object.is(list[i + 2], Math.fround(z));
    return PROBES.every(([across, along]) => {
        const ui = Math.round(across * (uCount - 1)), vi = Math.round(along * (vCount - 1)), i = (vi * uCount + ui) * 3;
        const u = ui / (uCount - 1), v = vi / (vCount - 1);
        readVertex(geometry.vertex(u, v), at);
        if (!holds(mesh.position, i, at.x, at.y, at.z)) return false;
        return !geometry.color || !mesh.color || holds(mesh.color, i, ...resolveLinearRgb(geometry.color(u, v, at)));
    });
}

function readVertex(vertex: ParametricVertex3D, out: Vector3): void {
    if (Array.isArray(vertex)) {
        out.x = vertex[0]; out.y = vertex[1]; out.z = vertex[2];
    } else {
        const p = vertex as Vector3;
        out.x = p.x; out.y = p.y; out.z = p.z;
    }
}

function evaluateGrid(geometry: ParametricGeometry3D, uCount: number, vCount: number): BufferGeometry3D {
    const position = new Float32Array(uCount * vCount * 3);
    const uv = new Float32Array(uCount * vCount * 2);
    const color = geometry.color ? new Float32Array(uCount * vCount * 3) : undefined;

    const scratch: Vector3 = { x: 0, y: 0, z: 0 };

    for (let vi = 0; vi < vCount; vi++) {
        const v = vi / (vCount - 1);
        for (let ui = 0; ui < uCount; ui++) {
            const u = ui / (uCount - 1);
            const index = vi * uCount + ui;

            readVertex(geometry.vertex(u, v), scratch);

            position[index * 3] = scratch.x;
            position[index * 3 + 1] = scratch.y;
            position[index * 3 + 2] = scratch.z;

            uv[index * 2] = u;
            uv[index * 2 + 1] = v;

            if (color && geometry.color) {
                const rgba = resolveLinearRgb(geometry.color(u, v, scratch));
                color[index * 3] = rgba[0];
                color[index * 3 + 1] = rgba[1];
                color[index * 3 + 2] = rgba[2];
            }
        }
    }

    // Two triangles per cell. Uint32 because a 256² grid already exceeds Uint16.
    const index = new Uint32Array((uCount - 1) * (vCount - 1) * 6);
    let cursor = 0;
    for (let vi = 0; vi < vCount - 1; vi++) {
        for (let ui = 0; ui < uCount - 1; ui++) {
            const a = vi * uCount + ui;
            const b = a + 1;
            const c = a + uCount;
            const d = c + 1;
            index[cursor++] = a; index[cursor++] = c; index[cursor++] = b;
            index[cursor++] = b; index[cursor++] = c; index[cursor++] = d;
        }
    }

    return { type: "buffer", position, uv, color, index };
}

/** A {@link Color} as **linear-light** RGB, which a vertex-colour buffer must hold (the renderer samples it into linear space with no decode). `parseColor` returns gamma-encoded sRGB, so skipping the inversion renders vertex-coloured surfaces washed out. */
function resolveLinearRgb(color: Color): readonly [number, number, number] {
    const [r, g, b] = typeof color === "string" ? parseColor(color) : color;
    return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** Inverse sRGB transfer function (IEC 61966-2-1), per channel. */
function srgbToLinear(channel: number): number {
    return channel <= 0.04045
        ? channel / 12.92
        : Math.pow((channel + 0.055) / 1.055, 2.4);
}

/** Every geometry a mesh can be built from, discriminated on `type`. */
export type Geometry3D =
    | Solid
    | SolidData3D
    | BufferGeometry3D
    | ParametricGeometry3D
    | EdgesGeometry3D
    | WireframeGeometry3D
    | ModelGeometry3D
    | GpuGeometry3D;
