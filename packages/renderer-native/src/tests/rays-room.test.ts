import { Env, Graphics3D, Mat, Post, Scene3D, Solid } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab } from "./lab.js";

/** Light by rays is the same wherever a room is looked at from, also where that takes more spots than there is room for. */

afterAll(() => NativeRenderer.releaseDevice());

const SIZE = 320;
const SKY = "fn sky(dir: vec3f) -> vec3f { return mix(vec3f(1.1, 1.3, 0.6), vec3f(3.0, 4.0, 6.0), smoothstep(-0.1, 0.1, dir.y)); }";
const paint = (fill: string, roughness: number) => Mat.lit({ fill, roughness });
// So rough a floor sends its reflections all over the room.
const BUMPS = Mat.shader(`fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  s.color = vec3f(0.35, 0.2, 0.1); s.roughness = 0.2;
  s.normal = normalize(s.normal + (vec3f(noise3(in.world * 90.0), 0.0, noise3(in.world * 90.0 + 7.0)) - vec3f(0.5, 0.0, 0.5)) * 0.5);
  return s;
}`);
/** A room of 5 by 2.6 by 6 m, whose light is a sky in its one window. */
const room = () => new Graphics3D()
    .box({ width: 5.4, height: 0.2, depth: 6.4, position: [0, -0.1, 0], material: BUMPS }).box({ width: 5.4, height: 0.2, depth: 6.4, position: [0, 2.7, 0], material: paint("#d8d4cc", 0.9) })
    .box({ width: 5.4, height: 2.6, depth: 0.2, position: [0, 1.3, -3.1], material: paint("#d8d4cc", 0.9) }).box({ width: 5.4, height: 2.6, depth: 0.2, position: [0, 1.3, 3.1], material: paint("#d8d4cc", 0.9) })
    .box({ width: 0.2, height: 2.6, depth: 6, position: [2.6, 1.3, 0], material: paint("#b0583c", 0.9) })
    .box({ width: 0.2, height: 0.7, depth: 6, position: [-2.6, 0.35, 0], material: paint("#d8d4cc", 0.9) }).box({ width: 0.2, height: 0.4, depth: 6, position: [-2.6, 2.4, 0], material: paint("#d8d4cc", 0.9) })
    .box({ width: 0.2, height: 1.5, depth: 1.3, position: [-2.6, 1.45, -2.35], material: paint("#d8d4cc", 0.9) }).box({ width: 0.2, height: 1.5, depth: 3.2, position: [-2.6, 1.45, 1.4], material: paint("#d8d4cc", 0.9) })
    .box({ width: 0.5, height: 0.5, depth: 0.5, position: [-0.9, 0.25, -2.3], material: paint("#7fa08f", 0.3) });
const AT = [0.6, 0.55, -3] as const;
/** From so far off the same place of the back wall, which is in the middle of the picture. */
const view = (far: number, fov: number) => new Scene3D()
    .perspective({ position: [AT[0], AT[1] + far * 0.12, AT[2] + far * 0.9927], target: [...AT], fov }).tone({ mapping: null }).environment(Env.shader(SKY)).indirect({ rays: true }).post([Post.ssr({ rays: true })]).draw(room());
/** So many squares of `wide` pixels a side about the middle, each its mean. */
const squares = (px: Uint8Array, wide: number, n: number) => Array.from({ length: n * n }, (_, k) => {
    let sum = 0;
    const [x0, y0] = [k % n, Math.floor(k / n)].map((i) => Math.round(SIZE / 2 + (i - n / 2) * wide));
    for (let y = 0; y < wide; y++) for (let x = 0; x < wide; x++) sum += px[((y0! + y) * SIZE + x0! + x) * 4 + 1]!;
    return sum / wide / wide;
});

