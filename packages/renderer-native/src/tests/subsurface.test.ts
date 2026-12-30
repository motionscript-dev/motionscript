import { afterAll, describe, expect, it } from "vitest";
import { Env, Geo, Graphics3D, Scene3D, type LitMaterial3D, type Material3D, type Shadow3D } from "@motionscript/core";
import { NORMALS, SIZE, adapter, flat, grey, lab, linear, most, sunAt, type Rgb } from "./lab.js";

describe.runIf(adapter)("light inside a body", () => {
    const { draw, front, lit, issues, passes, free } = lab();
    afterAll(free);

    const wax = (radius: number, more: object = {}): Material3D => ({ type: "lit", fill: "#c0c0c0", roughness: 1, subsurface: { radius, ...more } });
    const plain: Material3D = { type: "lit", fill: "#c0c0c0", roughness: 1 };
    /** What is wrong, but for how far light goes, which is much farther here than in anything real. */
    const others = () => issues().filter((i) => !i.message.includes("subsurface.radius"));
    type Sun = { shadows?: boolean; from?: Rgb; size?: number; mesh?: object };

    const ball = (material: Material3D, { shadows = false, from = [1, 0, 0], size = 1, mesh = {} }: Sun = {}) => {
        const scene = new Scene3D().orthographic({ position: [0, 0, 10 * size], target: [0, 0, 0], frustumHeight: 2 * size, near: size, far: 20 * size }).tone({ mapping: null });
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
            expect(at(await draw(ball(thin, { shadows, from: [0, 0, -1], mesh: { shadow: { cast: false } } })), 0)).toBeCloseTo(glow, 1);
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
                else g.mesh(geometry, { material: leaf });
                const scene = new Scene3D().orthographic({ position: [0, 0.5, 5], target: [0, 0.5, 0], frustumHeight: 1.4, near: 0.1, far: 20 }).tone({ mapping: null }).indirect(null).light({ type: "sun", ...sunAt([0, 0.3, z]), intensity: 2 });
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
        expect(others()).toEqual([]);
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
        expect(others()).toEqual([]);
    });

    it("lets a flame in it, or just over it, light what stands around", async () => {
        const table = async (subsurface: object | undefined, y: number) => {
            const scene = new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 4 }).tone({ mapping: null }).shadows();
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
        for (const more of [{ coat: {} }, { sheen: {} }, { layers: [{ strength: 0.5, material: { fill: "#ff0000" } }] }, { maps: { normal: { noise: "fbm", scale: 9 } } }]) {
            const px = await lit({ src: "sky" } as never, of(more), NORMALS, sky);
            px.forEach((c) => c.forEach((v) => expect(v).toBeGreaterThan(0.02)));
            expect(others()).toEqual([]);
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

    // What `scripts/light-in-a-body.mjs` of the renderer finds, walked step by step: red, green and blue against the light on what faces it.
    const marble = { fill: "#e9e4da", color: "#fff0dc", radius: 0.02 } as const;
    const skin = { fill: "#e0b196", color: "#ff7a55", radius: 0.008 } as const;
    const body = ({ fill, color, radius }: { fill: string; color: string; radius: number }): Material3D => ({ type: "lit", fill, roughness: 1, ior: 1, subsurface: { color, radius } });
    const post = (g: Graphics3D, material: Material3D = plain) => g.box({ width: 0.006, height: 0.2, depth: 0.3, position: [0.055, 0.1, 0], material });
    const near = (g: Graphics3D, light: object, high = 0.13) => new Scene3D().orthographic({ position: [0, 0, 2], target: [0, 0, 0], frustumHeight: high, near: 0.1, far: 10 }).tone({ mapping: null }).shadows({ quality: "high" }).light(light as never).draw(g);
    const side = { type: "sun", ...sunAt([1, 0, 0]), intensity: 1 };
    const three = (px: Uint8Array, x: number, y = 0): Rgb => [0, 1, 2].map((c) => linear(px[(Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4 + c]!)) as Rgb;

    it("falls off past the edge of the shade as light walked through a ball does", async () => {
        const walked = {
            marble: { 60: [0.428, 0.411, 0.376], 80: [0.163, 0.157, 0.142], 90: [0.046, 0.043, 0.04], 100: [0.016, 0.015, 0.013], 120: [0.005, 0.004, 0.003] },
            skin: { 60: [0.386, 0.223, 0.152], 80: [0.137, 0.077, 0.052], 90: [0.02, 0.004, 0.001], 100: [0.003, 0, 0], 120: [0, 0, 0] },
        };
        for (const [name, material] of [["marble", marble], ["skin", skin]] as const) {
            // As bright as 1 on what faces it.
            const px = await draw(near(new Graphics3D().sphere({ radius: 0.05, segments: 256, material: body(material) }), side, 0.1));
            for (const [degrees, rgb] of Object.entries(walked[name])) three(px, Math.cos((Number(degrees) * Math.PI) / 180)).forEach((v, c) => expect(Math.abs(v - rgb[c]!), `${name} ${degrees} ${c}: ${v}`).toBeLessThan(Number(degrees) < 85 ? 0.05 : 0.02));
        }
    });

    it("lets no light in where another thing stands in its way, however near", async () => {
        const lights = { sun: side, lamp: { type: "lamp", position: [0.5, 0, 0], intensity: 0.5 }, softBox: { type: "softBox", position: [0.6, 0, 0], target: [0, 0, 0], width: 0.2, height: 0.2, intensity: 10 } };
        const wax = { fill: "#f3e7c9", color: "#ffeed2", radius: 0.03 };
        for (const [name, light] of Object.entries(lights)) for (const gap of [0.0005, 0.002, 0.005]) {
            const candle = (board: boolean) => {
                const g = new Graphics3D().cylinder({ radius: 0.035, height: 0.1, segments: 96, material: body(wax) });
                return near(board ? g.box({ width: 0.004, height: 0.3, depth: 0.3, position: [0.037 + gap, 0, 0], material: plain }) : g, light);
            };
            if (gap === 0.002) expect(at(await draw(candle(false)), -0.2), name).toBeGreaterThan(0.01);
            const px = await draw(candle(true));
            for (const x of [-0.4, -0.2, 0, 0.2, 0.4]) expect(at(px, x), `${name} ${gap} ${x}`).toBe(0);
        }
        // Half in the shade of a wall, a ball has none of it that isn't whole.
        for (const material of [marble, skin]) {
            const px = await draw(near(post(new Graphics3D().sphere({ radius: 0.05, segments: 192, material: body(material) })), side));
            for (let x = -0.7; x < 0.6; x += 0.05) expect(at(px, x, 0.3), `${material.fill} ${x}`).toBeLessThan(0.002);
        }
    });

    it("parts the colours in the depth as light walked through a plate does", async () => {
        // As many times the radius: red to blue, against the fill.
        for (const [thick, walked] of [[1, 0.9], [2, 1.25], [3, 1.78]] as const) {
            const t = thick * marble.radius;
            const px = await draw(near(new Graphics3D().box({ width: 0.4, height: 0.4, depth: t, material: body(marble) }), { type: "sun", ...sunAt([0, 0, -1]), intensity: 10 }));
            const [r, , b] = three(px, 0);
            expect(r / b / (0.815 / 0.701) / walked, `${thick}`).toBeGreaterThan(0.8);
            expect(r / b / (0.815 / 0.701) / walked, `${thick}`).toBeLessThan(1.25);
        }
    });

    it("never glows in more of a colour than it is of itself", async () => {
        const wax = { fill: "#f3e7c9", color: "#ffeed2", radius: 0.03 };
        const own = [1, 3, 5].map((i) => linear(parseInt(wax.fill.slice(i, i + 2), 16)));
        for (const thick of [1, 2, 3]) {
            const px = await draw(near(new Graphics3D().box({ width: 0.4, height: 0.4, depth: thick * wax.radius, material: body(wax) }), { type: "sun", ...sunAt([0, 0, -1]), intensity: 4 }));
            const [r, g, b] = three(px, 0).map((v, c) => v / own[c]!);
            expect(g! / r!, `${thick}`).toBeLessThan(1.03);
            expect(b! / r!, `${thick}`).toBeLessThan(1.03);
        }
    });

    it("lets a lamp out by how near it is to the body itself, and by the amount, without a jump", async () => {
        const mean = (px: Uint8Array) => { let sum = 0; for (let i = 1; i < px.length; i += 4) sum += linear(px[i]!); return sum / (SIZE * SIZE); };
        const candle = async (off: number, amount: number) => {
            const scene = new Scene3D().perspective({ position: [0, 0.18, 0.5], target: [0, 0.05, 0], fov: 28 }).tone({ mapping: null }).shadows();
            scene.light({ type: "lamp", position: [0, 0.1 + off, 0], intensity: 0.02, size: 0.01 });
            const px = await draw(scene.draw(new Graphics3D().plane({ width: 3, height: 3, rotation: [-90, 0, 0], material: plain }).cylinder({ radius: 0.035, height: 0.1, position: [0, 0.05, 0], material: { ...(plain as LitMaterial3D), subsurface: { amount, radius: 0.03 } } as Material3D })));
            return mean(px);
        };
        const falls: number[] = [];
        for (let mm = 64; mm >= 26; mm -= 2) falls.push(await candle(mm / 1000, 1));
        const all = Math.abs(falls.at(-1)! - falls[0]!);
        expect(all).toBeGreaterThan(0.005);
        falls.slice(1).forEach((v, i) => expect(Math.abs(v - falls[i]!), `${62 - 2 * i} mm`).toBeLessThan(all / 5));
        const none = await candle(0.015, 0);
        expect(Math.abs((await candle(0.015, 0.001)) - none)).toBeLessThan(0.001);
        expect((await candle(0.015, 1)) - none).toBeGreaterThan(0.005);
    });

    it("keeps the shadow from a lamp that is in the box around the body and not near it", async () => {
        const wall = async (subsurface?: object) => {
            const scene = new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 4 }).tone({ mapping: null }).shadows().light({ type: "lamp", position: [0, 0, 0], intensity: 2 });
            // In the middle of a ring that stands between it and the wall's edge.
            scene.draw(new Graphics3D().torus({ radius: 0.9, thickness: 0.2, material: { ...(plain as LitMaterial3D), subsurface } as Material3D }).plane({ width: 4, height: 4, position: [0, 0, -0.3], material: plain }));
            return at(await draw(scene), 0, 0.8);
        };
        expect(await wall()).toBeLessThan(0.002);
        expect(await wall({ radius: 0.1 })).toBeLessThan(0.002);
    });

    it("knows how thick a thin box is, however it was scaled", async () => {
        const through = async (depth: number, scale: number, shadow?: Shadow3D) => at(await draw(near(new Graphics3D().box({ width: 0.2 / scale, height: 0.2 / scale, depth: depth / scale, scale, material: body({ fill: "#ffffff", color: "#ffffff", radius: 0.01 }), shadow }), { type: "sun", ...sunAt([0, 0, -1]), intensity: 1 })), 0);
        for (const depth of [0.0005, 0.003, 0.005, 0.02]) for (const shadow of [undefined, { cast: false }]) {
            const sent = await through(depth, 1, shadow);
            // By a plate walked through: half of it, less by its depth.
            expect(Math.abs(sent - 0.5 * Math.exp(-depth / 0.01)), `${depth} ${shadow}`).toBeLessThan(0.05);
            expect(Math.abs((await through(depth, 0.01, shadow)) - sent), `${depth} ${shadow}`).toBeLessThan(0.01);
        }
    });

    it("says so where light goes farther than the body is long", async () => {
        const said = async (radius: number) => (await draw(near(new Graphics3D().sphere({ radius: 0.02, material: wax(radius) }), side)), issues().map((i) => i.message));
        expect(await said(0.03)).toEqual([]);
        expect(await said(0.1)).toEqual([expect.stringMatching(/`subsurface\.radius` is 0\.1 m on a mesh that is 0\.04 m long/)]);
    });

    it("draws a second map only where the way through a body is asked for", async () => {
        const maps = async (material: Material3D, of: (s: Scene3D) => Scene3D) => {
            await draw(of(ball(material, { shadows: true })));
            return passes().filter((p) => p === "r3d-shadow").length;
        };
        const sun = (s: Scene3D) => s, studio = (s: Scene3D) => s.environment(Env.studio());
        const more = (await maps(wax(0.1), sun)) - (await maps(plain, sun));
        expect(more).toBeGreaterThan(0);
        // A studio's panel throws a shadow, and sends nothing through.
        expect(await maps(plain, studio)).toBeGreaterThan(await maps(plain, sun));
        expect((await maps(wax(0.1), studio)) - (await maps(plain, studio))).toBe(more);
        // The ball is on one side of a lamp, which has a map for each of six.
        const lamp = (s: Scene3D) => s.light({ type: "lamp", position: [4, 0, 0], intensity: 1 });
        expect((await maps(wax(0.1), lamp)) - (await maps(plain, lamp))).toBe(more + 1);
    });

    it("costs little more where the mesh changes each frame", async () => {
        const n = 200;
        const sheet = Array.from({ length: (n + 1) * (n + 1) }, (_, i) => [((i % (n + 1)) / n) * Math.PI * 2, (Math.floor(i / (n + 1)) / n) * Math.PI] as const);
        const normal = sheet.flatMap(([u, v]) => [Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u)]);
        const index = Array.from({ length: n * n }, (_, i) => { const a = i + Math.floor(i / n); return [a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1]; }).flat();
        const time = async (material: Material3D) => {
            const all: number[] = [];
            for (let frame = 0; frame < 12; frame++) {
                const position = normal.map((v, i) => v * (i % 3 === 1 ? 1 + 0.01 * Math.sin(frame) : 1));
                const scene = near(new Graphics3D().mesh(Geo.buffer({ position, normal, index }), { material }), side, 4);
                const from = performance.now();
                await draw(scene);
                if (frame > 1) all.push(performance.now() - from);
            }
            return all.sort((a, b) => a - b)[2]!;
        };
        // A third more or so by itself; it was ten times as much.
        expect((await time(wax(0.05))) / (await time(plain))).toBeLessThan(3);
    });
});
