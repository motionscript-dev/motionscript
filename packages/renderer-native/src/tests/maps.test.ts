import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Solid, type Geometry3D, type MaterialMaps3D } from "@motionscript/core";
import { adapter, boards, lab, loaded, most, picture, SIZE, type Rgb } from "./lab.js";

/** Pictures laid on a mesh by the size of a tile, however the mesh is made. */

const checker = picture(64, (x, y) => ((x < 32) !== (y < 32) ? [30, 60, 160] : [240, 200, 60]));
const plain = (maps: MaterialMaps3D) => Mat.lit({ lighting: { type: "unlit" }, maps: { color: checker, ...maps } });

/** Where the colour changes along the row `y`. */
const edges = (px: Uint8Array, y: number): number[] => {
    const blue = (x: number) => px[(y * SIZE + x) * 4 + 2]! > 100;
    return Array.from({ length: SIZE - 1 }, (_, x) => x + 1).filter((x) => blue(x) !== blue(x - 1));
};

interface Raw { position: number[]; uv: number[]; normal: number[]; index: number[] }
/** A 2 x 2 m board of 8 x 8 quads, with what `change` does to it. */
function board(change: (mesh: Raw) => void = () => {}): Geometry3D {
    const mesh: Raw = { position: [], uv: [], normal: [], index: [] };
    for (let i = 0; i < 81; i++) {
        const u = (i % 9) / 8, v = Math.floor(i / 9) / 8;
        mesh.position.push(u * 2 - 1, v * 2 - 1, 0);
        mesh.uv.push(u, v);
        mesh.normal.push(0, 0, 1);
    }
    for (let q = 0; q < 64; q++) {
        const a = Math.floor(q / 8) * 9 + (q % 8);
        mesh.index.push(a, a + 1, a + 10, a, a + 10, a + 9);
    }
    change(mesh);
    return { type: "buffer", position: Float32Array.from(mesh.position), uv: Float32Array.from(mesh.uv), normal: Float32Array.from(mesh.normal), index: Uint32Array.from(mesh.index) };
}

