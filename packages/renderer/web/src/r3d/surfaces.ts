// The surfaces a scene's GPU programs ask about, from frame to frame: which triangles the renderer keeps of each
// (`Asked` in crates/render3d/src/programs/run.rs), sent once and kept while the shape and its size stay the same.

import { surfaceOf, type BufferGeometry3D, type FoundSurface3D, type Geometry3D, type Meshes3D } from "@motionscript/core";
import { nameOf } from "./scattered";

export class SurfaceTable {
    private next = 0;
    private readonly known = new Map<string, number>();
    private readonly live = new Set<string>();
    private fresh: { id: number; words: Uint32Array }[] = [];
    /** What was read of a geometry that is the same object still. */
    private readonly read = new WeakMap<Geometry3D, BufferGeometry3D>();

    begin(): void {
        this.live.clear();
        this.fresh = [];
    }

    /** Which one `found` is to the renderer; `null` while a mesh of it isn't here. */
    slot(found: FoundSurface3D, meshes: Meshes3D): number | "bare" | null {
        const all: { mesh: BufferGeometry3D; at: FoundSurface3D["pieces"][number]["at"] }[] = [];
        for (const { geometry, src, at } of found.pieces) {
            const own = geometry ? [this.meshOf(geometry, found.part !== "", meshes)] : meshes.model(src!);
            if (!own || own.some((m) => !m)) return null;
            for (const mesh of own) all.push({ mesh: mesh!, at });
        }
        const key = JSON.stringify([found.part, all.map(({ mesh, at }) => [nameOf(mesh), at])]);
        let id = this.known.get(key);
        if (id === undefined) {
            const words = cornersOf(all, found.part);
            if (words.length === 0) return "bare";
            this.known.set(key, (id = this.next++));
            this.fresh.push({ id, words });
        }
        this.live.add(key);
        return id;
    }

    /** What the renderer hasn't got yet. It forgets, as this does, what a frame doesn't ask about. */
    end(): readonly { id: number; words: Uint32Array }[] {
        for (const key of this.known.keys()) if (!this.live.has(key)) this.known.delete(key);
        return this.fresh;
    }

    private meshOf(g: Geometry3D, parts: boolean, meshes: Meshes3D): BufferGeometry3D | null {
        if (g.type !== "parametric") return meshes.geometry(g, parts);
        let mesh = this.read.get(g) ?? null;
        if (!mesh && (mesh = meshes.geometry(g, parts))) this.read.set(g, mesh);
        return mesh;
    }
}

const snorm = (v: number) => Math.round(Math.min(Math.max(v, -1), 1) * 32767) & 0xffff;

/** Four words for each corner: its place, and its normal in one. Each triangle's corners go around the way it faces. */
function cornersOf(all: Parameters<typeof surfaceOf>[0], part: string): Uint32Array {
    const { n, corner: c, normal, face } = surfaceOf(all, part), words = new Uint32Array(n * 12), floats = new Float32Array(words.buffer);
    for (let t = 0; t < n; t++) {
        const o = t * 9, ax = c[o + 3] - c[o], ay = c[o + 4] - c[o + 1], az = c[o + 5] - c[o + 2], bx = c[o + 6] - c[o], by = c[o + 7] - c[o + 1], bz = c[o + 8] - c[o + 2];
        const over = (ay * bz - az * by) * face[t * 3] + (az * bx - ax * bz) * face[t * 3 + 1] + (ax * by - ay * bx) * face[t * 3 + 2] < 0;
        for (let k = 0; k < 3; k++) {
            const from = o + (over && k > 0 ? 3 - k : k) * 3, to = t * 12 + k * 4;
            for (let i = 0; i < 3; i++) floats[to + i] = c[from + i];
            let x = normal[from], y = normal[from + 1], z = normal[from + 2];
            if (!(x * x + y * y + z * z > 1e-24)) [x, y, z] = [face[t * 3], face[t * 3 + 1], face[t * 3 + 2]];
            const l = Math.abs(x) + Math.abs(y) + Math.abs(z);
            x /= l; y /= l; z /= l;
            if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)];
            words[to + 3] = (snorm(x) | (snorm(y) << 16)) >>> 0;
        }
    }
    return words;
}
