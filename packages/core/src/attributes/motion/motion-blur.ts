import { lerpNumber } from "@/tween/lerp";

/** Where a smear sits along the way its object moves. */
export type MotionBlurAlignment = "behind" | "centered" | "ahead";

/** {@link MotionBlur} in full, for a smear that is drawn rather than only physical. */
export interface MotionBlurOptions {
    /** Degrees of the frame's movement the object smears across: 360 all of it, 180 half, as film does, 0 none. */
    amount: number;
    /** How much of it goes across the screen, and up and down it, 0 to 1. Default 1, along its own path. */
    x?: number;
    y?: number;
    /** `"behind"` trails the object, `"ahead"` leads it. Default `"centered"`. */
    alignment?: MotionBlurAlignment;
}

/** How much of what an object moves on the screen within a frame it smears across, in degrees: 180 is a film camera's, 360 the whole way. */
export type MotionBlur = number | MotionBlurOptions;

export interface MotionBlurResolved {
    amount: number;
    x: number;
    y: number;
    /** −1 behind, 0 centred, 1 ahead. */
    phase: number;
    /** How much of it is still what the node inherits: a tween from or to a node's own value goes by way of that. */
    inherits: number;
}

export const MAX_MOTION_BLUR = 720;
/** Past this a frame takes long enough that a typo is likelier than intent. */
export const MAX_SAMPLES = 256;
export const NO_MOTION_BLUR: MotionBlurResolved = { amount: 0, x: 1, y: 1, phase: 0, inherits: 0 };

const PHASES: Readonly<Record<MotionBlurAlignment, number>> = { behind: -1, centered: 0, ahead: 1 };
const within = (value: unknown, least: number, most: number, unset: number) => (typeof value === "number" && Number.isFinite(value) ? Math.max(least, Math.min(most, value)) : unset);

/** Whether a node anywhere has been given a motion blur: until one is, no frame is looked through for it. */
let given = false;
export const motionBlurGiven = () => given;

/** `null` and `undefined` are what the parent has. */
export function resolveMotionBlur(value: MotionBlur | MotionBlurResolved | null | undefined): MotionBlurResolved | undefined {
    if (value === null || value === undefined) return undefined;
    given = true;
    if (typeof value === "number") return { ...NO_MOTION_BLUR, amount: within(value, 0, MAX_MOTION_BLUR, 0) };
    if ("phase" in value) return value;
    return {
        amount: within(value.amount, 0, MAX_MOTION_BLUR, 0),
        x: within(value.x, 0, 1, 1),
        y: within(value.y, 0, 1, 1),
        phase: PHASES[value.alignment ?? "centered"] ?? 0,
        inherits: 0,
    };
}

function mix(a: MotionBlurResolved, b: MotionBlurResolved, t: number): MotionBlurResolved {
    return { amount: Math.max(0, lerpNumber(a.amount, b.amount, t)), x: lerpNumber(a.x, b.x, t), y: lerpNumber(a.y, b.y, t), phase: lerpNumber(a.phase, b.phase, t), inherits: lerpNumber(a.inherits, b.inherits, t) };
}

export function lerpMotionBlur(from: MotionBlurResolved | undefined, to: MotionBlurResolved | undefined, t: number): MotionBlurResolved | undefined {
    if (from && to) return mix(from, to, t);
    if (t >= 1) return to;
    const own = to ?? from;
    return own && { ...own, inherits: Math.max(0, Math.min(1, to ? 1 - t : t)) };
}

/** What a node whose own value is `own` blurs by, inside one that blurs by `outer`. */
export function inheritMotionBlur(own: MotionBlurResolved | undefined, outer: MotionBlurResolved | null): MotionBlurResolved | null {
    if (!own) return outer;
    return own.inherits > 0 ? { ...mix(own, outer ?? { ...own, amount: 0 }, own.inherits), inherits: 0 } : own;
}
