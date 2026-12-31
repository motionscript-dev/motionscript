import type { Mask3D } from "../masks";
import type { Vector3Input } from "../vector3";
import { pathField } from "./outline";
import { flatPoint, vectorField } from "./shapes";
import type { SolidAxis, SolidPath, SolidStepOptions } from "./steps";

type Pair = readonly [number, number];
type Triple = readonly [number, number, number];

/** What every edit of a {@link SculptShape3D} takes. It is scaled and mirrored first, then turned, then moved. */
export interface SculptEditOptions {
    /** What it is, such as `"left ear"`: an issue calls it that. */
    name?: string;
    position?: Vector3Input;
    /** Degrees about each axis. */
    rotation?: Vector3Input;
    scale?: Vector3Input;
    mirror?: SolidAxis;
    /** The name `parts` gives a material to. Work on the surface gives it to what it touches. */
    part?: string;
    /** Laid on the surface as it is by then, seen from that side: two numbers of a place are read off a picture, and the third is how far it stands out.
     *  `"nearest"` lays it on the nearest place, for what runs around a form. Each of a line's points is laid on by itself. */
    onto?: "front" | "back" | "left" | "right" | "top" | "bottom" | "nearest";
    /** With `onto`: the name of the form it is laid on, whatever stands in front of that by then. */
    of?: string;
    /** With `onto`: turns its z out of the surface. A stamp does so by itself. */
    align?: boolean;
    /** Only here, and not on the other side of `symmetry`. */
    once?: boolean;
    /** How long triangles are around it. Unset, as its size asks for. */
    detail?: number;
}

export interface SculptFormOptions extends SculptEditOptions {
    /** `"carve"` takes it away, `"keep"` leaves only what lies inside it. Default `"add"`. */
    mode?: "add" | "carve" | "keep";
    /** The radius of the ball that would just roll along the seam; 0 is a sharp edge. Unset, what the sculpture says, as far as it suits the form. */
    blend?: number;
}

/** A smooth line and how wide it is. */
export interface SculptLine {
    points: readonly Vector3Input[];
    /** For all points, or one for each. */
    radius: number | readonly number[];
    closed?: boolean;
}

/** Where some work is done: a ball or an egg at `position`, or along a line. */
export type SculptPlace =
    | { radius: number | Triple; points?: undefined; closed?: undefined }
    | (SculptLine & { position?: undefined });

/** Where one copy of a stamp goes, before the edit's own place. */
export interface SculptStampPlace {
    position?: Vector3Input;
    /** Degrees about each axis. The last turns it on the surface. */
    rotation?: Vector3Input;
    /** Of its height too. */
    scale?: Vector3Input;
    mirror?: SolidAxis;
}

interface Soft {
    /** How much of the radius it fades over, from 0 to 1. Default 1. */
    soft?: number;
}

interface Masked {
    /** Where on the surface as the forms before it leave it, with the masks a material's layers have: `Mask.edges({ width: 0.03 })`, `Mask.creases()`, `Mask.top()`, `Mask.bottom()`, `Mask.noise({ scale: 5 })`. With a list or a place too, all of them have to say so. `rotation` turns which way is up for `top`. */
    mask?: Mask3D | readonly Mask3D[] | null;
}
interface Anywhere { radius?: undefined; points?: undefined }

/** A form that flows into what is there. */
export type SculptForm = SculptFormOptions & (
    | { op: "sphere"; /** A number, or three for an egg. */ radius: number | Triple }
    | { op: "box"; width: number; height: number; depth: number; cornerRadius?: number }
    | { op: "capsule"; /** A number, or `[top, bottom]`. */ radius: number | Pair; /** Without the round ends. */ height: number }
    | { op: "cylinder"; /** A number, or `[top, bottom]`. */ radius: number | Pair; height: number; cornerRadius?: number }
    | { op: "torus"; radius: number; thickness: number }
    | { op: "lathe"; /** `[distance from the axis, height]` each. */ points: readonly (Pair | { readonly x: number; readonly y: number })[]; smooth?: boolean }
    | { op: "extrude"; path: SolidPath; /** Half to each side. */ depth: number; cornerRadius?: number }
    | { op: "group"; /** Made by themselves, then placed as one form. */ edits: readonly SculptArg[]; symmetry?: SolidAxis }
);

/** Limbs, necks, tails, horns, lips and folds. */
export interface SculptTube extends Omit<SculptFormOptions, "blend">, SculptLine {
    op: "tube";
    /** As for any form, or `[at its first point, at its last]`. */
    blend?: number | Pair;
    /** Makes it flat: `radius` is then half its width, and this half its height. */
    thickness?: number | readonly number[];
    /** The way the flat side looks. */
    facing?: Vector3Input;
}

