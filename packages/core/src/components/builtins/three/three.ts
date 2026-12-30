import type { Color } from "@/attributes/shape/fill/color/parser";
import type { Stroke } from "@/attributes/shape/stroke/stroke";
import { lerpFill3D, type Fill3D } from "@/render3d/fill3d";
import type { Geometry3D } from "@/render3d/geometry";
import { Solid } from "@/render3d/solid/solid";
import type { Bevel3D, BoxShape3D, CapsuleShape3D, CircleShape3D, ConeShape3D, CylinderShape3D, ExtrudeShape3D, LatheShape3D, PlaneShape3D, PolyhedronShape3D, RingShape3D, SphereShape3D, TorusKnotShape3D, TorusShape3D, TubeShape3D } from "@/render3d/solid/steps";
import { Graphics3D, type LineStroke3D, type MaterialBesideFill3D, type MaterialParts3D, type MaterialShorthand3D, type ModelAnimation3D } from "@/render3d/graphics3d";
import type { Material3D } from "@/render3d/material";
import { lerpParts3D } from "@/render3d/material-lit";
import type { ScatterMask3D, ScatterOptions3D, ScatterRange3D, ScatterThing3D, ScatterWind3D } from "@/render3d/scatter";
import type { Segments3D } from "@/render3d/segments";
import type { Transform3D } from "@/render3d/transform";
import type { Vector3Input } from "@/render3d/vector3";
import type { NodeOf, Type } from "@/components/factory/api";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import * as Material from "@/components/modules/material";
import type { StageShader3D } from "@/components/modules/shader3d";
import * as Paint3D from "@/components/modules/paint3d";
import { choice, defined, optional, optionalBoolean, optionalExtent, optionalNumber, optionalNumeric, optionalPath, optionalPoints } from "@/components/modules/three-entries";
import type { Vector2 } from "@/attributes/layout/vector2";
import { resolveVector3 } from "@/render3d/vector3";
import type { Node3DProps } from "@/components/trees/three/node3d";

const SCATTER_KEYS = ["density", "count", "seed", "size", "turn", "tilt", "upright", "sink", "colors", "colorVariation", "slope", "height", "mask", "edge", "spacing", "clumps", "grow", "wind", "along", "every"] as const satisfies readonly (keyof ScatterOptions3D)[];

/** The 3D tree: groups, meshes, other drawables, lights, camera, fog and environment. */

export const Group3D = component3d({ key: "group3d" });
export type Group3D = NodeOf<typeof Group3D>;

const mesh = { geometry: optional<Geometry3D>(), ...Material.state };

export const Mesh3D = component3d({
    key: "mesh3d",
    state: mesh,
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => ctx.draw(Material.mesh(s, s.geometry)),
});
export type Mesh3D = NodeOf<typeof Mesh3D>;

const size = () => optionalNumber({ min: 0, step: 0.1 });
/** A size along the axis its key names, which may fill the parent's inside box. */
const extent = () => optionalExtent({ min: 0, step: 0.1 });
const angle = () => optionalNumber({ step: 1, unit: "°" });
const segments = () => optionalNumeric<Segments3D>({ min: 1, step: 1 });
const sweep = { startAngle: angle(), sweep: angle() };
const SWEEP_KEYS = ["startAngle", "sweep"] as const;

/**
 * A mesh of one shape: `keys` are the entries `make` takes. A round one that says no `segments` takes `smooth`, twice a
 * solid's own, as it is what a picture is of rather than one of many parts, and its outline shows its corners.
 */
function shape3d<const K extends string, const S extends Record<string, Type<unknown>>>(
    key: K, make: (o: never) => Solid, own: S, keys: readonly string[], smooth?: Segments3D,
) {
    return component3d({
        key,
        state: { ...mesh, ...own },
        commands: Material.commands,
        removed: Material.removed,
        render: (ctx, s) => ctx.draw(Material.mesh(s as never, make({ ...(smooth !== undefined && { segments: smooth }), ...defined<object>(s, keys) } as never))),
    });
}

