import { afterAll, describe, expect, it } from "vitest";
import { Geo, Graphics3D, Scene3D, type LitMaterial3D, type Material3D } from "@motionscript/core";
import { NORMALS, SIZE, adapter, flat, grey, lab, linear, most, sunAt, type Rgb } from "./lab.js";

describe.runIf(adapter)("light inside a body", () => {
    const { draw, front, lit, issues, free } = lab();
    afterAll(free);

    const wax = (radius: number, more: object = {}): Material3D => ({ type: "lit", fill: "#c0c0c0", roughness: 1, subsurface: { radius, ...more } });
    const plain: Material3D = { type: "lit", fill: "#c0c0c0", roughness: 1 };
    type Sun = { shadows?: boolean; from?: Rgb; size?: number; mesh?: object };

    const ball = (material: Material3D, { shadows = false, from = [1, 0, 0], size = 1, mesh = {} }: Sun = {}) => {
        const scene = new Scene3D().orthographic({ position: [0, 0, 10 * size], target: [0, 0, 0], frustumHeight: 2 * size, near: size, far: 20 * size }).tone({ mapping: "none" });
        scene.light({ type: "sun", ...sunAt(from), intensity: 1.5 });
        if (shadows) scene.shadows();
        return scene.draw(new Graphics3D().sphere({ radius: size, segments: 128, material, ...mesh }));
    };
    /** All a ball sends out under one sun from the side: every way round it is alike, and a slice as wide as any other has as much of its surface. */
    const sent = (px: Uint8Array): number => Array.from({ length: SIZE }, (_, x) => linear(px[((SIZE / 2) * SIZE + x) * 4]!)).reduce((sum, v) => sum + v);
    const at = (px: Uint8Array, x: number, y = 0): number => linear(px[(Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4 + 1]!);

    /** Patches of 4 by 4 pixels, for the pixels of one are lit by a different spot each. */
    const patches = (px: Uint8Array): number[] => {
        const sums = new Array<number>((SIZE / 4) ** 2).fill(0);
        for (let i = 0; i < SIZE * SIZE; i++) sums[(i % SIZE >> 2) + (Math.floor(i / SIZE) >> 2) * (SIZE / 4)]! += px[i * 4 + 1]! / 16;
        return sums;
    };

    it("sends back what came in and no more, under one sun", async () => {
        const without = sent(await draw(ball(plain)));
        for (const shadows of [false, true]) {
            for (const radius of [0.02, 0.1, 0.4, 1.5, 10]) {
                const share = sent(await draw(ball(wax(radius), { shadows }))) / without;
                expect(share, `${radius} ${shadows}`).toBeLessThan(1.01);
                expect(share, `${radius} ${shadows}`).toBeGreaterThan(0.9);
            }
        }
    });

    it("sends no more where indirect light is on, with nothing near to light", async () => {
        for (const radius of [0.1, 1.5]) {
            const without = sent(await draw(ball(wax(radius), { shadows: true })));
            const share = sent(await draw(ball(wax(radius), { shadows: true }).indirect({}))) / without;
            expect(share, `${radius}`).toBeLessThan(1.02);
            expect(share, `${radius}`).toBeGreaterThan(0.95);
        }
    });

    it("sends back as much of even light, and none where there is none", async () => {
        const env = grey(0.5);
        const without = await lit(env, plain, NORMALS);
        for (const radius of [0.05, 0.5, 5]) (await lit(env, wax(radius), NORMALS)).forEach((c, i) => c.forEach((v, k) => expect(Math.abs(v - without[i]![k]!)).toBeLessThan(0.006)));
        (await lit(env, wax(0.5, { color: "#ff4020" }), NORMALS)).forEach((c, i) => c.forEach((v, k) => expect(v).toBeLessThan(without[i]![k]! + 0.006)));
        const dark = await draw(front(new Graphics3D().sphere({ radius: 1, material: wax(1) })));
        expect(most(dark, dark.map((_, i) => (i % 4 === 3 ? 255 : 0)))).toBe(0);
    });

    it("reaches past the edge of the shade, red farther than blue on skin", async () => {
        const px = await draw(ball(wax(0.3, { color: "#ff5030" }), { shadows: true }));
        const i = (SIZE / 2) * SIZE + Math.floor(SIZE * 0.45);
        const [r, , b] = [px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!];
        expect(at(await draw(ball(plain, { shadows: true })), -0.1)).toBe(0);
        expect(linear(r)).toBeGreaterThan(0.02);
        expect(linear(r)).toBeGreaterThan(linear(b) * 2);
    });

    it("glows on the side away from the light where it is thin, with a map and without", async () => {
        const [thin, solid] = [wax(2), wax(0.1)];
        for (const shadows of [false, true]) {
            const glow = at(await draw(ball(thin, { shadows, from: [0, 0, -1] })), 0);
            expect(glow, `${shadows}`).toBeGreaterThan(0.05);
            expect(at(await draw(ball(solid, { shadows, from: [0, 0, -1] })), 0)).toBeLessThan(0.002);
            // Not in a map, it goes by how thick it is.
            expect(at(await draw(ball(thin, { shadows, from: [0, 0, -1], mesh: { shadow: "receive" } })), 0)).toBeCloseTo(glow, 1);
        }
    });

    it("lets light through leaves and grass, alone and scattered", async () => {
        const quad = Geo.buffer({ position: [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], normal: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], index: [0, 1, 2, 0, 2, 3] });
        // Has its triangles both ways around, and normals that point up.
        const grass = Geo.grass({ blades: 24, height: 1, width: 0.25, spread: 0.5, bend: 0.2 });
        const leaf = { fill: "#ffffff", roughness: 1, faces: "both", subsurface: { color: "#ff2000", radius: 0.02 } } as const;
        for (const [name, geometry] of [["leaf", quad], ["grass", grass]] as const) for (const shadows of [false, true]) {
            const picture = async (copies: boolean, z: number) => {
                const g = new Graphics3D();
                if (copies) g.scatter({ along: [[0, 0, 0], [0.001, 0, 0]], count: 1, turn: 0, things: { geometry, material: leaf } });
                else g.mesh(geometry, leaf);
                const scene = new Scene3D().orthographic({ position: [0, 0.5, 5], target: [0, 0.5, 0], frustumHeight: 1.4, near: 0.1, far: 20 }).tone({ mapping: "none" }).indirect(null).light({ type: "sun", ...sunAt([0, 0.3, z]), intensity: 2 });
                if (shadows) scene.shadows();
                const px = await draw(scene.draw(g));
                return [0, 2].map((c) => { let sum = 0; for (let i = c; i < px.length; i += 4) sum += linear(px[i]!); return sum / (SIZE * SIZE); }) as [number, number];
            };
            const what = `${name} ${shadows}`;
            const [behind, before] = [await picture(true, -1), await picture(true, 1)];
            expect(behind[0], what).toBeGreaterThan(0.02);
            expect(behind[0] / behind[1], what).toBeGreaterThan(2);
            expect(before[0] / before[1], what).toBeLessThan(1.6);
            for (const [z, scattered] of [[-1, behind], [1, before]] as const) (await picture(false, z)).forEach((v, k) => expect(Math.abs(v - scattered[k]!), what).toBeLessThan(0.1 * scattered[0]));
        }
        expect(issues()).toEqual([]);
    });

    it("looks the same ten times as big or small, as its radius is", async () => {
        const one = patches(await draw(ball(wax(0.4), { shadows: true })));
        for (const size of [0.1, 10]) patches(await draw(ball(wax(0.4 * size), { shadows: true, size }))).forEach((v, i) => expect(Math.abs(v - one[i]!)).toBeLessThan(3));
    });

    it("shows both faces of a sheet the light behind it, and shades one that is the face of something", async () => {
        const sheet = (faces: "both" | "front", from: Rgb) => ball(plain, { from }).draw(new Graphics3D().plane({ width: 2, height: 2, position: [0, 0, 1.5], material: { ...(wax(0.01) as LitMaterial3D), faces } as Material3D }));
        const [near, behind] = [at(await draw(sheet("both", [0, 0, 1])), 0), at(await draw(sheet("both", [0, 0, -1])), 0)];
        expect(behind).toBeGreaterThan(0.05);
        expect(behind).toBeCloseTo(near, 1);
        expect(at(await draw(sheet("front", [0, 0, -1])), 0)).toBe(0);
        expect(at(await draw(sheet("front", [0, 0, 1])), 0)).toBeGreaterThan(near * 1.8);
    });

    it("comes up from nothing", async () => {
        const none = await draw(ball({ ...(plain as LitMaterial3D), subsurface: { amount: 0, radius: 1 } } as Material3D, { shadows: true }));
        expect(most(none, await draw(ball(plain, { shadows: true })))).toBe(0);
        expect(most(none, await draw(ball(wax(1, { amount: 0.002 }), { shadows: true })))).toBeLessThanOrEqual(3);
        expect(issues()).toEqual([]);
    });

    it("lets a flame in it, or just over it, light what stands around", async () => {
        const table = async (subsurface: object | undefined, y: number) => {
            const scene = new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 4 }).tone({ mapping: "none" }).shadows();
            scene.light({ type: "lamp", position: [0, y, 0], intensity: 2 });
            scene.draw(new Graphics3D().box({ width: 0.8, height: 1, depth: 0.8, material: { ...(plain as LitMaterial3D), subsurface } as Material3D }).plane({ width: 4, height: 4, position: [0, 0, -1], material: plain }));
            return at(await draw(scene), 0, -0.45);
        };
        expect(await table(undefined, 0.7)).toBeLessThan(0.02);
        expect(await table({ radius: 0.3 }, 0.7)).toBeGreaterThan(0.03);
        expect(await table({ radius: 0.05 }, 0.7)).toBeLessThan(0.02);
        expect(await table({ radius: 0.05 }, 0)).toBeGreaterThan(0.03);
    });

    it("works beside a picture, a coat, a sheen and layers, in the light of a sky", async () => {
        const of = (more: object): Material3D => ({ ...(wax(0.3) as LitMaterial3D), ...more }) as Material3D;
        const sky = { sky: flat([0.5, 0.25, 0.25]) };
        for (const more of [{ coat: {} }, { sheen: {} }, { layers: [{ changes: [{ slot: "color", color: "#ff0000", amount: 0.5 }] }] }, { maps: { normal: { noise: "fbm", scale: 9 } } }]) {
            const px = await lit({ src: "sky" } as never, of(more), NORMALS, sky);
            px.forEach((c) => c.forEach((v) => expect(v).toBeGreaterThan(0.02)));
            expect(issues()).toEqual([]);
        }
    });

    it("falls from light to shade without a step or a stain", async () => {
        const size = 512;
        const big = lab(size);
        const from: Rgb = [0.94, 0.33, 0.1];
        for (const [fill, color, radius] of [["#e9e4da", "#fff0dc", 0.06], ["#e0b196", "#ff7a55", 0.025]] as const) {
            const px = await big.draw(ball({ type: "lit", fill, roughness: 1, subsurface: { color, radius } }, { shadows: true, from, size: 0.5, mesh: { segments: 256 } }));
            const value = (x: number, y: number, c: number) => px[(y * size + x) * 4 + c]!;
            const inside = (x: number, y: number) => Math.hypot(x - size / 2, y - size / 2) < size * 0.42;
            let worst = 0;
            for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (inside(x, y)) for (let c = 0; c < 3; c++) {
                // The nearest show a grid of two pixels, the next ones a patch.
                for (const by of [1, 2]) {
                    worst = Math.max(worst, Math.abs(value(x, y, c) - (value(x - by, y, c) + value(x + by, y, c) + value(x, y - by, c) + value(x, y + by, c)) / 4));
                }
            }
            expect(worst, `${color} a pixel beside its neighbours`).toBeLessThanOrEqual(2);
            // Straight across, from where it is lit.
            const way = Math.hypot(from[0], from[1]);
            for (let c = 0; c < 3; c++) for (let d = 0.4 * size, last = 255; d > -0.4 * size; d--) {
                const now = value(Math.round(size / 2 + (d * from[0]) / way), Math.round(size / 2 - (d * from[1]) / way), c);
                expect(now, `${color} at ${d}`).toBeLessThanOrEqual(last + 1);
                last = Math.min(last, now);
            }
        }
        big.free();
    });
});
