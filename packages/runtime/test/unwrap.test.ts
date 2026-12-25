import { describe, expect, it } from "vitest";
import { eachPixel, faceNormal } from "../src/photo-wrap/raster";
import { unwrap, type Unwrapped } from "../src/photo-wrap/unwrap";

interface Mesh { position: number[]; normal: number[]; index: number[] }

/** A tube bent round almost to a ring, thick at one end, with lumps on it: it lies over itself from every side. */
function horn(around = 48, along = 160): Mesh {
    const position: number[] = [], normal: number[] = [], index: number[] = [];
    const point = (i: number, k: number) => {
        const a = (i / around) * 2 * Math.PI, t = (k / along) * 2.6 * Math.PI, r = 0.25 - 0.06 * (k / along) + 0.012 * Math.sin(a * 5 + t * 9), far = 1 + r * Math.cos(a);
        return [far * Math.cos(t), r * Math.sin(a) + t * 0.09, far * Math.sin(t)];
    };
    for (let k = 0; k <= along; k++) for (let i = 0; i < around; i++) {
        const p = point(i, k), n = faceNormal([...p, ...point(i, k + 0.01), ...point(i + 0.01, k)], 0, 1, 2), l = Math.hypot(...n);
        position.push(...p);
        normal.push(...n.map((v) => v / l));
    }
    for (let k = 0; k < along; k++) for (let i = 0; i < around; i++) {
        const a = k * around + i, b = k * around + ((i + 1) % around), c = a + around, d = b + around;
        index.push(a, c, b, b, c, d);
    }
    return { position, normal, index };
}

/** How the triangles lie in a picture of `size`: pixels taken by two, and each one's area there by its area in the world. */
function laid({ position, index }: Mesh, { uv, index: own, texel }: Unwrapped, size: number) {
    const taken = new Int32Array(size * size).fill(-1), kept: number[] = [];
    let twice = 0, once = 0;
    for (let t = 0; t < index.length / 3; t++) {
        const [a, b, c] = [0, 1, 2].map((k) => [uv[own[t * 3 + k] * 2] * size, uv[own[t * 3 + k] * 2 + 1] * size]);
        const world = Math.hypot(...faceNormal(position, index[t * 3], index[t * 3 + 1], index[t * 3 + 2]));
        // From outside, and the picture's rows go down.
        kept.push((-((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * texel * texel) / world);
        eachPixel(a[0], a[1], b[0], b[1], c[0], c[1], 0, 0, size, size, (x, y, wb, wc) => {
            if (wb < 0.01 || wc < 0.01 || wb + wc > 0.99) return;
            if (taken[y * size + x] >= 0) twice++; else once++;
            taken[y * size + x] = t;
        });
    }
    return { twice, once, kept: kept.sort((x, y) => x - y) };
}

describe("unwrap", () => {
    const mesh = horn(), size = 1024, made = unwrap(mesh.position, mesh.normal, mesh.index, { size });

    it("gives every spot a place of its own, the right way round and hardly squeezed", () => {
        const { twice, once, kept } = laid(mesh, made, size);
        expect(twice / once).toBeLessThan(0.0005);
        expect(kept[Math.floor(kept.length * 0.002)]).toBeGreaterThan(0);
        expect(kept[Math.floor(kept.length * 0.05)]).toBeGreaterThan(0.5);
        expect(kept[Math.floor(kept.length / 2)]).toBeGreaterThan(0.8);
        expect(kept[kept.length - 1]).toBeLessThan(1.01);
        expect(Math.min(...made.uv)).toBeGreaterThan(0);
        expect(Math.max(...made.uv)).toBeLessThan(1);
        expect(made.used).toBeGreaterThan(0.35);
        expect(made.patches).toBeLessThan(80);
    });

    it("splits vertices on the seams and only there, and leaves the triangles in their order", () => {
        expect([...made.index].map((v) => made.from[v])).toEqual(mesh.index);
        expect(made.from.length).toBeGreaterThan(mesh.position.length / 3);
        expect(made.from.length).toBeLessThan((mesh.position.length / 3) * 1.4);
    });

    it("keeps patches apart by the gap that was asked for", () => {
        const gap = 10, wide = unwrap(mesh.position, mesh.normal, mesh.index, { size, gap }), patch = new Int32Array(size * size).fill(-1);
        const root = Array.from({ length: wide.from.length }, (_, i) => i), of = (i: number): number => (root[i] === i ? i : (root[i] = of(root[i])));
        for (let t = 0; t < wide.index.length; t += 3) for (const k of [1, 2]) root[of(wide.index[t + k])] = of(wide.index[t]);
        for (let t = 0; t < wide.index.length; t += 3) {
            const p = [0, 1, 2].flatMap((k) => [wide.uv[wide.index[t + k] * 2] * size, wide.uv[wide.index[t + k] * 2 + 1] * size]);
            eachPixel(p[0], p[1], p[2], p[3], p[4], p[5], 0, 0, size, size, (x, y) => { patch[y * size + x] = of(wide.index[t]); });
        }
        let near = 0;
        for (let y = 0; y < size; y++) for (let x = 0; x < size - gap; x++) {
            const own = patch[y * size + x];
            if (own >= 0) for (let d = 1; d < gap - 1; d++) if (patch[y * size + x + d] >= 0 && patch[y * size + x + d] !== own) near++;
        }
        expect(near).toBe(0);
    });

    it("lays the sides of a box flat and whole", () => {
        const position: number[] = [], normal: number[] = [], index: number[] = [];
        for (const axis of [0, 1, 2]) for (const side of [1, -1]) {
            const at = position.length / 3, [u, v] = side > 0 ? [(axis + 1) % 3, (axis + 2) % 3] : [(axis + 2) % 3, (axis + 1) % 3];
            for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = [0, 0, 0], n = [0, 0, 0]; p[axis] = side; p[u] = a; p[v] = b; n[axis] = side; position.push(...p); normal.push(...n); }
            index.push(at, at + 1, at + 2, at, at + 2, at + 3);
        }
        const box = unwrap(position, normal, index, { size: 256 });
        expect(box.patches).toBe(6);
        expect(laid({ position, normal, index }, box, 256).kept[0]).toBeCloseTo(1, 4);
    });

    it("says nothing of no triangles", () => {
        expect(unwrap([], null, []).index).toHaveLength(0);
    });
});
