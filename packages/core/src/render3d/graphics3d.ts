import type { Color } from "@/attributes/shape/fill/color/parser";
import type { BufferGeometry3D, Geometry3D } from "./geometry";
import { shape, Solid } from "./solid/solid";
import type {
    BoxShape3D, CapsuleShape3D, CircleShape3D, ConeShape3D, CylinderShape3D, ExtrudeShape3D, LatheShape3D, PlaneShape3D, PolyhedronShape3D,
    RingShape3D, SphereShape3D, TorusKnotShape3D, TorusShape3D, TubeShape3D,
} from "./solid/steps";
import type { GpuBufferRef3D } from "./gpu";
import type { Material3D, Shading3D, VolumeMaterial3D } from "./material";
import type { MaterialLayer3D } from "./material-layers";
import { shaderSource3D, type ShaderOptions3D } from "./shader";
import type { Texture3D } from "./texture";
import { resolveFill3D, type Fill3D } from "./fill3d";
import { inspectDrawable3D } from "./inert";
import { type Transform3D, type Blend3D, type Faces3D } from "./transform";
import type { Vector3Input } from "./vector3";

/** One clip of a model's baked animation, sampled at an explicit time. */
export interface ModelAnimation3D {
    /** Clip name, or its index in the file. Defaults to the first clip. */
    clip?: string | number;
    /** Seconds into the clip. **Explicit by design**: the renderer seeks to it rather than advancing by a delta, so animation is identical whether reached by playing forward or scrubbing back. */
    time: number;
    /** Blend weight, for cross-fading clips. Default 1. */
    weight?: number;
}

/** How a `line` op connects its points: in order, as disjoint start/end pairs, or in order and closed back to the start. */
export type LineMode3D = "strip" | "segments" | "loop";

/** A material for each named part of a mesh. What one leaves out comes from the mesh's. */
export type MaterialParts3D = Readonly<Record<string, Omit<MaterialShorthand3D, "parts">>>;

/** One recorded operation in a {@link Graphics3D} command list: what one node paints, like a `Graphics2D`. Hierarchy, lights and the camera are scene concerns recorded into a `Scene3D`. Geometry and material are inline sub-descriptors, not ops, since in a 3D graph they are properties of an object rather than children. */
export type Graphics3DOp =
    /** `parts`: what is different where the geometry has a name for its triangles. `about`: a part of what the node around draws, which this is only there for. */
    | { kind: "mesh"; geometry: Geometry3D; material: Material3D | readonly Material3D[]; parts?: MaterialParts3D; about?: string; transform?: Transform3D }
    | {
        kind: "instances";
        geometry: Geometry3D;
        material: Material3D;
        parts?: MaterialParts3D;
        /** Per-instance placement. Length drives the instance count. */
        instances: readonly Transform3D[];
        /** Per-instance tint. Needs a material that reads instance colour. */
        colors?: readonly Color[];
        transform?: Transform3D;
    }
    | { kind: "points"; geometry: Geometry3D; material: Material3D; transform?: Transform3D }
    | {
        kind: "line";
        geometry: Geometry3D;
        material: Material3D;
        mode: LineMode3D;
        transform?: Transform3D;
    }
    | { kind: "sprite"; material: Material3D; transform?: Transform3D }
    | {
        kind: "model";
        src: string;
        animation?: readonly ModelAnimation3D[];
        /** Replace materials on the loaded graph, keyed by mesh or material name. */
        override?: Readonly<Record<string, Material3D>>;
        transform?: Transform3D;
    }
    | {
        kind: "particles";
        geometry: Geometry3D;
        material: Material3D;
        count: number;
        /** The buffer the copies come from, one element each. */
        from?: GpuBufferRef3D;
        /** Draw far to near. */
        sort?: "depth";
        /** Fade out within this distance of what is behind. */
        soft?: number;
        /** The buffer the count comes from, in place of `count`. */
        indirect?: GpuBufferRef3D;
        transform?: Transform3D;
    }
    | {
        kind: "volume";
        width: number;
        height: number;
        depth: number;
        material: VolumeMaterial3D;
        transform?: Transform3D;
    };

/** Op kinds that put something in the scene; shared with `Scene3D` (this list plus `push`/`pop`/`light`/`camera`) so "is anything drawn here" has one definition. */
/** @internal */
export const DRAWABLE_KINDS: ReadonlySet<string> = new Set([
    "mesh", "light", "instances", "points", "line", "sprite", "model", "particles", "volume",
]);

