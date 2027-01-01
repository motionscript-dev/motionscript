import { Env, Graphics3D, Light, Lighting, Mat, Scene3D, subframeSamples, type LightData3D, type Material3D, type Subframe } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, SIZE } from "./lab.js";

/** What a script is told of a light's shadow: a share of it, from 0 to 1, in every sample of a frame. */

const BOX = { type: "softBox", intensity: 1, width: 1, height: 1 } as const;
const LIGHTS: Record<string, readonly LightData3D[]> = {
    sun: [{ type: "sun", orbit: 20, elevation: 15, intensity: 1, size: 4 }],
    lamp: [{ type: "lamp", position: [-1.2, 0.5, 0.6], intensity: 1, size: 0.3 }],
    spot: [{ type: "spot", position: [-1.2, 0.5, 0.6], target: [0, 0, 0], angle: 50, intensity: 1, size: 0.3 }],
    "soft box": [{ ...BOX, position: [-1, 1, 1], target: [0, 0, 0] }],
    "soft box that grazes": [{ ...BOX, position: [-1.3, 0.3, 0.2], target: [0, 0.2, 0] }],
    "soft box half under the ground": [{ ...BOX, position: [-1.2, -0.3, 0.6], target: [0, -0.3, 0] }],
    "wide soft box close by": [{ ...BOX, width: 3, height: 2, position: [-0.9, 0.9, 0], target: [0, 0, 0] }],
    "lamp among many": [...Array.from({ length: 17 }, (_, i): LightData3D => ({ type: "lamp", position: [90 + i, 0, 0], distance: 1, intensity: 0.1, shadow: false })), { type: "lamp", position: [-1.2, 0.5, 0.6], intensity: 1, size: 0.3 }],
    "studio's": [],
};
// Red for what is no share, blue for what is dark.
const TELL = "const ROUNDS: f32 = 0.0001; fn tell(a: f32) -> vec3f { return vec3f(select(1.0, 0.0, a >= -ROUNDS && a <= 1.0 + ROUNDS), 0.0, select(0.0, 1.0, a < 0.5)); }\n";
const DARK = "\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return vec3f(0.0); }";
const own = (light: LightData3D): LightData3D => ({ ...light, shadow: "shadow" in light && light.shadow === false ? false : Light.shader(`${TELL}fn shadow(in: ShadowIn) -> vec3f { return tell(in.lit) * 20.0; }`) }) as LightData3D;
const WAYS: Record<string, { material: Material3D; light?: typeof own }> = {
    "light by light": { material: Mat.lit({ lighting: Lighting.shader(`${TELL}fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return tell(l.shadow); }${DARK}`) }) },
    "where it asks for all": { material: Mat.lit({ lighting: Lighting.shader(`${TELL}fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = vec3f(0.0); for (var i = 0u; i < light_count(); i++) { c += tell(light_here(i).shadow); } return c; }`) }) },
    "in a colour of its own": { material: Mat.shader(`${TELL}fn shade(in: SurfaceIn) -> vec4f { return vec4f(tell(main_light(in).shadow), 1.0); }`) },
    "in air": { material: Mat.shader(`${TELL}fn shade(in: SurfaceIn) -> vec4f { return vec4f(tell(shadow_at(in.world + in.normal * 0.05)), 1.0); }`) },
    "by the light": { material: Mat.lit({ fill: "#ffffff", roughness: 1 }), light: own },
};

describe.skipIf(!adapter)("what a script is told of a shadow", { timeout: 300_000 }, () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const scene = (lights: readonly LightData3D[], material: Material3D, studio: boolean) => {
        const g = new Graphics3D().plane({ width: 6, height: 6, rotation: [-90, 0, 0], position: [0, -0.5, 0], material })
            .sphere({ radius: 0.4, segments: 48, position: [-0.45, -0.1, 0], material }).box({ width: 0.5, height: 0.7, depth: 0.5, position: [0.5, -0.16, 0], rotation: [8, 30, 4], material });
        const s = new Scene3D().orthographic({ position: [0, 1.5, 4], target: [0, 0, 0], frustumHeight: 2 }).tone({ mapping: null }).shadows().draw(g);
        return lights.reduce((all, light) => all.light(light), studio ? s.environment(Env.studio({})) : s);
    };
    for (const [name, lights] of Object.entries(LIGHTS)) for (const [way, { material, light }] of Object.entries(WAYS)) {
        // A studio's panels have no script.
        if (light && lights.length === 0) continue;
        it(`is a share of the ${name}, ${way}`, async () => {
            const made = scene(light ? lights.map(light) : lights, material, lights.length === 0);
            let dark = 0;
            for (const sample of [undefined, ...(subframeSamples(64) as Subframe[]).filter((_, i) => i % 5 === 0)]) {
                const px = await one.draw(made, {}, undefined, sample);
                let off = 0;
                for (let i = 0; i < SIZE * SIZE; i++) {
                    off += px[i * 4]! > 25 ? 1 : 0;
                    dark += px[i * 4 + 2]! > 25 ? 1 : 0;
                }
                expect(off, `pixels of ${sample ? `the sample at ${sample.shutter}` : "one draw"}`).toBe(0);
            }
            expect(dark).toBeGreaterThan(50);
            expect(one.issues().filter((i) => !i.message.includes("under the floor"))).toEqual([]);
        });
    }

    it("is the same as a soft box lights by, on average", async () => {
        const light: LightData3D = { ...BOX, position: [-1, 1, 1], target: [0, 0, 0], intensity: 0.5 };
        const average = async (material: Material3D) => {
            const sum = new Float32Array(SIZE * SIZE);
            for (const s of subframeSamples(64) as Subframe[]) (await one.draw(scene([light], material, false), {}, undefined, s)).forEach((v, i) => { if (i % 4 === 0) sum[i / 4] += linear(v) / 64; });
            return sum;
        };
        const matt = await average(Mat.lit({ fill: "#ffffff", roughness: 1 }));
        const told = await average(Mat.lit({ lighting: Lighting.shader(`fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return l.color * l.shadow * max(dot(s.normal, l.direction), 0.0); }${DARK}`) }));
        const off = [...matt].map((v, i) => Math.abs(v - told[i]!));
        expect(off.reduce((a, v) => a + v, 0) / off.length).toBeLessThan(0.01);
    });
});
