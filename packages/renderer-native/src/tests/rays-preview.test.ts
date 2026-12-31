import { Env, Graphics3D, Mat, Post, Scene3D } from "@motionscript/core";
import { NativeRenderer } from "../index.js";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, most } from "./lab.js";

/** A preview that does less of what a scene asks of rays. */

afterAll(() => NativeRenderer.releaseDevice());

const room = (x = 0, rays = true) => new Scene3D().perspective({ position: [x, 1.4, 4], target: [0, 0.9, 0], fov: 50 }).environment(Env.studio({})).indirect({ rays }).post([Post.ssr({ rays })])
    .light({ type: "sun", orbit: 40, elevation: 50, shadow: true }).shadows().draw(new Graphics3D()
        .box({ width: 6, height: 0.2, depth: 6, position: [0, -0.1, 0], material: Mat.lit({ fill: "#c8b8a0", roughness: 0.8 }) })
        .box({ width: 6, height: 4, depth: 0.2, position: [0, 2, -2], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }) })
        .box({ width: 0.2, height: 4, depth: 6, position: [-2, 2, 0], material: Mat.lit({ fill: "#d03020", roughness: 0.9 }) })
        .sphere({ radius: 0.5, position: [0.6, 0.5, 0.4], material: Mat.lit({ fill: "#ffffff", roughness: 0, glass: { amount: 1, thickness: 1 } }) }));
const mean = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

describe.skipIf(!adapter)("a preview's rays", () => {
    it("fewer of them make nearly the picture that all do, the same one whatever was drawn before", { timeout: 60_000 }, async () => {
        const one = lab(256), other = lab(256);
        const full = await one.draw(room());
        one.preview("balanced");
        for (const x of [0.4, 0.1]) await one.draw(room(x));
        const played = await one.draw(room());
        other.preview("balanced");
        expect(most(played, await other.draw(room()))).toBe(0);
        expect(most(played, full)).toBeGreaterThan(0);
        const without = await other.draw(room(0, false));
        expect(mean(played, full)).toBeLessThan(mean(without, full) / 5);
        expect([one.issues(), other.issues()]).toEqual([[], []]);
        one.preview("full");
        expect(most(await one.draw(room()), full)).toBe(0);
        one.free();
        other.free();
    });

    it("none of them make the picture of a scene that asks for none, and say so", { timeout: 60_000 }, async () => {
        const one = lab(256);
        const without = await one.draw(room(0, false));
        one.preview("light");
        expect(one.issues()).toEqual([]);
        expect(most(await one.draw(room()), without)).toBe(0);
        expect(one.issues()).toMatchObject([{ kind: "missing", feature: "3d:rays" }]);
        await one.draw(room(0, false));
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("scripts still send their own", { timeout: 60_000 }, async () => {
        const one = lab(), traces = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = vec3f(trace(in.world, vec3f(0.0, 0.0, 1.0)).distance * 0.1); return s; }");
        const scene = new Scene3D().perspective({ position: [0, 0, 4], target: [0, 0, 0], fov: 40 }).tone({ mapping: null }).indirect({ rays: false }).draw(new Graphics3D()
            .plane({ width: 2, height: 2, material: traces }).box({ width: 4, height: 4, depth: 0.1, position: [0, 0, 6], material: Mat.lit({ fill: "#808080" }) }));
        const full = await one.draw(scene);
        one.preview("light");
        expect(most(await one.draw(scene), full)).toBe(0);
        expect(one.issues()).toEqual([]);
        one.free();
    });
});
