import { beforeAll, describe, expect, it, vi } from "vitest";
import { type BufferGeometry3D, Graphics3D, type Material3D, type RenderIssue, Scene3D, Solid, type WearWidths3D } from "@motionscript/core";
import { encodeScene3D } from "../encode";
import type { ModelGeometry } from "../gltf";
import { connect, type Modeler, type ModelerExports } from "../modeler";
import { SolidStore } from "../solid-store";
import { MOST_WORN, radiiFor, toWear, wearAt, WornMeshes, type WornGeometry } from "../wear";

const { readFileSync } = await import("node:fs" as string);
let modeler: Modeler;
let measured = 0;
beforeAll(async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(new URL("../../../pkg/ms_model.wasm", import.meta.url)), {});
    const { build, wear } = connect(instance.exports as unknown as ModelerExports);
    modeler = { build, wear: (...of) => (measured++, wear(...of)) };
});

// Measuring takes a second or more where other tests run beside it.
vi.setConfig({ testTimeout: 60_000 });

type P = [number, number, number];
const store = () => new SolidStore({ letters: () => null, playing: () => false, modeler });
const wornOf = (s: Solid, width: number, issues: RenderIssue[] = []) => store().mesh(s.faced(), "a", issues, { edges: width, creases: width }) as unknown as WornGeometry;
const at = (g: BufferGeometry3D, i: number): P => [g.position[i * 3], g.position[i * 3 + 1], g.position[i * 3 + 2]];
const less = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: P): P => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The closeness the renderer makes of a measured bend (`within.rs`' `near`). */
const near = (bend: number) => (bend > 0.2 ? (bend - 0.2) / 0.55 : 3 * bend - 0.6);

/** Points all over a mesh, `step` apart, with the way their triangle faces. */
function cloud(g: BufferGeometry3D, step: number): { p: P; n: P }[] {
    const out: { p: P; n: P }[] = [];
    const index = g.index!;
    for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [at(g, index[t]), at(g, index[t + 1]), at(g, index[t + 2])];
        const n = unit(cross(less(b, a), less(c, a)));
        const k = Math.max(1, Math.ceil(Math.max(Math.hypot(...less(b, a)), Math.hypot(...less(c, a)), Math.hypot(...less(c, b))) / step));
        for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
            const [u, v] = [i / k, j / k];
            out.push({ p: [0, 1, 2].map((x) => a[x] + (b[x] - a[x]) * u + (c[x] - a[x]) * v) as P, n });
        }
    }
    return out;
}

/** A cube of one, each side of n by n squares. */
function gridBox(n: number): BufferGeometry3D {
    const position: number[] = [], normal: number[] = [], index: number[] = [];
    for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
        const from = position.length / 3;
        for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
            const p = [0, 0, 0], q = [0, 0, 0];
            [p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3], q[axis]] = [side / 2, i / n - 0.5, j / n - 0.5, side];
            position.push(...p);
            normal.push(...q);
        }
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
            const a = from + j * (n + 1) + i, [b, c, d] = [a + 1, a + n + 1, a + n + 2];
            index.push(...(side > 0 ? [a, b, d, a, d, c] : [a, d, b, a, c, d]));
        }
    }
    return { type: "buffer", staticData: true, position: Float32Array.from(position), normal: Float32Array.from(normal), index: Uint32Array.from(index) };
}

/** By brute force: how far the nearest place is that is turned away by 40 degrees or more, and lies below (out) or above (in) this one. */
function distances(points: { p: P; n: P }[], p: P, n: P): { out: number; into: number } {
    let [out, into] = [Infinity, Infinity];
    for (const q of points) {
        if (dot(q.n, n) > 0.766) continue;
        const to = less(q.p, p), d = Math.hypot(...to), up = dot(to, n);
        if (up < -0.1 * d && d < out) out = d;
        if (up > 0.1 * d && d < into) into = d;
    }
    return { out, into };
}

