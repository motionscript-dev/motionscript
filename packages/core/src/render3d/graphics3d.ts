import type { Color } from "@/attributes/shape/fill/color/parser";
import type { BufferGeometry3D, Geometry3D } from "./geometry";
import { instancesIssue3D, isFlat3D, type Instances3DInput } from "./copies";
import { shape, Solid } from "./solid/solid";
import { shapeWords } from "./solid/shapes";
import type {
    BoxShape3D, CapsuleShape3D, CircleShape3D, ConeShape3D, CylinderShape3D, ExtrudeShape3D, LatheShape3D, PlaneShape3D, PolyhedronShape3D,
    RingShape3D, SphereShape3D, TorusKnotShape3D, TorusShape3D, TubeShape3D,
} from "./solid/steps";
import type { GpuBufferRef3D } from "./gpu";
import type { LitMaterial3D, Material3D, MaterialBasics3D, MaterialOptions3D, SurfaceOver3D, VolumeMaterial3D } from "./material";
import { isBasicLit, isLitMaterial3D, layMaterial3D, materialKindIssue3D } from "./material-lit";
import { BESIDE_FILL, isBesideFill, MOVED_FROM_MESH, SURFACE_OVER, writeInstead3D } from "./material-table";
import { shaderSource3D, type ShaderOptions3D } from "./shader";
import { resolveFill3D, type Fill3D } from "./fill3d";
import { lineMaterial3D, lineShape3D, type LineShape3D, type LineStroke3D } from "./line-stroke";
import type { ScatteredThing3D, ScatterOp3D, ScatterOptions3D, ScatterStance3D, ScatterThing3D } from "./scatter";
import { rememberScatter3D } from "./scatter";
import type { Transform3D } from "./transform";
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

/** A material for each named part of a mesh. What one leaves out comes from the mesh's, and a group it states takes the place of the mesh's whole; one with a `type`, a `Mat.lit(…)`, takes nothing from it. */
export type MaterialParts3D = Readonly<Record<string, Material3D>>;

/** {@link MaterialParts3D} as it is written: a part that is unset (`lamp: on ? { … } : undefined`) is as if it weren't there. */
export type MaterialPartsInput3D = Readonly<Record<string, Material3D | null | undefined>>;

/** The parts that have a material, and by name what others were given that isn't one, for a backend to tell of. */
interface CheckedParts {
    parts?: MaterialParts3D;
    misfits?: Readonly<Record<string, unknown>>;
}

function checkedParts(given: MaterialPartsInput3D | null | undefined): CheckedParts {
    if (given === undefined || given === null) return {};
    const all = Object.entries(given).filter(([, part]) => part !== undefined && part !== null);
    const fits = ([, part]: [string, unknown]) => typeof part === "object" && !Array.isArray(part);
    if (all.length === Object.keys(given).length && all.every(fits)) return { parts: given as MaterialParts3D };
    const wrong = all.filter((entry) => !fits(entry));
    return { parts: Object.fromEntries(all.filter(fits)) as MaterialParts3D, ...(wrong.length > 0 && { misfits: Object.fromEntries(wrong) }) };
}

/** By name what was given that a mesh doesn't have, with what to write instead, for a backend to tell of. */
type Strays = Readonly<Record<string, string>>;

/** One recorded operation in a {@link Graphics3D} command list: what one node paints, like a `Graphics2D`. Hierarchy, lights and the camera are scene concerns recorded into a `Scene3D`. Geometry and material are inline sub-descriptors, not ops, since in a 3D graph they are properties of an object rather than children. */
export type Graphics3DOp =
    /** `parts`: what is different where the geometry has a name for its triangles, by that name (`partMaterial3D`). `misfits`: what was given as one and isn't a material. `about`: a part of what the node around draws, which this is only there for. */
    | { kind: "mesh"; geometry: Geometry3D; material: Material3D; parts?: MaterialParts3D; misfits?: Readonly<Record<string, unknown>>; strays?: Strays; about?: string; transform?: Transform3D }
    | {
        kind: "instances";
        geometry: Geometry3D;
        material: Material3D;
        parts?: MaterialParts3D;
        misfits?: Readonly<Record<string, unknown>>;
        strays?: Strays;
        /** Per-instance placement. Length drives the instance count. The same arrays are taken to hold the same placements: give new ones when they change. */
        instances: Instances3DInput;
        /** Per-instance tint. Needs a material that reads instance colour. */
        colors?: readonly Color[];
        transform?: Transform3D;
    }
    | { kind: "points"; geometry: Geometry3D; material: Material3D; strays?: Strays; transform?: Transform3D }
    | {
        kind: "line";
        geometry: Geometry3D;
        material: Material3D;
        mode: LineMode3D;
        /** Of `segments`: one that starts where the one before ends goes on from it. */
        joined?: true;
        shape: LineShape3D;
        strays?: Strays;
        transform?: Transform3D;
    }
    | { kind: "sprite"; material: Material3D; strays?: Strays; transform?: Transform3D }
    | {
        kind: "model";
        src: string;
        animation?: readonly ModelAnimation3D[];
        /** What is different in the file's own materials, by mesh or material name. */
        parts?: MaterialParts3D;
        misfits?: Readonly<Record<string, unknown>>;
        strays?: Strays;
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
        strays?: Strays;
        transform?: Transform3D;
    }
    | {
        kind: "volume";
        width: number;
        height: number;
        depth: number;
        material: VolumeMaterial3D;
        strays?: Strays;
        transform?: Transform3D;
    }
    | ScatterOp3D;

