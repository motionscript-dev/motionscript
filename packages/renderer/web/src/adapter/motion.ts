// The fast motion blur of a recorded frame: what moves together on the screen is smeared together, along the way it
// moved since the frame before (see `docs/subframes.md` in core).

import type { MotionBlurResolved } from "@motionscript/core";
import { BLEND_LIGHT, type Doc, type Mat3, mulX, type Node, type Xform } from "../doc";
import { applied, exponential, inverse, logarithm, type Matrix, plus, scaled, times, UNIT } from "../matrix3";

/** What a group is smeared by: `field` takes a point of the frame to where it goes in one frame, for as long as it is at it. */
export interface Smear {
    type: "motionSmear";
    /** Rows of the velocity, as a matrix over (x, y, 1). */
    field: Matrix;
    /** The stretch of it a point is averaged over, in frames from now: back as far as `from`, up to `to`. */
    from: number;
    to: number;
    /** Points averaged, evenly over it. */
    taps: number;
}

const rows = (m: Xform): Matrix => {
    const [a, b, c, d, e, f, g = 0, h = 0, i = 1] = m as Mat3;
    return [a, c, e, b, d, f, g, h, i];
};

/** How something moves on the screen, and what of it shows. Two of them are the same object where they are the same motion. */
interface Motion {
    blur: MotionBlurResolved;
    /** From where the frame before had it to where it is, in units of the frame. */
    moved: Matrix;
}

/** Where it stood before, set beside a node's group while the frame is recorded. */
export interface Tracked {
    /** To the scene it is in; undefined where it was not there. */
    before: Xform | undefined;
    blur: MotionBlurResolved | null;
}

/** Shorter than this, in pixels, a movement leaves no smear to see. */
const LEAST = 0.25;
/** Points one pass averages; two passes fill each other's gaps. */
const MOST_TAPS = 32;

/** What draws under a group moves in more than one way. */
const MIXED = Symbol();
type Under = Motion | null | typeof MIXED | undefined;

interface Frame {
    doc: Doc;
    tracked: ReadonlyMap<Node, Tracked>;
    /** The scene's space in the frame's, and pixels per unit of that. */
    scene: Matrix;
    /** From the frame's space to the scene's. */
    fromScene: Matrix;
    pixels: number;
    corners: readonly (readonly [number, number])[];
}

/** Wraps what moves in `scene` in groups that smear it, one for each stretch of the drawing order that moves as one. */
export function smearMotion(doc: Doc, scene: { group: Node; from: number }, tracked: ReadonlyMap<Node, Tracked>, pixels: number): void {
    if (![...tracked.values()].some((t) => t.blur && t.blur.amount > 0 && t.before)) return;
    const path = pathTo(doc.root, scene.group);
    if (!path) return;
    const space = rows(path), fromScene = inverse(space);
    if (!fromScene) return;
    const { width: w, height: h } = doc;
    const frame: Frame = { doc, tracked, scene: space, fromScene, pixels, corners: [[0, 0], [w, 0], [0, h], [w, h], [w / 2, h / 2]] };
    const seen = new Map<Node, Under>();
    smearIn(frame, scene.group, path, null, seen, scene.from);
}

function pathTo(from: Node, to: Node, above: Xform = [1, 0, 0, 1, 0, 0]): Xform | null {
    const at = mulX(above, from.transform);
    if (from === to) return at;
    for (const child of from.children) {
        const found = child.kind === "group" ? pathTo(child, to, at) : null;
        if (found) return found;
    }
    return null;
}

const farthest = (frame: Frame, a: Matrix, b: Matrix) => {
    let most = 0;
    for (const [x, y] of frame.corners) {
        const p = applied(a, x, y), q = applied(b, x, y);
        if (p && q) most = Math.max(most, Math.hypot(p[0] - q[0], p[1] - q[1]) * frame.pixels);
    }
    return most;
};

function motionOf(frame: Frame, tracked: Tracked, world: Xform): Motion | null {
    const { blur, before } = tracked;
    if (!blur || !(blur.amount > 0) || !(blur.x > 0 || blur.y > 0) || !before) return null;
    const back = inverse(times(frame.scene, rows(before)));
    if (!back) return null;
    const moved = times(rows(world), back);
    return (farthest(frame, moved, UNIT) * blur.amount) / 360 < LEAST ? null : { blur, moved };
}