/** The share of places all over it where what was measured and brute force agree on what is an edge or a crease. */
function agreement(s: Solid, width: number) {
    const plain = store().mesh(s.faced(), "a", [])!, g = wornOf(s, width);
    const points = cloud(plain, width / 3);
    const { index } = g, { values } = g.wear;
    const corners = (t: number) => [0, 1, 2].map((k) => at(g, index![t + k])), across = ([a, b, d]: P[]) => cross(less(b, a), less(d, a));
    let whole = 0;
    for (let t = 0; t < index!.length; t += 3) whole += Math.hypot(...across(corners(t)));
    let [right, all, edges, creases, due] = [0, 0, 0, 0, 0];
    for (let t = 0; t < index!.length; t += 3) {
        const c = [index![t], index![t + 1], index![t + 2]], [a, b, d] = corners(t), n = across([a, b, d]);
        // As many as its share of the whole.
        for (due += Math.hypot(...n) / whole * 400; due >= 1; due--) {
            const [x, y] = [(t * 0.618 + due * 0.755) % 1, (t * 0.569 + due * 0.324) % 1], share = x + y > 1 ? [x + y - 1, 1 - x, 1 - y] : [1 - x - y, x, y];
            const { out, into } = distances(points, [0, 1, 2].map((k) => a[k] * share[0] + b[k] * share[1] + d[k] * share[2]) as P, unit(n));
            ([[0, out], [1, into]] as const).forEach(([k, truth]) => {
                const said = 1 - c.reduce((sum, i, j) => sum + near(values[i * 2 + k]) * share[j], 0);
                // Neither has to know which side of the border a point is on that lies on it.
                if (truth > 0.6 * width && truth < 1.4 * width) return;
                all++;
                if (said < 0.85 === truth < width) right++;
                if (truth < width) k ? creases++ : edges++;
            });
        }
    }
    return { share: right / all, edges, creases };
}

