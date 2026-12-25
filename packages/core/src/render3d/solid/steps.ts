import type { PathData } from "@/render/descriptors/path";
import type { PathBuilder } from "@/render/descriptors/path-builder";
import type { Segments3D } from "../segments";
import type { Vector3Input } from "../vector3";
import type { Solid } from "./solid";

/** What each step of a {@link Solid} takes, in the words of the recipe the modeler reads. Lengths are metres and angles degrees. */

export type SolidAxis = "x" | "y" | "z";
type Pair = readonly [number, number];

/** How a texture lies on a surface: `"shape"` is each shape's own, `size` how many units one tile covers, `axis` what a plane faces or a cylinder stands on. */
export type SolidUv =
    | "shape" | "box" | "plane" | "cylinder"
    | { map: "shape" | "box" | "plane" | "cylinder"; axis?: SolidAxis; size?: number | Pair };

/** What every step takes. It is scaled and mirrored first, then turned, then moved. */
export interface SolidStepOptions {
    position?: Vector3Input;
    /** Degrees about each axis. */
    rotation?: Vector3Input;
    scale?: Vector3Input;
    /** Flips it across this axis. */
    mirror?: SolidAxis;
    /** The name `parts` gives a material to. The innermost name wins. */
    part?: string;
    uv?: SolidUv;
    /** Smooth over edges that turn by less than so many degrees. Unset, as the shape has it. */
    crease?: number;
    /** What an issue calls this step. */
    name?: string;
}

/** Part names by the faces a step makes. */
export type SolidFaces<Face extends string> = { readonly [K in Face]?: string };

/** What every shape takes. */
export interface SolidShapeOptions<Face extends string> extends SolidStepOptions {
    faces?: SolidFaces<Face>;
}

/** A partial turn: `startAngle` and `sweep` in degrees, as 2D's `Ellipse` says them. */
export interface Sweep3D {
    /** Default 0. */
    startAngle?: number;
    /** Default 360. */
    sweep?: number;
}

interface Capped {
    /** Close the ends. An open shape can't be cut or joined. Default true. */
    capped?: boolean;
}

/** Centred on the origin. Every size of every shape is 1 unless it says otherwise. */
export interface BoxShape3D {
    width?: number;
    height?: number;
    depth?: number;
    /** Rounds every edge and corner. */
    cornerRadius?: number;
    /** Divides the faces along `[x, y, z]`. Default 1. */
    segments?: Segments3D;
}

export interface SphereShape3D extends Sweep3D, Capped {
    /** A number, or `[x, y, z]` for an ellipsoid. */
    radius?: number | readonly [number, number, number];
    /** `[around, down]`. Default `[32, 16]`. */
    segments?: Segments3D;
    /** Degrees down from the top. Default 0. */
    startLatitude?: number;
    /** Default 180. */
    latitudeSweep?: number;
}

/** Stands on y. */
export interface CylinderShape3D extends Sweep3D, Capped {
    /** A number, or `[top, bottom]`. */
    radius?: number | Pair;
    height?: number;
    /** `[around, up]`; one number counts around. Default `[32, 1]`. */
    segments?: Segments3D;
}

/** Stands on y, its point up. */
export interface ConeShape3D extends Sweep3D, Capped {
    radius?: number;
    height?: number;
    /** `[around, up]`; one number counts around. Default `[32, 1]`. */
    segments?: Segments3D;
}

/** Faces z. */
export interface TorusShape3D extends Sweep3D, Capped {
    /** From the middle to the centre of the ring itself. */
    radius?: number;
    /** The radius of the ring itself; past `radius` it stays just below it. Default 0.4. */
    thickness?: number;
    /** `[across, around]`. Default `[16, 48]`. */
    segments?: Segments3D;
}

export interface TorusKnotShape3D {
    radius?: number;
    /** Default 0.4. */
    thickness?: number;
    /** `[along, across]`. Default `[64, 8]`. */
    segments?: Segments3D;
    /** How often it goes around the axis, and around the ring, in whole turns. Default `[2, 3]`. */
    windings?: Pair;
}

export interface CapsuleShape3D {
    /** Default 0.5. */
    radius?: number;
    /** Without the round ends: from end to end it is twice the radius longer. */
    height?: number;
    /** `[around, down an end]`. Default `[16, 8]`. */
    segments?: Segments3D;
}

export interface PolyhedronShape3D {
    /** Default `"icosahedron"`. */
    shape?: "tetrahedron" | "octahedron" | "icosahedron" | "dodecahedron";
    radius?: number;
    /** How often each face is divided. Default 0. */
    segments?: Segments3D;
}

/** A flat rectangle facing z. Flat shapes can be grouped, or made solid with `solidify`. */
export interface PlaneShape3D {
    width?: number;
    height?: number;
    segments?: Segments3D;
}

