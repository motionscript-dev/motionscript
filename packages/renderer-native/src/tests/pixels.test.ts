import { readFileSync } from "node:fs";
import { Env, Geo, Gpu, Graphics3D, Light, Lighting, Mask, Mat, Post, Tone, type GpuProgram3D, type LightingData3D, type Material3D, type Scene3D } from "@motionscript/core";
import { finishMaterial } from "@motionscript/core/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, SIZE } from "./lab.js";

/** Bars of the picture's pixels, 8 to a bar and its gap. */
const BARS = "step(0.5, fract(in.pixel.x / 8.0))";
const wall = (material: Material3D, more = (scene: Scene3D) => scene) => (one: ReturnType<typeof lab>) => more(one.front(new Graphics3D().plane({ width: 4, height: 4, material })
    // Something to throw a shadow.
    .box({ width: 0.1, height: 0.1, depth: 0.1, position: [0, 0, 1], material })));
const lit = (scene: Scene3D) => scene.light({ type: "ambient", intensity: 1 });
const white = Mat.lit({ fill: "#ffffff", roughness: 1 });
const unlit = Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" } });
const file = (name: string) => readFileSync(new URL(`../../../sdk/looks/${name}.wgsl`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** What `Gpu.scene` drew into a grid, over the picture. */
const gridded = (scene: Scene3D, size: "frame" | [number, number]) => {
    const { textures } = Gpu.program({ textures: { shapes: Gpu.grid(size as "frame") }, passes: [Gpu.scene({ into: "shapes" })] }) as unknown as GpuProgram3D<never, "shapes">;
    return scene.post([Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(sample_shapes(in.uv).rgb, 1.0); }", { textures: { shapes: textures.shapes } })]);
};
const shade = Mat.shader(`fn shade(in: SurfaceIn) -> vec4f { return vec4f(vec3f(${BARS}), 1.0); }`);

const KINDS: Record<string, (one: ReturnType<typeof lab>) => Scene3D> = {
    "a surface": wall(Mat.shader(`fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.0); s.emission = vec3f(${BARS}); return s; }`)),
    "a shade": wall(Mat.shader(`fn shade(in: SurfaceIn) -> vec4f { return vec4f(vec3f(${BARS}), 1.0); }`)),
    "the size of the picture": wall(Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(vec3f(step(0.5, fract(in.screen.x * viewport().x / 8.0))), 1.0); }")),
    "a mask": wall({ ...white, layers: [{ mask: Mask.shader(`fn mask(in: SurfaceIn) -> f32 { return ${BARS}; }`), material: { fill: "#000000" } }] }, lit),
    "a lighting": wall({ ...white, lighting: Lighting.shader(`fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return vec3f(${BARS}); }`) }),
    "a light's shadow": wall(white, (scene) => scene.light(Light.shader(`fn shadow(in: ShadowIn) -> vec3f { return vec3f(${BARS}); }`, { orbit: 90, elevation: 0, intensity: 1 })).shadows()),
    "a tone": wall(white, (scene) => lit(scene).tone({ mapping: Tone.shader(`fn tone(in: ToneIn) -> vec3f { return vec3f(${BARS}); }`) })),
    "an effect": wall(unlit, (scene) => scene.post([Post.shader(`fn post(in: PostIn) -> vec4f { return vec4f(vec3f(${BARS} * step(in.pixel.y, in.size.y * 0.5)), 1.0); }`)])),
    "an effect that asks about the scene": wall(white, (scene) => lit(scene).post([Post.shader(`fn post(in: PostIn) -> vec4f { return vec4f(vec3f(${BARS} * step(in.pixel.y, in.size.y * 0.5) * in.normal.z * in.shadow), 1.0); }`)])),
    "a grid as large as the picture": wall(shade, (scene) => gridded(scene, "frame")),
    "a grid of its own size": wall(shade, (scene) => gridded(scene, [SIZE * 2, SIZE * 2])),
    // A finish counts in the pixels of a stage that is 1080 high.
    "a finish": wall(finishMaterial({ color: [1, 1, 1, 1], finish: { source: `fn finish(f: Finish) -> vec4f { return vec4f(vec3f(step(0.5, fract(f.page.x / 8.0 * ${SIZE / 1080}))), 1.0); }`, ink: [0, 0, 0, 1], paper: [1, 1, 1, 1], size: 1, strength: 1, outline: 0 } as never })[0]!),
};

/** `px`, `drawn` times as large, averaged down. */
const shrunk = (px: Uint8Array, drawn: number) => Float64Array.from({ length: SIZE * SIZE }, (_, i) => {
    const x = (i % SIZE) * drawn, y = Math.floor(i / SIZE) * drawn;
    let sum = 0;
    for (let k = 0; k < drawn * drawn; k++) sum += px[((y + Math.floor(k / drawn)) * SIZE * drawn + x + (k % drawn)) * 4]!;
    return sum / drawn ** 2;
});
const apart = (a: Float64Array, b: Float64Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

describe.skipIf(!adapter)("a pixel in a script, in a picture that is drawn twice as large", () => {
    const one = adapter ? lab() : null!, two = adapter ? lab(SIZE, undefined, 2) : null!;
    afterAll(() => [one, two].forEach((l) => l?.free()));
    const both = async (scene: (l: ReturnType<typeof lab>) => Scene3D) => {
        const drawn = [shrunk(await one.draw(scene(one)), 1), shrunk(await two.draw(scene(two)), 2)] as const;
        expect([...one.issues(), ...two.issues()]).toEqual([]);
        return drawn;
    };

    for (const [name, scene] of Object.entries(KINDS)) {
        it(`is as wide in ${name}`, async () => {
            const [small, large] = await both(scene);
            expect(Math.max(...small) - Math.min(...small)).toBeGreaterThan(60);
            expect(apart(small, large)).toBeLessThan(0.5);
        });
    }

    it("is as wide in a dot's size, with and without perspective", async () => {
        const dot = (sizeAttenuation: boolean) => new Graphics3D().points(Geo.buffer({ position: [0, 0, 0] }), { material: Mat.points({ size: 20, sizeAttenuation, color: "#ffffff" }) });
        const near = (l: ReturnType<typeof lab>) => l.front(dot(false)).perspective({ position: [0, 0, 3], target: [0, 0, 0] });
        for (const scene of [near, (l: ReturnType<typeof lab>) => l.front(dot(false)), (l: ReturnType<typeof lab>) => l.front(dot(true))]) {
            const [small, large] = await both(scene);
            expect(small.filter((v) => v > 127)).toHaveLength(400);
            expect(large.filter((v) => v > 127)).toHaveLength(400);
        }
    });

    it("is the same share of a grid of any size, in a dot's size", async () => {
        const dot = new Graphics3D().points(Geo.buffer({ position: [0, 0, 0] }), { material: Mat.points({ size: 24, sizeAttenuation: false, color: "#ffffff" }) });
        for (const size of ["frame", [SIZE / 2, SIZE / 2], [SIZE * 2, SIZE * 2]] as const) for (const px of await both((l) => gridded(l.front(dot), size as "frame"))) {
            // Its light, for a small grid's edges are soft.
            const area = px.reduce((sum, v) => sum + linear(v) / linear(255), 0);
            expect(Math.abs(area / 576 - 1), `${size}`).toBeLessThan(0.05);
        }
    });

    /** How wide and how high what is drawn in the middle is, by the light in the row and the column through it. */
    const across = (px: Float64Array) => [1, SIZE].map((step) => {
        const start = (SIZE / 2) * (SIZE + 1 - step);
        return Array.from({ length: SIZE }, (_, i) => linear(px[start + i * step]!) / linear(255)).reduce((a, b) => a + b, 0);
    });
    const DOTS: Record<string, (l: ReturnType<typeof lab>) => Scene3D> = {
        "a disc a script draws": (l) => l.front(new Graphics3D().plane({ width: 4, height: 4, material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(vec3f(step(length(in.pixel - viewport() * 0.5), 20.0)), 1.0); }") })),
        "a dot in pixels": (l) => l.front(new Graphics3D().points(Geo.buffer({ position: [0, 0, 0] }), { material: Mat.points({ size: 40, sizeAttenuation: false, color: "#ffffff" }) })),
        // Half the picture's height over how far off it is, times its size.
        "a dot in the scene's units": (l) => l.front(new Graphics3D().points(Geo.buffer({ position: [0, 0, 0] }), { material: Mat.points({ size: 2.5, color: "#ffffff" }) })).perspective({ position: [0, 0, 3], target: [0, 0, 0] }),
    };
    for (const [name, dot] of Object.entries(DOTS)) for (const [shape, size] of [["wide", [SIZE * 4, SIZE]], ["tall", [SIZE, SIZE * 4]], ["low", [SIZE, SIZE / 2]]] as const) {
        it(`is as wide as it is high in ${name} in a ${shape} grid`, async () => {
            for (const px of await both((l) => gridded(dot(l), [...size]))) for (const side of across(px)) expect(Math.abs(side - 40), `${side}`).toBeLessThan(1.5);
        });
    }

    // Strokes and dots of a look: apart by what the picture shows, with edges as sharp as it is drawn.
    for (const [name, uniforms] of [["hatching", { paper: [1, 1, 1], ink: [0, 0, 0], gap: 7, wobble: 0.6 }], ["risograph", null]] as const) {
        it(`keeps the pattern of ${name}`, async () => {
            const source = file(name), given = uniforms ?? JSON.parse(/uniforms: (\{.*?\})/.exec(source)![1]!.replace(/(\w+):/g, '"$1":'));
            const scene = (lighting: LightingData3D | null) => (l: ReturnType<typeof lab>) => l.front(new Graphics3D().sphere({ radius: 0.9, segments: 128, material: Mat.lit({ fill: "#c04828" }) }), Env.studio({ intensity: 0.3 })).light({ type: "sun", orbit: 40, elevation: 40, intensity: 0.8 }).lighting(lighting);
            const [small, large] = await both(scene(Lighting.shader(source, { uniforms: given })));
            // 50 and 23 when they are counted in drawn pixels. What is left is their edges, sharper where there is more to draw them with.
            expect(apart(small, large)).toBeLessThan(10);
        });
    }
});
