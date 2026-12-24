import { type Color, parseColor } from "@/attributes/shape/fill/color/parser";
import type { Box3 } from "./bounds3d";
import type { GpuBufferRef3D } from "./gpu";
import type { Vector3 } from "./vector3";
import type { Segments3D } from "./segments";
import type { Solid } from "./solid/solid";
import type { SolidData3D } from "./solid/steps";

/**
 * Anything not modelled by a named field, assigned straight onto the constructed object: the last resort, unsafe by
 * construction (it bypasses the type system, and any change is a full rebuild since the renderer can't know what a
 * key affects). Applied to materials, lights (and a light's `shadow`) and cameras, and not to the environment or
 * post effects, where it is recorded and nothing reads it (in development the first warns).
 */
export interface Passthrough3D {
    params?: Record<string, unknown>;
}

/** Raw vertex buffers: the escape hatch that makes any computable mesh expressible as pure data. `position` (`[x, y, z, ...]`) is required; `index` shares vertices between faces; omit `normal` and set {@link computeNormals} to derive them. */
export interface BufferGeometry3D {
    type: "buffer";
    /** Flat `xyz` triples. */
    position: ArrayLike<number>;
    /** Flat `xyz` triples. Omit and set {@link computeNormals} to derive them. */
    normal?: ArrayLike<number>;
    /** Flat `uv` pairs. */
    uv?: ArrayLike<number>;
    /** Flat linear `rgb` triples. Needs `vertexColors: true` on the material. */
    color?: ArrayLike<number>;
    /** Triangle indices into the arrays above. */
    index?: ArrayLike<number>;
    /** Which indices are which named part, in whole triangles: `parts` of a mesh gives each a material. */
    parts?: readonly { readonly name: string; readonly start: number; readonly count: number }[];
    /** Derive vertex normals after upload — needed for correct lighting. */
    computeNormals?: boolean;
    /** Bump after mutating an array **in place** to force a re-upload: reusing one `Float32Array` across frames is the fast way to animate a mesh but defeats identity comparison. Omitted, the renderer re-uploads every frame (correct by default); set {@link staticData} once the data stops changing. */
    revision?: number;
    /**
     * Declare the arrays immutable, so the renderer compares by identity alone
     * and skips the per-frame re-upload. Only safe when you never mutate in place.
     */
    staticData?: boolean;
}

/** One evaluated vertex of a {@link ParametricGeometry3D} surface. */
export type ParametricVertex3D = Vector3 | readonly [number, number, number];

/**
 * A surface sampled over a `[0,1] x [0,1]` grid: the ergonomic form of {@link BufferGeometry3D} for procedural
 * meshes. Core evaluates the callbacks into vertex buffers, so the descriptor stays plain data; it re-evaluates
 * every frame, so read the node's props and frame time inside `vertex`.
 *
 *   Geo.parametric({
 *       segments: [70, 70],
 *       vertex: (u, v) => ({ x: (u - 0.5) * 20, y: wave(u, v, t), z: (v - 0.5) * 20 }),
 *       computeNormals: true,
 *   })
 */
export interface ParametricGeometry3D {
    type: "parametric";
    /** Grid resolution as `[u, v]`, or one number for both. */
    segments: Segments3D;
    /** Position for grid coordinate `(u, v)`, both in `[0, 1]`. */
    vertex: (u: number, v: number) => ParametricVertex3D;
    /** Optional per-vertex colour. Needs `vertexColors: true` on the material. */
    color?: (u: number, v: number, position: Vector3) => Color;
    /** Derive vertex normals. Almost always wanted for a lit surface. */
    computeNormals?: boolean;
    /** A value that changes exactly when {@link vertex} would return something different; supply it and the surface re-evaluates only when it moves. Omitted, it re-evaluates every frame (`segments: 80` is ~6.6k `vertex` calls plus normals and a buffer re-upload, on any frame at all). The renderer can't inspect what the `vertex` closure captured, so derive this from exactly those captures; omit it for a surface that varies with time. Same role as {@link BufferGeometry3D.revision}. */
    revision?: number;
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

/** Evaluates a {@link ParametricGeometry3D} into vertex buffers. In core so the grid/winding maths is backend-agnostic and unit-testable without a GPU; the renderer calls it at draw time (not record time), so the cost is paid only when rasterized, never during the asset-tracking replay. The grid is `(segments + 1)²` vertices wound counter-clockwise, so front faces point along +Y for a surface in the XZ plane. */
export function evaluateParametric(geometry: ParametricGeometry3D): BufferGeometry3D {
    const resolved = geometry.segments;
    const [uSegments, vSegments] = typeof resolved === "number"
        ? [resolved, resolved]
        : [resolved[0] ?? 1, resolved[1] ?? resolved[0] ?? 1];

    const uCount = Math.max(1, Math.floor(uSegments)) + 1;
    const vCount = Math.max(1, Math.floor(vSegments)) + 1;

    const position = new Float32Array(uCount * vCount * 3);
    const uv = new Float32Array(uCount * vCount * 2);
    const color = geometry.color ? new Float32Array(uCount * vCount * 3) : undefined;

    const scratch: Vector3 = { x: 0, y: 0, z: 0 };

    for (let vi = 0; vi < vCount; vi++) {
        const v = vi / (vCount - 1);
        for (let ui = 0; ui < uCount; ui++) {
            const u = ui / (uCount - 1);
            const index = vi * uCount + ui;

            const vertex = geometry.vertex(u, v);
            if (Array.isArray(vertex)) {
                scratch.x = vertex[0]; scratch.y = vertex[1]; scratch.z = vertex[2];
            } else {
                const p = vertex as Vector3;
                scratch.x = p.x; scratch.y = p.y; scratch.z = p.z;
            }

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

    return {
        type: "buffer",
        position,
        uv,
        color,
        index,
        computeNormals: geometry.computeNormals,
    };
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