/**
 * Material fields promoted onto the geometry sugar methods so the common case is one flat call:
 * `.box({ width: 2, fill: "red", roughness: 0.3 })`. `fill` is the whole 2D fill vocabulary ({@link Fill3D}); the
 * rest is surface response rather than colour. These desugar at record time into a full {@link Material3D}
 * (`standard`, or `basic` when {@link unlit}), keeping the op list canonical. {@link material} bypasses the
 * shorthand; renderer-level knobs (`depthWrite`, `alphaTest`, `toneMapped`, `polygonOffset`, ...) live only there.
 */
export interface MaterialShorthand3D {
    /** A full descriptor (or an array, for multi-material). Wins over the rest. */
    material?: Material3D | readonly Material3D[];
    /** What is different on a named part of the mesh: a box has `right`, `left`, `top`, `bottom`, `front` and `back`. */
    parts?: MaterialParts3D;
    /** What the surface is made of: a colour, a texture, a gradient, 2D content. */
    fill?: Fill3D;
    opacity?: number;
    roughness?: number;
    metalness?: number;
    /** Self-illumination. Bloom in the post chain is what makes it glow. */
    emission?: Color;
    emissionStrength?: number;
    normalMap?: Texture3D;
    roughnessMap?: Texture3D;
    metalnessMap?: Texture3D;
    aoMap?: Texture3D;
    alphaMap?: Texture3D;
    envMapIntensity?: number;
    /** Reflect the scene in this flat surface's plane, 0–1: a glossy floor. Blurred by `roughness`. */
    mirror?: number;
    /** How high above the plane a {@link mirror}'s reflection fades out, in world units. */
    mirrorFade?: number;
    /** Partial changes painted over the surface, topmost first, at most 8: see {@link MaterialLayer3D}. */
    layers?: readonly MaterialLayer3D[];
    wireframe?: boolean;
    /** Facet or smooth shading. Default `"smooth"`. */
    shading?: Shading3D;
    /** Which faces to rasterize. Default `"front"`. */
    faces?: Faces3D;
    vertexColors?: boolean;
    blend?: Blend3D;
    /** Shade with an unlit `basic` material instead of `standard`. */
    unlit?: boolean;
    /** Banded cel shading instead of `standard`. */
    toon?: boolean;
    /** Light through the surface (0 to 1), as glass: {@link transmissionDepth} deep, bent by {@link ior}, coloured by {@link tint}. Any of these makes a `physical` material. */
    transmission?: number;
    /** A `physical` material's `thickness`, which on a torus is the shape's own. */
    transmissionDepth?: number;
    /** Index of refraction: 1.33 water, 1.5 glass, 2.42 diamond. */
    ior?: number;
    /** What light through one `transmissionDepth` of the surface is coloured. */
    tint?: Color;
    /** A second, glossy layer over the surface, as lacquer. Makes a `physical` material. */
    clearcoat?: number;
    clearcoatRoughness?: number;
    /** A soft sheen at grazing angles, in this colour: cloth, velvet. Makes a `physical` material. */
    sheen?: Color;
    /** 0 a tight rim → 1 a soft haze. Default 1. */
    sheenRoughness?: number;
    /** Highlights stretched along the surface's u direction (0 to 1), as brushed metal. Makes a `physical` material. */
    anisotropy?: number;
    /** Degrees. */
    anisotropyRotation?: number;
    anisotropyMap?: Texture3D;
    /** Thin-film colours (0 to 1), as a soap bubble or oil slick. Makes a `physical` material. */
    iridescence?: number;
    /** Default 1.3. */
    iridescenceIOR?: number;
    /** The film's thickness in nanometres where the map is black. Default 100. */
    iridescenceThicknessMin?: number;
    /** The film's thickness in nanometres where the map is white, and everywhere without one. Default 400. */
    iridescenceThicknessMax?: number;
    iridescenceThicknessMap?: Texture3D;
    /** Moves vertices along their normals by the map's value: needs a subdivided geometry. */
    displacementMap?: Texture3D;
    displacementScale?: number;
    displacementBias?: number;
    /** A surface written in WGSL. Wins over every other entry but {@link material}. */
    surface?: MaterialSurface3D;
}

/** A WGSL surface as a shorthand holds it: the program and what it reads. */
export interface MaterialSurface3D extends Omit<ShaderOptions3D, "textures"> {
    source: string;
    textures?: ShaderOptions3D["textures"] | readonly { readonly name: string; readonly src: string }[];
}

