import type { Node } from "@/components/trees/node/node";
import { Node2D } from "@/components/trees/2d/node2d";
import type { NodeEffect } from "@/attributes/shape/effects/union";
import { resolveEffectAxis } from "@/attributes/shape/effects/effect-data";
import { resolveMotionBlurAlignment, type MotionBlurEffect } from "@/attributes/shape/effects/implementations/motion-blur";
import { isViewport3D } from "./node-picking3d";

/**
 * Subframe sampling: an exported frame drawn several times with small, fixed offsets and averaged in linear light.
 * Each sample moves the scene through the shutter (motion blur), the projection by a fraction of a pixel
 * (anti-aliasing), the eye across the lens (depth of field) and shadow-casting lights across their area (soft
 * shadows). The offsets come from one low-discrepancy sequence, never a random one, so a frame always comes out the
 * same. See `docs/subframes.md`.
 */

/** How an export samples each frame, as a host asks for it. */
export interface FrameSampling {
    /**
     * Samples averaged into each frame. Default 1, drawing each frame once as the preview does, or {@link DEFAULT_SHUTTER_SAMPLES} with {@link shutter} on.
     * A still with a soft box that casts a shadow averages {@link SOFT_BOX_SAMPLES} of that shadow alone unless this says 1.
     */
    samples?: number;
    /** Camera motion blur over the whole picture at {@link shutterAngle}. Off by default: nodes with a `motionBlur` effect and 3D viewports with a `shutter` blur on their own. */
    shutter?: boolean;
    /** Degrees the shutter stays open per frame, centred on the frame: 360 spans a whole frame. Default 180. */
    shutterAngle?: number;
}

/** {@link FrameSampling} with its defaults applied. */
export interface ResolvedSampling {
    samples: number;
    /** The scene-wide shutter: its angle in degrees and phase (−1 trails the frame, 0 straddles it, 1 leads it), or `null` for none. */
    shutter: Shutter | null;
}

export interface Shutter {
    /** Degrees open per frame; 360 spans one frame. */
    angle: number;
    /** −1…1: where the open shutter sits around the frame's own time. */
    phase: number;
}

/** Past this a frame takes long enough that a typo is likelier than intent. */
export const MAX_SAMPLES = 256;
export const DEFAULT_SHUTTER_ANGLE = 180;
/** Enough that a 180° shutter over a fast move reads as a smear, not as copies. */
export const DEFAULT_SHUTTER_SAMPLES = 16;
/** Draws of a soft box's shadow in a still that asks for no samples: the fewest that leave no steps in it. */
export const SOFT_BOX_SAMPLES = 16;

export function resolveSampling(sampling: FrameSampling | undefined): ResolvedSampling {
    const samples = Math.round(sampling?.samples ?? (sampling?.shutter ? DEFAULT_SHUTTER_SAMPLES : 1));
    if (!Number.isFinite(samples) || samples < 1 || samples > MAX_SAMPLES) {
        throw new RangeError(`samples must be a whole number from 1 to ${MAX_SAMPLES}, not ${sampling?.samples}.`);
    }
    const angle = sampling?.shutterAngle ?? DEFAULT_SHUTTER_ANGLE;
    if (!(angle >= 0 && angle <= 720)) throw new RangeError(`shutterAngle must be 0 to 720 degrees, not ${angle}.`);
    return { samples, shutter: sampling?.shutter && angle > 0 ? { angle, phase: 0 } : null };
}

/** One of a frame's samples. Points are in the units the consumer needs, all centred on "no offset". */
export interface Subframe {
    /** Position through the open shutter, 0…1, ascending over a frame's samples. */
    shutter: number;
    /** Sub-pixel offset in output pixels, −0.5…0.5 on each axis. */
    jitterX: number;
    jitterY: number;
    /** A point on the unit lens disk (radius ≤ 1). */
    lensX: number;
    lensY: number;
    /** A point on a light's unit area, −1…1 on each axis. */
    lightX: number;
    lightY: number;
}

/** The radical inverse of `index` in `base`: the Halton sequence's dimension for that base. */
export function halton(index: number, base: number): number {
    let f = 1, r = 0;
    for (let i = index; i > 0; i = Math.floor(i / base)) {
        f /= base;
        r += f * (i % base);
    }
    return r;
}

