import { describe, expect, it } from "vitest";
import { Geo, Graphics3D, Scene3D, Solid, type BufferGeometry3D, type FoldMask3D, type MaterialLayer3D } from "@motionscript/core";
import { buildSolid } from "../index.js";
import { adapter, lab, model, most } from "./lab.js";

/** Layers on a mesh's edges and in its creases, against what they may not do. Everything is drawn in even light, painted black on white. */

const { box } = Solid;
type Body = ReturnType<typeof box>;
const black = (type: "edges" | "creases", mask: Omit<FoldMask3D, "type"> = {}, more: Partial<MaterialLayer3D> = {}): MaterialLayer3D => ({ mask: { type, ...mask }, material: { fill: "#000000" }, ...more });
const seen = (from: [number, number, number], g: Graphics3D, high = 1.6) => new Scene3D().orthographic({ position: from, target: [0, 0, 0], frustumHeight: high }).tone({ mapping: null }).light({ type: "ambient", intensity: 1 }).draw(g);
const worn = (layers: readonly MaterialLayer3D[]) => ({ type: "lit", fill: "#ffffff", roughness: 1, layers }) as const;
/** How far two pictures are apart, 0-255 a pixel. */
const apart = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
const median = (of: number[]) => [...of].sort((a, b) => a - b)[of.length >> 1]!;

const room = box({ width: 1.2, height: 0.03, depth: 1 }).union(box({ width: 1.2, height: 0.7, depth: 0.03 }).move([0, 0.35, -0.5]), box({ width: 0.03, height: 0.7, depth: 1 }).move([-0.6, 0.35, 0]), box({ width: 0.3, height: 0.3, depth: 0.3 }).move([0.05, 0.165, -0.335]));
const BODIES: Record<string, [Body, [number, number, number]]> = {
    "room corner": [room, [3, 2.5, 5]],
    shelf: [box({ width: 1, height: 0.4, depth: 0.25 }).subtract(box({ width: 0.94, height: 0.34, depth: 0.24 }).move([0, 0, 0.03])), [1, 1, 4]],
    bracket: [box({ width: 0.4, height: 0.03, depth: 0.3 }).union(box({ width: 0.03, height: 0.4, depth: 0.3 }).move([-0.185, 0.185, 0])), [3, 2, 4]],
};

type Built = { positions: Float32Array; normals: Float32Array; indices: Uint32Array };
/** A solid as plain triangles, each cut in four until no side is longer than `size`. */
function triangles(solid: Body, size = Infinity): BufferGeometry3D {
    const m = buildSolid((solid as unknown as { faced(): { key: string } }).faced().key) as unknown as Built;
    const corner = (i: number) => [...m.positions.subarray(i * 3, i * 3 + 3), ...m.normals.subarray(i * 3, i * 3 + 3)];
    let all = Array.from({ length: m.indices.length / 3 }, (_, t) => [0, 1, 2].map((k) => corner(m.indices[t * 3 + k]!)));
    const long = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) > size;
    const mid = (a: number[], b: number[]) => a.map((v, i) => (v + b[i]!) / 2);
    for (let more = size < Infinity; more;) {
        more = all.some(([a, b, c]) => long(a!, b!) || long(b!, c!) || long(c!, a!));
        if (more) all = all.flatMap(([a, b, c]) => { const [d, e, f] = [mid(a!, b!), mid(b!, c!), mid(c!, a!)]; return [[a!, d, f], [d, b!, e], [f, e, c!], [d, e, f]]; });
    }
    const flat = all.flat();
    return Geo.buffer({ position: Float32Array.from(flat.flatMap((c) => c.slice(0, 3))), normal: Float32Array.from(flat.flatMap((c) => c.slice(3))) });
}

