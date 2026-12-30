// Drawings kept between frames: a `Graphics2D` drawn again with every op as it was, in the same place in the doc,
// is the nodes it was before, which the backend has already written.

import { FillChain, type GraphicsOp, type ShadowResolved, type ThemeScope } from "@motionscript/core";
import type { Node, Paint, Xform } from "../doc";
import type { ShapeOut } from "./shapes";

/** What a drawing left and what it was drawn from. */
export interface KeptDrawing {
    /** What `noteOf` read in the ops. */
    note: unknown[];
    theme: ThemeScope;
    alpha: number;
    /** Set where a node depends on it: the device transform it was drawn under. */
    device: Xform | null;
    /** The device scales, from and up to, at which it is drawn the same way. */
    scales: readonly [number, number];
    /** Its group first, then all in it, their ids in a row. */
    nodes: Node[];
    /** The surface it left, which a paint in the next drawing goes on. */
    shapes: ShapeOut[];
    painted: boolean;
    shadows: ShadowResolved[];
}

/** Fewer ops cost less to draw again than to compare. */
export const LEAST_OPS = 16;

/** Ops that draw the same at any time and leave no scope open. */
const STEADY = new Set(["rect", "ellipse", "polygon", "polygram", "line", "path", "fill", "stroke", "shadow", "cut"]);
const PAINTS = new Set(["fill", "stroke", "shadow"]);

/** Whether `ops` draw a surface of their own, the same at any time. */
export function steady(ops: readonly GraphicsOp[]): boolean {
    if (ops.length < LEAST_OPS || PAINTS.has(ops[0].kind) || ops[0].kind === "cut") return false;
    for (const op of ops) if (!STEADY.has(op.kind)) return false;
    return true;
}

/** Past this many values, reading them costs more than it saves. */
const MOST_VALUES = 60;

const END = Symbol("end");

/** All that `ops` say, in order, or null where they hold what can't be known again: a path's commands that are not frozen, a scene, a buffer. */
export function noteOf(ops: readonly GraphicsOp[]): unknown[] | null {
    const note: unknown[] = [];
    for (const op of ops) if (!write(op, note, note.length + MOST_VALUES)) return null;
    return note;
}

/** Commands that are frozen are the same as long as the list is (`shapes.ts`). */
const heldList = (key: string, v: unknown) => key === "data" && Array.isArray(v) && Object.isFrozen(v);

function write(v: unknown, note: unknown[], most: number): boolean {
    if (note.length >= most || typeof v === "function") return false;
    if (v === null || typeof v !== "object") {
        note.push(v);
        return true;
    }
    if (Array.isArray(v)) {
        note.push(v.length);
        for (const x of v) if (!write(x, note, most)) return false;
        return true;
    }
    if (Object.getPrototypeOf(v) !== Object.prototype && !(v instanceof FillChain)) return false;
    for (const k in v) {
        const x = (v as Record<string, unknown>)[k];
        note.push(k);
        if (heldList(k, x)) note.push(x);
        else if (!write(x, note, most)) return false;
    }
    note.push(END);
    return true;
}

/** Whether `ops` still say what `note` holds: their objects are the author's, who may have changed them. */
export function saysStill(ops: readonly GraphicsOp[], note: readonly unknown[]): boolean {
    let at = 0;
    const same = (v: unknown): boolean => {
        if (v === null || typeof v !== "object") return Object.is(note[at++], v);
        if (Array.isArray(v)) {
            if (note[at++] !== v.length) return false;
            for (const x of v) if (!same(x)) return false;
            return true;
        }
        for (const k in v) {
            const x = (v as Record<string, unknown>)[k];
            if (note[at++] !== k) return false;
            if (heldList(k, x)) {
                if (note[at++] !== x) return false;
            } else if (!same(x)) return false;
        }
        return note[at++] === END;
    };
    for (const op of ops) if (!same(op)) return false;
    return at === note.length;
}

/** Whether `nodes` hold nothing of the frame they were drawn in: its images, its time. */
export function timeless(nodes: readonly Node[]): boolean {
    const plain = (p: Paint | undefined) => !p || (p.kind !== "image" && p.kind !== "shader");
    return nodes.every((n) => !n.effects && !n.text && !n.ribbon && plain(n.fill) && plain(n.stroke?.paint));
}
