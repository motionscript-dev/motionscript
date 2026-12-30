import { describe, expect, it } from "vitest";
import { Env, environmentData3D, Graphics3D, Mat, STUDIO_LAYOUT_NAMES, STUDIO_LAYOUTS, type Environment3D, type EnvironmentData3D } from "@motionscript/core";
import { adapter, flat, grey, lab, NORMALS, type Rgb } from "./lab.js";

/** `to`, `amount` of the way there from `from`. */
const between = (from: Environment3D, to: Environment3D, amount: number): EnvironmentData3D => ({ ...environmentData3D(to)!, blend: { from: environmentData3D(from)!, amount } });

/** What environments light: measured on a sphere that fills the canvas, seen straight on without perspective. */

describe.skipIf(!adapter)("an environment", () => {
    it("keeps a white sphere in even light evenly white, at every roughness", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const metalness of [0, 1]) {
            for (const roughness of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
                for (const [r, g, b] of await one.lit(grey(0.5), Mat.lit({ fill: "#ffffff", metalness, roughness }), NORMALS)) {
                    for (const v of [r, g, b]) expect(Math.abs(v - 0.5), `${v}, metalness ${metalness}, roughness ${roughness}`).toBeLessThan(0.02);
                }
            }
        }
        one.free();
    });

    it("lights a matt surface as adding up all of its light would, turned and dimmed with it", { timeout: 60_000 }, async () => {
        const one = lab();
        // A broad warm light over a blue sky and a dark floor.
        const key: Rgb = [-0.6, 0.6, Math.sqrt(1 - 0.72)];
        const sky = ([x, y, z]: Rgb): Rgb => {
            const up = 0.5 + 0.5 * y, k = Math.max(0, x * key[0] + y * key[1] + z * key[2]) ** 6;
            return [0.1 + 0.1 * up + 1.2 * k, 0.1 + 0.25 * up + k, 0.08 + 0.5 * up + 0.7 * k];
        };
        const wgsl = `fn sky(d: vec3f) -> vec3f { let up = 0.5 + 0.5 * d.y; let k = pow(max(dot(d, vec3f(${key.join(", ")})), 0.0), 6.0); return vec3f(0.1 + 0.1 * up + 1.2 * k, 0.1 + 0.25 * up + k, 0.08 + 0.5 * up + 0.7 * k); }`;
        const summed = (n: Rgb): Rgb => {
            const sum: Rgb = [0, 0, 0], rows = 90;
            for (let i = 0; i < rows; i++) for (let j = 0; j < rows * 2; j++) {
                const t = ((i + 0.5) / rows) * Math.PI, p = ((j + 0.5) / rows) * Math.PI, d: Rgb = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
                const w = Math.max(0, d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) * Math.sin(t) * (Math.PI / rows) ** 2 / Math.PI;
                sky(d).forEach((v, c) => (sum[c]! += v * w));
            }
            return sum;
        };
        const matt = Mat.lit({ fill: "#ffffff" });
        const [plain, turned] = [await one.lit(Env.shader(wgsl), matt, NORMALS), await one.lit({ ...Env.shader(wgsl), rotation: [0, 90, 0], intensity: 0.5 }, matt, NORMALS)];
        NORMALS.forEach((n, i) => {
            summed(n).forEach((v, c) => expect(plain[i]![c]! / v, `at ${n}`).toBeCloseTo(1, 1.2));
            // A quarter turn brings what was at +X to the back.
            summed([-n[2], n[1], n[0]]).forEach((v, c) => expect((turned[i]![c]! * 2) / v, `turned, at ${n}`).toBeCloseTo(1, 1.2));
        });
        one.free();
    });

    it("never lights with less than nothing, beside one small bright light", { timeout: 60_000 }, async () => {
        const one = lab();
        const spot = Env.studio({ floor: "#000000", backdrop: "#000000", panels: [{ position: [0, 0, 5], width: 0.8, height: 0.8, intensity: 60 }] });
        const seen = (await one.lit(spot, Mat.lit({ fill: "#ffffff" }), NORMALS)).map(([r]) => r);
        const lit = (n: Rgb) => seen[NORMALS.indexOf(n)]!;
        // It falls away from the light, without a dark ring and a brighter edge past it.
        const outward = NORMALS.filter(([x, y]) => x > 0 && Math.abs(y) < 0.02);
        for (let i = 1; i < outward.length; i++) expect(lit(outward[i]!)).toBeLessThanOrEqual(lit(outward[i - 1]!) + 0.004);
        one.free();
    });

    it("lights without a jump while a panel moves or brightens and layouts cross over, dark sides included", { timeout: 120_000 }, async () => {
        const one = lab();
        const matt = Mat.lit({ fill: "#ffffff" });
        const srgb = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
        const spot = (turn: number, intensity: number) => Env.studio({ floor: "#1a1a1a", backdrop: "#1a1a1a", panels: [{ position: [4 * Math.cos(turn), 1, 4 * Math.sin(turn)], width: 1.2, height: 1.2, intensity }] });
        const strip = (t: number) => Env.studio({ layout: "rim", panels: STUDIO_LAYOUTS.rim.panels.map((p, i) => (i ? p : { ...p, position: [-3.8 + 2 * t, 0.8, -1.8] as Rgb })) });
        const sweeps: Record<string, (t: number) => EnvironmentData3D> = {
            "a panel brightening": (t) => spot(0.6, 40 * t),
            "a panel going round": (t) => spot(t * Math.PI, 40),
            "a rim strip moving": strip,
        };
        for (const from of STUDIO_LAYOUT_NAMES) for (const to of STUDIO_LAYOUT_NAMES) {
            if (from < to) sweeps[`${from} to ${to}`] = (t) => ({ ...Env.studio({ layout: to }), blend: { from: Env.studio({ layout: from }), amount: t } });
        }
        for (const [name, at] of Object.entries(sweeps)) {
            const rows: number[][] = [];
            for (let i = 0; i <= 60; i++) rows.push((await one.lit({ ...at(i / 60), intensity: 0.4 }, matt, NORMALS)).map(([r]) => srgb(r)));
            // How much a step differs from the one before it. Light that starts from black starts steeply.
            let worst = 0;
            for (let i = 2; i < rows.length; i++) rows[i]!.forEach((v, k) => {
                if (Math.min(v, rows[i - 1]![k]!, rows[i - 2]![k]!) > 30) worst = Math.max(worst, Math.abs(v - 2 * rows[i - 1]![k]! + rows[i - 2]![k]!));
            });
            expect(worst, name).toBeLessThan(5);
        }
        // Lit from behind only: the sum over the studio is 10 of 255 here.
        const [[facing]] = (await one.lit(Env.studio({ layout: "rim" }), matt, [[0.01, 0.01, 1]])) as [Rgb];
        expect(srgb(facing)).toBeLessThan(20);
        one.free();
    });

    it("adds up two on the way from one to the other, however they are turned", { timeout: 60_000 }, async () => {
        const one = lab();
        const matt = Mat.lit({ fill: "#ffffff" });
        const a = { ...Env.studio(), rotation: [20, 70, -30] as Rgb, intensity: 0.3 };
        const b = { ...Env.shader("fn sky(d: vec3f) -> vec3f { return vec3f(0.3) + vec3f(0.2, 0.1, 0.05) * d.x + vec3f(0.1, 0.2, 0.1) * d.y * d.z + vec3f(0.1) * d.x * d.y; }"), rotation: [-40, 15, 60] as Rgb };
        const [alone, other, both] = [await one.lit(a, matt, NORMALS), await one.lit(b, matt, NORMALS), await one.lit(between(a, b, 0.6), matt, NORMALS)];
        NORMALS.forEach((n, i) => both[i]!.forEach((v, c) => expect(Math.abs(v - (0.4 * alone[i]![c]! + 0.6 * other[i]![c]!)), `at ${n}`).toBeLessThan(0.008)));
        // Measuring the light of the mixed map took a large sky 131 ms a frame.
        await one.lit(between(Env.studio({ layout: "rim" }), Env.studio(), 0.5), matt, NORMALS);
        await one.lit(between(Env.studio({ layout: "rim" }), Env.studio(), 0.6), matt, NORMALS);
        const passes = one.passes();
        expect(passes).not.toContain("r3d-environment-light");
        if (passes.length > 0) expect(passes).toContain("r3d-environment-mix");
        one.free();
    });

    it("has a shader's sky painted again when it would be another, and only then", { timeout: 60_000 }, async () => {
        const one = lab();
        const ball = new Graphics3D().sphere({ radius: 1, segments: 64, material: Mat.lit({ fill: "#ffffff" }) });
        const still = "struct Params { up: f32 }\nfn sky(d: vec3f) -> vec3f { return vec3f(0.3 + u.up * d.y); }";
        const moving = "struct Params { up: f32 }\nfn sky(d: vec3f) -> vec3f { return vec3f(0.3 + u.up * d.y * sin(time())); }";
        const seen = async (source: string, up: number, elapsed: number, distance = 10) => {
            const pixels = Buffer.from(await one.draw(Object.assign(one.front(ball, Env.shader(source, { uniforms: { up } }), distance), { elapsed })));
            const passes = one.passes();
            return { pixels, painted: passes.length > 0 ? passes.includes("r3d-sky") : null };
        };
        const painted = (yes: boolean, was: boolean | null) => expect(was ?? yes).toBe(yes);
        const first = await seen(still, 0.2, 0);
        painted(true, first.painted);
        for (const same of [await seen(still, 0.2, 0, 12), await seen(still, 0.2, 1)]) {
            painted(false, same.painted);
            expect(same.pixels.equals(first.pixels)).toBe(true);
        }
        const other = await seen(still, -0.2, 1);
        painted(true, other.painted);
        expect(other.pixels.equals(first.pixels)).toBe(false);
        const early = await seen(moving, 0.2, 0.5), late = await seen(moving, 0.2, 1.5);
        painted(true, late.painted);
        expect(late.pixels.equals(early.pixels)).toBe(false);
        painted(false, (await seen(moving, 0.2, 1.5, 12)).painted);
        one.free();
    });

    it("takes a panel's defaults where a field is undefined", { timeout: 60_000 }, async () => {
        const one = lab();
        const panel = { position: [0, 0, 4] as Rgb, width: 4, height: 4 }, matt = Mat.lit({ fill: "#ffffff" });
        const front = (extra: object) => one.lit({ ...Env.studio({ floor: "#000000", backdrop: "#000000", panels: [{ ...panel, ...extra }] }), intensity: 0.2 }, matt, [[0.01, 0.01, 1]]);
        expect(await front({ color: undefined, intensity: undefined, softness: undefined })).toEqual(await front({}));
        one.free();
    });

    it("gives way to another evenly, and lights with it alone in the end", { timeout: 60_000 }, async () => {
        const one = lab();
        const a: EnvironmentData3D = { src: "a", intensity: 1 }, b: EnvironmentData3D = { src: "b", intensity: 0.5 };
        const pictures = { a: flat([0.25, 0, 0]), b: flat([0, 1, 0]) };
        for (const material of [Mat.lit({ fill: "#ffffff" }), Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.4 })]) {
            for (const amount of [0, 0.25, 0.5, 1]) {
                const [[r, g, blue]] = (await one.lit({ ...b, blend: { from: a, amount } }, material, [[0.01, 0.01, 1]], pictures)) as [Rgb];
                expect([r, g, blue].map((v, c) => Math.abs(v - [0.25 * (1 - amount), 0.5 * amount, 0][c]!) < 0.01), `${[r, g, blue]} at ${amount}`).toEqual([true, true, true]);
            }
        }
        one.free();
    });

    it("lights from where the picture's sun was, turned and dimmed with it", { timeout: 60_000 }, async () => {
        const one = lab();
        const pictures = { sky: flat([0, 0, 0], { direction: [1, 0, 0], color: [1.5, 0.75, 0] }) };
        const matt = Mat.lit({ fill: "#ffffff" }), front: Rgb = [0.01, 0.01, 1], right: Rgb = [0.9, 0.01, 0.43];
        const at = (rotation: number, intensity = 1) => one.lit({ src: "sky", sun: true, intensity, rotation: [0, rotation, 0] }, matt, [front, right], pictures) as Promise<[Rgb, Rgb]>;
        const [away, facing] = await at(0);
        expect(away[0]).toBeLessThan(0.02);
        expect(facing[0]).toBeCloseTo((1.5 * 0.9) / Math.PI, 1.5);
        expect(facing[0] / facing[1]).toBeCloseTo(2, 1);
        // To the camera's side.
        const [ahead] = await at(-90);
        expect(ahead[0]).toBeCloseTo(1.5 / Math.PI, 1.5);
        expect((await at(-90, 0.5))[0][0]).toBeCloseTo(0.75 / Math.PI, 1.5);
        one.free();
    });
});
