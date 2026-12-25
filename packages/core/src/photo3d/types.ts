import type { PerspectiveCameraData3D } from "@/render3d/camera";
import type { Quaternion, Vector3 } from "@/render3d/vector3";

/** `[x, y]` from the photo's top left, y down. */
export type PhotoPixel3D = readonly [number, number];

/** A spot on the thing that can be told in a photo, and what is known of its place. */
export interface PhotoPoint3D {
    name: string;
    /** Where each photo that shows it has it, by the photo's name. */
    pixels: Readonly<Record<string, PhotoPixel3D>>;
    /** Its place in the model's units, y up: a guess unless `within` is 0. A coordinate may be `null`, and all of it left out. */
    at?: readonly [number | null, number | null, number | null];
    /** How far `at` may be off, in the same units (all of it, or by axis): 0 for exact. About an eighth of the thing's size unless given. */
    within?: number | readonly [number, number, number];
}

/** A straight edge in a photo: two spots on it, and which way it runs. */
export interface PhotoLine3D {
    from: PhotoPixel3D;
    to: PhotoPixel3D;
    /** `y` for a vertical, `x` and `z` for the model's other axes. Any other word is a direction of its own: edges with one word are parallel in the world. */
    along: string;
}

/** A round, level edge (a rim, a foot, a plate) seen as an ellipse. */
export interface PhotoCircle3D {
    /** Five spots on it at least, spread over what shows of it. */
    pixels: readonly PhotoPixel3D[];
    /** The name of the point at its middle, which need not be marked in any photo. */
    center?: string;
    radius?: number;
}

export type PhotoSide3D = "front" | "back" | "left" | "right";

export interface Photo3D {
    name: string;
    /** The size of the picture the pixels were read in. */
    width: number;
    height: number;
    /** The vertical field of view in degrees of the whole picture, where it is known. */
    fov?: number;
    /** What it is cut out of: `true` where that is not known, else the whole picture's size and where in it this one's top left is. */
    crop?: true | { width: number; height: number; x: number; y: number };
    /** About where it was taken from: `right` is from the model's +x, `front` from +z. A stage's `orbit` and `elevation` say it finer. */
    from?: PhotoSide3D | { orbit?: number; elevation?: number };
    lines?: readonly PhotoLine3D[];
    circles?: readonly PhotoCircle3D[];
}

/** What can be read off a picture without measuring. A list of names says it of all of them together. */
export type PhotoRelation3D =
    /** One is the other's mirror image across the model's middle, the plane x = 0 (`across: "z"`: z = 0). */
    | { mirrored: readonly [string, string]; across?: "x" | "z" }
    /** On that middle. */
    | { middle: readonly string[]; across?: "x" | "z" }
    /** On the ground, y = 0. */
    | { ground: readonly string[] }
    /** Straight above one another. */
    | { above: readonly string[] }
    /** At one height. */
    | { level: readonly string[] }
    | { line: readonly string[] }
    | { plane: readonly string[] }
    /** Two points this far apart, in the model's units. */
    | { distance: number; between: readonly [string, string] }
    /** The first is nearer the camera than the second, in that photo (or the only one). It tells a left from a right, which one photo's marks alone hardly do. */
    | { nearer: readonly [string, string]; photo?: string };

/** A relation, with only the names it is about, or that the photos are a turntable's. */
export type PhotoSaying3D = PhotoRelation3D | "turntable";

export interface PhotoSolveOptions3D {
    /** Cameras held level: no roll. */
    level?: boolean;
    /** One camera with one lens took them all. Of a photo that was cut, say `crop`. */
    sameLens?: boolean;
    /** One camera that stood still while the thing turned about an upright axis. Implies {@link sameLens}. */
    turntable?: boolean;
    /** Pairs of points to say the distance between, beside the pairs the relations name. */
    measure?: readonly (readonly [string, string])[];
}

/**
 * What a spot seen in one photo lies on: the ground (y = 0), the thing's middle (x = 0, where mirrored pairs mirror), a plane
 * across an axis, at a number or level with a named place (`{ z: "wall front left" }`), the plane through three named places or
 * more, as far from the camera as a named place, or so far from one.
 */
export type PhotoOn3D =
    | "ground" | "middle"
    | { x: number | string } | { y: number | string } | { z: number | string }
    | { plane: readonly string[] }
    | { beside: string }
    | { distance: number; from: string };

/**
 * Something to read off the solved photos, which moves nothing in the answer: where in space the `pixel` of one photo is, given
 * what it lies `on`, or where the photos have the place `at`. `on` may name points, and places listed before this one.
 */
export type PhotoSpot3D = { name: string; at: readonly [number, number, number] } | { name: string; photo?: string; pixel: PhotoPixel3D; on: PhotoOn3D };

export interface PhotoInput3D extends PhotoSolveOptions3D {
    photos: readonly Photo3D[];
    points: readonly PhotoPoint3D[];
    relations?: readonly PhotoRelation3D[];
    /** Names of these may stand in `measure`. */
    places?: readonly PhotoSpot3D[];
}

/** The camera that sees more than the photo holds, and which part of its picture the photo is. In pixels of the photo's scale. */
export interface PhotoFrame3D {
    width: number;
    height: number;
    x: number;
    y: number;
}

/** How far off a number may be: 9 times in 10 it is closer. `null` where nothing settles it. */
export type Within3D = number | null;

