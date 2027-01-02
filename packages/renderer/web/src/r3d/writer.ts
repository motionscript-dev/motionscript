// The words a scene is written as, and what is said of what can't be.

import {
    parseColor, type Color, type Material3D, type RenderIssue, isFlat3D, type Instances3DInput, shadowCasts, shadowIssue3D, shadowReceives, type Shadow3D, type Transform3D,
} from "@motionscript/core";
import type { Move3D } from "./moves";

type Vec = { x: number; y: number; z: number };
export type VecIn = Vec | readonly number[] | number | undefined;

export function vec(v: VecIn): Vec {
    if (v === undefined) return { x: 0, y: 0, z: 0 };
    if (typeof v === "number") return { x: v, y: v, z: v };
    if (Array.isArray(v)) return { x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0 };
    const o = v as Vec;
    return { x: o.x ?? 0, y: o.y ?? 0, z: o.z ?? 0 };
}

const EULER: Record<string, number> = { XYZ: 0, YXZ: 1, ZXY: 2, ZYX: 3, YZX: 4, XZY: 5 };
/** What a scene recorded that this encoder or the renderer does not draw yet. */
export interface EncodeReport {
    unsupported: Set<string>;
    /** User shaders' own problems, with the node that drew them. */
    issues?: RenderIssue[];
    /** What each op of the stream draws meshes with, by its place in it, for whoever asks what is where. */
    drawn?: Map<number, DrawnMaterials>;
}

/** The materials one op of the stream draws with, in order, and the node that drew it. */
export interface DrawnMaterials {
    node: string;
    materials: { part?: string; material: Material3D }[];
}

export class Writer {
    private buf = new ArrayBuffer(1 << 16);
    private u32 = new Uint32Array(this.buf);
    private f32 = new Float32Array(this.buf);
    n = 0;

    /** Makes sure that `k` more words fit. */
    room(k: number): void {
        if (this.n + k <= this.u32.length) return;
        let size = this.buf.byteLength * 2;
        while (size / 4 < this.n + k) size *= 2;
        const next = new ArrayBuffer(size);
        new Uint32Array(next).set(this.u32.subarray(0, this.n));
        this.buf = next;
        this.u32 = new Uint32Array(next);
        this.f32 = new Float32Array(next);
    }
    u(v: number): void { this.room(1); this.u32[this.n++] = v >>> 0; }
    f(v: number | undefined): void { this.room(1); this.f32[this.n++] = v === undefined ? NaN : v; }
    v3(v: Vec): void {
        this.room(3);
        const { f32, n } = this;
        f32[n] = v.x; f32[n + 1] = v.y; f32[n + 2] = v.z;
        this.n = n + 3;
    }
    vec(v: VecIn): void {
        this.room(3);
        const { f32, n } = this;
        if (v === undefined || typeof v === "number") f32[n] = f32[n + 1] = f32[n + 2] = v ?? 0;
        else if (Array.isArray(v)) { f32[n] = v[0] ?? 0; f32[n + 1] = v[1] ?? 0; f32[n + 2] = v[2] ?? 0; }
        else { const o = v as Vec; f32[n] = o.x ?? 0; f32[n + 1] = o.y ?? 0; f32[n + 2] = o.z ?? 0; }
        this.n = n + 3;
    }
    floats(a: ArrayLike<number>, n = a.length): void {
        this.room(n);
        if (n === a.length) this.f32.set(a, this.n);
        else for (let i = 0; i < n; i++) this.f32[this.n + i] = a[i];
        this.n += n;
    }
    words(a: ArrayLike<number>): void {
        this.room(a.length);
        this.u32.set(a, this.n);
        this.n += a.length;
    }
    color(c: Color | undefined): void {
        if (c === undefined) { this.u(0); this.f(0); this.f(0); this.f(0); this.f(0); return; }
        const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
        this.u(1); this.f(r); this.f(g); this.f(b); this.f(a ?? 1);
    }
    result(): Uint32Array { return this.u32.slice(0, this.n); }
    /** The words themselves, until more are written. */
    view(): Uint32Array { return this.u32.subarray(0, this.n); }
    /** Writes again what it wrote from `from` up to `to`. */
    again(from: number, to: number): void {
        this.room(to - from);
        this.u32.copyWithin(this.n, from, to);
        this.n += to - from;
    }
    /** The words from `from` on as one number, mostly another for others. */
    hash(from: number): number {
        let h = 0x811c9dc5;
        for (let i = from; i < this.n; i++) h = Math.imul(h ^ this.u32[i], 0x01000193) ^ (h >>> 15);
        return h;
    }
    /** Whether the words from `from` on are `those`. */
    holds(from: number, those: Uint32Array): boolean {
        if (this.n - from !== those.length) return false;
        for (let i = 0; i < those.length; i++) if (this.u32[from + i] !== those[i]) return false;
        return true;
    }
    /** A copy of the words from `from` on. */
    slice(from: number): Uint32Array { return this.u32.slice(from, this.n); }
    set(i: number, v: number): void { this.u32[i] = v >>> 0; }
    setF(i: number, v: number): void { this.f32[i] = v; }
    append(other: Writer, from = 0, to = other.n): void {
        this.room(to - from);
        this.u32.set(other.u32.subarray(from, to), this.n);
        this.n += to - from;
    }
}