describe.skipIf(!adapter)("a tile of half a metre", () => {
    it("is as big on a mesh with something wrong in it", { timeout: 60_000 }, async () => {
        const one = lab();
        const row = async (g: Geometry3D) => edges(await one.draw(one.front(new Graphics3D().mesh(g, { material: plain({ size: 0.5 }) }))), 40);
        const sound = await row(board());
        expect(sound).toHaveLength(7);
        expect(one.issues()).toEqual([]);
        // The first triangle's third corner, its uv beside the line between the other two.
        const sliver = (by: number) => (m: Raw) => { m.uv[20] = 1 / 16; m.uv[21] = by; };
        const cases: Record<string, (m: Raw) => void> = {
            "a uv sliver of 1e-3": sliver(1e-3),
            "a uv sliver of 1e-7": sliver(1e-7),
            "a corner nowhere": (m) => { m.position[0] = NaN; },
            "an endless corner": (m) => { m.position[0] = Infinity; },
            "a uv nowhere": (m) => { m.uv[0] = NaN; },
        };
        for (const [name, change] of Object.entries(cases)) {
            const seen = await row(board(change));
            expect(seen, name).toHaveLength(7);
            seen.forEach((x, i) => expect(Math.abs(x - sound[i]!), name).toBeLessThanOrEqual(1));
        }
        one.free();
    });

    it("is as big on a mesh whose indices don't add up", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const extra of [[0, 1, 999], [0], [0xffffffff, 0, 1, 2]]) {
            const g = board((m) => { m.index.push(...extra); });
            expect(edges(await one.draw(one.front(new Graphics3D().mesh(g, { material: plain({ size: 0.5 }) }))), 40)).toHaveLength(7);
        }
        one.free();
    });

    it("says what is wrong with a mesh once", { timeout: 60_000 }, async () => {
        const one = lab();
        const issues = async (g: Geometry3D) => {
            for (let i = 0; i < 3; i++) await one.draw(one.front(new Graphics3D().mesh(g, { material: plain({ size: 0.5 }) }).mesh(g, { material: plain({ size: 0.25 }) })));
            return one.issues();
        };
        expect(await issues(board((m) => { m.index.push(0, 1, 999); }))).toMatchObject([{ feature: "mesh:geometry", message: expect.stringMatching(/1 .*triangle/) }]);
        const nowhere = await issues(board((m) => m.uv.fill(0)));
        expect(nowhere).toMatchObject([{ feature: "material:maps.size", message: expect.stringContaining('projection: "object"') }]);
        one.free();
    });

    it("goes a whole number of times around a closed shape", { timeout: 120_000 }, async () => {
        const one = lab();
        const ramp = Mat.lit({ lighting: { type: "unlit" }, maps: { color: { ...picture(256, (x) => [x, x, x], { magFilter: "nearest", minFilter: "nearest" }), colorSpace: "linear" }, size: 0.47 } });
        const solids = {
            cylinder: Solid.cylinder({ radius: 0.8, height: 1.6, segments: 64 }),
            cone: Solid.cone({ radius: 0.9, height: 1.6, segments: [64, 4] }),
            sphere: Solid.sphere({ radius: 0.9, segments: 64 }),
            capsule: Solid.capsule({ radius: 0.5, height: 1 }),
            lathe: Solid.lathe({ points: [[0, -0.8], [0.8, -0.4], [0.7, 0.5], [0, 0.8]], segments: 64 }),
        };
        const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        for (const [name, solid] of Object.entries(solids)) {
            // The value in front of one pixel while the shape turns once.
            const seen: number[] = [];
            for (let y = 0; y < 360; y++) seen.push(linear((await one.draw(one.front(new Graphics3D().mesh(solid, { material: ramp, rotation: { x: 0, y, z: 0 } }))))[(52 * SIZE + 48) * 4]! / 255));
            const steps = seen.map((v, i) => { const d = v - seen[(i + 359) % 360]!; return d - Math.round(d); });
            const usual = [...steps].sort((a, b) => a - b)[180]!;
            expect(Math.max(...steps.map((d) => Math.abs(d - usual))), name).toBeLessThan(0.05);
        }
        one.free();
    });

    it("is the same turned all the way round, and a little when turned a little", { timeout: 60_000 }, async () => {
        const one = lab();
        const turned = (rotation: number) => one.draw(one.front(new Graphics3D().cylinder({ radius: 0.6, height: 1.8, segments: 96, material: plain({ size: 1.2, rotation }) })));
        const still = await turned(0);
        expect(most(still, await turned(360))).toBeLessThanOrEqual(1);
        const mean = (px: Uint8Array) => px.reduce((sum, v, i) => sum + Math.abs(v - still[i]!), 0) / px.length;
        expect(mean(await turned(0.1))).toBeLessThan(1);
        one.free();
    });

    it("counts the size a file gives its parts, not the scene's", { timeout: 60_000 }, async () => {
        const one = lab();
        const parts = { board: plain({ size: 0.5 }) };
        const model = async (stored: number, scale = 1) => edges(await one.draw(one.front(new Graphics3D().model({ src: "board.glb", parts, scale })), {}, await boards({ name: "board", stored })), 40);
        const metres = await model(1);
        expect(metres).toHaveLength(7);
        expect(await model(100)).toEqual(metres);
        // Made smaller by the scene its tiles are smaller with it: as many, closer together, and the board's own two sides.
        expect((await model(1, 0.5)).filter((x) => x > 26 && x < 70)).toEqual([30, 36, 42, 48, 54, 60, 66]);
        one.free();
    });

    it("asks for uvs in a model that has none", { timeout: 60_000 }, async () => {
        const one = lab();
        const g = new Graphics3D().model({ src: "board.glb", parts: { board: plain({ size: 0.5 }) } });
        await one.draw(one.front(g), {}, await boards({ name: "board", uv: false }));
        expect(one.issues()).toMatchObject([{ kind: "missing", message: expect.stringContaining("has no UVs") }]);
        one.free();
    });

    it("is each part's own on a mesh that is posed", { timeout: 60_000 }, async () => {
        const one = lab();
        const g = new Graphics3D().model({ src: "boards.glb", parts: { left: plain({ size: 1 }), right: plain({ size: 0.5 }) }, scale: 0.5 });
        const still = await one.draw(one.front(g), {}, await boards({ name: "left" }, { name: "right" }));
        expect(edges(still, 40).filter((x) => x < 47)).toHaveLength(3);
        expect(edges(still, 40).filter((x) => x > 49)).toHaveLength(7);
        expect(most(still, await one.draw(one.front(g), {}, await boards({ name: "left", morph: true }, { name: "right", morph: true })))).toBe(0);
        // Beside one that is laid by its uvs alone.
        const mixed = new Graphics3D().model({ src: "boards.glb", parts: { left: Mat.lit({ lighting: { type: "unlit" } }), right: plain({ size: 0.5 }) }, scale: 0.5 });
        expect(edges(await one.draw(one.front(mixed), {}, await boards({ name: "left", morph: true }, { name: "right", morph: true })), 40).filter((x) => x > 49)).toHaveLength(7);
        one.free();
    });

    it("leaves a layer's picture as it is", { timeout: 60_000 }, async () => {
        const one = lab();
        const spots = picture(32, (x, y) => (Math.hypot(x - 16, y - 16) < 8 ? [255, 255, 255] : [0, 0, 0])), white = picture(4, () => [255, 255, 255]);
        const spotted = (maps: MaterialMaps3D) => one.draw(one.front(new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ lighting: { type: "realistic" }, maps, layers: [{ mask: { type: "picture", picture: spots, scale: 2 }, material: { fill: "#ff0000" } }] }) })).light({ type: "ambient", intensity: 0.64 }));
        expect(most(await spotted({ color: white }), await spotted({ color: white, size: 0.25 }))).toBeLessThanOrEqual(1);
        one.free();
    });

    it("is measured once for all its sizes", { timeout: 60_000 }, async () => {
        const one = lab();
        const n = 600, position = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), index = new Uint32Array((n - 1) ** 2 * 6);
        for (let i = 0; i < n * n; i++) {
            uv.set([(i % n) / n, Math.floor(i / n) / n], i * 2);
            position.set([uv[i * 2]! * 2 - 1, uv[i * 2 + 1]! * 2 - 1, 0], i * 3);
        }
        for (let q = 0; q < (n - 1) ** 2; q++) {
            const a = Math.floor(q / (n - 1)) * n + (q % (n - 1));
            index.set([a, a + 1, a + n + 1, a, a + n + 1, a + n], q * 6);
        }
        const g: Geometry3D = { type: "buffer", position, uv, index };
        const took = async (size: number) => {
            const from = performance.now();
            await one.draw(one.front(new Graphics3D().mesh(g, { material: plain({ size }) })));
            return performance.now() - from;
        };
        const first = await took(0.5);
        const later: number[] = [];
        for (let i = 1; i <= 7; i++) later.push(await took(0.5 + i * 0.01));
        expect(later.sort((a, b) => a - b)[3]).toBeLessThan(first / 4);
        one.free();
    });
});