/** A flat disc facing z. */
export interface CircleShape3D extends Sweep3D {
    radius?: number;
    /** Default 32. */
    segments?: Segments3D;
}

/** A flat disc with a hole, facing z. */
export interface RingShape3D extends Sweep3D {
    radius?: number;
    /** Default 0.5. */
    innerRadius?: number;
    /** `[around, across]`; one number counts around. Default `[32, 1]`. */
    segments?: Segments3D;
}

/** A profile turned about y. */
export interface LatheShape3D extends Sweep3D, Capped {
    /** `[distance from the axis, height]` each, from one end to the other. A profile that starts and ends on the axis is solid.
     *  It looks round where it turns by less than 75 degrees, and has an edge where it turns by more or a point is given twice. */
    points: readonly (Pair | { readonly x: number; readonly y: number })[];
    /** A curve through the points; a point given twice is still a corner. */
    smooth?: boolean;
    /** `[around, from one point to the next]`; one number counts around. Default 32 around, and 8 between where it is smooth. */
    segments?: Segments3D;
}

/** A round line through points in space. */
export interface TubeShape3D extends Capped {
    points: readonly Vector3Input[];
    /** A number, or `[at its first point, at its last]`: a leg, a horn, a branch; 0 is a point. One radius for each point is a sculpture's tube. */
    radius?: number | Pair;
    /** It then has one radius. */
    closed?: boolean;
    /** `[from one point to the next, around]`. Default `[8, 8]`. */
    segments?: Segments3D;
}

/** Rounds an extrusion's rims outward: `size` out from the outline and `thickness` past each end. */
export interface Bevel3D {
    /** Default 0.1. */
    size?: number;
    /** Default twice the size. */
    thickness?: number;
    offset?: number;
    /** Default 3. */
    segments?: number;
}

/** A flat outline, from z 0 to `depth`. */
export interface ExtrudeShape3D {
    path: SolidPath;
    depth?: number;
    /** Steps for each curve of a drawn path (`PathData`). Default 12. */
    segments?: Segments3D;
    /** A rim that goes outward; a number is its size. To round edges inward, use the `bevel` step. */
    bevel?: number | Bevel3D;
}

/** A flat outline moved along a line in space. */
export interface SweepShape3D extends Capped {
    path: SolidPath;
    points: readonly Vector3Input[];
    smooth?: boolean;
    closed?: boolean;
    /** From one point to the next. Default 8 where the line is smooth, else 1. */
    segments?: number;
    /** Degrees from one end to the other. */
    twist?: number;
    /** Its size at the far end; 0 is a point. Default 1. */
    endScale?: number;
    /** The path's y stays as near to up as the line allows. */
    upright?: boolean;
}

/** An outline at its place in a loft, facing along z. One of size 0 is a point. */
export interface SolidSection extends Pick<SolidStepOptions, "position" | "rotation" | "scale"> {
    path: SolidPath;
}

/** A skin over two or more outlines. */
export interface LoftShape3D extends Capped {
    sections: readonly SolidSection[];
    smooth?: boolean;
    /** From one section to the next. Default 8 where it is smooth, else 1. */
    segments?: number;
}

/** Letters as an outline, centred on the origin, as the `Text` node shapes them. */
export interface SolidText {
    text: string;
    /** In metres. Default 1. */
    fontSize?: number;
    fontFamily?: string;
    fontWeight?: number;
    italic?: boolean;
    letterSpacing?: number;
}

export type SolidOutline =
    | readonly Pair[]
    | { points: readonly Pair[]; smooth?: boolean; segments?: number }
    | { circle: number | Pair; segments?: number }
    | { rect: Pair; cornerRadius?: number; segments?: number }
    | SolidText;

/** A flat drawing, y up: points, a circle, a rounded rectangle, letters, a 2D path, or a list of those where one inside another is a hole. */
export type SolidPath = SolidOutline | PathData | PathBuilder | readonly (SolidOutline | PathData | PathBuilder)[];

export interface SolidJoinOptions extends SolidStepOptions {
    /** Copies that touch become one solid. Default true; `false` is quicker. */
    join?: boolean;
}

export interface SolidMirrorOptions extends SolidJoinOptions {
    axis: SolidAxis;
    /** Where the mirror stands along the axis. Default 0. */
    offset?: number;
}

export interface SolidArrayOptions extends SolidJoinOptions {
    count: number;
    /** From one copy to the next. */
    step: Vector3Input;
    /** The middle of the row, and not the first copy, stands where the solid did. */
    centered?: boolean;
}

export interface SolidRadialOptions extends SolidJoinOptions, Sweep3D {
    count: number;
    /** Default `"y"`. */
    axis?: SolidAxis;
    /** The last copy stands at the end of the sweep. */
    ends?: boolean;
    /** How much higher each copy is than the one before. */
    rise?: number;
}