/** Op kinds that put something in the scene; shared with `Scene3D` (this list plus `push`/`pop`/`light`/`camera`) so "is anything drawn here" has one definition. */
/** @internal */
export const DRAWABLE_KINDS: ReadonlySet<string> = new Set([
    "mesh", "light", "instances", "points", "line", "sprite", "model", "particles", "volume", "scatter",
]);

/**
 * What a mesh is made of, beside its shape and in the same words as a {@link parts part}.
 *
 *   g3.box({ width: 2, fill: "red", roughness: 0.3, coat: { roughness: 0.05 } })
 */
export interface MaterialShorthand3D extends MaterialBasics3D, MaterialBesideFill3D {
    /** The same as a value of its own, to share or keep: `Mat.lit({ … })`. What it states wins over what is beside it, a group whole; a material of another kind (`Mat.shader(…)`, `Mat.normal()`) over them all. */
    material?: Material3D;
    /** What is different on a named part of the mesh: a box has `right`, `left`, `top`, `bottom`, `front` and `back`. */
    parts?: MaterialPartsInput3D;
    /** A surface written in WGSL. Wins over the six; a {@link material} of another kind wins over it. */
    surface?: MaterialSurface3D;
}

/** What of a material goes beside a mesh's `fill`. A mesh's `visible` is its own. */
export type MaterialBesideFill3D = Omit<MaterialOptions3D, "opacity" | "visible">;

/** A WGSL surface as a shorthand holds it: the program and what it reads. */
export interface MaterialSurface3D extends Omit<ShaderOptions3D, "textures"> {
    source: string;
    textures?: ShaderOptions3D["textures"] | readonly { readonly name: string; readonly src: string }[];
}

/** Transform + material shorthand, accepted by every geometry sugar method. */
export type MeshShorthand3D = Transform3D & MaterialShorthand3D;

const TRANSFORM_KEYS = [
    "position", "rotation", "quaternion", "scale", "lookAt", "on",
    "visible", "shadow", "renderOrder",
] as const;

/** @internal */
export const BASIC_KEYS = ["fill", "roughness", "metalness", "opacity", "emission", "emissionStrength"] as const;

/** Every key that is not a shape's own. */
const MESH_KEYS: ReadonlySet<string> = new Set([...TRANSFORM_KEYS, ...BASIC_KEYS, "material", "parts", "surface"]);

/** What a WGSL surface keeps of the shorthand: everything else is the program's. */
const SURFACE_KEYS = ["wireframe", "faces", "blend", "mirror", "lighting", ...Object.keys(SURFACE_OVER) as SurfaceOver3D[]] as const;

const NOTHING: ReadonlySet<string> = new Set();

/** The words each call takes that is not a mesh's, beside those that place it. */
const LINE_WORDS: ReadonlySet<string> = new Set(["points", "geometry", "closed", "segments", "joined", "stroke", "material", "opacity", ...TRANSFORM_KEYS]);
const POINTS_WORDS: ReadonlySet<string> = new Set(["fill", "material", "opacity", ...TRANSFORM_KEYS]);
const SPRITE_WORDS = POINTS_WORDS;
const MODEL_WORDS: ReadonlySet<string> = new Set(["src", "animation", "parts", ...TRANSFORM_KEYS]);
const PARTICLES_WORDS: ReadonlySet<string> = new Set(["count", "material", "geometry", "from", "sort", "soft", "indirect", ...TRANSFORM_KEYS]);
const VOLUME_WORDS: ReadonlySet<string> = new Set(["width", "height", "depth", "material", ...TRANSFORM_KEYS]);
/** What a mesh has no word for and `instances` does. */
const INSTANCES_WORDS: ReadonlySet<string> = new Set(["instances", "colors"]);

