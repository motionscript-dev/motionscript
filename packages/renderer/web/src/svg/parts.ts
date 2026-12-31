// Which of a recorded frame's doc an export writes: the whole scene, or the
// groups opened for the picked engine nodes, each with its ancestors' transforms
// (and none of their clips, masks or opacity, as a design tool copies a layer).

import { Doc, mulX, type ImageAsset, type Mat, type Node, type Xform } from "../doc";
import type { SvgPart } from "./doc-to-svg";

const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export interface SceneRoot {
    group: Node;
    /** The group's first child of the scene's (a host's frame background comes before). */
    from: number;
}

/** The scene's top nodes, or each picked node not inside another picked one, in drawing order. */
export function sceneParts(scene: SceneRoot, ids?: readonly string[]): SvgPart[] {
    const top = scene.group.children.slice(scene.from);
    if (!ids) return top.map((node) => ({ node, transform: IDENTITY }));
    const want = new Set(ids);
    const out: SvgPart[] = [];
    const walk = (n: Node, parent: Xform) => {
        if (n.source !== undefined && want.has(n.source)) {
            out.push({ node: n, transform: parent });
            return;
        }
        const own = mulX(parent, n.transform);
        for (const c of n.children) walk(c, own);
    };
    for (const n of top) walk(n, IDENTITY);
    return out;
}

/** `node` and everything it draws, copied into `doc` under `parent`: its own ids, its images added to `doc`. */
export function cloneInto(doc: Doc, node: Node, parent: Node | null, images = new Map<ImageAsset, ImageAsset>()): Node {
    const known = new Set<object>();
    const asset = (a: ImageAsset): ImageAsset => {
        let b = images.get(a);
        if (b) return b;
        if (a.ghostOf) {
            asset(a.ghostOf);
            return images.get(a)!;
        }
        if (a.surface) b = doc.addSurface(cloneInto(doc, a.surface, null, images), a.width, a.height);
        else if (a.scene3d) {
            b = doc.addScene3D(a.scene3d, a.width, a.height, a.links3d);
            b.scale3d = a.scale3d;
            b.rays3d = a.rays3d;
            // Drawn once, a sample that only moves the lights would leave its own point's shadow.
            if (!a.sample3d?.[7]) b.sample3d = a.sample3d;
            b.motion3d = a.motion3d;
            if (a.ghosts) images.set(a.ghosts, doc.addGhosts(b));
        } else b = doc.addImage(a.source, a.width, a.height, { mipmaps: a.mipmaps });
        b.version = a.version;
        images.set(a, b);
        known.add(b);
        return b;
    };
    const isAsset = (v: object): v is ImageAsset => "mipmaps" in v && "version" in v && "source" in v && "width" in v && !known.has(v);
    // Paints, specs and members are plain objects and arrays; an image inside one is the doc's own.
    const copy = (v: unknown): unknown => {
        if (v === null || typeof v !== "object" || ArrayBuffer.isView(v)) return v;
        if (Array.isArray(v)) return v.map(copy);
        if (Object.getPrototypeOf(v) !== Object.prototype) return v;
        if (isAsset(v)) return asset(v);
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) out[k] = copy(x);
        return out;
    };
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
        if (k === "id" || k === "kind" || k === "children" || k === "dirty" || k === "source") continue;
        props[k] = copy(v);
    }
    // A detached copy is a surface's root, which is always a group.
    const out = parent ? doc.add(parent, node.kind, props) : doc.detached(props);
    for (const c of node.children) cloneInto(doc, c, out, images);
    return out;
}