describe("where a mesh wears", () => {
    it.each([
        ["a box", Solid.box({ width: 1, height: 1, depth: 1 }), 0.08, true, false],
        ["a bevelled box", Solid.box({ width: 1, height: 1, depth: 1 }).bevel(0.02), 0.08, true, false],
        ["a cylinder", Solid.cylinder({ radius: 0.5, height: 1, segments: 48 }), 0.06, true, false],
        ["a carved shape", Solid.box({ width: 1, height: 1, depth: 1 }).subtract(Solid.box({ width: 0.5, height: 0.5, depth: 0.5, position: [0.4, 0.4, 0.4] })), 0.06, true, true],
        ["two joined", Solid.union(Solid.box({ width: 1, height: 0.3, depth: 1 }), Solid.cylinder({ radius: 0.2, height: 1, segments: 48, position: [0, 0.4, 0] })), 0.05, true, true],
    ])("is where brute force finds it: %s", (_name, solid, width, out, into) => {
        const { share, edges, creases } = agreement(solid, width);
        expect(share).toBeGreaterThan(0.97);
        expect(edges > 0).toBe(out);
        expect(creases > 0).toBe(into);
    });

    it("falls in a straight line from an edge, across a face of two triangles", () => {
        const width = 0.05, g = wornOf(Solid.box({ width: 1, height: 1, depth: 1 }), width);
        let worst = 0;
        for (let i = 0; i < g.position.length / 3; i++) {
            const p = at(g, i).map((v) => 0.5 - Math.abs(v)).sort((a, b) => a - b);
            // Away from the corners, where two edges are near.
            if (p[1] > width || p[2] < 4 * width) continue;
            const to = p[1];
            worst = Math.max(worst, Math.abs(1 - near(g.wear.values[i * 2]) - to / width));
        }
        expect(worst).toBeLessThan(0.15);
    });

    const profile = (g: WornGeometry, scale: number) => [0, 0.25, 0.5, 0.75, 1, 1.5].map((d) => {
        // On the front face, up from the middle of its lower edge: interpolated in the triangle that is there.
        const p: P = [0.013 * scale, (-0.5 + d * 0.05) * scale, 0.5 * scale], { index } = g;
        for (let t = 0; t < index!.length; t += 3) {
            const [ia, ib, ic] = [index![t], index![t + 1], index![t + 2]], [a, b, c] = [at(g, ia), at(g, ib), at(g, ic)];
            if ([a, b, c].some((q) => Math.abs(q[2] - p[2]) > 1e-5 * scale)) continue;
            const area = cross(less(b, a), less(c, a))[2];
            const [u, v, w] = [[b, c], [c, a], [a, b]].map(([q, r]) => cross(less(q as P, p), less(r as P, p))[2] / area);
            if (Math.min(u, v, w) >= -1e-4) return u * near(g.wear.values[ia * 2]) + v * near(g.wear.values[ib * 2]) + w * near(g.wear.values[ic * 2]);
        }
        return NaN;
    });
    it("is the same on a coarse mesh as on a fine one", () => {
        const coarse = profile(wornOf(Solid.box({ width: 1, height: 1, depth: 1 }), 0.05), 1);
        const { mesh } = new WornMeshes().of(gridBox(41), { edges: 0.05, creases: 0.05 }, MOST_WORN, modeler.wear);
        const fine = profile(mesh as WornGeometry, 1);
        // The last is past the width, where there is nothing to see.
        coarse.slice(0, -1).forEach((v, i) => expect(Math.abs(v - fine[i])).toBeLessThan(0.05));
        expect(Math.max(coarse.at(-1)!, fine.at(-1)!)).toBeLessThan(-0.3);
    });

    it("is the same on a thing a hundred times as large, with a width as much larger", () => {
        const one = profile(wornOf(Solid.box({ width: 1, height: 1, depth: 1 }), 0.05), 1);
        const large = profile(wornOf(Solid.box({ width: 100, height: 100, depth: 100 }), 5), 100);
        large.forEach((v, i) => expect(v).toBeCloseTo(one[i], 2));
    });

    it("leaves a mesh closed, its parts where they are, and its own vertices as they were", () => {
        const solid = Solid.box({ part: "wood" }).subtract(Solid.cylinder({ radius: 0.3, height: 2, part: "hole" }));
        const plain = store().mesh(solid, "a", [])!, g = wornOf(solid, 0.05);
        expect(Array.from(g.position).slice(0, plain.position.length)).toEqual(Array.from(plain.position));
        expect(g.index!.length).toBeGreaterThan(plain.index!.length);
        const area = (m: BufferGeometry3D, part: string) => m.parts!.filter((p) => p.name === part).reduce((sum, p) => {
            for (let t = p.start; t < p.start + p.count; t += 3) sum += Math.hypot(...cross(less(at(m, m.index![t + 1]), at(m, m.index![t])), less(at(m, m.index![t + 2]), at(m, m.index![t])))) / 2;
            return sum;
        }, 0);
        for (const part of ["wood", "hole"]) expect(area(g, part)).toBeCloseTo(area(plain, part), 3);
        const open = new Map<string, number>();
        const key = (i: number) => at(g, i).map((v) => Math.round(v * 1e5)).join();
        for (let t = 0; t < g.index!.length; t += 3) for (let k = 0; k < 3; k++) {
            const [a, b] = [key(g.index![t + k]), key(g.index![t + (k + 1) % 3])];
            if (a === b) continue;
            open.set(`${a}>${b}`, (open.get(`${a}>${b}`) ?? 0) + 1);
            open.set(`${b}>${a}`, (open.get(`${b}>${a}`) ?? 0) - 1);
        }
        expect([...open.values()].filter((v) => v !== 0)).toHaveLength(0);
    });

    it("takes strips along a straight edge, not a row of small triangles", () => {
        const long = wornOf(Solid.box({ width: 20, height: 1, depth: 1 }), 0.05), plain = wornOf(Solid.box({ width: 20, height: 1, depth: 1 }), 0);
        expect(plain.index!.length / 3).toBe(12);
        expect(long.index!.length / 3).toBeLessThan(3000);
        // A box has no creases, and so nothing is cut for them.
        const creases = store().mesh(Solid.box({ width: 20, height: 1, depth: 1 }).faced(), "a", [], { edges: 0, creases: 0.05 })!;
        expect(creases.index!.length / 3).toBe(12);
    });

    it("carries what else a vertex has: a skin, a colour, a morph", () => {
        const box = toWear(store().mesh(Solid.box().faced(), "a", [])!), n = box.positions.length / 3;
        const tall = (i: number) => box.positions[i * 3 + 1] + 0.5;
        const g: ModelGeometry = {
            type: "buffer", staticData: true, position: box.positions, normal: box.normals, index: box.indices,
            color: Float32Array.from({ length: n * 3 }, (_, i) => tall(Math.floor(i / 3))),
            skin: { joints: Uint16Array.from({ length: n * 4 }, (_, i) => [3, 7, 0, 0][i % 4]), weights: Float32Array.from({ length: n * 4 }, (_, i) => [tall(i >> 2), 1 - tall(i >> 2), 0, 0][i % 4]) },
            morphs: [{ position: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? tall(Math.floor(i / 3)) : 0)) }],
        };
        const { mesh, note } = new WornMeshes().of(g, { edges: 0.0625, creases: 0 }, MOST_WORN, modeler.wear);
        expect(note).toBeNull();
        const count = mesh.position.length / 3;
        expect(count).toBeGreaterThan(n);
        for (let i = 0; i < count; i++) {
            const up = mesh.position[i * 3 + 1] + 0.5;
            const weight = (joint: number) => [0, 1, 2, 3].reduce((sum, j) => sum + (mesh.skin!.joints[i * 4 + j] === joint ? mesh.skin!.weights[i * 4 + j] : 0), 0);
            expect(mesh.color![i * 3]).toBeCloseTo(up, 4);
            expect(mesh.morphs![0].position![i * 3]).toBeCloseTo(up, 4);
            expect(weight(3)).toBeCloseTo(up, 4);
            expect(weight(3) + weight(7)).toBeCloseTo(1, 4);
        }
    });

    it("is looked for in steps, so a width that grows measures a mesh again only now and then", () => {
        const steps = new Set(Array.from({ length: 100 }, (_, i) => wearAt({ edges: 0.01 * (1 + i / 100), creases: 0 }).edges));
        expect(steps.size).toBeLessThanOrEqual(3);
        for (const width of [0.001, 0.02, 0.33]) {
            const { edges, creases } = wearAt({ edges: width, creases: 0 }, 0.01);
            expect(edges).toBeGreaterThanOrEqual(width / 0.01 * 0.999);
            expect(edges).toBeLessThan(width / 0.01 * 1.42);
            expect(creases).toBe(0);
        }
    });

    it("is no wider on an edge than a twentieth of the thing's middle side, in a crease as wide as asked", () => {
        const box = Float32Array.from([0, 0, 0, 3, 1, 0.1, 1, 0.5, 0]);
        expect(radiiFor(box, { edges: 0.02, creases: 0.2 })).toEqual([0.04, 0.4]);
        expect(radiiFor(box, { edges: 0.2, creases: 0.2 })).toEqual([0.1, 0.4]);
        expect(radiiFor(box.map((v) => v * 100), { edges: 0.2, creases: 0 })).toEqual([0.4, 0]);
    });
});