/** What of `options` neither a mesh nor what else `takes` words has: left out, and told by whoever draws it. */
function straysOf(what: string, options: object, takes: ReadonlySet<string> = NOTHING): Strays | undefined {
    let out: Record<string, string> | undefined;
    for (const key in options) {
        if (MESH_KEYS.has(key) || BESIDE_FILL.has(key) || takes.has(key) || (options as Record<string, unknown>)[key] === undefined) continue;
        (out ??= {})[key] = `${what} has no \`${key}\`: ${Object.hasOwn(MOVED_FROM_MESH, key) ? MOVED_FROM_MESH[key] : guess(key, takes, true)}`;
    }
    return out;
}

/** The same for what is not a mesh, and has the words it `takes` and no more. */
function othersOf(what: string, options: object, takes: ReadonlySet<string>): { strays: Strays } | undefined {
    let out: Record<string, string> | undefined;
    for (const key in options) {
        if (takes.has(key) || (options as Record<string, unknown>)[key] === undefined) continue;
        (out ??= {})[key] = `${what} has no \`${key}\`: ${guess(key, takes, false)}`;
    }
    return strayed(out);
}

/** Whether a list has a copy with `on`, which is asked of each list once. */
const standers = new WeakMap<object, boolean>();

/** With what to write for copies that are to stand on something, which only the whole set can. */
function standing(places: Instances3DInput, strays: Strays | undefined): Strays | undefined {
    if (isFlat3D(places)) return strays;
    let stands = standers.get(places);
    if (stands === undefined) standers.set(places, (stands = places.some((t) => t?.on !== undefined)));
    if (!stands) return strays;
    return { ...strays, on: "A copy in `instances` has no `on`: it stays at its `position`. Use `scatter` to lay many on a surface, a `mesh` with `on` for each of a few, or `on` beside `instances` for the whole set." };
}

/** Stops a call written as the engine took it before 2.0: its shape, then its material, then where it stands. */
function oneObject(call: string, count: number, options: object | undefined, write: string): void {
    const material = typeof (options as { type?: unknown } | undefined)?.type === "string";
    if (count > 2 || material) throw new TypeError(`\`${call}\` takes one object now: write \`g.${call}(geometry, { ${write} })\`.`);
}

/** Stops a call that places what it draws inside a `transform`. */
function noTransform(what: string, options: object, beside: string): void {
    if ((options as { transform?: unknown }).transform !== undefined) throw new TypeError(`${what} has no \`transform\`: write \`position\`, \`rotation\` and \`scale\` beside ${beside}.`);
}

const guesses = new WeakMap<ReadonlySet<string>, Map<string, string>>();
function guess(key: string, takes: ReadonlySet<string>, mesh: boolean): string {
    let known = guesses.get(takes);
    if (!known) guesses.set(takes, (known = new Map()));
    let out = known.get(key);
    if (out === undefined) {
        known.set(key, (out = writeInstead3D(key, mesh ? [...MESH_KEYS, ...BESIDE_FILL, ...takes] : takes, "check its spelling.")));
    }
    return out;
}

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
 * Builds the material a shorthand bag describes. Exported because `Mesh3D` desugars the same bag from its props, so a
 * node and a builder call paint alike.
 *
 * @internal
 */
export function resolveMaterialShorthand3D(source: MaterialShorthand3D): Material3D {
    const { material, surface } = source;
    // One of a kind there isn't is drawn as the mesh is, and said.
    if (material && !isLitMaterial3D(material) && materialKindIssue3D(material.type) === undefined) return material;

    if (surface !== undefined && surface !== null && surface.source?.trim()) {
        const own: Record<string, unknown> = {};
        if (source.opacity !== undefined) own.opacity = source.opacity;
        for (const key of SURFACE_KEYS) {
            const value = (material as MaterialOptions3D | undefined)?.[key] ?? source[key];
            if (value !== undefined && isBesideFill(key, value)) own[key] = value;
        }
        const textures = Array.isArray(surface.textures)
            ? Object.fromEntries(surface.textures.filter((t) => t.name && t.src).map((t) => [t.name, t.src]))
            : (surface.textures as ShaderOptions3D["textures"]);
        return { type: "surface", ...own, ...shaderSource3D("surface", surface.source, { uniforms: surface.uniforms, textures, buffers: surface.buffers }) } as Material3D;
    }

    const out: Record<string, unknown> = { type: "lit" };
    for (const key of BASIC_KEYS) if (source[key] !== undefined) out[key] = source[key];
    for (const key in source) {
        const value = (source as Record<string, unknown>)[key];
        if (value !== undefined && isBesideFill(key, value)) out[key] = value;
    }
    // Given alone, it is the very one: shared, it is worked out once.
    if (material?.type === "lit" && Object.keys(out).length === 1) return material;
    return layMaterial3D(out as LitMaterial3D, (material ?? {}) as LitMaterial3D);
}