/** Transform + material shorthand, accepted by every geometry sugar method. */
export type MeshShorthand3D = Transform3D & MaterialShorthand3D;

const TRANSFORM_KEYS = [
    "position", "rotation", "quaternion", "scale", "lookAt",
    "visible", "shadow", "renderOrder",
] as const;

/** Shorthand keys copied straight onto the built descriptor. `fill` is absent: it resolves into `color` and `map`, handled in {@link resolveMaterialShorthand3D}. */
const MATERIAL_SHORTHAND_KEYS = [
    "opacity", "roughness", "metalness",
    "emission", "emissionStrength", "normalMap", "roughnessMap",
    "metalnessMap", "aoMap", "alphaMap", "envMapIntensity", "wireframe",
    "shading", "faces", "vertexColors", "blend",
    "displacementMap", "displacementScale", "displacementBias",
    "mirror", "mirrorFade", "layers",
] as const;

/** Every key that is not a shape's own. */
const SHORTHAND_KEYS: ReadonlySet<string> = new Set([
    ...TRANSFORM_KEYS,
    ...MATERIAL_SHORTHAND_KEYS, "fill", "material", "parts", "unlit", "toon", "surface",
    "transmission", "transmissionDepth", "ior", "tint", "clearcoat", "clearcoatRoughness",
    "sheen", "sheenRoughness", "anisotropy", "anisotropyRotation", "anisotropyMap",
    "iridescence", "iridescenceIOR", "iridescenceThicknessMin", "iridescenceThicknessMax", "iridescenceThicknessMap",
]);

/** What only a `physical` material has. */
const PHYSICAL_KEYS = [
    "transmission", "ior", "clearcoat", "clearcoatRoughness", "sheenRoughness",
    "anisotropy", "anisotropyRotation", "anisotropyMap", "iridescence", "iridescenceIOR", "iridescenceThicknessMap",
] as const;

/** What a WGSL surface keeps of the shorthand: everything else is the program's. */
const SURFACE_KEYS = ["opacity", "wireframe", "faces", "blend", "vertexColors"] as const;

/** Pulls the {@link Transform3D} fields out of a shorthand bag; `undefined` rather than `{}` when none, so the renderer can skip the matrix write. */
function pickTransform(source: object): Transform3D | undefined {
    const bag = source as Record<string, unknown>;
    let out: Record<string, unknown> | undefined;
    for (const key of TRANSFORM_KEYS) {
        if (bag[key] !== undefined) (out ??= {})[key] = bag[key];
    }
    return out as Transform3D | undefined;
}

/**
 * Builds the material a shorthand bag describes; always one, so a drawable op never needs "...or the default"
 * handling. Exported because `Mesh3D` desugars the same bag from its props: one place decides how `fill` becomes
 * `color`-or-`map`, so a node and a builder call paint alike.
 *
 * @internal
 */
export function resolveMaterialShorthand3D(source: MaterialShorthand3D): Material3D | readonly Material3D[] {
    if (source.material !== undefined) return source.material;

    const surface = source.surface;
    if (surface !== undefined && surface !== null && surface.source?.trim()) {
        const own: Record<string, unknown> = {};
        for (const key of SURFACE_KEYS) if (source[key] !== undefined) own[key] = source[key];
        const textures = Array.isArray(surface.textures)
            ? Object.fromEntries(surface.textures.filter((t) => t.name && t.src).map((t) => [t.name, t.src]))
            : (surface.textures as ShaderOptions3D["textures"]);
        return { type: "surface", ...own, ...shaderSource3D("surface", surface.source, { uniforms: surface.uniforms, textures, buffers: surface.buffers }) } as Material3D;
    }

    const physical = PHYSICAL_KEYS.some((key) => source[key] !== undefined) || source.transmissionDepth !== undefined || source.tint !== undefined
        || source.sheen !== undefined || source.iridescenceThicknessMin !== undefined || source.iridescenceThicknessMax !== undefined;
    const material: Record<string, unknown> = { type: source.unlit ? "basic" : source.toon ? "toon" : physical ? "physical" : "standard" };
    if (material.type === "physical") {
        for (const key of PHYSICAL_KEYS) if (source[key] !== undefined) material[key] = source[key];
        if (source.transmissionDepth !== undefined) material.thickness = source.transmissionDepth;
        if (source.tint !== undefined) {
            material.attenuationColor = source.tint;
            material.attenuationDistance = source.transmissionDepth || 1;
        }
        if (source.sheen !== undefined) material.sheenColor = source.sheen;
        if (source.iridescenceThicknessMin !== undefined || source.iridescenceThicknessMax !== undefined) {
            material.iridescenceThicknessRange = [source.iridescenceThicknessMin ?? 100, source.iridescenceThicknessMax ?? 400];
        }
    }

    const fill = resolveFill3D(source.fill);
    if (fill.color !== undefined) material.color = fill.color;
    if (fill.map !== undefined) material.map = fill.map;

    for (const key of MATERIAL_SHORTHAND_KEYS) {
        const value = (source as Record<string, unknown>)[key];
        if (value !== undefined) material[key] = value;
    }
    return material as unknown as Material3D;
}

