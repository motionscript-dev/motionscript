import { inheritMotionBlur, MAX_SAMPLES, type MotionBlurResolved } from "@/attributes/motion/motion-blur";
import type { Node } from "@/components/trees/node/node";
import type { ProjectDocument } from "@/document/project";
import { isAudioDocument, ROOT_NODE_ID } from "@/document/types";

/**
 * Subframe sampling: a frame drawn several times with small, fixed offsets and averaged in linear light.
 * Each sample moves the scene through the shutter (motion blur), the projection by a fraction of a pixel
 * (anti-aliasing), the eye across the lens (depth of field) and shadow-casting lights across their area (soft
 * shadows). The offsets come from one low-discrepancy sequence, never a random one, so a frame always comes out the
 * same. See `docs/subframes.md`.
 */

/** How a host has each frame sampled. */
export interface FrameSampling {
    /**
     * Samples averaged into each frame, at least; a scene may ask for more itself (`samples`). Default 1, drawing each frame once.
     * A still with a soft box that casts a shadow averages {@link SOFT_BOX_SAMPLES} of that shadow alone unless this says 1.
     */
    samples?: number;
}

export interface Shutter {
    /** Degrees open per frame; 360 spans one frame. */
    angle: number;
    /** −1…1: where the open shutter sits around the frame's own time. */
    phase: number;
}

/** Draws of a soft box's shadow in a still that asks for no samples: the fewest that leave no steps in it. */
export const SOFT_BOX_SAMPLES = 16;

/** The samples a host asks for, checked. */
export function samplesAsked(sampling: FrameSampling | undefined): number {
    const samples = Math.round(sampling?.samples ?? 1);
    if (!Number.isFinite(samples) || samples < 1 || samples > MAX_SAMPLES) {
        throw new RangeError(`samples must be a whole number from 1 to ${MAX_SAMPLES}, not ${sampling?.samples}.`);
    }
    return samples;
}

/** The fewest samples any of a project's scenes asks for by itself. */
export function samplesWritten(project: ProjectDocument): number {
    const asked = project.tracks.flatMap(({ clip }) => {
        if (isAudioDocument(clip)) return [];
        const samples = clip.nodes.find((row) => row.id === ROOT_NODE_ID)?.props?.samples;
        return typeof samples === "number" && samples >= 1 ? samples : 1;
    });
    return asked.length > 0 ? Math.min(...asked) : 1;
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

/** Nodes drawn at the times of a shutter that is not the one of what they are in. */
export interface ShutterClass {
    shutter: Shutter;
    nodeIds: string[];
}

const CLOSED: Shutter = { angle: 0, phase: 0 };

function sameShutter(a: Shutter, b: Shutter): boolean {
    return Math.abs(a.angle - b.angle) < 1e-6 && (a.angle === 0 || Math.abs(a.phase - b.phase) < 1e-6);
}

/** Whether a blur takes less of one direction than of the other, which no moving through time does: it is smeared at any quality. */
export const isUneven = (blur: MotionBlurResolved): boolean => blur.x !== 1 || blur.y !== 1;

function shutterOf(blur: MotionBlurResolved | null): Shutter {
    return blur && blur.amount > 0 && !isUneven(blur) ? { angle: blur.amount, phase: blur.phase } : CLOSED;
}

const blurOf = (node: Node) => (node as { motionBlur?: MotionBlurResolved }).motionBlur;

/** The shutter a scene is drawn through. */
export const sceneShutter = (root: Node): Shutter => shutterOf(blurOf(root) ?? null);

/** Whether anything in a 3D viewport blurs by an amount of its own: one picture has one time, so all of it is smeared at any quality. */
const mixes3d = (node: Node): boolean => node._allChildren.some((child) => child.mounted && child.dimension === "3d" && (blurOf(child) !== undefined || mixes3d(child)));

/** The 2D nodes under `root` whose shutter is not the one of what they are in, grouped by shutter; one may be inside another. */
export function shutterClasses(root: Node): ShutterClass[] {
    const classes: ShutterClass[] = [];
    const visit = (node: Node, outer: MotionBlurResolved | null, around: Shutter) => {
        if (!node.mounted || node.dimension !== "2d") return;
        const blur = inheritMotionBlur(blurOf(node), outer);
        const own = mixes3d(node) ? CLOSED : shutterOf(blur);
        if (!sameShutter(own, around)) {
            const found = classes.find((c) => sameShutter(c.shutter, own));
            if (found) found.nodeIds.push(node.id);
            else classes.push({ shutter: own, nodeIds: [node.id] });
        }
        for (const child of node._allChildren) visit(child, blur, own);
    };
    const own = blurOf(root) ?? null;
    for (const child of root._allChildren) visit(child, own, shutterOf(own));
    return classes;
}
