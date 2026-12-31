import { transformBox3, unionBox3, type Box3 } from "../bounds3d";
import { around, BOXES, grown, moved, num, outline, overlap, placement, radii, reach, type Axis } from "./bounds";
import type { SolidStepOptions } from "./steps";
import { applyMatrix4 } from "../matrix4";
import { resolveVector3, type Vector3Input } from "../vector3";

type Fields = Readonly<Record<string, unknown>>;

/** @internal A box around a sculpture, and one around what each of its edits names. */
export interface SculptBoxes {
    whole: Box3 | null;
    parts: Map<string, Box3>;
    /** How far outwards work on the surface moves it at most. */
    out: number;
}

const FORMS: Readonly<Record<string, (f: Fields) => Box3 | null>> = {
    sphere: ofShape("sphere"), box: ofShape("box"), cylinder: ofShape("cylinder"), torus: ofShape("torus"), lathe: ofShape("lathe"),
    capsule: (f) => BOXES.capsule({ ...f, radius: Math.max(...radii(f.radius)) }),
    tube: (f) => {
        const r = Math.max(...radii(f.radius)), thick = f.thickness === undefined ? r : Math.max(...radii(f.thickness));
        return r > 0 && thick > 0 ? grown(around((f.points ?? []) as number[][], true), Math.max(r, thick)) : null;
    },
    extrude: (f) => {
        const flat = outline(f.path), half = num(f.depth) / 2;
        return flat && half > 0 ? { min: { ...flat.min, z: -half }, max: { ...flat.max, z: half } } : null;
    },
    group: (f) => sculptBoxes(f).whole,
};
function ofShape(op: string) {
    return (f: Fields) => BOXES[op](f);
}

/** Seen from there, which axis goes through the surface and which way out is. */
const SIDES: Readonly<Record<string, readonly [Axis, number]>> = { left: ["x", -1], right: ["x", 1], top: ["y", 1], bottom: ["y", -1], front: ["z", 1], back: ["z", -1] };
const farthest = (f: Fields) => Math.max(...radii(f.scale ?? 1).map(Math.abs));

/** Edit by edit. What is carved away still counts, and what is laid on a surface may be anywhere on it that its place allows. */
export function sculptBoxes(f: Fields): SculptBoxes {
    const parts = new Map<string, Box3>();
    const edits = (f.edits ?? []) as readonly Fields[];
    const flip = f.symmetry as Axis | undefined;
    let whole = (f.of as { bounds: Box3 | null } | undefined)?.bounds ?? null, softest = 0, most = 0;
    const name = (part: string, box: Box3 | null) => {
        const all = unionBox3(parts.get(part) ?? null, box);
        if (all) parts.set(part, all);
    };
    const grow = (by: number) => {
        most += by;
        whole = grown(whole, by);
        for (const [part, box] of parts) parts.set(part, grown(box, by)!);
    };
    const both = (box: Box3 | null, e: Fields) => (box && flip && e.once !== true ? unionBox3(box, mirrored(box, flip)) : box);

    for (const e of edits) {
        const form = FORMS[e.op as string];
        if (form) {
            if (e.mode === "carve") {
                if (typeof e.part === "string") name(e.part, overlap(both(laid(form(e), e, whole), e), whole));
                continue;
            }
            const own = both(laid(form(e), e, whole), e);
            if (e.mode === "keep") {
                whole = whole && own && overlap(whole, own);
                continue;
            }
            softest = Math.max(softest, ...radii(e.blend ?? f.blend ?? 0));
            whole = unionBox3(whole, own);
            if (typeof e.part === "string") name(e.part, own);
            else if (e.op === "group") for (const [part, box] of sculptBoxes(e).parts) name(part, both(laid(box, e, whole), e));
            continue;
        }
        const wide = Math.max(0, ...radii(e.radius ?? 0)) * farthest(e);
        const out = e.op === "inflate" ? num(e.amount) : e.op === "stamp" ? num(e.depth) * (Array.isArray(e.places) ? Math.max(0, ...(e.places as Fields[]).map(farthest)) : 1) : e.op === "groove" || e.op === "crease" ? -num(e.depth)
            : e.op === "noise" ? Math.abs(num(e.amount)) : e.op === "pinch" ? Math.abs(num(e.amount)) * wide * 0.5
            : e.op === "pull" ? Math.hypot(...(e.by as number[])) : 0;
        if (out > 0) grow(out);
        if (typeof e.part === "string") {
            const at = e.op === "stamp" ? centred([num(e.width) / 2, num(e.height) / 2, Math.abs(num(e.depth))])
                : Array.isArray(e.points) ? grown(around(e.points as number[][], true), wide) : e.radius === undefined ? null : centred(spread(e.radius));
            name(e.part, at ? overlap(both(Array.isArray(e.places) ? copies(at, e, whole) : laid(at, e, whole), e), whole) : whole);
        }
    }
    // Where forms meet, what fills the corner may stand out a little.
    if (softest > 0) grow(softest * 0.1);
    return { whole, parts, out: most };
}

const spread = (r: unknown): number[] => (typeof r === "number" ? [r, r, r] : r as number[]);
const centred = ([x, y, z]: number[]): Box3 => ({ min: { x: -x, y: -y, z: -z }, max: { x, y, z } });

function mirrored(b: Box3, axis: Axis): Box3 {
    return { min: { ...b.min, [axis]: -b.max[axis] }, max: { ...b.max, [axis]: -b.min[axis] } };
}

/** The same for a stamp with `places`. */
function copies(own: Box3, e: Fields, on: Box3 | null): Box3 | null {
    let all: Box3 | null = null;
    for (const p of e.places as readonly Fields[]) {
        const at = applyMatrix4(placement(e as SolidStepOptions), resolveVector3(p.position as Vector3Input | undefined));
        const by = farthest(e) * farthest(p), far = reach(own) * by;
        all = unionBox3(all, e.onto === undefined ? moved(centred([far, far, far]), at) : laid(own, { op: e.op, onto: e.onto, position: [at.x, at.y, at.z], scale: by }, on));
    }
    return all;
}

/** Where an edit's own box comes to, on what is there by then. */
function laid(own: Box3 | null, e: Fields, on: Box3 | null): Box3 | null {
    if (!own) return null;
    const placed = transformBox3(own, placement(e as SolidStepOptions));
    if (e.onto === undefined) return placed;
    if (!on) return null;
    const [x = 0, y = 0, z = 0] = (e.position ?? []) as number[];
    // Turned any way about its place.
    const far = reach(own) * farthest(e);
    if (e.onto === "nearest") return grown(on, Array.isArray(e.points) ? Math.max(...radii(e.radius)) * farthest(e) * 1.2 : far);
    const box = e.align === true || e.op === "stamp" ? moved(centred([far, far, far]), { x, y, z }) : placed;
    const [axis, out] = SIDES[e.onto as string];
    let from = box.min[axis], to = box.max[axis];
    // How far it stands out is positive on every side.
    if (out < 0 && Array.isArray(e.points)) [from, to] = [-to, -from];
    else if (out < 0) [from, to] = [from, to].map((v) => v - 2 * { x, y, z }[axis]);
    return { min: { ...box.min, [axis]: on.min[axis] + from }, max: { ...box.max, [axis]: on.max[axis] + to } };
}

/** @internal Every name its edits give. */
export function sculptParts(f: Fields): string[] {
    const edits = (Array.isArray(f.edits) ? f.edits : []) as readonly (Fields | null)[];
    return edits.flatMap((e) => [...(typeof e?.part === "string" ? [e.part] : []), ...(e?.op === "group" ? sculptParts(e) : [])]);
}