/**
 * What one 3D node draws: the `Graphics2D` of 3D. Records an ordered list of drawables (meshes, instanced meshes,
 * points, lines, sprites, models, particles, volumes), each with its own geometry, material and local transform; camera, lights and
 * hierarchy belong to the `Node3D` tree and its scene. A built `Graphics3D` is spliced into a {@link RenderContext3D}.
 *
 *   render: (ctx) => ctx.draw(new Graphics3D()
 *       .box({ width: 2, cornerRadius: 0.15, fill: "#e0533d", roughness: 0.3 })),
 *
 * One flat bag, not chained paint: in 2D a `fill` is a group-scoped op over earlier shapes, but in 3D a material
 * belongs to exactly one object, so shape and material are stated together.
 *
 * Angles are DEGREES (Euler rotations, sweep arcs, UV rotation), matching 2D `rotation`; the renderer converts.
 *
 * Rebuilt from scratch every frame, so animation is reading the node's own state while building. A state entry
 * holding a non-number needs an explicit tween (`lerpVector3`, `lerpEuler3`, `slerpQuaternion`) or `to()` leaves it alone.
 *
 * Reconciliation identity is derived from the owning `Node3D` plus a signature of what the op draws; there is no `key` to set.
 *
 * Transforms and most material values are cheap in-place writes. Geometry parameters are not (three geometries are
 * immutable, so tweening `.box({ width })` reallocates every frame): scale the object instead. Fields marked
 * "structural" on `MaterialCommon3D` recompile the shader and should be set once.
 */
export class Graphics3D {
    private _ops: Graphics3DOp[] = [];

    /** Append one op, flagging (in development) inputs no renderer acts on. */
    private record(op: Graphics3DOp): void {
        inspectDrawable3D(op);
        this._ops.push(op);
    }

    /** Records a mesh from an explicit geometry and material; the sugar methods below funnel here. */
    mesh(
        geometry: Geometry3D,
        material?: Material3D | readonly Material3D[],
        transform?: Transform3D,
        parts?: MaterialParts3D,
    ): this {
        this.record({
            kind: "mesh",
            geometry,
            material: material ?? { type: "standard" },
            ...(parts !== undefined && { parts }),
            transform,
        });
        return this;
    }

    /** Records a mesh of any geometry from one flat bag: `.shape(solid, { fill: "red", parts: { lid: { fill: "white" } } })`. */
    shape(geometry: Geometry3D, options: MeshShorthand3D = {}): this {
        return this.mesh(geometry, resolveMaterialShorthand3D(options), pickTransform(options), options.parts);
    }

