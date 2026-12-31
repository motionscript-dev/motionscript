import { describe, expect, it } from "vitest";
import { Geo, Graphics3D, Mat, Scene3D, Solid, type ScatterOptions3D, type ScatterThing3D } from "@motionscript/core";
import { adapter, boards, lab, linear } from "./lab.js";

const SIZE = 192;
const N = 24, WIDE = 12;
/** Wavy ground, as one mesh. */
const ground = (() => {
    const position: number[] = [], index: number[] = [];
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const x = (i / N - 0.5) * WIDE, z = (j / N - 0.5) * WIDE; position.push(x, 0.15 * Math.sin(x) * Math.cos(z), z); }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + 1, c = a + N + 1; index.push(a, c, b, b, c, c + 1); }
    return Geo.buffer({ position, index });
})();
const grass: ScatterThing3D = { geometry: Geo.grass({ height: 0.25, width: 0.02 }), fill: "#5f8a3e", roughness: 0.9 };
const soil = Mat.lit({ fill: "#8a6a4a", roughness: 1 });

interface Shot { options?: ScatterOptions3D; things?: ScatterThing3D | ScatterThing3D[]; time?: number; from?: readonly [number, number, number]; shadows?: boolean; sun?: { orbit: number; elevation: number } }
const lawn = ({ options, things = grass, time = 0, from = [0, 2, 7], shadows = true, sun = { orbit: 40, elevation: 45 } }: Shot = {}) => {
    const g = new Graphics3D().mesh(ground, { material: soil });
    if (options) g.scatter({ on: ground, things, ...options });
    return Object.assign(new Scene3D(), { elapsed: time }).perspective({ position: [...from], target: [0, 0, 0], fov: 40 }).tone({ mapping: null }).ground(false)
        .light({ type: "sky", intensity: 0.4 }).light({ type: "sun", intensity: 0.8, ...sun, shadow: true }).shadows(shadows).draw(g);
};
const apart = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
/** The mean light of a picture, by channel. */
const mean = (px: Uint8Array) => [0, 1, 2].map((c) => { let sum = 0; for (let i = c; i < px.length; i += 4) sum += linear(px[i]!); return sum / (px.length / 4); });
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe.skipIf(!adapter)("scattered copies", () => {
    it("are the same whichever frames came before, and cost nothing more to keep", async () => {
        const one = lab(SIZE), options = { density: 20, tilt: 10, wind: 0.5 };
        const first = await one.draw(lawn({ options, time: 1.5 })), words = one.stats().scene3dWords!;
        const again = await one.draw(lawn({ options, time: 1.5 }));
        expect(same(again, first)).toBe(true);
        expect(one.stats().scene3dWords).toBeLessThan(words / 20);
        expect(same(await one.draw(lawn({ options, time: 2.1 })), first)).toBe(false);
        await one.draw(lawn({ options: { density: 5 } }));
        await one.draw(lawn());
        expect(same(await one.draw(lawn({ options, time: 1.5 })), first)).toBe(true);
        one.free();
    });

    it("take as much memory as they are, however long a slider moves, and give it back", async () => {
        const one = lab(SIZE);
        const held: number[] = [];
        for (let i = 0; i < 40; i++) {
            await one.draw(lawn({ options: { density: 5 + (i % 10) * 4 } }));
            held.push(one.stats().copies3dMiB!);
        }
        for (let i = 10; i < 40; i++) expect(held[i]).toBe(held[i % 10]);
        // 48 bytes each.
        expect(held[9]! * 1024 * 1024 / 48).toBeCloseTo(41 * 144, -3);
        await one.draw(lawn());
        expect(one.stats().copies3dMiB).toBe(0);
        one.free();
    });

    it("grow from nothing to all", async () => {
        const one = lab(SIZE), bare = await one.draw(lawn());
        const at = async (grow: number) => apart(await one.draw(lawn({ options: { density: 20, grow } })), bare);
        const steps = [await at(0), await at(0.3), await at(0.6), await at(1)];
        expect(steps[0]).toBe(0);
        for (let i = 1; i < 4; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]!);
        one.free();
    });

    it("cast shadows on what they stand on", async () => {
        const one = lab(SIZE), things: ScatterThing3D = { geometry: Geo.grass({ blades: 1, height: 0.8, width: 0.12 }), fill: "#ffffff" };
        const picture = async (shadows: boolean) => mean(await one.draw(lawn({ options: { count: 300 }, things, shadows })))[0]!;
        expect(await picture(true)).toBeLessThan(await picture(false) * 0.985);
        one.free();
    });

    it("let as much light through far off as near", async () => {
        const large = lab(1536);
        // Balls a few pixels wide: under a pixel any mesh is shaded off its edge, scattered or not.
        const all: [string, ScatterThing3D, number, number, number][] = [["grass", { ...grass, geometry: Geo.grass({ height: 0.25, width: 0.04 }) }, 0.002, 30, 48], ["jade", { geometry: Solid.sphere({ radius: 0.2 }), fill: "#5f8a3e" }, 0.4, 4, 192]];
        for (const [name, thing, radius, density, size] of all) {
            const small = lab(size);
            // What comes through alone, of a low sun behind them: nothing does that is tinted black.
            const through = async (one: ReturnType<typeof lab>) => {
                const lit = async (color: string) => mean(await one.draw(lawn({ options: { density }, shadows: false, from: [0, 6, 20], sun: { orbit: -90, elevation: 15 }, things: { ...thing, material: { subsurface: { color, radius } } } })))[1]!;
                return await lit("#ffffff") - await lit("#000000");
            };
            const [far, near] = [await through(small), await through(large)];
            expect(near, name).toBeGreaterThan(0.0003);
            expect(far / near, name).toBeGreaterThan(0.88);
            expect(far / near, name).toBeLessThan(1.12);
            small.free();
        }
        large.free();
    });

    it("cast a shadow each, and no shadow is without one, however many are left out far off", async () => {
        const wide = 320, one = lab(wide), field = Solid.box({ width: 60, height: 0.2, depth: 60 });
        const things: ScatterThing3D = { geometry: Geo.grass({ height: 1, width: 0.05 }), fill: "#ff00ff", material: { lighting: { type: "unlit" } } };
        // From above the sun, so that a shadow lies straight below its tuft in the picture.
        const picture = (size: number, shadows: boolean) => one.draw(Object.assign(new Scene3D(), { elapsed: 0 })
            .perspective({ position: [0, 30, 30], target: [0, 0, 0], fov: 34 }).tone({ mapping: null }).ground(false)
            .light({ type: "sky", intensity: 0.4 }).light({ type: "sun", intensity: 0.8, orbit: -90, elevation: 45, shadow: true })
            .shadows(shadows && { quality: size === 1024 ? "low" : "high" })
            .draw(new Graphics3D().mesh(field, { material: soil }).scatter({ on: field, things, density: 0.6, spacing: 0.6 })));
        for (const size of [1024, 4096]) {
            const lit = await picture(size, false), shaded = await picture(size, true);
            const tuft = (i: number) => shaded[i]! > 200 && shaded[i + 1]! < 90 && shaded[i + 2]! > 200;
            const dark = (i: number) => !tuft(i) && linear(shaded[i]!) < linear(lit[i]!) * 0.9;
            // How many of `from` have some of `to` within a few pixels above or below.
            const beside = (from: (i: number) => boolean, to: (i: number) => boolean, way: number) => {
                let all = 0, met = 0;
                for (let y = 30; y < wide - 30; y++) for (let x = 10; x < wide - 10; x++) {
                    if (!from((y * wide + x) * 4)) continue;
                    all++;
                    let found = false;
                    for (let dy = 0; dy < 16 && !found; dy++) for (let dx = -5; dx <= 5 && !found; dx++) found = to(((y + dy * way) * wide + x + dx) * 4);
                    if (found) met++;
                }
                expect(all).toBeGreaterThan(200);
                return met / all;
            };
            expect(beside(tuft, dark, 1), `tufts with a shadow, ${size}`).toBeGreaterThan(0.97);
            expect(beside(dark, tuft, -1), `shadows with a tuft, ${size}`).toBeGreaterThan(0.97);
        }
        one.free();
    });

    it("look as light and as green from far off as all of them do", async () => {
        const small = lab(48), large = lab(768);
        for (const from of [[0, 6, 20], [0, 12, 45]] as const) {
            const shot = { options: { density: 60, tilt: 10 }, from };
            const few = await small.draw(lawn(shot)), drawn = small.stats().copies3d!;
            const all = await large.draw(lawn(shot));
            expect(drawn).toBeLessThan(large.stats().copies3d! * 0.6);
            // Against the bare ground, which a small picture's edges darken too.
            const [a, b, c, d] = [mean(few), mean(all), mean(await small.draw(lawn({ from }))), mean(await large.draw(lawn({ from })))];
            for (const k of [0, 1, 2]) expect(a[k]! / c[k]! / (b[k]! / d[k]!), `channel ${k} from ${from}`).toBeGreaterThan(0.8);
            for (const k of [0, 1, 2]) expect(a[k]! / c[k]! / (b[k]! / d[k]!), `channel ${k} from ${from}`).toBeLessThan(1.25);
        }
        small.free();
        large.free();
    });

    it("don't jump while the camera moves away", async () => {
        const one = lab(SIZE);
        const path = async (step: number) => {
            const steps: number[] = [];
            let before: Uint8Array | null = null;
            for (let i = 0; i < 24; i++) {
                const d = 8 + i * step, now = await one.draw(lawn({ options: { density: 60 }, from: [0, d * 0.3, d] }));
                if (before) steps.push(apart(now, before));
                before = now;
            }
            return steps;
        };
        const steps = await path(0.12), sorted = [...steps].sort((a, b) => a - b);
        expect(sorted.at(-1)!).toBeLessThan(sorted[Math.floor(sorted.length / 2)]! * 1.6);
        one.free();
    });

    it("can be of a model's parts and have a surface written in WGSL", async () => {
        const one = lab(SIZE), model = await boards({ name: "a", stored: 100 }, { name: "b" });
        const bare = await one.draw(lawn());
        const red = await one.draw(lawn({ options: { count: 200, size: 0.1, upright: 1 }, things: { src: "x.glb", parts: { a: { fill: "#ff0000", lighting: { type: "unlit" } }, b: { fill: "#0000ff", lighting: { type: "unlit" } } } } }), {}, model);
        const count = (px: Uint8Array, is: (r: number, g: number, b: number) => boolean) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (is(px[i]!, px[i + 1]!, px[i + 2]!)) n++; return n; };
        const reds = count(red, (r, g, b) => r > 200 && g < 60 && b < 60), blues = count(red, (r, g, b) => b > 200 && g < 60 && r < 60);
        expect(reds).toBeGreaterThan(100);
        expect(blues / reds).toBeGreaterThan(0.5);
        expect(count(bare, (r, g, b) => b > 200 && r < 60 && g < 60)).toBe(0);
        const waves = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = vec3f(1.0, 0.0, 1.0); return s; }");
        const custom = await one.draw(lawn({ options: { density: 20 }, things: { geometry: grass.geometry!, material: waves } }));
        expect(one.issues()).toEqual([]);
        expect(count(custom, (r, g, b) => r > 200 && g < 90 && b > 200)).toBeGreaterThan(100);
        one.free();
    });

    it("leave the ground where it is, under what they stand on", async () => {
        const one = lab(SIZE), plate = Solid.cylinder({ radius: 2, height: 0.3 }), tree = { geometry: Solid.cone({ radius: 0.3, height: 1.4 }), fill: "#3f5a30" };
        const shot = async (options?: ScatterOptions3D) => {
            const g = new Graphics3D().mesh(plate, { fill: "#6c7a45" });
            if (options) g.scatter({ on: plate, things: tree, ...options });
            return one.draw(new Scene3D().perspective({ position: [0, 3, 9], target: [0, 0, 0], fov: 40 }).tone({ mapping: null }).light({ type: "sky", intensity: 0.4 }).light({ type: "sun", orbit: 40, elevation: 30, shadow: true }).shadows(true).draw(g));
        };
        // Hardly grown, they show nothing, and have their full room.
        const bare = await shot(), with_ = await shot({ count: 14, slope: 5, edge: 0.3, grow: 1e-4 });
        expect(one.stats().copies3d).toBeGreaterThan(0);
        expect(apart(with_, bare)).toBeLessThan(0.05);
        one.free();
    });

    it("go with a surface that turns, and aren't sent again", async () => {
        const one = lab(SIZE), ball = Solid.sphere({ radius: 1 });
        const at = (turn: number, options: ScatterOptions3D = {}) => one.draw(new Scene3D().perspective({ position: [0, 2, 6], target: [0, 0, 0], fov: 40 }).draw(new Graphics3D().mesh(ball, { fill: "#888", rotation: [0, turn, 0] }).scatter({ on: ball, rotation: [0, turn, 0], density: 400, things: { geometry: Solid.sphere({ radius: 0.02 }), fill: "red" }, ...options })));
        await at(0);
        await at(1);
        expect(one.stats().scene3dWords).toBeLessThan(1000);
        await at(40);
        expect(one.stats().copies3d).toBeGreaterThan(1000);
        expect(one.stats().scene3dWords).toBeLessThan(1000);
        one.free();
    });

    it("take the names a plain shape's faces have", async () => {
        const one = lab(SIZE);
        for (const [on, part] of [[Solid.box(), "top"], [Solid.box().move([0, 1, 0]), "front"], [Solid.cylinder({ radius: 1, height: 1 }), "side"]] as const) {
            await one.draw(new Scene3D().perspective({ position: [0, 6, 8], target: [0, 0, 0], fov: 40 }).draw(new Graphics3D().mesh(on, { fill: "#888" }).scatter({ on, part, count: 20, things: { geometry: Solid.sphere({ radius: 0.05 }) } })));
            expect([one.stats().copies3d, one.issues()]).toEqual([20, []]);
        }
        await one.draw(new Scene3D().perspective({ position: [0, 6, 8], target: [0, 0, 0], fov: 40 }).draw(new Graphics3D().scatter({ on: Solid.box(), part: "roof", count: 20, things: { geometry: Solid.box() } })));
        expect(one.issues()[0]!.message).toMatch(/It has .*"top".*"right"/);
        one.free();
    });

    it("say what is wrong with them", async () => {
        const one = lab(SIZE);
        const said = async (options: ScatterOptions3D, things: ScatterThing3D | ScatterThing3D[] = grass) => { await one.draw(lawn({ options, things })); return one.issues().map((i) => i.message).join("\n"); };
        expect(await said({ density: 40 })).toBe("");
        expect(await said({ density: 20_000 })).toMatch(/asks for about 2,8\d\d,\d{3} copies, and 200,000 are drawn/);
        expect(await said({ density: 10, slope: [120, 180] })).toContain("No copy finds a place");
        expect(await said({ count: 9000, spacing: 0.1 })).toMatch(/asks for 9,000 copies, and only [\d,]+ find a place that far apart/);
        expect(await said({ density: "many" as never })).toContain("`density`");
        expect(await said({ density: 10 }, [])).toMatch(/^Nothing is scattered: `things` has none.*$/);
        for (const mask of ["noise", true, { any: ["x"] }]) expect(await said({ density: 10, mask: mask as never })).toContain("has to have one of `picture`");
        expect(await said({ count: 0 })).toBe("");
        expect(await said({ density: 1e6, spacing: 0 })).toContain("find room `spacing` apart");
        await one.draw(new Scene3D().perspective({ position: [0, 2, 7], target: [0, 0, 0], fov: 40 }).draw(new Graphics3D().scatter({ on: ground, scale: 0, things: grass })));
        expect(one.issues().map((i) => i.message)).toEqual([expect.stringContaining("has no area")]);
        one.free();
    });
});