describe.skipIf(!adapter)("a picture file", () => {
    const COLORS: Rgb[] = [[255, 0, 0], [0, 0, 255], [0, 255, 0]];
    const mid = (px: Uint8Array) => [...px.subarray((SIZE / 2 * SIZE + SIZE / 2) * 4).subarray(0, 3)];
    const card = (one: ReturnType<typeof lab>, src: string) => one.front(new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ lighting: { type: "unlit" }, maps: { color: { src } } }) }));

    // Image ids start over with each scene, so the next one's picture is uploaded as the last one's was.
    it("is the scene's own, not the one a scene before it had, whatever their sizes", { timeout: 60_000 }, async () => {
        for (const sizes of [[16, 32, 64], [32, 32, 32], [64, 32, 64]]) {
            const one = lab();
            sizes.forEach((size, i) => one.images.set(`${i}.png`, loaded(size, COLORS[i]!)));
            for (const i of [0, 1, 2, 0]) expect(mid(await one.draw(card(one, `${i}.png`))), `${i} of ${sizes}`).toEqual(COLORS[i]);
            one.free();
        }
    });

    it("that is replaced by one of another size shows the new one", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const [i, size] of [16, 32, 16].entries()) {
            one.images.set("photo.png", loaded(size, COLORS[i]!));
            expect(mid(await one.draw(card(one, "photo.png"))), `${size}`).toEqual(COLORS[i]);
        }
        one.free();
    });
});
