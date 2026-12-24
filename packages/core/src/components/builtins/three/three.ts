import type { Color } from "@/attributes/shape/fill/color/parser";
import type { Stroke } from "@/attributes/shape/stroke/stroke";
import { lerpFill3D, type Fill3D } from "@/render3d/fill3d";
import type { Geometry3D } from "@/render3d/geometry";
import { Solid } from "@/render3d/solid/solid";
import type { Bevel3D, BoxShape3D, CapsuleShape3D, CircleShape3D, ConeShape3D, CylinderShape3D, ExtrudeShape3D, LatheShape3D, PlaneShape3D, PolyhedronShape3D, RingShape3D, SphereShape3D, TorusKnotShape3D, TorusShape3D, TubeShape3D } from "@/render3d/solid/steps";
import { Graphics3D, type LineStroke3D, type MaterialParts3D, type ModelAnimation3D } from "@/render3d/graphics3d";
import type { Material3D, Shading3D } from "@/render3d/material";
import type { MaterialLayer3D } from "@/render3d/material-layers";
import type { Segments3D } from "@/render3d/segments";
import type { Transform3D, Blend3D, Faces3D } from "@/render3d/transform";
import type { Vector3Input } from "@/render3d/vector3";
import type { NodeOf, Type } from "@/components/factory/api";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import * as Material from "@/components/modules/material";
import type { StageShader3D } from "@/components/modules/shader3d";
import * as Paint3D from "@/components/modules/paint3d";
import { defined, optional, optionalBoolean, optionalExtent, optionalNumber, optionalNumeric, optionalPath, optionalPoints } from "@/components/modules/three-entries";
import type { Vector2 } from "@/attributes/layout/vector2";
import { resolveVector3 } from "@/render3d/vector3";
import type { Node3DProps } from "@/components/trees/three/node3d";
import type { Texture3D } from "@/render3d/texture";

/** The 3D tree: groups, meshes, other drawables, lights, camera, fog and environment. */

export const Group3D = component3d({ key: "group3d" });
export type Group3D = NodeOf<typeof Group3D>;

const mesh = { geometry: optional<Geometry3D>(), ...Material.state };