type BoxCorners3D = { cornerStyle?: "rounded" | "angled" };

/** A box's `"angled"` corners are its sharp ones bevelled flat, since the mesher only rounds. */
function box({ cornerStyle, ...o }: BoxShape3D & BoxCorners3D): Solid {
    if (cornerStyle !== "angled" || !o.cornerRadius) return Solid.box(o);
    const { cornerRadius, ...sharp } = o;
    const half = Math.min(o.width ?? 1, o.height ?? 1, o.depth ?? 1) / 2;
    return Solid.box(sharp).bevel({ width: Math.min(cornerRadius, half * 0.999), segments: 1, profile: 0 });
}

export const Box3D = shape3d("box3d", box, {
    width: extent(), height: extent(), depth: extent(),
    cornerRadius: optionalNumber({ min: 0, step: 0.01 }), cornerStyle: choice<"rounded" | "angled" | undefined>(undefined, ["rounded", "angled"]), segments: segments(),
}, ["width", "height", "depth", "cornerRadius", "cornerStyle", "segments"]);
export type Box3D = NodeOf<typeof Box3D>;

export const Sphere3D = shape3d("sphere3d", Solid.sphere, {
    radius: optionalNumeric<number | readonly [number, number, number]>({ min: 0, step: 0.1 }),
    segments: segments(), capped: optionalBoolean(), ...sweep,
    startLatitude: angle(), latitudeSweep: angle(),
}, ["radius", "segments", "capped", "startLatitude", "latitudeSweep", ...SWEEP_KEYS], [64, 32]);
export type Sphere3D = NodeOf<typeof Sphere3D>;

export const Plane3D = shape3d("plane3d", Solid.plane, {
    width: extent(), height: extent(), segments: segments(),
}, ["width", "height", "segments"]);
export type Plane3D = NodeOf<typeof Plane3D>;

export const Cylinder3D = shape3d("cylinder3d", Solid.cylinder, {
    radius: optionalNumeric<number | readonly [number, number]>({ min: 0, step: 0.1 }), height: size(),
    segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "height", "segments", "capped", ...SWEEP_KEYS], 64);
export type Cylinder3D = NodeOf<typeof Cylinder3D>;

export const Cone3D = shape3d("cone3d", Solid.cone, {
    radius: size(), height: size(), segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "height", "segments", "capped", ...SWEEP_KEYS], 64);
export type Cone3D = NodeOf<typeof Cone3D>;

export const Torus3D = shape3d("torus3d", Solid.torus, {
    radius: size(), thickness: optionalNumber({ min: 0, step: 0.05 }), segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "thickness", "segments", "capped", ...SWEEP_KEYS], [32, 96]);
export type Torus3D = NodeOf<typeof Torus3D>;

/** @deprecated Use a `tube3d` along points of the knot. Remove in 3.0.0. */
export const TorusKnot3D = shape3d("torus-knot3d", Solid.torusKnot, {
    radius: size(), thickness: optionalNumber({ min: 0, step: 0.05 }), segments: segments(),
    windings: optionalNumeric<readonly [number, number]>({ min: 1, step: 1 }),
}, ["radius", "thickness", "segments", "windings"]);
export type TorusKnot3D = NodeOf<typeof TorusKnot3D>;

export const Circle3D = shape3d("circle3d", Solid.circle, {
    radius: size(), segments: segments(), ...sweep,
}, ["radius", "segments", ...SWEEP_KEYS], 64);
export type Circle3D = NodeOf<typeof Circle3D>;

export const Ring3D = shape3d("ring3d", Solid.ring, {
    radius: size(), innerRadius: size(), segments: segments(), ...sweep,
}, ["radius", "innerRadius", "segments", ...SWEEP_KEYS], 64);
export type Ring3D = NodeOf<typeof Ring3D>;

export const Capsule3D = shape3d("capsule3d", Solid.capsule, {
    radius: size(), height: size(), segments: segments(),
}, ["radius", "height", "segments"], [64, 16]);
export type Capsule3D = NodeOf<typeof Capsule3D>;

