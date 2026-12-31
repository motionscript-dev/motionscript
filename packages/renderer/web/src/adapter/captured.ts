// Nodes drawn at another time than the frame around them (a
// `motionBlur` of their own, see core's `runtime/subframes`): what each drew, captured from a
// pass of its own, takes the place of what it drew in the frame's pass.

import { D, type Doc, type ImageAsset, mulX, type Node, type Xform } from "../doc";
import { cloneInto } from "../svg/parts";

const IDENTITY: Xform = [1, 0, 0, 1, 0, 0];

/** A node's group from a capture pass, and the transform of everything above it there. */
export interface CapturedNode {
    node: Node;
    parent: Xform;
}

/** The scene part of a pass: its group, and the index of its first child of the scene's. */
interface SceneRoot {
    group: Node;
    from: number;
}

/** `m`⁻¹, affine or projective; null when singular. */
export function invertXform(m: Xform): Xform | null {
    if (m.length === 6) {
        const det = m[0] * m[3] - m[1] * m[2];
        if (!det) return null;
        const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
        return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
    }
    // Row-major [a c e / b d f / g h i], inverted by cofactors, back to the doc's order.
    const [a, c, e, b, d, f, g, h, i] = [m[0], m[2], m[4], m[1], m[3], m[5], m[6], m[7], m[8]];
    const A = d * i - f * h, B = -(b * i - f * g), C = b * h - d * g;
    const det = a * A + c * B + e * C;
    if (!det) return null;
    const r = [
        A, -(c * i - e * h), c * f - e * d,
        B, a * i - e * g, -(a * f - e * b),
        C, -(a * h - c * g), a * d - c * b,
    ].map((v) => v / det);
    return [r[0], r[3], r[1], r[4], r[2], r[5], r[6], r[7], r[8]];
}

/** Each node in `scene` opened for an id in `ids`, with the transform above it. */
export function capturedParts(scene: SceneRoot, ids: ReadonlySet<string>): Map<string, CapturedNode> {
    const out = new Map<string, CapturedNode>();
    const find = (inside: SceneRoot, above: Xform) => walk(inside, above, ids, (parent, index, world) => {
        const node = parent.children[index];
        out.set(node.source!, { node, parent: world });
        find({ group: node, from: 0 }, mulX(world, node.transform));
    });
    find(scene, IDENTITY);
    return out;
}

/**
 * Puts each captured node in place of the node of the same id in `scene` (part of `doc`), placed so that it lands
 * where it was drawn in its own pass: its parents' motion is the capture's too. One inside another takes its place in
 * what that one drew. A node the scene did not draw stays out.
 */
export function spliceCaptured(doc: Doc, scene: SceneRoot, captured: ReadonlyMap<string, CapturedNode>): void {
    if (captured.size === 0) return;
    spliceInto(doc, scene, IDENTITY, captured);
}

function spliceInto(doc: Doc, inside: SceneRoot, above: Xform, captured: ReadonlyMap<string, CapturedNode>): void {
    const images = new Map<ImageAsset, ImageAsset>();
    const found: { parent: Node; index: number; world: Xform; cap: CapturedNode }[] = [];
    walk(inside, above, new Set(captured.keys()), (parent, index, world) => {
        found.push({ parent, index, world, cap: captured.get(parent.children[index].source!)! });
    });
    for (const { parent, index, world, cap } of found) {
        const inverse = invertXform(world);
        if (!inverse) continue;
        dropScenes(parent.children[index]);
        const clone = cloneInto(doc, cap.node, parent, images);
        parent.children.pop();
        clone.transform = mulX(mulX(inverse, cap.parent), cap.node.transform);
        parent.children[index] = clone;
        doc.touch(parent, D.CHILDREN);
        spliceInto(doc, { group: clone, from: 0 }, mulX(cap.parent, cap.node.transform), captured);
    }
}

/** Marks the 3D scenes `node` draws, which only it can (a viewport's scene is its own), as drawn by nothing. */
function dropScenes(node: Node): void {
    const seen = new Set<object>();
    const visit = (v: unknown): void => {
        if (v === null || typeof v !== "object" || ArrayBuffer.isView(v) || seen.has(v)) return;
        seen.add(v);
        if (Array.isArray(v)) return v.forEach(visit);
        const asset = v as Partial<ImageAsset>;
        if (asset.scene3d) asset.dropped = true;
        if (Object.getPrototypeOf(v) !== Object.prototype) return;
        for (const [k, x] of Object.entries(v)) if (k !== "scene3d" && k !== "links3d") visit(x);
    };
    const go = (n: Node): void => {
        for (const [k, v] of Object.entries(n)) if (k !== "children") visit(v);
        n.children.forEach(go);
    };
    go(node);
}

function walk(scene: SceneRoot, above: Xform, ids: ReadonlySet<string>, visit: (parent: Node, index: number, world: Xform) => void): void {
    const go = (parent: Node, world: Xform, from: number) => {
        const children = parent.children;
        for (let i = from; i < children.length; i++) {
            const n = children[i];
            if (n.source !== undefined && ids.has(n.source)) visit(parent, i, world);
            else go(n, mulX(world, n.transform), 0);
        }
    };
    go(scene.group, above, scene.from);
}