describe("a scene with worn things", () => {
    const look: Material3D = { fill: "#446", layers: [{ where: "edges", width: 0.02, changes: [{ slot: "metal" }] }] };
    const steel = { material: look };
    const drawn = (draw: (g: Graphics3D) => Graphics3D, s = store()) => {
        const scene = new Scene3D(), issues: RenderIssue[] = [], asked: string[] = [];
        scene.draw(draw(new Graphics3D()));
        encodeScene3D(scene, undefined, undefined, undefined, undefined, {
            solid: (solid: Solid, node: string, wear?: WearWidths3D | null) => (asked.push(wear ? "worn" : "plain"), s.mesh(solid, node, issues, wear)),
            worn: (g: ModelGeometry, wear: WearWidths3D, most: number, node: string) => (asked.push("mesh"), s.worn(g, wear, most, node, issues)),
        });
        return { issues, asked };
    };

    it("measures nothing for a material that asks for nothing", () => {
        measured = 0;
        const plain: Material3D = { fill: "red", layers: [{ where: "top", changes: [{ slot: "roughness" }] }] };
        expect(drawn((g) => g.shape(Solid.box(), { material: plain }).shape(Solid.box().bevel(0.1), { fill: "blue" })).asked).toEqual(["plain"]);
        expect(measured).toBe(0);
    });

    it("measures a plain shape, a solid and a mesh, each once", () => {
        const s = store(), position = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
        measured = 0;
        const draw = (g: Graphics3D) => g.shape(Solid.box({ width: 1.01 }), steel).shape(Solid.box({ width: 1.02 }).bevel(0.1), steel)
            .shape({ type: "buffer", position, staticData: true } as never, steel);
        const first = drawn(draw, s);
        expect(first.asked).toEqual(["worn", "worn", "mesh"]);
        expect(first.issues).toEqual([]);
        expect(measured).toBe(3);
        drawn(draw, s);
        expect(measured).toBe(3);
    });

    it("measures only for the part that asks", () => {
        const { asked } = drawn((g) => g.shape(Solid.box({ width: 1.03 }), { fill: "red", parts: { top: look } } as never));
        expect(asked).toEqual(["worn"]);
    });

    it("says so when a mesh has more edges than it can follow", () => {
        const teeth = new Float32Array(40_000 * 9);
        for (let i = 0; i < 40_000; i++) teeth.set([i % 200, i % 2, Math.floor(i / 200), i % 200 + 1, (i + 1) % 2, Math.floor(i / 200), i % 200, i % 2, Math.floor(i / 200) + 1].map((v) => v * 0.05), i * 9);
        const issues: RenderIssue[] = [];
        store().worn({ type: "buffer", position: teeth, staticData: true }, { edges: 0.001, creases: 0 }, 1000, "a", issues);
        expect(issues).toEqual([]);
        store().worn({ type: "buffer", position: teeth, staticData: true }, { edges: 0.001, creases: 0 }, MOST_WORN, "a", issues);
        expect(issues[0].message).toMatch(/more edges and creases than can be followed as finely as a `width` of about 0\.001 takes/);
    });
});