export interface PhotoCamera3D {
    photo: string;
    /** The photo's size. */
    size: { width: number; height: number };
    /** Ready for `Scene3D.camera` or a component's `ctx.camera`: position, orientation (roll included) and field of view. */
    camera: PerspectiveCameraData3D & { position: Vector3; quaternion: Quaternion; fov: number };
    /** Of a photo cut off centre: the whole picture `camera` draws, and where in it the photo is. */
    frame?: PhotoFrame3D;
    position: Vector3;
    /** Straight ahead, at the depth of the middle of the points. */
    target: Vector3;
    /** Degrees it is turned counter-clockwise about its view direction. */
    roll: number;
    /** Vertical, in degrees. */
    fov: number;
    /** The same camera as a 3D stage's props, which have no roll. */
    stage: { orbit: number; elevation: number; distance: number; target: Vector3; fov: number };
    /** In pixels, over its marks. */
    error: { mean: number; max: number };
    within: { direction: Within3D; orbit: Within3D; elevation: Within3D; roll: Within3D; fov: Within3D; distance: Within3D };
    marks: number;
}

export interface PhotoMark3D {
    photo: string;
    pixel: [number, number];
    /** Where the solved camera sees the solved place; `null` behind the camera. */
    seen: [number, number] | null;
    /** From the mark to there, in pixels: right and down. */
    off: [number, number] | null;
    /** The length of {@link off} at the point's depth, in the model's units. */
    offUnits: number | null;
    /** It was left out, because the others agree and it does not. */
    wrong: boolean;
    /** Nothing else checks it: a slip here would not show. */
    unchecked: boolean;
}

export interface PhotoPlace3D {
    name: string;
    /** In the model's units. */
    at: Vector3;
    /** How far off it may be, 9 times in 10. `null` where nothing settles it. */
    within: Within3D;
    /** What was given for it, and from there to {@link at}. */
    given: [number | null, number | null, number | null] | null;
    moved: [number, number, number] | null;
    marks: PhotoMark3D[];
    /** Where the photos in which it is not marked have it, hidden or not: those whose picture it falls into. */
    elsewhere: { photo: string; pixel: [number, number] }[];
}

/** Where a photo has a place, hidden or not. */
export interface PhotoSeen3D {
    photo: string;
    pixel: [number, number];
    /** In pixels. */
    within: Within3D;
    inside: boolean;
}

/** One of {@link PhotoInput3D.places}, worked out. */
export interface PhotoSpotPlace3D {
    name: string;
    at: Vector3;
    /** How far off it may be, 9 times in 10, if it lies on what was said: the pixel, the camera and what it lies on taken together. */
    within: Within3D;
    /** Of one read off a photo: which, and the angle in degrees between the line of sight and what it lies on. Near 0 nothing holds it. */
    photo?: string;
    slant?: number;
    seen: PhotoSeen3D[];
}

export interface PhotoSize3D {
    between: [string, string];
    distance: number;
    within: Within3D;
}

export interface PhotoSolution3D {
    cameras: PhotoCamera3D[];
    points: PhotoPlace3D[];
    /** Those that could be worked out; `warnings` says of the rest why not. */
    places: PhotoSpotPlace3D[];
    sizes: PhotoSize3D[];
    /** Radii of the circles, in the order given. */
    circles: { photo: string; center: Vector3; radius: number; within: Within3D }[];
    /** Whether anything given says how large the thing is, where its front is, and where it stands. What nothing says was chosen. */
    settled: { size: boolean; turn: boolean; place: boolean };
    /** In pixels, over all marks used. */
    error: { mean: number; max: number };
    /** Names of two points whose marks in a photo look exchanged. The answer was solved with them exchanged back. */
    swapped: { photo: string; names: [string, string] }[];
    /** The photo whose left and right look exchanged. The answer was solved with them exchanged back: of one photo, with every point's x turned round. */
    mirrored: string | null;
    /**
     * The photo that looks flipped left to right as a picture. Of two photos it can be either, so both are named. The answer
     * was solved with the first of them flipped back: its camera is of the picture flipped, its marks are as they were given.
     */
    flipped: string[];
    /** What was said and the photos speak against. The answer was solved without it. `or`: what could be the false one instead. */
    leftOut: { said: PhotoSaying3D; or: PhotoSaying3D[] }[];
    /** Relations the answer does not keep, and by how much. */
    broken: { relation: PhotoRelation3D; by: number }[];
    /** A clearly different answer that fits about as well. `exchanged`: the one with left and right marked the other way round. */
    alternative: { exchanged?: true; cameras: { photo: string; orbit: number; elevation: number; fov: number }[]; error: number } | null;
    /** The answer is too loose to build on: a view may be off by more than 8° (of several photos, against the others), a camera came out under the floor, or there is an {@link alternative}. */
    unsure: boolean;
    /** What to doubt, in words. */
    warnings: string[];
    /** What would improve the answer most, best first. */
    improve: string[];
}

export type PhotoSolveErrorCode = "INVALID_PHOTO" | "INVALID_POINT" | "INVALID_RELATION" | "TOO_FEW_POINTS" | "POINTS_ON_A_LINE" | "NO_CAMERA";

export class PhotoSolveError extends Error {
    override readonly name = "PhotoSolveError";

    constructor(readonly code: PhotoSolveErrorCode, message: string) {
        super(message);
    }
}