    box(options: BoxShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("box", options, SHORTHAND_KEYS), options);
    }
    sphere(options: SphereShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("sphere", options, SHORTHAND_KEYS), options);
    }
    plane(options: PlaneShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("plane", options, SHORTHAND_KEYS), options);
    }
    cylinder(options: CylinderShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("cylinder", options, SHORTHAND_KEYS), options);
    }
    cone(options: ConeShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("cone", options, SHORTHAND_KEYS), options);
    }
    torus(options: TorusShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("torus", options, SHORTHAND_KEYS), options);
    }
    torusKnot(options: TorusKnotShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("torusKnot", options, SHORTHAND_KEYS), options);
    }
    circle(options: CircleShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("circle", options, SHORTHAND_KEYS), options);
    }
    ring(options: RingShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("ring", options, SHORTHAND_KEYS), options);
    }
    capsule(options: CapsuleShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("capsule", options, SHORTHAND_KEYS), options);
    }
    polyhedron(options: PolyhedronShape3D & MeshShorthand3D = {}): this {
        return this.shape(shape("polyhedron", options, SHORTHAND_KEYS), options);
    }
    extrude(options: ExtrudeShape3D & MeshShorthand3D): this {
        return this.shape(shape("extrude", options, SHORTHAND_KEYS), options);
    }
    lathe(options: LatheShape3D & MeshShorthand3D): this {
        return this.shape(shape("lathe", options, SHORTHAND_KEYS), options);
    }
    tube(options: TubeShape3D & MeshShorthand3D): this {
        return this.shape(shape("tube", options, SHORTHAND_KEYS), options);
    }

    /** @internal Says that the mesh recorded last is there for a part of what the node around it draws, so that a part nothing has is told of. */
    about(part: string): this {
        const last = this._ops[this._ops.length - 1];
        if (part !== "" && last?.kind === "mesh") last.about = part;
        return this;
    }

    /** Records many copies of one geometry in a single draw call, for thousands of objects where a `mesh` per copy wouldn't keep up. */
    instances(
        geometry: Geometry3D,
        material: Material3D,
        instances: readonly Transform3D[],
        options?: { colors?: readonly Color[]; parts?: MaterialParts3D; transform?: Transform3D },
    ): this {
        this.record({
            kind: "instances",
            geometry,
            material,
            ...(options?.parts !== undefined && { parts: options.parts }),
            instances,
            colors: options?.colors,
            transform: options?.transform,
        });
        return this;
    }

    /** Record a point cloud — one sprite-like dot per vertex of `geometry`. */
    points(
        geometry: Geometry3D,
        material?: Material3D,
        transform?: Transform3D,
    ): this {
        this.record({
            kind: "points",
            geometry,
            material: material ?? { type: "points" },
            transform,
        });
        return this;
    }

    /** Records a line from explicit `points` or a `geometry` (typically `Geo.edges(...)`). `closed` joins the last point to the first; `segments` treats points as disjoint start/end pairs, the form `Geo.edges(...)` produces. */
    line(options: {
        points?: readonly Vector3Input[];
        geometry?: Geometry3D;
        material?: Material3D;
        closed?: boolean;
        segments?: boolean;
        /** The line's paint. Cap and join have no meaning on a GL line. */
        stroke?: LineStroke3D;
        opacity?: number;
        transform?: Transform3D;
    } & Transform3D): this {
        const { points, geometry, material, closed, segments, stroke, opacity } = options;

        if (!points && !geometry) {
            throw new Error("Graphics3D.line() needs either `points` or `geometry`.");
        }

        const resolved: Material3D = material ?? {
            type: stroke?.dash !== undefined ? "lineDashed" : "lineBasic",
            ...(stroke?.fill !== undefined ? { color: stroke.fill } : {}),
            ...(stroke?.weight !== undefined ? { width: stroke.weight } : {}),
            ...(stroke?.dash !== undefined
                ? { dashSize: stroke.dash[0], gapSize: stroke.dash[1] ?? stroke.dash[0] }
                : {}),
            ...(opacity !== undefined ? { opacity } : {}),
        } as Material3D;

        this.record({
            kind: "line",
            geometry: geometry ?? lineBuffer(points!),
            material: resolved,
            mode: segments ? "segments" : closed ? "loop" : "strip",
            transform: pickTransform(options),
        });
        return this;
    }

    /** Record a camera-facing textured quad. */
    sprite(options: { fill?: Fill3D; material?: Material3D; opacity?: number } & Transform3D): this {
        const { fill, material, opacity } = options;
        const paint = resolveFill3D(fill);
        const resolved: Material3D = material ?? {
            type: "sprite",
            ...(paint.map !== undefined ? { map: paint.map } : {}),
            ...(paint.color !== undefined ? { color: paint.color } : {}),
            ...(opacity !== undefined ? { opacity } : {}),
        } as Material3D;
        this.record({
            kind: "sprite",
            material: resolved,
            transform: pickTransform(options),
        });
        return this;
    }

    /** Records a loaded model. **glTF/GLB only**: any other format resolves to an empty slot and draws nothing (in development the first warns). Baked animation is sampled by explicit `time`, so a model stays frame-identical under scrubbing. */
    model(options: {
        src: string;
        animation?: ModelAnimation3D | readonly ModelAnimation3D[];
        override?: Readonly<Record<string, Material3D>>;
    } & Transform3D): this {
        const { src, animation, override } = options;
        this.record({
            kind: "model",
            src,
            animation: animation === undefined
                ? undefined
                : Array.isArray(animation) ? animation : [animation as ModelAnimation3D],
            override,
            transform: pickTransform(options),
        });
        return this;
    }

    /** Records `count` copies of one geometry (a unit quad in XY unless given) placed on the GPU: the material's `fn vertex` puts each copy where its element of a buffer says, by `in.instance`. */
    particles(options: {
        count: number;
        material: Material3D;
        geometry?: Geometry3D;
        from?: GpuBufferRef3D;
        sort?: "depth";
        soft?: number;
        indirect?: GpuBufferRef3D;
        transform?: Transform3D;
    }): this {
        const { count, material, geometry, from, sort, soft, indirect, transform } = options;
        if (!Number.isInteger(count) || count < 0) throw new TypeError(`Graphics3D.particles: \`count\` must be a whole number, not ${String(count)}.`);
        this.record({
            kind: "particles",
            geometry: geometry ?? UNIT_QUAD,
            material,
            count,
            ...(from !== undefined && { from }),
            ...(sort !== undefined && { sort }),
            ...(soft !== undefined && { soft }),
            ...(indirect !== undefined && { indirect }),
            transform,
        });
        return this;
    }

    /** Records a box of lit, shadowed air: smoke, fire, a cloud. `Mat.volume` says what fills it. */
    volume(options: { width?: number; height?: number; depth?: number; material: VolumeMaterial3D } & Transform3D): this {
        const { width, height, depth, material } = options;
        this.record({
            kind: "volume",
            width: width ?? 1,
            height: height ?? 1,
            depth: depth ?? 1,
            material,
            transform: pickTransform(options),
        });
        return this;
    }

    /** The recorded ops, in order. Replayed by the renderer. */
    ops(): readonly Graphics3DOp[] {
        return this._ops;
    }

    /** True when this node draws nothing. */
    isEmpty(): boolean {
        return this._ops.length === 0;
    }
}

