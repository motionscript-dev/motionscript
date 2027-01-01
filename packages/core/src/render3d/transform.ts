import type { MotionBlurResolved } from "@/attributes/motion/motion-blur";
import type { On3D } from "./on3d";
import type { Euler3, Quaternion, Vector3Input } from "./vector3";

/**
 * An object's relationship to shadows. Unset, it casts and receives, so a viewport's `shadows` switch is enough without
 * tagging every mesh, but for what light comes from: a surface that glows doesn't block a lamp inside it, and a sky
 * around it all blocks nothing. `true` casts whatever it is, `false` does neither, and one of the two can be said by
 * itself: `{ cast: false }` still receives.
 */
export type Shadow3D = boolean | ShadowParts3D;

export interface ShadowParts3D {
    cast?: boolean;
    receive?: boolean;
}

export function shadowCasts(mode: Shadow3D | null | undefined): boolean {
    return typeof mode === "boolean" ? mode : mode?.cast ?? true;
}

export function shadowReceives(mode: Shadow3D | null | undefined): boolean {
    return typeof mode === "boolean" ? mode : mode?.receive ?? true;
}

/** What is wrong with `value` as a `shadow`, with what to write; `undefined` where nothing is. */
export function shadowIssue3D(value: unknown): string | undefined {
    if (value === undefined || value === null || typeof value === "boolean") return undefined;
    if (typeof value === "object" && Object.entries(value).every(([key, own]) => (key === "cast" || key === "receive") && (own === undefined || typeof own === "boolean"))) return undefined;
    return `it is true, false or \`{ cast, receive }\`, each true or false, not ${JSON.stringify(value)}.`;
}

/**
 * Placement of a single 3D object; an omitted field means identity, so `{}` is a no-op. Rotation is in **degrees**
 * (matching 2D `rotation`); the renderer converts. No hand-written key: a node stamps its id on the scope it opens,
 * and a drawable is keyed by that id plus a content signature, so conditional builders reuse the right cache entry.
 */
export interface Transform3D {
    /** Position in the parent's local space. Default origin. */
    position?: Vector3Input;
    /** Euler rotation in **degrees**, applied in `order` (default `"XYZ"`); ignored when {@link quaternion} is set. */
    rotation?: Vector3Input | Euler3;
    /** Unit quaternion; wins over {@link rotation}. Use it (with `slerpQuaternion`) for tumbles where Euler would gimbal. */
    quaternion?: Quaternion;
    /** Per-axis scale; a scalar scales uniformly. Default 1. */
    scale?: Vector3Input;
    /** World-space point to orient toward, applied after {@link position}; wins over {@link rotation} and {@link quaternion}. */
    lookAt?: Vector3Input;
    /** What it stands on: it goes down from its `position` until it touches. */
    on?: On3D | null;
    /** Hide without removing (keeps the cached object alive). Default true. */
    visible?: boolean;
    /** Shadow participation; see {@link Shadow3D} for what an unset one does. */
    shadow?: Shadow3D;
    /** Draw-order override, for tuning transparent sorting. */
    renderOrder?: number;
    /**
     * Node identity, stamped by `Scene3D.begin` so the renderer caches a group against the node that opened it; never written by an author.
     *
     * @internal
     */
    key?: string;
    /** What the node's author calls it (`Node.key`), stamped with {@link key}. @internal */
    name?: string;
    /**
     * The node's seconds into its span, stamped with {@link key}: a shader's `in.time`.
     *
     * @internal
     */
    time?: number;
    /** The node's own motion blur, stamped with {@link key}. @internal */
    motionBlur?: MotionBlurResolved;
}

/** Which faces of a surface are rasterized. */
export type Faces3D = "front" | "back" | "both";

/** How a drawn colour combines with what is already in the framebuffer. */
export type Blend3D = "normal" | "additive" | "subtractive" | "multiply" | "none";
