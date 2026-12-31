import { Env, Graphics3D, Post, Scene3D, Tone, type ToneData3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, most, SIZE } from "./lab.js";

const TONE = "fn tone(in: ToneIn) -> vec3f";

describe.skipIf(!adapter)("a tone curve of an author's", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const wall = (tone: ToneData3D | null, { exposure = 0, light = 1 } = {}) => one.front(new Graphics3D().plane({ width: 4, height: 4, material: { type: "lit", fill: "#ffffff", roughness: 1 } })).light({ type: "ambient", intensity: light }).tone({ mapping: tone, exposure });
    const still = (tone: ToneData3D) => one.front(new Graphics3D()
        .sphere({ radius: 0.8, material: { type: "lit", fill: "#d04020", roughness: 0.3 } })
        .plane({ width: 1, height: 0.3, position: [0, 0, 2], material: { type: "lit", fill: "#20a0f0", lighting: { type: "unlit" } } }), Env.studio()).light({ type: "sun", intensity: 3 }).tone({ mapping: tone });
    const at = (px: Uint8Array, x: number, y: number) => [0, 1, 2].map((c) => linear(px[(Math.floor(y * SIZE) * SIZE + Math.floor(x * SIZE)) * 4 + c]!));
    const near = (px: number[], ...want: number[]) => expect(px).toEqual(want.map((v) => expect.closeTo(v, 1)));

    it("is ours where it asks for ours, over an effect, beside colours that have none, and through fog", async () => {
        const scenes: ((tone: ToneData3D) => Scene3D)[] = [still, (t) => still(t).post([Post.bloom()]), (t) => still(t).fog({ type: "distance", color: "#80a0c0", near: 5, far: 20 }), (t) => still(t).fog({ type: "distance", color: "#80a0c0", near: 5, far: 20 }).post([Post.bloom()])];
        for (const scene of scenes) {
            const ours = (await one.draw(scene(Tone.neutral()))).slice();
            expect(most(ours, await one.draw(scene(Tone.shader(`${TONE} { return new_tone(in); }`))))).toBeLessThanOrEqual(1);
            expect(most(ours, await one.draw(scene(Tone.shader(`${TONE} { return vec3f(0.0); }`))))).toBeGreaterThan(50);
        }
        expect(one.issues()).toEqual([]);
    });

    it("says what each pixel shows, by its light, its place and its uniforms", async () => {
        const ink = (v: number) => Tone.shader(`struct Params { ink: f32 }\n${TONE} { return vec3f(in.color.r * 0.25, step(0.5, in.uv.x), u.ink); }`, { uniforms: { ink: v } });
        near(at(await one.draw(wall(ink(0.2), { light: 2 })), 0.25, 0.5), 0.5, 0, 0.2);
        const made = one.stats().pipelines3d;
        near(at(await one.draw(wall(ink(0.8))), 0.75, 0.5), 0.25, 1, 0.8);
        // Exposure is in the light it is given.
        near(at(await one.draw(wall(ink(0.8), { exposure: 1 })), 0.75, 0.5), 0.5, 1, 0.8);
        expect(one.stats().pipelines3d).toBe(made);
        const half = Tone.shader(`${TONE} { return vec3f(step(${SIZE / 2}.0, in.pixel.y)); }`);
        const px = await one.draw(wall(half));
        near(at(px, 0.5, 0.25), 0, 0, 0);
        near(at(px, 0.5, 0.75), 1, 1, 1);
        expect(one.issues()).toEqual([]);
    });

    it("compiles ahead of the scene it ends", async () => {
        for (const scene of [still(Tone.shader(`${TONE} { return in.color.bgr; }`)), still(Tone.shader(`${TONE} { return in.color.brg; }`)).post([Post.bloom()])]) {
            const other = lab();
            await other.ahead(scene);
            const made = other.stats().pipelines3d;
            await other.draw(scene);
            expect(other.stats().pipelines3d).toBe(made);
            other.free();
        }
    });

    it("is what a stage without one has while its script is wrong, which says why", async () => {
        const px = (await one.draw(still(Tone.shader(`${TONE} {\n    return in.colour;\n}`)))).slice();
        expect(one.issues()).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2|colour/) })]);
        expect(most(px, await one.draw(still(Tone.neutral())))).toBe(0);
    });
});