/** Work on the surface that is there. */
export type SculptWork =
    /** Outwards, or inwards below 0. Without a place it is the whole surface. */
    | (SculptEditOptions & Soft & Masked & { op: "inflate"; amount: number } & (SculptPlace | Anywhere))
    /** Moves what is there, for ways not much longer than its radius. */
    | (SculptEditOptions & Soft & SculptPlace & { op: "pull"; by: Vector3Input })
    /** Draws it together, up to 0.9; below 0 spreads it. */
    | (SculptEditOptions & Soft & SculptPlace & { op: "pinch"; amount: number })
    /** Shaves off all that stands out of the plane through `position`. Without a `blend` it takes the sculpture's. */
    | (SculptEditOptions & Soft & SculptPlace & { op: "flatten"; facing?: Vector3Input; blend?: number })
    /** A furrow with a round bottom, or with `crease` a sharp one; a ridge below 0. */
    | (SculptEditOptions & SculptLine & { op: "groove" | "crease"; depth: number })
    /** Evens out lumps, creases, seams and edges smaller than `amount`. Without a place it is the whole surface. */
    | (SculptEditOptions & Soft & Masked & { op: "smooth"; amount: number } & (SculptPlace | Anywhere))
    /** Without a place it is the whole surface. */
    | (SculptEditOptions & Soft & Masked & { op: "noise"; noise?: "value" | "ridged" | "cellular"; /** Of one lump. Along `points` also `[across, along]` them, for hair or bark; elsewhere `[x, y, z]`, turned by `rotation`. */ size: number | Pair | Triple; amount: number; seed?: number; octaves?: number } & (SculptPlace | Anywhere))
    /** Presses a height picture on. */
    | (SculptEditOptions & Soft & { op: "stamp"; /** Rows from the top down, each a text of digits or a list of numbers from 0 to 1. */ picture: readonly (string | readonly number[])[]; width: number; height: number; /** How far 1 stands out. */ depth: number; /** Presses it on at each of these instead of once, for scales, tiles and feathers. Where copies overlap the highest counts, where stamps of their own add up. */ places?: readonly SculptStampPlace[] | null })
    /** Changes only the part. It needs a place or a `mask`. */
    | (SculptEditOptions & Soft & Masked & { op: "paint"; part: string } & (SculptPlace | (Anywhere & { mask: Mask3D | readonly Mask3D[] })));

export type SculptEdit = SculptForm | SculptTube | SculptWork;
/** An edit, or none: `bearded && beard` may stand among others. */
export type SculptArg = SculptEdit | null | undefined | false;

/** What grows or wears: animals, people, bones, rocks, chipped stone. One closed solid out of an ordered list of edits, each done to what the ones before it made. */
export interface SculptShape3D extends SolidStepOptions {
    edits: readonly SculptArg[];
    /** Makes every edit on the other side of this axis too, but for noise over everything. */
    symmetry?: SolidAxis;
    /** How softly forms flow into each other where an edit doesn't say. */
    blend?: number;
    /** How long the side of a triangle is. Unset, by the size of the whole. */
    detail?: number;
}

type Fields = Readonly<Record<string, unknown>>;

const VECTORS: ReadonlySet<string> = new Set(["position", "rotation", "scale", "by", "facing"]);
const SIZES: ReadonlySet<string> = new Set(["radius", "thickness", "cornerRadius", "width", "height", "blend"]);
/** A change of these has a sign. */
const SIGNED: ReadonlySet<unknown> = new Set(["groove", "crease", "stamp"]);
/** Between which an ease that overshoots is held. */
const HELD: Readonly<Record<string, readonly [least: number, most: number]>> = { soft: [0, 1], octaves: [1, 8], seed: [0, 1_000_000] };

const notBelow0 = (v: unknown) => (typeof v === "number" ? Math.max(0, v) : v);

/** @internal Edits as a recipe holds them. What is none stays as it is, for the modeler to say so. */
export function sculptEdits(given: unknown): unknown {
    return Array.isArray(given) ? given.filter((e) => e !== null && e !== undefined && e !== false).map(edit) : given;
}

function edit(given: unknown): unknown {
    if (typeof given !== "object" || given === null || Array.isArray(given)) return given;
    const bag = given as Fields, out: Record<string, unknown> = {};
    for (const key in bag) {
        const v = bag[key];
        if (key === "places") {
            if (v !== undefined && v !== null) out[key] = Array.isArray(v) ? v.map(edit) : v;
        } else if (key === "mask") {
            if (v !== undefined && v !== null) out[key] = Array.isArray(v) ? v.map(mask) : mask(v);
        } else if (v !== undefined) out[key] = field(bag.op, key, v);
    }
    return out;
}

/** One that is wrong stays as it is, for the modeler to say so. */
function mask(given: unknown): unknown {
    if (typeof given !== "object" || given === null || Array.isArray(given)) return given;
    const { sized: _, ...own } = given as Fields & { sized?: number };
    const out: Record<string, unknown> = {};
    for (const key in own) {
        const v = own[key];
        if (v === undefined) continue;
        out[key] = key === "noise" ? mask(v) : key === "seed" && typeof v === "number" ? field(undefined, key, v)
            : (key === "spread" || key === "softness") && typeof v === "number" ? Math.min(1, Math.max(0, v)) : v;
    }
    return out;
}

function field(op: unknown, key: string, v: unknown): unknown {
    if (key === "edits") return sculptEdits(v);
    if (key === "path") return pathField(v as SolidPath);
    if (key === "points") return Array.isArray(v) ? v.map((p) => (op === "lathe" ? flatPoint(p) : vectorField(p))) : v;
    if (VECTORS.has(key)) return vectorField(v as Vector3Input);
    if (SIZES.has(key) || (key === "depth" && !SIGNED.has(op))) return Array.isArray(v) ? v.map(notBelow0) : notBelow0(v);
    if (typeof v !== "number") return v;
    if (key in HELD) {
        const held = Math.min(HELD[key][1], Math.max(HELD[key][0], v));
        return key === "soft" ? held : Math.floor(held + 1e-9);
    }
    return key === "amount" && op === "pinch" ? Math.min(0.9, Math.max(-1, v)) : key === "amount" && op === "smooth" ? notBelow0(v) : v;
}