export const Polyhedron3D = component3d({
    key: "polyhedron3d",
    state: { ...mesh, shape: Types.oneOf(["tetrahedron", "octahedron", "icosahedron", "dodecahedron"] as const, { default: "icosahedron" }), radius: size(), segments: optionalNumeric<Segments3D>({ min: 0, step: 1 }) },
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => ctx.draw(Material.mesh(s, Solid.polyhedron(defined(s, ["shape", "radius", "segments"])))),
});
export type Polyhedron3D = NodeOf<typeof Polyhedron3D>;

/** A 2D outline swept into a solid `depth` deep; a path with no outline draws nothing. */
export const Extrude3D = component3d({
    key: "extrude3d",
    state: {
        ...mesh, path: optionalPath(), depth: optionalNumber({ min: 0, step: 0.05 }), segments: segments(),
        bevel: optionalNumeric<number | Bevel3D>({ min: 0, step: 0.01 }),
    },
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => {
        if (typeof s.path === "string" ? s.path.trim() === "" : !s.path) return;
        ctx.draw(Material.mesh(s, Solid.extrude(defined(s, ["path", "depth", "segments", "bevel"]))));
    },
});
export type Extrude3D = NodeOf<typeof Extrude3D>;

/** A profile of `{ x, y }` points (`x` the radius, `y` the height) turned about the vertical axis. */
export const Lathe3D = component3d({
    key: "lathe3d",
    state: { ...mesh, points: optionalPoints<Vector2 | Vector3Input>("vector2"), smooth: optionalBoolean(), segments: segments(), capped: optionalBoolean(), ...sweep },
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => {
        if ((s.points?.length ?? 0) < 2) return;
        const points = s.points!.map((p) => {
            const { x, y } = resolveVector3(p as Vector3Input);
            return [x, y] as const;
        });
        ctx.draw(Material.mesh(s, Solid.lathe({ ...defined<object>(s, ["smooth", "segments", "capped", ...SWEEP_KEYS]), points })));
    },
});
export type Lathe3D = NodeOf<typeof Lathe3D>;

/** A round line of `radius` through `points`; `[first, last]` makes it thinner toward one end. */
export const Tube3D = component3d({
    key: "tube3d",
    state: { ...mesh, points: optionalPoints<Vector3Input>("vector3"), radius: optionalNumeric<number | readonly [number, number]>({ min: 0, step: 0.1 }), segments: segments(), closed: optionalBoolean(), capped: optionalBoolean() },
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => {
        if ((s.points?.length ?? 0) < 2) return;
        ctx.draw(Material.mesh(s, Solid.tube(defined(s, ["points", "radius", "segments", "closed", "capped"]))));
    },
});
export type Tube3D = NodeOf<typeof Tube3D>;

export const Instances3D = component3d({
    key: "instances3d",
    state: { ...mesh, instances: optional<readonly Transform3D[]>(), colors: optional<readonly Color[]>() },
    commands: Material.commands,
    removed: Material.removed,
    render: (ctx, s) => {
        if (!s.geometry || !s.instances?.length) return;
        const { material, parts } = Material.laid(s, s.geometry);
        ctx.draw(new Graphics3D().instances(s.geometry, { instances: s.instances, colors: s.colors, material, parts }));
    },
});
export type Instances3D = NodeOf<typeof Instances3D>;

const metres = (o: { min?: number; step?: number } = {}) => optionalNumber({ step: 0.01, unit: "m", ...o });
const share = () => optionalNumber({ min: 0, max: 1, step: 0.01 });