/** Shirley–Chiu: a unit square to the unit disk, keeping the square's spacing. */
function concentricDisk(u: number, v: number): [number, number] {
    const a = 2 * u - 1, b = 2 * v - 1;
    if (a === 0 && b === 0) return [0, 0];
    const [r, phi] = Math.abs(a) > Math.abs(b) ? [a, (Math.PI / 4) * (b / a)] : [b, Math.PI / 2 - (Math.PI / 4) * (a / b)];
    return [r * Math.cos(phi), r * Math.sin(phi)];
}

/**
 * The `count` samples every frame uses. Time is stratified (one sample per equal slice of the shutter, at its
 * middle) so a motion trail is evenly spaced; the pixel is Halton in bases 2 and 3 and the lens in 5 and 7, skipping
 * index 0, which sits on every axis' corner; the light steps by the plastic number, which lies evenly for any count (Halton's
 * next bases still run along diagonals at 16). A single sample is the frame as drawn without
 * sampling: no offset anywhere.
 */
export function subframeSamples(count: number): Subframe[] {
    if (count <= 1) return [{ shutter: 0.5, jitterX: 0, jitterY: 0, lensX: 0, lensY: 0, lightX: 0, lightY: 0 }];
    const out: Subframe[] = [];
    for (let i = 0; i < count; i++) {
        const k = i + 1;
        const [lensX, lensY] = concentricDisk(halton(k, 5), halton(k, 7));
        out.push({
            shutter: (i + 0.5) / count,
            jitterX: halton(k, 2) - 0.5,
            jitterY: halton(k, 3) - 0.5,
            lensX, lensY,
            lightX: 2 * ((0.5 + k * 0.7548776662466927) % 1) - 1,
            lightY: 2 * ((0.5 + k * 0.5698402909980532) % 1) - 1,
        });
    }
    return out;
}

/** Frames from the frame's own time at which a sample `shutter` (0…1) through `s` is taken. */
export function shutterOffset(shutter: number, s: Shutter): number {
    return (s.angle / 360) * (shutter + (s.phase - 1) / 2);
}

/**
 * A `motionBlur` effect's shutter: `length` is percent of a full (360°) frame times `strength`, `alignment` the phase.
 * Null when it blurs nothing, or blurs along one axis only: sampling time blurs every direction a node moves in, so
 * that one keeps its velocity streak.
 */
export function motionBlurShutter(effect: MotionBlurEffect): Shutter | null {
    if (!(effect.length > 0) || !(effect.strength > 0)) return null;
    const axis = resolveEffectAxis(effect.axis);
    if (axis.x !== 1 || axis.y !== 1) return null;
    return { angle: effect.length * 3.6 * effect.strength, phase: resolveMotionBlurAlignment(effect.alignment) };
}

/** Nodes that keep a shutter of their own, and that shutter. */
export interface ShutterClass {
    shutter: Shutter;
    nodeIds: string[];
}

function sameShutter(a: Shutter | null, b: Shutter | null): boolean {
    if (a === null || b === null) return a === b || (a?.angle ?? 0) === 0 && (b?.angle ?? 0) === 0;
    return Math.abs(a.angle - b.angle) < 1e-6 && Math.abs(a.phase - b.phase) < 1e-6;
}

/** What a node asks of the shutter: a `motionBlur` effect's, or a 3D viewport's `shutter` (degrees, centred). */
export function ownShutter(node: Node): Shutter | null {
    if (!(node instanceof Node2D)) return null;
    for (const effect of (node.effects as NodeEffect[] | undefined) ?? []) {
        if (effect.type === "motionBlur" && effect.mode !== "backdrop") {
            const s = motionBlurShutter(effect as MotionBlurEffect);
            if (s) return s;
        }
    }
    // The prop first: asking whether a node is a viewport runs its render.
    const angle = (node as unknown as { shutter?: unknown }).shutter;
    if (typeof angle === "number" && angle > 0 && isViewport3D(node)) return { angle, phase: 0 };
    return null;
}

/**
 * The nodes under `root` whose shutter differs from the scene's (`scene`), grouped by shutter. A node is drawn whole
 * as its shutter sees it, so nothing under a node found is looked at: the outermost shutter wins.
 */
export function shutterClasses(root: Node, scene: Shutter | null): ShutterClass[] {
    const classes: ShutterClass[] = [];
    const visit = (node: Node) => {
        if (!node.mounted) return;
        const own = ownShutter(node);
        if (own && !sameShutter(own, scene)) {
            const found = classes.find((c) => sameShutter(c.shutter, own));
            if (found) found.nodeIds.push(node.id);
            else classes.push({ shutter: own, nodeIds: [node.id] });
            return;
        }
        for (const child of node._allChildren) visit(child);
    };
    visit(root);
    return classes;
}