export const Mesh3D = component3d({
    key: "mesh3d",
    state: mesh,
    commands: Material.commands,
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

/** A mesh of one shape: `keys` are the entries `make` takes. */
function shape3d<const K extends string, const S extends Record<string, Type<unknown>>>(
    key: K, make: (o: never) => Solid, own: S, keys: readonly string[],
) {
    return component3d({
        key,
        state: { ...mesh, ...own },
        commands: Material.commands,
        render: (ctx, s) => ctx.draw(Material.mesh(s as never, make(defined<never>(s, keys)))),
    });
}

export const Box3D = shape3d("box3d", Solid.box, {
    width: extent(), height: extent(), depth: extent(),
    cornerRadius: optionalNumber({ min: 0, step: 0.01 }), segments: segments(),
}, ["width", "height", "depth", "cornerRadius", "segments"]);
export type Box3D = NodeOf<typeof Box3D>;

export const Sphere3D = shape3d("sphere3d", Solid.sphere, {
    radius: optionalNumeric<number | readonly [number, number, number]>({ min: 0, step: 0.1 }),
    segments: segments(), capped: optionalBoolean(), ...sweep,
    startLatitude: angle(), latitudeSweep: angle(),
}, ["radius", "segments", "capped", "startLatitude", "latitudeSweep", ...SWEEP_KEYS]);
export type Sphere3D = NodeOf<typeof Sphere3D>;

export const Plane3D = shape3d("plane3d", Solid.plane, {
    width: extent(), height: extent(), segments: segments(),
}, ["width", "height", "segments"]);
export type Plane3D = NodeOf<typeof Plane3D>;

export const Cylinder3D = shape3d("cylinder3d", Solid.cylinder, {
    radius: optionalNumeric<number | readonly [number, number]>({ min: 0, step: 0.1 }), height: size(),
    segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "height", "segments", "capped", ...SWEEP_KEYS]);
export type Cylinder3D = NodeOf<typeof Cylinder3D>;

export const Cone3D = shape3d("cone3d", Solid.cone, {
    radius: size(), height: size(), segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "height", "segments", "capped", ...SWEEP_KEYS]);
export type Cone3D = NodeOf<typeof Cone3D>;

export const Torus3D = shape3d("torus3d", Solid.torus, {
    radius: size(), thickness: optionalNumber({ min: 0, step: 0.05 }), segments: segments(), capped: optionalBoolean(), ...sweep,
}, ["radius", "thickness", "segments", "capped", ...SWEEP_KEYS]);
export type Torus3D = NodeOf<typeof Torus3D>;

export const TorusKnot3D = shape3d("torus-knot3d", Solid.torusKnot, {
    radius: size(), thickness: optionalNumber({ min: 0, step: 0.05 }), segments: segments(),
    windings: optionalNumeric<readonly [number, number]>({ min: 1, step: 1 }),
}, ["radius", "thickness", "segments", "windings"]);
export type TorusKnot3D = NodeOf<typeof TorusKnot3D>;

export const Circle3D = shape3d("circle3d", Solid.circle, {
    radius: size(), segments: segments(), ...sweep,
}, ["radius", "segments", ...SWEEP_KEYS]);
export type Circle3D = NodeOf<typeof Circle3D>;

export const Ring3D = shape3d("ring3d", Solid.ring, {
    radius: size(), innerRadius: size(), segments: segments(), ...sweep,
}, ["radius", "innerRadius", "segments", ...SWEEP_KEYS]);
export type Ring3D = NodeOf<typeof Ring3D>;

export const Capsule3D = shape3d("capsule3d", Solid.capsule, {
    radius: size(), height: size(), segments: segments(),
}, ["radius", "height", "segments"]);
export type Capsule3D = NodeOf<typeof Capsule3D>;

export const Polyhedron3D = component3d({
    key: "polyhedron3d",
    state: { ...mesh, shape: Types.oneOf(["tetrahedron", "octahedron", "icosahedron", "dodecahedron"] as const, { default: "icosahedron" }), radius: size(), segments: optionalNumeric<Segments3D>({ min: 0, step: 1 }) },
    commands: Material.commands,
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

/** A round cross-section `radius` wide swept along `points`. */
export const Tube3D = component3d({
    key: "tube3d",
    state: { ...mesh, points: optionalPoints<Vector3Input>("vector3"), radius: size(), segments: segments(), closed: optionalBoolean(), capped: optionalBoolean() },
    commands: Material.commands,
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
    render: (ctx, s) => {
        if (!s.geometry || !s.instances?.length) return;
        ctx.draw(new Graphics3D().instances(s.geometry, Material.single(s), s.instances, { colors: s.colors, parts: s.parts }));
    },
});
export type Instances3D = NodeOf<typeof Instances3D>;

export const Points3D = component3d({
    key: "points3d",
    state: mesh,
    render: (ctx, s) => {
        if (s.geometry) ctx.draw(new Graphics3D().points(s.geometry, Material.points(s)));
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
        override: optional<Readonly<Record<string, Material3D>>>(),
        /** One clip as two flat entries, read where `animation` says nothing: its name, or its index as a string (the first while a time is given), and the moment in it, in seconds. */
        clip: "",
        clipTime: Types.number(0, { step: 0.1, unit: "s" }),
    },
    commands: { playTo: { args: ["clipTime"] } },
    render: (ctx, s) => {
        if (!s.src) return;
        const posed = s.clip.trim() !== "" || s.clipTime !== 0;
        const animation = s.animation ?? (posed ? { clip: modelClip(s.clip), time: s.clipTime } : undefined);
        ctx.draw(new Graphics3D().model({ src: s.src, animation, override: s.override }));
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
        override: optional<Readonly<Record<string, Material3D>>>(),
        clip: "",
        clipTime: 0,
    },
    render: (ctx, s) => {
        if (!s.src) {
            ctx.draw(new Graphics3D().box({
                width: 1, height: 1, depth: 1,
                material: { type: "basic", color: "#6b7280", wireframe: true, transparent: true, opacity: 0.7 },
            }));
            return;
        }
        ctx.draw(new Graphics3D().model({ src: s.src, animation: { clip: modelClip(s.clip), time: s.clipTime }, override: s.override }));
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

/** The material shorthand as node props: exactly the keys {@link MaterialShorthand3D} promotes onto `Graphics3D` sugar methods, so `Box3D({ fill: "red" })` and `g3.box({ fill: "red" })` describe the same mesh, and each is tweenable. Renderer knobs (`depthWrite`, `alphaTest`, ...) live only on a `Mat.*` descriptor passed through {@link material}; `transparent` is derived; texture slots are fills. */
export interface Material3DProps {
    /** A full descriptor (or an array, for multi-material). Wins over the rest. */
    material: Material3D | readonly Material3D[] | undefined;
    /** What is different on a named part of the geometry, by that name. */
    parts: MaterialParts3D | undefined;
    /** What the surface is made of — the same value a 2D `fill` takes. */
    fill: Fill3D;
    opacity: number;
    roughness: number;
    metalness: number;
    emission: Color | undefined;
    emissionStrength: number;
    normalMap: Texture3D | undefined;
    roughnessMap: Texture3D | undefined;
    metalnessMap: Texture3D | undefined;
    aoMap: Texture3D | undefined;
    alphaMap: Texture3D | undefined;
    envMapIntensity: number;
    /** Reflect the scene in this flat surface's plane, 0–1: a glossy floor, blurred by `roughness`. */
    mirror: number;
    /** How high above the plane a `mirror`'s reflection fades out, in world units. */
    mirrorFade: number;
    /** Partial changes painted over the surface (dirt, wear, smudges), topmost first, at most 8; the rest of these props are the base they change. */
    layers: readonly MaterialLayer3D[] | undefined;
    wireframe: boolean;
    /** Facet or smooth shading. Default `"smooth"`. */
    shading: Shading3D;
    /** Which faces to rasterize. Default `"front"`. */
    faces: Faces3D;
    vertexColors: boolean;
    blend: Blend3D;
    /** Shade with an unlit `basic` material instead of `standard`. */
    unlit: boolean;
    /** Banded cel shading instead of `standard`. */
    toon: boolean;
    /** Light through the surface, as glass: `transmissionDepth` deep, bent by `ior`, coloured by `tint`. */
    transmission: number;
    transmissionDepth: number;
    ior: number;
    tint: Color | undefined;
    /** A second, glossy layer over the surface. */
    clearcoat: number;
    clearcoatRoughness: number;
    /** A soft sheen at grazing angles in this colour, as cloth or velvet; unset is none. */
    sheen: Color | undefined;
    sheenRoughness: number;
    /** Highlights stretched along u, as brushed metal; `anisotropyMap` sets the direction per pixel. */
    anisotropy: number;
    anisotropyRotation: number;
    anisotropyMap: Texture3D | undefined;
    /** Thin-film colours, as a soap bubble: a film `iridescenceThicknessMin` to `…Max` nanometres thick. */
    iridescence: number;
    iridescenceIOR: number;
    iridescenceThicknessMin: number;
    iridescenceThicknessMax: number;
    iridescenceThicknessMap: Texture3D | undefined;
    /** Moves vertices along their normals by the map's value times `displacementScale`, plus `displacementBias`. */
    displacementMap: Texture3D | undefined;
    displacementScale: number;
    displacementBias: number;
    /** A surface written in WGSL; wins over every entry but `material`. */
    surface: StageShader3D | undefined;
}

export interface Mesh3DProps extends Node3DProps, Partial<Material3DProps> {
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

export type Points3DProps = Mesh3DProps;

export interface Line3DProps extends Node3DProps {
    /** The polyline's vertices. Give this or {@link geometry}, not both. */
    points: readonly Vector3Input[];
    /** An explicit geometry to draw the lines of (`Geo.edges(...)` for a wireframe outline); wins over {@link points}. */
    geometry: Geometry3D;
    closed: boolean;
    segments: boolean;
    /** A paint, as a 2D stroke: each layer's weight and dash in thousandths of a scene unit. */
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
    /** Path to a glTF/GLB file. **Only glTF/GLB loads**; any other format (an OBJ included) resolves to an empty slot and draws nothing. */
    src: string;
    /** Baked animation clips, each sampled at an **explicit** time so a model is identical whether played forward or scrubbed to. */
    animation: readonly ModelAnimation3D[] | ModelAnimation3D | undefined;
    /** Replace materials on the loaded graph, keyed by mesh or material name. */
    override: Readonly<Record<string, Material3D>> | undefined;
    /** One clip by name, or by its index as a string. Read where `animation` says nothing. */
    clip: string;
    /** The moment in {@link clip}, in seconds. */
    clipTime: number;
}