/** Copies of `things` over a surface: `on`, or what the node around it draws. */
export const Scatter3D = component3d({
    key: "scatter3d",
    state: {
        on: optional<Geometry3D>(),
        part: "",
        things: optional<ScatterThing3D | readonly ScatterThing3D[]>(),
        density: optionalNumber({ min: 0, step: 1 }),
        count: optionalNumber({ min: 0, step: 1 }),
        seed: Types.number(1, { step: 1 }),
        size: optionalNumeric<ScatterRange3D>({ min: 0, step: 0.05 }),
        turn: optionalNumber({ min: 0, max: 360, step: 1, unit: "°" }),
        tilt: optionalNumber({ min: 0, max: 180, step: 1, unit: "°" }),
        upright: share(),
        sink: metres(),
        colors: optional<readonly Color[]>(),
        colorVariation: share(),
        slope: optionalNumeric<ScatterRange3D>({ min: 0, max: 180, step: 1, unit: "°" }),
        height: optional<readonly [number, number]>(),
        mask: optional<ScatterMask3D | readonly ScatterMask3D[]>(),
        edge: metres({ min: 0 }),
        spacing: metres(),
        clumps: optionalNumeric<NonNullable<ScatterOptions3D["clumps"]>>({ min: 0, max: 1, step: 0.01 }),
        grow: Types.number(1, { min: 0, max: 1, step: 0.01 }),
        wind: optionalNumeric<number | ScatterWind3D>({ min: 0, max: 1, step: 0.01 }),
        along: optionalPoints<Vector3Input>("vector3"),
        every: metres({ min: 0 }),
    },
    render: (ctx, s) => {
        if (!s.things) return;
        ctx.draw(new Graphics3D().scatter({ on: s.on, part: s.part, things: s.things, ...defined<ScatterOptions3D>(s, SCATTER_KEYS) }));
    },
});
export type Scatter3D = NodeOf<typeof Scatter3D>;

export const Points3D = component3d({
    key: "points3d",
    state: mesh,
    removed: Material.removed,
    render: (ctx, s) => {
        if (s.geometry) ctx.draw(new Graphics3D().points(s.geometry, { material: Material.points(s) }));
    },
});
export type Points3D = NodeOf<typeof Points3D>;

/** Consecutive points as segments (pairs of them with `pairs`), and the last back to the first when `closed`. */
function lineSegments(points: readonly Vector3Input[], closed: boolean, pairs: boolean): Paint3D.Segment3D[] {
    const at = points.map((p): Paint3D.Vec3 => {
        const v = resolveVector3(p);
        return [v.x, v.y, v.z];
    });
    const out: Paint3D.Segment3D[] = [];
    for (let i = 0; i + 1 < at.length; i += pairs ? 2 : 1) out.push([at[i], at[i + 1]]);
    if (closed && !pairs && at.length > 2) out.push([at[at.length - 1], at[0]]);
    return out;
}

/** The first solid colour a stroke's layers name: what a line drawn from a geometry takes. */
function strokeColor(stroke: readonly { readonly fill: readonly unknown[] }[]): Color | undefined {
    for (const layer of stroke) {
        for (const fill of layer.fill) {
            if ((fill as { type?: string }).type === "solid") return (fill as { color: Color }).color;
        }
    }
    return undefined;
}

/** A polyline through `points`, painted with `stroke` as a 3D component's lines are; a `geometry` or `material` draws it as a GPU line instead. */
export const Line3D = component3d({
    key: "line3d",
    state: {
        points: optionalPoints<Vector3Input>("vector3"),
        geometry: optional<Geometry3D>(),
        closed: Types.custom(false),
        segments: Types.custom(false),
        stroke: Paint3D.state.stroke,
        opacity: optionalNumber({ min: 0, max: 1, step: 0.01 }),
        material: optional<Material3D>(),
    },
    defaults: { stroke: { fill: "#ffffff", weight: 20 } },
    commands: { strokeTo: Paint3D.commands.strokeTo },
    render: (ctx, s) => {
        if (s.geometry || s.material) {
            if (!s.geometry && !s.points?.length) return;
            const color = strokeColor(s.stroke);
            const stroke: LineStroke3D | undefined = color === undefined ? undefined : { fill: color };
            ctx.draw(new Graphics3D().line({
                points: s.geometry ? undefined : s.points, geometry: s.geometry, closed: s.closed, segments: s.segments,
                stroke, opacity: s.opacity, material: s.material,
            }));
            return;
        }
        if ((s.points?.length ?? 0) < 2) return;
        ctx.draw(Paint3D.lines(new Graphics3D(), s.stroke, lineSegments(s.points!, s.closed, s.segments)));
    },
});
export type Line3D = NodeOf<typeof Line3D>;