describe.runIf(adapter)("layers on edges and in creases", () => {
    const layers = [black("creases", { width: 0.05 }), black("edges", { width: 0.02 })];

    for (const [name, [solid, from]] of Object.entries(BODIES)) {
        it(`lie where they do however a ${name} is cut into triangles`, { timeout: 60_000 }, async () => {
            const one = lab(256);
            const draw = async (geometry: BufferGeometry3D, on: MaterialLayer3D[]) => (await one.draw(seen(from, new Graphics3D().mesh(geometry, { material: worn(on) })))).slice();
            const coarse = triangles(solid), fine = triangles(solid, 0.02);
            expect(fine.position.length).toBeGreaterThan(30 * coarse.position.length);
            const plain = await draw(coarse, []), a = await draw(coarse, layers), b = await draw(fine, layers);
            expect(apart(a, plain)).toBeGreaterThan(0.1);
            expect(apart(a, b)).toBeLessThan(0.05 * apart(a, plain));
            one.free();
        });
    }

    it("find the folds of a mesh whose points nearly meet, and whose sides are cut unlike", { timeout: 60_000 }, async () => {
        const one = lab(256), [solid, from] = BODIES.shelf!, whole = triangles(solid);
        const draw = async (geometry: BufferGeometry3D, on: MaterialLayer3D[]) => (await one.draw(seen(from, new Graphics3D().mesh(geometry, { material: worn(on) })))).slice();
        const plain = await draw(whole, []), told = await draw(whole, layers);
        let seed = 1;
        const nearly = Geo.buffer({ position: Array.from(whole.position, (v) => v + ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 4e-6), normal: whole.normal! });
        // Every other triangle in two, at the middle of its first side.
        const at = Array.from(whole.position), faces = Array.from(whole.normal!), position: number[] = [], normal: number[] = [];
        for (let t = 0; t < whole.position.length; t += 9) {
            const [a, b, c] = [0, 3, 6].map((k) => at.slice(t + k, t + k + 3)) as [number[], number[], number[]], mid = a.map((v, k) => (v + b[k]!) / 2);
            for (const corner of t % 2 ? [a, mid, c, mid, b, c] : [a, b, c]) {
                position.push(...corner);
                normal.push(...faces.slice(t, t + 3));
            }
        }
        const cut = Geo.buffer({ position: Float32Array.from(position), normal: Float32Array.from(normal) });
        expect(position.length).toBeGreaterThan(whole.position.length);
        for (const other of [nearly, cut]) expect(apart(await draw(other, layers), told)).toBeLessThan(0.02 * apart(told, plain));
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("wear a bevel as an edge", { timeout: 60_000 }, async () => {
        const one = lab(256), even = [black("edges", { noise: null, spread: 1 })];
        const share = async (body: Body) => {
            const draw = async (on: MaterialLayer3D[]) => (await one.draw(seen([3, 2.5, 5], new Graphics3D().mesh(body, { material: worn(on) }), 2))).slice();
            return apart(await draw(even), await draw([]));
        };
        const cube = box({ width: 1, height: 1, depth: 1 }), sharp = await share(cube);
        for (const by of [0.004, 0.012]) expect(await share(cube.bevel(by))).toBeGreaterThan(sharp);
        one.free();
    });

    it("move evenly as their width does", { timeout: 60_000 }, async () => {
        for (const where of ["creases", "edges"] as const) {
            const one = lab(192), steps: number[] = [];
            let last: Uint8Array | undefined;
            for (let i = 0; i <= 48; i++) {
                const now = (await one.draw(seen([3, 2.5, 5], new Graphics3D().mesh(room, { material: worn([black(where, { width: 0.02 + (0.06 * i) / 48, spread: 0.7, noise: { scale: 20 } })]) })))).slice();
                if (last) steps.push(apart(now, last));
                last = now;
            }
            expect(median(steps)).toBeGreaterThan(0);
            expect(Math.max(...steps)).toBeLessThan(3 * median(steps));
            one.free();
        }
    });

    it("leave a mesh's shape and its flat faces alone", { timeout: 60_000 }, async () => {
        const one = lab(256);
        const body = box({ width: 1, height: 0.7, depth: 0.6 }).bevel(0.02);
        const relief = { maps: { height: { noise: "fbm", scale: 5 } }, relief: { height: 0.04 } } as const;
        const draw = async (more: object, at: [number, number, number]) => (await one.draw(seen(at, new Graphics3D().mesh(body, { material: { fill: "#ffffff", ...more } as never })))).slice();
        expect(most(await draw({ ...relief, layers: [black("edges", { width: 0.03 }, { strength: 0 })] }, [3, 2, 4]), await draw(relief, [3, 2, 4]))).toBe(0);
        // The front, but for its edges.
        const front = await draw({ layers: [black("edges", { width: 0.03 }), black("creases")] }, [0, 0, 5]);
        const inner: number[] = [];
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) if (Math.abs(x - 127.5) < 0.43 * 160 && Math.abs(y - 127.5) < 0.28 * 160) inner.push(front[(y * 256 + x) * 4]!);
        expect(Math.min(...inner)).toBe(Math.max(...inner));
        one.free();
    });

    it("keep up with a body that changes shape in every frame", { timeout: 60_000 }, async () => {
        const one = lab(256), ms: number[] = [];
        for (let i = 0; i < 24; i++) {
            const from = performance.now();
            await one.draw(seen([3, 2, 4], new Graphics3D().mesh(box({ width: 1 + i / 100, height: 0.6, depth: 0.5 }).bevel(0.012), { material: worn(layers) })));
            ms.push(performance.now() - from);
        }
        expect(median(ms)).toBeLessThan(30);
        one.free();
    });

    it("wear each copy in its own places", { timeout: 60_000 }, async () => {
        const one = lab(256);
        const px = await one.draw(seen([0, 5, 0.001], new Graphics3D().instances(box({ width: 0.6, height: 0.6, depth: 0.6 }), { instances: [-0.4, 0.4].map((x) => ({ position: [x, 0, 0] as const })), material: worn([black("edges", { width: 0.06, spread: 0.6 })]) })));
        // One is 128 pixels from the other.
        let differ = 0;
        for (let i = 0; i < px.length; i += 4) if ((i / 4) % 256 < 128) differ += Number(Math.abs(px[i]! - px[i + 512]!) > 60);
        expect(differ).toBeGreaterThan(100);
        one.free();
    });

    it("stay in their places on a body that moves its points", { timeout: 60_000 }, async () => {
        // A step, 0.5 aside in the file and brought back by its morph target.
        const m = triangles(box({ width: 0.8, height: 0.3, depth: 0.8 }).union(box({ width: 0.4, height: 0.5, depth: 0.4 }).move([0, 0.2, 0])));
        const file = (morph: number) => {
            const parts = [m.position, m.normal!, Float32Array.from({ length: m.position.length }, (_, i) => (i % 3 === 0 ? -0.5 * morph : 0))].map((a) => Buffer.from(Float32Array.from(a).buffer));
            const [bytes, count] = [parts[0]!.length, m.position.length / 3];
            return model({
                asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, translation: [0.5 * morph, 0, 0] }],
                materials: [{ name: "stone" }], meshes: [{ weights: [1], primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, targets: [{ POSITION: 2 }], material: 0 }] }],
                accessors: parts.map((_, i) => ({ bufferView: i, componentType: 5126, count, type: "VEC3" })), bufferViews: parts.map((_, i) => ({ buffer: 0, byteOffset: i * bytes, byteLength: bytes })),
                buffers: [{ byteLength: 3 * bytes, uri: `data:application/octet-stream;base64,${Buffer.concat(parts).toString("base64")}` }],
            });
        };
        const drawn = async (morph: number, on: MaterialLayer3D[]) => {
            const one = lab(256);
            const px = (await one.draw(seen([3, 2.5, 4], new Graphics3D().model({ src: "step.glb", parts: { stone: worn(on) } })), {}, await file(morph))).slice();
            one.free();
            return px;
        };
        const still = await drawn(0, layers);
        expect(apart(still, await drawn(0, []))).toBeGreaterThan(0.5);
        expect(most(still, await drawn(1, layers))).toBeLessThan(3);
    });

    it("say when their size is no size for the thing, and when there is nothing to lie on", { timeout: 60_000 }, async () => {
        const one = lab(64);
        const said = async (layer: MaterialLayer3D, geometry = box({ width: 1, height: 0.5, depth: 0.5 })) => {
            await one.draw(seen([3, 2, 4], new Graphics3D().mesh(geometry, { material: worn([layer]) })));
            return one.issues().map((i) => i.message).join("\n");
        };
        expect(await said(black("edges"))).toBe("");
        expect(await said(black("edges", { width: 20 }))).toContain("has `width` 20, in metres, and its mesh is 0.5 wide");
        expect(await said(black("edges", { width: 0.01 }, { height: -20 }))).toContain("has `height` -20, in metres");
        expect(await said(black("creases"))).toContain("of a mesh that has none");
        one.free();
    });
});
