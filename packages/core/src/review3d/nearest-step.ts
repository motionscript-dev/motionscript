import type { Box3 } from "@/render3d/bounds3d";
import { applyMatrix4, invert4 } from "@/render3d/matrix4";
import { placement } from "@/render3d/solid/bounds";
import { sculptBoxes } from "@/render3d/solid/sculpt-bounds";
import { Solid } from "@/render3d/solid/solid";
import type { SolidStepOptions } from "@/render3d/solid/steps";
import { resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";

type Fields = Readonly<Record<string, unknown>>;

/** What of a solid's recipe makes the surface at a place. */
export interface SolidStepAt {
    op: string;
    /** The step's name in the recipe, or the one it was given. */
    step?: string;
    /** Of a sculpture: which of its edits, counted from 0, and that edit's name. */
    edit?: number;
    name?: string;
}

/**
 * The step of `solid`, or the edit of a sculpture, whose surface is nearest `point` in the solid's own space. By the
 * recipe's numbers and not the built mesh, so of steps that bend or repeat what they are given it says what they work on.
 * Where the material at `point` is known, only the steps that can have it are asked.
 */
export function nearestStep3D(solid: Solid, point: Vector3, material?: MaterialAt3D): SolidStepAt | null {
    let best: { at: SolidStepAt; off: number } | null = null;
    const visit = (step: Solid, from: Vector3, called: string | undefined, outer: string | undefined) => {
        const f = step.fields;
        const p = inside(f, from);
        if (!p) return;
        const name = (f.name as string | undefined) ?? step.label ?? called, part = (f.part as string | undefined) ?? outer;
        if (step.op === "sculpt") {
            const edits = (f.edits ?? []) as readonly Fields[];
            edits.forEach((edit, i) => {
                if (!edit || !FORMS.has(String(edit.op)) || !couldBe(material, (edit.part as string | undefined) ?? part)) return;
                const off = offEdit(f, i, p);
                const at = { op: String(edit.op), ...(name && { step: name }), edit: i, ...(typeof edit.name === "string" && { name: edit.name }) };
                if (off < (best?.off ?? Infinity)) best = { at, off };
            });
            if (f.of !== undefined) visit(f.of as Solid, p, undefined, part);
            return;
        }
        const inner = [f.of, f.from, f.cut].flatMap((v) => (Array.isArray(v) ? v : v === undefined ? [] : [v])) as Solid[];
        // A step that only works on another is that one's surface, moved a little.
        for (const solid of inner) visit(solid, p, inner.length === 1 ? name : undefined, part);
        if (inner.length > 0 || !couldBe(material, part, part === undefined || f.faces !== undefined ? step.partNames : [])) return;
        const off = offBox(step.op, withoutPlace(f), step, p);
        if (off < (best?.off ?? Infinity)) best = { at: { op: step.op, ...(name && { step: name }) }, off };
    };
    visit(solid, point, undefined, undefined);
    if (best === null && material) return nearestStep3D(solid, point);
    return (best as { at: SolidStepAt } | null)?.at ?? null;
}

/** Which of a drawable's materials shows at a place: that of the part `name`, or its own (`undefined`), and the `names` that have one of theirs. */
export interface MaterialAt3D {
    name: string | undefined;
    names: readonly string[];
}

function couldBe(material: MaterialAt3D | undefined, part: string | undefined, faces: readonly string[] = []): boolean {
    if (!material) return true;
    const own = part === undefined ? faces : [part, ...faces];
    return material.name === undefined ? own.length === 0 || own.some((name) => !material.names.includes(name)) : own.includes(material.name);
}

/** The edits that make a surface; the others work on what is there. */
const FORMS = new Set(["sphere", "box", "capsule", "cylinder", "torus", "lathe", "extrude", "group", "tube"]);

const PLACE = ["position", "rotation", "scale", "mirror"] as const;
const isPlaced = (f: Fields) => PLACE.some((key) => f[key] !== undefined);
const withoutPlace = (f: Fields): Fields => ({ ...f, position: undefined, rotation: undefined, scale: undefined, mirror: undefined });

function inside(f: Fields, p: Vector3): Vector3 | null {
    if (!isPlaced(f)) return p;
    const back = invert4(placement(f as SolidStepOptions));
    return back && applyMatrix4(back, p);
}

/** How far `p` is from the surface of one edit's form, either way. */
function offEdit(sculpture: Fields, index: number, p: Vector3): number {
    const edits = sculpture.edits as readonly Fields[], edit = edits[index];
    const flip = sculpture.symmetry as "x" | "y" | "z" | undefined;
    const sides = flip && edit.once !== true ? [p, { ...p, [flip]: -p[flip] }] : [p];
    if (edit.onto === undefined) return Math.min(...sides.map((at) => { const own = inside(edit, at); return own ? offForm(edit, own) : Infinity; }));
    // Laid on what is there by then: only the box that allows for says where.
    const box = sculptBoxes({ ...sculpture, edits: [...edits.slice(0, index), { ...edit, part: HERE }] }).parts.get(HERE);
    return box ? Math.abs(offSides(box, p)) : Infinity;
}
const HERE = "\u0000here";

function offForm(edit: Fields, p: Vector3): number {
    if (edit.points && edit.op !== "lathe") {
        const points = (edit.points as readonly Vector3Input[]).map((at) => { const { x, y, z } = resolveVector3(at); return [x, y, z] as const; });
        const radius = (i: number) => { const r = edit.radius; return Array.isArray(r) ? Number(r[Math.min(i, r.length - 1)] ?? 0) : typeof r === "number" ? r : 0; };
        return Math.min(...points.map((to, i) => {
            const from = points[Math.max(0, i - 1)], d = [0, 1, 2].map((k) => to[k] - from[k]), v = [p.x - from[0], p.y - from[1], p.z - from[2]];
            const long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
            const t = long === 0 ? 0 : Math.min(1, Math.max(0, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / long));
            return Math.abs(Math.hypot(v[0] - d[0] * t, v[1] - d[1] * t, v[2] - d[2] * t) - radius(Math.max(0, i - 1)) * (1 - t) - radius(i) * t);
        }));
    }
    if (edit.radius !== undefined && edit.height === undefined && edit.thickness === undefined) {
        const r = Array.isArray(edit.radius) ? edit.radius as number[] : [Number(edit.radius)], [x, y, z] = [r[0], r[1] ?? r[0], r[2] ?? r[0]];
        return Math.abs(Math.hypot(p.x / x, p.y / y, p.z / z) - 1) * Math.min(x, y, z);
    }
    const box = sculptBoxes({ edits: [{ ...withoutPlace(edit), mode: undefined }] }).whole;
    return box ? Math.abs(offSides(box, p)) : Infinity;
}

function offBox(op: string, f: Fields, step: Solid, p: Vector3): number {
    if (op === "sphere" || op === "tube") return offForm({ ...f, radius: f.radius ?? 1 }, p);
    // Its own box, in the space before it is placed.
    const placed = step.bounds;
    if (!placed) return Infinity;
    if (!isPlaced(step.fields)) return Math.abs(offSides(placed, p));
    const box = new Solid(op, f).bounds;
    return box ? Math.abs(offSides(box, p)) : Infinity;
}

/** Signed distance to a box, below 0 inside. */
function offSides(box: Box3, p: Vector3): number {
    const d = (["x", "y", "z"] as const).map((k) => Math.max(box.min[k] - p[k], p[k] - box.max[k]));
    const out = Math.hypot(...d.map((v) => Math.max(0, v)));
    return out > 0 ? out : Math.max(...d);
}