export const Sprite3D = component3d({
    key: "sprite3d",
    state: {
        fill: Types.custom<Fill3D | undefined>(undefined, { lerp: lerpFill3D as never, kind: "fills" }),
        opacity: optionalNumber({ min: 0, max: 1, step: 0.01 }),
        material: optional<Material3D>(),
    },
    render: (ctx, s) => ctx.draw(new Graphics3D().sprite({ fill: s.fill as Fill3D, opacity: s.opacity, material: s.material })),
});
export type Sprite3D = NodeOf<typeof Sprite3D>;

export const Model3D = component3d({
    key: "model3d",
    state: {
        src: optional<string>(),
        animation: optional<readonly ModelAnimation3D[] | ModelAnimation3D>(),
        parts: Types.custom<MaterialParts3D | undefined>(undefined, { lerp: (from, to, t) => lerpParts3D(from, to, t), kind: "materialParts3d" }),
        /** One clip as two flat entries, read where `animation` says nothing: its name, or its index as a string (the first while a time is given), and the moment in it, in seconds. */
        clip: "",
        clipTime: Types.number(0, { step: 0.1, unit: "s" }),
    },
    commands: { playTo: { args: ["clipTime"] } },
    removed: { override: "it is now `parts`, by the same names." },
    render: (ctx, s) => {
        if (!s.src) return;
        const posed = s.clip.trim() !== "" || s.clipTime !== 0;
        const animation = s.animation ?? (posed ? { clip: modelClip(s.clip), time: s.clipTime } : undefined);
        ctx.draw(new Graphics3D().model({ src: s.src, animation, parts: s.parts }));
    },
});
export type Model3D = NodeOf<typeof Model3D>;

/**
 * A loaded model with its animation as two flat entries, `clip` (a name, or the index as a string; empty is the
 * first) and `clipTime` (seconds), since the timeline tweens a number but `Model3D.animation` is a list of records.
 * Still sampled at an explicit time, so seeking and playing give the same pose. Before a file is picked it draws an
 * unlit wireframe unit box, as a node recording no geometry has no box to pick or outline. Not registered: an
 * editor's node, not document API.
 */
export const ModelView3D = component3d({
    key: "modelView3d",
    state: {
        src: optional<string>(),
        animation: optional<readonly ModelAnimation3D[] | ModelAnimation3D>(),
        parts: Types.custom<MaterialParts3D | undefined>(undefined, { lerp: (from, to, t) => lerpParts3D(from, to, t), kind: "materialParts3d" }),
        clip: "",
        clipTime: 0,
    },
    render: (ctx, s) => {
        if (!s.src) {
            ctx.draw(new Graphics3D().box({
                width: 1, height: 1, depth: 1,
                fill: "#6b7280", opacity: 0.7, material: { shading: "unlit", wireframe: true },
            }));
            return;
        }
        ctx.draw(new Graphics3D().model({ src: s.src, animation: { clip: modelClip(s.clip), time: s.clipTime }, parts: s.parts }));
    },
});
export type ModelView3D = NodeOf<typeof ModelView3D>;

/** A clip name, or a whole number as an index (`"0"` is the first clip, not one named `0`), or unset when empty. */
function modelClip(clip: string): string | number | undefined {
    const trimmed = clip.trim();
    if (trimmed === "") return undefined;
    const index = Number(trimmed);
    return Number.isInteger(index) && index >= 0 ? index : trimmed;
}

// What code building a 3D node names its props as.

export type Group3DProps = Node3DProps;

/** What a mesh is made of, as node props: what the `Graphics3D` methods take, each tweenable, so `Box3D({ fill: "red" })` and `g3.box({ fill: "red" })` describe the same mesh. */
export interface Material3DProps extends Omit<Required<Omit<MaterialShorthand3D, keyof MaterialBesideFill3D>>, "emission" | "material" | "parts" | "surface"> {
    emission: MaterialShorthand3D["emission"];
    material: MaterialShorthand3D["material"];
    parts: MaterialShorthand3D["parts"];
    /** A surface written in WGSL; wins over the six values beside it. */
    surface: StageShader3D | undefined;
}