function alike(frame: Frame, a: Motion | null, b: Motion | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    const p = a.blur, q = b.blur;
    return p.amount === q.amount && p.x === q.x && p.y === q.y && p.phase === q.phase && farthest(frame, a.moved, b.moved) < LEAST;
}

/** Whether a group draws anything of its own round its children, so that it has to move as they do. */
const holds = (n: Node) => n.clip !== undefined || n.mask !== undefined || (n.effects?.length ?? 0) > 0 || n.filter !== undefined;

/** How everything `node` draws moves: undefined where it draws nothing. `mover` is what moves it, unless it is a node's own group. */
function under(frame: Frame, node: Node, above: Xform, mover: Motion | null, seen: Map<Node, Under>): Under {
    if (seen.has(node)) return seen.get(node);
    const world = mulX(above, node.transform), tracked = frame.tracked.get(node);
    const own = tracked ? motionOf(frame, tracked, world) : mover;
    let all: Under = node.kind !== "group" || (holds(node) && node.children.length > 0) ? own : undefined;
    for (const child of node.children) {
        const its = under(frame, child, world, own, seen);
        if (its === undefined || all === MIXED) continue;
        // Something blended with what is under it is smeared by itself, or it would be blended with nothing.
        if (its === MIXED || (its && child.blend !== "normal")) all = MIXED;
        else if (all === undefined) all = its;
        else if (!alike(frame, all, its)) all = MIXED;
    }
    seen.set(node, all);
    return all;
}

/** Smears what is in `parent`, whose space is `world`. */
function smearIn(frame: Frame, parent: Node, world: Xform, mover: Motion | null, seen: Map<Node, Under>, from = 0): void {
    const children = parent.children.slice(0, from);
    let run: { motion: Motion; group: Node } | null = null;
    for (const child of parent.children.slice(from)) {
        const motion = under(frame, child, world, mover, seen);
        if (motion === MIXED) {
            run = null;
            // A drawing that is kept for the next frame stays as it is: it is another one that is taken apart.
            const tracked = frame.tracked.get(child), at = mulX(world, child.transform);
            const own = tracked ? child : copied(frame.doc, child);
            smearIn(frame, own, at, tracked ? motionOf(frame, tracked, at) : mover, seen);
            children.push(own);
            continue;
        }
        // Nothing to see in it, so it ends no stretch; but the first child of a mask is the mask.
        if (motion === undefined || motion === null) {
            if (motion === null) run = null;
            children.push(child);
            continue;
        }
        if (run && !parent.mask && child.blend === "normal" && run.group.blend === BLEND_LIGHT && alike(frame, run.motion, motion)) {
            run.group.children.push(child);
            continue;
        }
        const effects = smears(frame, motion);
        if (!effects) {
            run = null;
            children.push(child);
            continue;
        }
        run = { motion, group: frame.doc.detached({ effects, blend: child.blend === "normal" ? BLEND_LIGHT : child.blend }) };
        run.group.children.push(child);
        children.push(run.group);
    }
    parent.children = children;
}

function copied(doc: Doc, node: Node): Node {
    const { id: _, kind: __, children, dirty: ___, ...props } = node;
    const copy = doc.detached(props);
    copy.children = [...children];
    return copy;
}

/** The passes that smear by `motion`, or null where there is nothing to see of it. */
function smears(frame: Frame, motion: Motion): Smear[] | null {
    const { blur, moved } = motion;
    const velocity = logarithm(moved) ?? plus(scaled(moved, 1 / moved[8]), UNIT, -1);
    // Across the screen and up it, each as much of the way as it is given.
    const field = velocity.map((v, i) => (i < 3 ? v * blur.x : i < 6 ? v * blur.y : v));
    const span = blur.amount / 360, from = (span * (-blur.phase - 1)) / 2;
    return passes(field, from, from + span, farthest(frame, exponential(scaled(field, span)), UNIT));
}

/** `length` is how far the smear goes, in pixels. */
export function passes(field: Matrix, from: number, to: number, length: number): Smear[] | null {
    if (!(length >= LEAST)) return null;
    // A point every pixel, up to what two passes can.
    const wanted = Math.min(MOST_TAPS * MOST_TAPS, Math.max(2, Math.ceil(length)));
    if (wanted <= MOST_TAPS / 2) return [{ type: "motionSmear", field, from, to, taps: wanted }];
    const each = Math.ceil(Math.sqrt(wanted)), step = (to - from) / each;
    return [
        { type: "motionSmear", field, from: -step / 2, to: step / 2, taps: each },
        { type: "motionSmear", field, from, to, taps: each },
    ];
}