/** Whether a mesh casts, receives, both or neither. */
const shadowCode = (shadow: Shadow3D): number => {
    const casts = shadowCasts(shadow), receives = shadowReceives(shadow);
    return casts ? (receives ? 1 : 2) : receives ? 3 : 0;
};

export function writeTransform(w: Writer, t: Transform3D | undefined, report?: EncodeReport, move?: Move3D): void {
    if (!t) {
        if (!move?.was) { w.u(0); return; }
        t = {};
    }
    let flags = 0;
    if (t.position !== undefined) flags |= 1;
    if (t.rotation !== undefined) flags |= 2;
    if (t.quaternion !== undefined) flags |= 4;
    if (t.scale !== undefined) flags |= 8;
    if (t.lookAt !== undefined) flags |= 16;
    if (t.visible === false) flags |= 32;
    const wrong = shadowIssue3D(t.shadow);
    if (wrong) wrongShadow(report, `A mesh's \`shadow\`: ${wrong} It casts and receives as if there were none.`);
    // Told nothing, what gives light casts none.
    const shadow = wrong || t.shadow == null || (typeof t.shadow === "object" && t.shadow.cast === undefined && t.shadow.receive !== false) ? undefined : t.shadow;
    if (shadow !== undefined) flags |= 64;
    if (t.renderOrder !== undefined) flags |= 128;
    if (move?.was) flags |= 256;
    if (move?.blur) flags |= 512;
    w.u(flags);
    if (flags & 1) w.vec(t.position as VecIn);
    if (flags & 2) {
        w.vec(t.rotation as VecIn);
        w.u(EULER[(t.rotation as { order?: string }).order ?? "XYZ"] ?? 0);
    }
    if (flags & 4) { const q = t.quaternion!; w.f(q.x); w.f(q.y); w.f(q.z); w.f(q.w); }
    if (flags & 8) w.vec(t.scale as VecIn);
    if (flags & 16) w.vec(t.lookAt as VecIn);
    if (flags & 64) w.u(shadowCode(shadow!));
    if (flags & 128) w.f(t.renderOrder);
    if (flags & 256) {
        const { position, rotation, quaternion, scale, lookAt } = move!.was!;
        writeTransform(w, { position, rotation, quaternion, scale, lookAt });
    }
    if (flags & 512) w.floats(move!.blur!);
}

/** A count and each place, or as flat arrays: the count, how many numbers a scale is, whether they turn, and the arrays. */
export function writePlaces(w: Writer, of: Instances3DInput, report: EncodeReport): void {
    if (!isFlat3D(of)) {
        w.u(0); w.u(of.length);
        for (const t of of) writeTransform(w, t, report);
        return;
    }
    const { positions, rotations, scales } = of, n = positions.length / 3;
    w.u(1); w.u(n); w.u(n && scales ? scales.length / n : 0); w.u(rotations ? 1 : 0);
    w.floats(positions);
    if (rotations) w.floats(rotations);
    if (scales) w.floats(scales);
}

function wrongShadow(report: EncodeReport | undefined, message: string): void {
    const feature = "mesh:shadow";
    if (!report?.issues?.some((said) => said.feature === feature && said.message === message)) report?.issues?.push({ kind: "params", feature, message });
}