/** What a cloud of points is made of: a points material, or its colour and picture as a mesh's `fill` says them. */
export interface PointsShorthand3D {
    /** The dots' colour, or the picture each is drawn as. */
    fill?: Fill3D;
    opacity?: number;
    /** `Mat.points({ size, … })`, or a surface of your own. It wins over what is beside it. */
    material?: Material3D;
}

/** @internal A points material: the given one, or the fill's colour and picture with what a point cloud reads. */
export function resolvePointsMaterial3D({ fill, opacity, material }: PointsShorthand3D): Material3D {
    if (material !== undefined && !isLitMaterial3D(material)) return material;
    const paint = resolveFill3D(fill);
    return {
        type: "points",
        ...(paint.color !== undefined && { color: paint.color }),
        ...(paint.map !== undefined && { map: paint.map }),
        ...(opacity !== undefined && { opacity }),
        ...(material?.blend !== undefined && { blend: material.blend }),
    } as Material3D;
}

const STANCE_KEYS = ["size", "turn", "tilt", "upright", "sink", "colors", "colorVariation"] as const satisfies readonly (keyof ScatterStance3D)[];

const THING_KEYS = ["geometry", "src", "share", ...STANCE_KEYS] as const;
const THING_WORDS: ReadonlySet<string> = new Set(THING_KEYS);
const strayed = (strays: Strays | undefined) => (strays ? { strays } : undefined);