export interface Mesh3DProps extends Node3DProps, Partial<Material3DProps>, MaterialBesideFill3D {
    /** The geometry to draw. Set directly, or built from a geometry component's entries. */
    geometry: Geometry3D;
}

export interface Box3DProps extends Mesh3DProps, Partial<BoxShape3D> { }

export interface Sphere3DProps extends Mesh3DProps, Partial<SphereShape3D> { }

export interface Plane3DProps extends Mesh3DProps, Partial<PlaneShape3D> { }

export interface Cylinder3DProps extends Mesh3DProps, Partial<CylinderShape3D> { }

export interface Cone3DProps extends Mesh3DProps, Partial<ConeShape3D> { }

export interface Torus3DProps extends Mesh3DProps, Partial<TorusShape3D> { }

export interface TorusKnot3DProps extends Mesh3DProps, Partial<TorusKnotShape3D> { }

export interface Circle3DProps extends Mesh3DProps, Partial<CircleShape3D> { }

export interface Ring3DProps extends Mesh3DProps, Partial<RingShape3D> { }

export interface Capsule3DProps extends Mesh3DProps, Partial<CapsuleShape3D> { }

export interface Polyhedron3DProps extends Mesh3DProps, Partial<PolyhedronShape3D> { }

export interface Extrude3DProps extends Mesh3DProps, Partial<ExtrudeShape3D> { }

export interface Lathe3DProps extends Mesh3DProps, Partial<Omit<LatheShape3D, "points">> {
    /** The profile: `x` is the radius, `y` the height. */
    points: readonly (Vector2 | Vector3Input)[];
}

export interface Tube3DProps extends Mesh3DProps, Partial<TubeShape3D> { }

export interface Instances3DProps extends Mesh3DProps {
    /** Per-instance placement. Its length drives the instance count. */
    instances: readonly Transform3D[];
    /** Per-instance tint. Needs a material that reads instance colour. */
    colors: readonly Color[] | undefined;
}

export interface Scatter3DProps extends Node3DProps, ScatterOptions3D {
    /** The surface the copies stand on, in this node's own space. Unset, what the node around this one draws. */
    on: Geometry3D | undefined;
    /** Only this part of the surface. */
    part: string;
    /** What is scattered: one thing, or several by their `share`. */
    things: ScatterThing3D | readonly ScatterThing3D[];
}

export type Points3DProps = Mesh3DProps;

export interface Line3DProps extends Node3DProps {
    /** The polyline's vertices. Give this or {@link geometry}, not both. */
    points: readonly Vector3Input[];
    /** An explicit geometry to draw the lines of (`Geo.edges(...)` for a wireframe outline); wins over {@link points}. */
    geometry: Geometry3D;
    closed: boolean;
    segments: boolean;
    /** A paint, as a 2D stroke: each layer's weight and dash in millimetres. */
    stroke: Stroke;
    opacity: number | undefined;
    material: Material3D | undefined;
}

export interface Sprite3DProps extends Node3DProps {
    /** What the billboard shows — the same value a 2D `fill` takes. */
    fill: Fill3D;
    opacity: number | undefined;
    material: Material3D | undefined;
}

export interface Model3DProps extends Node3DProps {
    /** Path to a glTF/GLB file. Only glTF loads: any other format draws nothing and is an issue. */
    src: string;
    /** Baked animation clips, each sampled at an **explicit** time so a model is identical whether played forward or scrubbed to. */
    animation: readonly ModelAnimation3D[] | ModelAnimation3D | undefined;
    /** What is different in the file's own materials, by mesh or material name. */
    parts: MaterialParts3D | undefined;
    /** One clip by name, or by its index as a string. Read where `animation` says nothing. */
    clip: string;
    /** The moment in {@link clip}, in seconds. */
    clipTime: number;
}