describe.skipIf(!adapter)("a room lit by rays", () => {
    it("is as bright through every lens and from every distance", async () => {
        const one = lab(SIZE), seen: number[] = [];
        for (const [far, fov] of [[4, 62], [4, 46], [4, 38], [4, 32], [4, 24], [4, 14], [3, 40], [2, 40], [1.2, 40]] as const) {
            // As wide a piece of the wall, which is 20 cm.
            const wide = Math.round(0.2 / (2 * far * Math.tan((fov * Math.PI) / 360)) * SIZE);
            const px = await one.draw(view(far, fov)), around = squares(px, Math.max(Math.round(wide / 4), 2), 4);
            seen.push(around.reduce((a, b) => a + b) / around.length);
            // And no patches in it.
            expect(Math.max(...around) - Math.min(...around), `${far} m, ${fov} degrees`).toBeLessThan(8);
        }
        expect(one.issues()).toEqual([]);
        one.free();
        expect(Math.min(...seen)).toBeGreaterThan(40);
        expect(Math.max(...seen) - Math.min(...seen), seen.map((v) => v.toFixed(1)).join(" ")).toBeLessThan(5);
    }, 120_000);

    it("doesn't jump as the camera moves in", async () => {
        const one = lab(SIZE);
        let was: number[] | undefined, most = 0;
        // It passes where there is room for the spots no more.
        for (let i = 0; i <= 40; i++) {
            const now = squares(await one.draw(view(4.4 - i * 0.02, 46 - i * 0.25)), 16, 8);
            if (was) most = Math.max(most, ...now.map((v, k) => Math.abs(v - was![k]!)));
            was = now;
        }
        expect(one.issues()).toEqual([]);
        one.free();
        expect(most).toBeLessThan(4);
    }, 120_000);

    it("says where so many separate things are lit that some do without", async () => {
        const one = lab(SIZE);
        const scene = (n: number) => {
            const g = new Graphics3D(), wide = 4 / n;
            g.box({ width: 9, height: 9, depth: 0.1, position: [0, 0, -0.5], material: paint("#808080", 0.9) });
            g.instances(Solid.box({ width: wide * 0.5, height: wide * 0.5, depth: wide * 0.5 }), { instances: Array.from({ length: n * n }, (_, i) => ({ position: [((i % n) - n / 2) * wide, (Math.floor(i / n) - n / 2) * wide, 0] as const })), material: paint("#c0c0c0", 0.9) });
            return new Scene3D().perspective({ position: [0, 0, 5], target: [0, 0, 0], fov: 46 }).tone({ mapping: null }).environment(Env.shader(SKY)).indirect({ rays: true }).draw(g);
        };
        const few = squares(await one.draw(scene(40)), 40, 6);
        expect(one.issues()).toEqual([]);
        const many = squares(await one.draw(scene(250)), 40, 6);
        expect(one.issues().map((i) => i.message).join()).toMatch(/separate things/);
        one.free();
        const mean = (a: number[]) => a.reduce((x, y) => x + y) / a.length;
        expect(Math.abs(mean(many) - mean(few)), `${mean(few)} ${mean(many)}`).toBeLessThan(18);
        // And it is smooth.
        const steps = (a: number[]) => Math.max(...a.map((v, k) => (k % 6 ? Math.abs(v - a[k - 1]!) : 0)));
        expect(steps(many), `${steps(few)}`).toBeLessThan(15);
    }, 120_000);

    it("shows no open sky where a surface gets too rough for rays", async () => {
        const one = lab(SIZE);
        // From smooth on the left to matt on the right, in a black room that a red sky comes into through a window.
        const strip = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.8); s.metalness = 1.0; s.roughness = 0.5 + in.world.x * 0.25; return s; }");
        const black = Mat.lit({ fill: "#000000", roughness: 1 });
        const g = new Graphics3D().box({ width: 3.2, height: 0.05, depth: 3.2, position: [0, -0.025, 0], material: strip })
            .box({ width: 5.2, height: 0.1, depth: 5.2, position: [0, 2.65, 0], material: black }).box({ width: 5.2, height: 0.1, depth: 5.2, position: [0, -0.1, 0], material: black })
            .box({ width: 0.1, height: 2.6, depth: 5.2, position: [2.6, 1.3, 0], material: black }).box({ width: 0.1, height: 2.6, depth: 5.2, position: [-2.6, 1.3, 0], material: black }).box({ width: 5.2, height: 2.6, depth: 0.1, position: [0, 1.3, 2.6], material: black })
            .box({ width: 5.2, height: 0.8, depth: 0.1, position: [0, 0.4, -2.6], material: black }).box({ width: 5.2, height: 0.5, depth: 0.1, position: [0, 2.35, -2.6], material: black }).box({ width: 3.4, height: 1.3, depth: 0.1, position: [-0.9, 1.45, -2.6], material: black });
        const px = await one.draw(new Scene3D().perspective({ position: [0, 1.5, 2.45], target: [0, 0.1, -0.5], fov: 62 }).tone({ mapping: null }).environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return vec3f(1.0, 0.0, 0.0); }")).indirect({ rays: true }).post([Post.ssr({ rays: true })]).draw(g));
        expect(one.issues()).toEqual([]);
        one.free();
        // Nothing before the limit, which is in the middle, is brighter than what lies past it.
        const row = Array.from({ length: 24 }, (_, k) => Array.from({ length: 8 }, (_, i) => px[(Math.round(SIZE * 0.85) * SIZE + 40 + k * 10 + i) * 4]!).reduce((a, b) => a + b) / 8);
        expect(Math.max(...row.slice(0, 12)), row.map((v) => v.toFixed(0)).join(" ")).toBeLessThan(Math.max(...row.slice(13, 18)) + 5);
        expect(Math.max(...row.slice(1).map((v, k) => Math.abs(v - row[k]!)))).toBeLessThan(6);
    }, 120_000);

    it("has no row of spots along the foot of a wall", async () => {
        const one = lab(SIZE);
        // How high the floor is says how near to it the lowest spots stand: at the last two, a hair above.
        for (const h of [0.04, 0.019, 0.058]) {
            const g = room().box({ width: 5, height: h, depth: 6, position: [0, h / 2, 0], material: paint("#6a4a30", 0.9) });
            const px = await one.draw(new Scene3D().perspective({ position: [0.6, h + 0.25, -2], target: [0.6, h, -3], fov: 30 }).tone({ mapping: null }).environment(Env.shader(SKY)).indirect({ rays: true }).draw(g));
            // Just above the floor, which begins in the middle of the picture.
            const row = Array.from({ length: 70 }, (_, k) => Array.from({ length: 8 }, (_, i) => px[((SIZE / 2 - 4 - (i >> 2)) * SIZE + 20 + k * 4 + (i % 4)) * 4 + 1]!).reduce((a, b) => a + b) / 8);
            const off = row.slice(6, -6).map((v, k) => Math.abs(v - row.slice(k, k + 13).reduce((a, b) => a + b) / 13));
            expect(off.reduce((a, b) => a + b) / off.length, `floor at ${h}: ${row.map((v) => v.toFixed(0)).join(" ")}`).toBeLessThan(0.7);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    }, 120_000);
});