const UNIT_QUAD: Geometry3D = Solid.plane();

/** A 3D line's paint, mirroring the 2D `Stroke`. `cap`/`join` are absent (a GL line has no outline to cap); `weight` above 1 is ignored by most WebGL implementations, so draw a `tube` for a thick line. */
export interface LineStroke3D {
    /** The line's colour. Named `fill` to match the 2D `Stroke`. */
    fill?: Color;
    weight?: number;
    /** Dash and gap lengths, in world units. */
    dash?: readonly [number, number?];
}

/** The buffer each points array was last flattened into, and the revision it was uploaded under. */
const lineBuffers = new WeakMap<readonly Vector3Input[], { readonly position: Float32Array; readonly revision: number }>();
let lineRevision = 0;

/** `points` as a line's buffer. The same array with the same values gets the same buffer and revision back, so an unchanged line uploads once; values are checked, so an in-place change still lands. */
function lineBuffer(points: readonly Vector3Input[]): BufferGeometry3D {
    let kept = lineBuffers.get(points);
    if (!kept || !holds(kept.position, points)) {
        kept = { position: flattenPoints(points), revision: ++lineRevision };
        lineBuffers.set(points, kept);
    }
    return { type: "buffer", position: kept.position, revision: kept.revision };
}

/** Flatten `Vector3Input`s into the packed `[x, y, z, …]` a buffer wants. */
function flattenPoints(points: readonly Vector3Input[]): Float32Array {
    const out = new Float32Array(points.length * 3);
    let i = 0;
    for (const point of points) {
        if (typeof point === "number") {
            out[i] = out[i + 1] = out[i + 2] = point;
        } else if (Array.isArray(point)) {
            out[i] = point[0] ?? 0;
            out[i + 1] = point[1] ?? 0;
            out[i + 2] = point[2] ?? 0;
        } else {
            const v = point as { x: number; y: number; z: number };
            out[i] = v.x ?? 0;
            out[i + 1] = v.y ?? 0;
            out[i + 2] = v.z ?? 0;
        }
        i += 3;
    }
    return out;
}

/** Whether `buffer` is what flattening `points` would give. */
function holds(buffer: Float32Array, points: readonly Vector3Input[]): boolean {
    if (buffer.length !== points.length * 3) return false;
    let i = 0;
    for (const point of points) {
        let x: number, y: number, z: number;
        if (typeof point === "number") {
            x = y = z = point;
        } else if (Array.isArray(point)) {
            x = point[0] ?? 0;
            y = point[1] ?? 0;
            z = point[2] ?? 0;
        } else {
            const v = point as { x: number; y: number; z: number };
            x = v.x ?? 0;
            y = v.y ?? 0;
            z = v.z ?? 0;
        }
        if (buffer[i] !== Math.fround(x) || buffer[i + 1] !== Math.fround(y) || buffer[i + 2] !== Math.fround(z)) return false;
        i += 3;
    }
    return true;
}