export interface SolidAlongOptions extends SolidJoinOptions {
    points: readonly Vector3Input[];
    count: number;
    smooth?: boolean;
    closed?: boolean;
    /** `"upright"` turns z along the path and keeps y up, `"path"` follows it all the way. Default `"upright"`. */
    align?: "upright" | "path" | "none";
}

type OnParts = string | readonly string[];

export interface SolidBevelOptions extends SolidStepOptions {
    /** How far from the edge it begins. */
    width: number;
    /** Default 3. */
    segments?: number;
    /** From 0, flat, to 1, round. Default 1. */
    profile?: number;
    /** Takes edges that turn by more than this many degrees. Default 30. */
    angle?: number;
    edges?: "convex" | "concave";
    /** Only edges at these parts. */
    on?: OnParts;
    /** Only edges with one of these parts on each side. */
    between?: Pair2<string>;
    faces?: SolidFaces<"bevel">;
}
type Pair2<T> = readonly [T, T];

export interface SolidInsetOptions extends SolidStepOptions {
    /** Of the rim that stays. */
    width: number;
    /** How far the face steps in; below 0 it stands out. */
    depth: number;
    on?: OnParts;
    /** Only faces that look this way. */
    facing?: Vector3Input;
    faces?: SolidFaces<"inset" | "rim">;
}

export interface SolidShellOptions extends SolidStepOptions {
    thickness: number;
    /** Parts whose faces are left out, so one can look in. */
    open?: OnParts;
    faces?: SolidFaces<"inside">;
}

export interface SolidifyOptions extends SolidStepOptions {
    thickness: number;
    /** Where the surface lies in it. Default `"middle"`. */
    side?: "middle" | "front" | "back";
    faces?: SolidFaces<"back" | "rim">;
}

export interface SolidSubdivideOptions extends SolidStepOptions {
    /** Default 1, up to 6. */
    levels?: number;
    /** `false` only makes more triangles. */
    smooth?: boolean;
    /** Edges that turn by more than this many degrees stay. Default 180. */
    sharp?: number;
}

/** What `bend`, `twist` and `taper` share: they work about the axis through the origin, from `from` to `to` along it. */
interface Along {
    /** Default `"y"`. */
    axis?: SolidAxis;
    from?: number;
    to?: number;
}

export interface SolidBendOptions extends SolidStepOptions, Along {
    angle: number;
    /** Default `"x"`. */
    towards?: SolidAxis;
}

export interface SolidTwistOptions extends SolidStepOptions, Along {
    angle: number;
}

export interface SolidTaperOptions extends SolidStepOptions, Along {
    /** How wide the far end becomes: a number, or one for each of the other two axes. */
    factor: number | Pair;
}

export interface SolidDisplaceOptions extends SolidStepOptions {
    /** Soft, rock and bark, or pebbles. */
    noise: "value" | "ridged" | "cellular";
    /** Of one lump. */
    size: number;
    /** How far it moves at most. */
    amount: number;
    seed?: number;
    octaves?: number;
    /** How small the triangles get. Default a sixth of `size`. */
    detail?: number;
    on?: OnParts;
    /** Only above, or below, this height. */
    above?: number;
    below?: number;
    /** Only slopes between these, in degrees; 0 faces up. */
    slope?: Pair;
    /** Over what length a mask ends. */
    fade?: number;
}

export interface SolidSimplifyOptions extends SolidStepOptions {
    /** How many to keep at most. */
    triangles?: number;
    /** How far the surface may move. */
    error?: number;
}

export interface SolidCutawayOptions {
    /** The plane stands across this axis. Default `"x"`. */
    axis?: SolidAxis;
    /** Where along it. Default 0. */
    at?: number;
    /** Take away the lower side instead of the upper one. */
    flip?: boolean;
    /** The part name of the faces it cuts open. Default `"cut"`. */
    part?: string;
}

/** One step as the modeler reads it. Another step is meant by its name. */
export interface SolidStepData {
    readonly op: string;
    readonly [field: string]: unknown;
}

/** A solid as plain JSON: named steps, of which `root` is the finished one. */
export interface SolidRecipe {
    readonly v: 1;
    readonly root: string;
    readonly nodes: Readonly<Record<string, SolidStepData>>;
    /** The radius in which each corner's wear and dirt are measured. */
    readonly wear?: number;
    /** Shares of the triangles for simpler versions farther away. */
    readonly levels?: readonly number[];
}

/** {@link SolidRecipe} as a geometry, which a document may hold in place of a {@link Solid}. */
export interface SolidData3D extends SolidRecipe {
    readonly type: "solid";
}

/** A solid, or a list with holes in it: `door && frame` may stand among others. */
export type SolidArg = Solid | null | undefined | false | readonly SolidArg[];