/** @internal What of a thing is recorded: its material as a mesh's, and how it stands. */
export function scatteredThing(thing: ScatterThing3D): ScatteredThing3D {
    const own: Record<string, unknown> = {};
    for (const key of THING_KEYS) if (thing[key] !== undefined) own[key] = thing[key];
    return { ...own, material: resolveMaterialShorthand3D(thing), ...checkedParts(thing.parts), ...strayed(straysOf("A thing to scatter", thing, THING_WORDS)) };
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
 * "structural" on `MaterialCommon3D` switch the shader rather than tween.
 */
export class Graphics3D {
    private _ops: Graphics3DOp[] = [];

    /** How many of the ops were looked at, and whether those are plain meshes. */
    private _looked = 0;
    private _bare = true;

    /** Whether it is all plain colours on forms, which read no picture and no GPU program. @internal */
    bare(): boolean {
        for (; this._looked < this._ops.length; this._looked++) {
            const op = this._ops[this._looked];
            this._bare &&= (op.kind === "mesh" || op.kind === "instances") && op.parts === undefined && (op.geometry.type === "solid" || op.geometry.type === "buffer") && isLitMaterial3D(op.material) && isBasicLit(op.material);
        }
        return this._bare;
    }

    /** What is drawn so far, whatever is added to this after. @internal */
    _asDrawn(): Graphics3D {
        const out = new Graphics3D();
        out._ops = this._ops.slice();
        return out;
    }

    private record(op: Graphics3DOp): void {
        this._ops.push(op);
    }

    /**
     * Records a mesh of any geometry: what it is made of and where it stands, in one object.
     *
     *   g.mesh(solid, { fill: "red", parts: { lid: { fill: "white" } }, position: [0, 1, 0] })
     */
    mesh(geometry: Geometry3D, options: MeshShorthand3D = {}): this {
        oneObject("mesh", arguments.length, options, "material, position: [0, 1, 0]");
        noTransform("A mesh", options, "its `fill` or `material`");
        return this.shaped(geometry, options);
    }

    /** @internal What `mesh` was called when it was given its material and its place apart. */
    shape(..._old: never[]): never {
        throw new TypeError("Graphics3D has no `shape` any more: it is `mesh`, with the same options.");
    }

    /** `takes` are the words `options` may have for the shape itself. */
    private shaped(geometry: Geometry3D, options: MeshShorthand3D, takes: ReadonlySet<string> = NOTHING): this {
        const strays = straysOf("A mesh", options, takes);
        this.record({
            kind: "mesh",
            geometry,
            material: resolveMaterialShorthand3D(options),
            ...checkedParts(options.parts),
            transform: pickTransform(options),
            ...strayed(strays),
        });
        return this;
    }

    private made(op: string, options: object): this {
        const takes = shapeWords(op);
        return this.shaped(shape(op, options, takes), options, takes);
    }

    box(options: BoxShape3D & MeshShorthand3D = {}): this {
        return this.made("box", options);
    }
    sphere(options: SphereShape3D & MeshShorthand3D = {}): this {
        return this.made("sphere", options);
    }
    plane(options: PlaneShape3D & MeshShorthand3D = {}): this {
        return this.made("plane", options);
    }
    cylinder(options: CylinderShape3D & MeshShorthand3D = {}): this {
        return this.made("cylinder", options);
    }
    cone(options: ConeShape3D & MeshShorthand3D = {}): this {
        return this.made("cone", options);
    }
    torus(options: TorusShape3D & MeshShorthand3D = {}): this {
        return this.made("torus", options);
    }
    torusKnot(options: TorusKnotShape3D & MeshShorthand3D = {}): this {
        return this.made("torusKnot", options);
    }
    circle(options: CircleShape3D & MeshShorthand3D = {}): this {
        return this.made("circle", options);
    }
    ring(options: RingShape3D & MeshShorthand3D = {}): this {
        return this.made("ring", options);
    }
    capsule(options: CapsuleShape3D & MeshShorthand3D = {}): this {
        return this.made("capsule", options);
    }
    polyhedron(options: PolyhedronShape3D & MeshShorthand3D = {}): this {
        return this.made("polyhedron", options);
    }
    extrude(options: ExtrudeShape3D & MeshShorthand3D): this {
        return this.made("extrude", options);
    }
    lathe(options: LatheShape3D & MeshShorthand3D): this {
        return this.made("lathe", options);
    }
    tube(options: TubeShape3D & MeshShorthand3D): this {
        return this.made("tube", options);
    }

    /** @internal Says that the mesh recorded last is there for a part of what the node around it draws, so that a part nothing has is told of. */
    about(part: string): this {
        const last = this._ops[this._ops.length - 1];
        if (part !== "" && last?.kind === "mesh") last.about = part;
        return this;
    }

    /**
     * Records many copies of one geometry in a single draw call, for thousands of objects where a `mesh` per copy
     * wouldn't keep up. The rest is a mesh's, and places all of them together.
     *
     *   g.instances(bolt, { instances: places, material: steel })
     *   g.instances(fish, { instances: { positions, rotations }, material: scales })
     */
    instances(geometry: Geometry3D, options: MeshShorthand3D & {
        /** Where each copy stands: a list, or flat arrays where thousands move. The same arrays are taken to hold the same places: give new ones when they change. */
        instances: Instances3DInput;
        /** A colour for each copy, which its material's is multiplied by. */
        colors?: readonly Color[];
    }): this {
        oneObject("instances", arguments.length, options, "instances: places, material");
        const wrong = instancesIssue3D(options?.instances);
        if (wrong) throw new TypeError(wrong);
        noTransform("A set of instances", options, "`instances`");
        this.record({
            kind: "instances",
            geometry,
            material: resolveMaterialShorthand3D(options),
            ...checkedParts(options.parts),
            instances: options.instances,
            colors: options.colors,
            transform: pickTransform(options),
            ...strayed(standing(options.instances, straysOf("A set of instances", options, INSTANCES_WORDS))),
        });
        return this;
    }

    /**
     * Scatters copies of one thing or several over a surface: grass, pebbles, leaves, rivets, books. `on` is the surface (a
     * solid, a mesh, `Geo.model(…)`), placed as a mesh of it would be; without one, what the node around this one draws.
     *
     *   g.scatter({ on: ground, things: { geometry: Geo.grass(), fill: "#5f7a3e" }, density: 60, size: [0.7, 1.2], wind: 0.3 })
     *
     * A scatter is worked out once and stays on the GPU: `grow`, `wind` and the camera cost nothing to change, and anything
     * else only the working out.
     */
    scatter(options: ScatterOptions3D & {
        on?: Geometry3D;
        /** Only this part of the surface. */
        part?: string;
        things: ScatterThing3D | readonly ScatterThing3D[];
    } & Omit<Transform3D, "on">): this {
        const { on, part, things, ...rest } = options;
        const own: Record<string, unknown> = {}, scattered = (Array.isArray(things) ? things : [things]).filter((t) => t !== undefined && t !== null).map(scatteredThing);
        rememberScatter3D(scattered, options);
        for (const key in rest) if (!(TRANSFORM_KEYS as readonly string[]).includes(key)) own[key] = rest[key as keyof typeof rest];
        this.record({
            kind: "scatter",
            ...(on && { on }),
            ...(part && { part }),
            things: scattered,
            options: own as ScatterOptions3D,
            transform: pickTransform(rest),
        });
        return this;
    }

    /** Records a point cloud, one dot for each vertex of `geometry`: `.points(stars, { fill: "white", position: [0, 1, 0] })`. */
    points(geometry: Geometry3D, options: PointsShorthand3D & Transform3D = {}): this {
        oneObject("points", arguments.length, options, "material, position: [0, 1, 0]");
        noTransform("A cloud of points", options, "its `fill` or `material`");
        this.record({
            kind: "points",
            geometry,
            material: resolvePointsMaterial3D(options),
            transform: pickTransform(options),
            ...othersOf("A cloud of points", options, POINTS_WORDS),
        });
        return this;
    }

    /** Records a line from explicit `points` or a `geometry` (typically `Geo.edges(...)`). `closed` joins the last point to the first; `segments` treats points as start/end pairs, the form `Geo.edges(...)` produces, each a line of its own unless `joined` has those that meet go on from one another. How thick it is, its caps, joins and dashes are its `stroke`'s, whatever its `material`. */
    line(options: {
        points?: readonly Vector3Input[];
        geometry?: Geometry3D;
        material?: Material3D;
        closed?: boolean;
        segments?: boolean;
        joined?: boolean;
        stroke?: LineStroke3D;
        opacity?: number;
    } & Transform3D): this {
        const { points, geometry, material, closed, segments, joined, stroke, opacity } = options;
        noTransform("A line", options, "`points`");

        if (!points && !geometry) {
            throw new Error("Graphics3D.line() needs either `points` or `geometry`.");
        }

        const { shape, strays } = lineShape3D(stroke, material);
        const all = { ...othersOf("A line", options, LINE_WORDS)?.strays, ...strays };

        this.record({
            kind: "line",
            geometry: geometry ?? lineBuffer(points!),
            material: material ?? lineMaterial3D(stroke?.fill, opacity),
            mode: segments ? "segments" : closed ? "loop" : "strip",
            ...(segments && joined && { joined: true as const }),
            shape,
            transform: pickTransform(options),
            ...(Object.keys(all).length > 0 && { strays: all }),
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
            ...othersOf("A sprite", options, SPRITE_WORDS),
        });
        return this;
    }

    /** Records a loaded model. **glTF/GLB only**: any other format resolves to an empty slot and draws nothing (in development the first warns). Baked animation is sampled by explicit `time`, so a model stays frame-identical under scrubbing. */
    model(options: {
        src: string;
        animation?: ModelAnimation3D | readonly ModelAnimation3D[];
        /** What is different in the file's own materials, by mesh or material name. */
        parts?: MaterialPartsInput3D;
    } & Transform3D): this {
        const { src, animation, parts } = options;
        this.record({
            kind: "model",
            src,
            animation: animation === undefined
                ? undefined
                : Array.isArray(animation) ? animation : [animation as ModelAnimation3D],
            ...checkedParts(parts),
            transform: pickTransform(options),
            ...othersOf("A model", options, MODEL_WORDS),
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
    } & Transform3D): this {
        const { count, material, geometry, from, sort, soft, indirect } = options;
        noTransform("A set of particles", options, "`count`");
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
            transform: pickTransform(options),
            ...othersOf("A set of particles", options, PARTICLES_WORDS),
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
            ...othersOf("A volume", options, VOLUME_WORDS),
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

/** The buffer each points array was last flattened into. */
const lineBuffers = new WeakMap<readonly Vector3Input[], Float32Array>();

/** `points` as a line's buffer. The same array with the same values gets the same buffer back, so an unchanged line uploads once; values are checked, so an in-place change still lands. */
function lineBuffer(points: readonly Vector3Input[]): BufferGeometry3D {
    let kept = lineBuffers.get(points);
    if (!kept || !holds(kept, points)) lineBuffers.set(points, (kept = flattenPoints(points)));
    return { type: "buffer", position: kept };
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
