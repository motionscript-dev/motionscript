import { Fog, Gpu, Graphics3D, Lighting, Mat, Post, Scene3D, Solid, Tone, type LightData3D, type Material3D, type VolumeMaterial3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, most, picture, SIZE, type Rgb } from "./lab.js";

/** More than sixteen lights: those past them light from a grid over the scene, as they would among the first. */

const random = (k: number) => { const x = Math.sin((k + 0.5) * 12.9898) * 43758.547; return x - Math.floor(x); };
/** Lamps and spots before a wall, each of its own colour. */
const lamps = (count: number, more: Partial<LightData3D> = {}, first = 0): LightData3D[] => Array.from({ length: count }, (_, i) => {
    const k = i + first, position: Rgb = [random(k) * 2 - 1, random(k + 100) * 2 - 1, 0.4 + random(k + 200) * 0.8];
    const color = `hsl(${(k * 77) % 360} 70% 60%)`;
    return (k % 3 === 2
        ? { type: "spot", position, target: [position[0] * 0.5, position[1] * 0.5, 0], angle: 50, penumbra: 0.4, color, intensity: 0.35, shadow: false, ...more }
        : { type: "lamp", position, color, intensity: 0.1, shadow: false, ...more }) as LightData3D;
});
/** So many lamps that light nothing that is seen, for the others to be past the sixteenth. */
const idle = (count = 17): LightData3D[] => Array.from({ length: count }, (_, i) => ({ type: "lamp", position: [900 + i, 0, 0], distance: 1, shadow: false }));

const CHECKS = picture(8, (x, y) => ((x + y) % 2 ? [255, 255, 255] : [90, 90, 90]));
const LIT: Material3D = Mat.lit({ fill: "#c0a080", roughness: 0.35 });
const MATERIALS: Record<string, Material3D | VolumeMaterial3D> = {
    lit: LIT,
    metal: Mat.lit({ fill: "#c0a080", roughness: 0.2, metalness: 1, coat: { amount: 1, roughness: 0.1 }, sheen: { amount: 0.5, color: "#ffffff" } }),
    toon: Mat.lit({ fill: "#c0a080", lighting: Lighting.toon() }),
    wax: Mat.lit({ fill: "#c0a080", roughness: 1, subsurface: { radius: 0.05 } }),
    respond: Mat.lit({ fill: "#c0a080", lighting: Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * max(dot(s.normal, l.direction), 0.0); }") }),
    lighting: Mat.lit({ fill: "#c0a080", lighting: Lighting.shader("fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = around; for (var i = 0u; i < light_count(); i++) { let l = light_here(i); c += s.color * l.color * max(dot(s.normal, l.direction), 0.0); } return c; }") }),
    "respond, with a picture": Mat.lit({ fill: "#c0a080", lighting: Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * sample_ink(in.uv * 3.0).rgb * max(dot(s.normal, l.direction), 0.0); }", { textures: { ink: CHECKS } }) }),
    "lighting, with a picture": Mat.lit({ fill: "#c0a080", lighting: Lighting.shader("fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = around; for (var i = 0u; i < light_count(); i++) { let l = light_here(i); c += s.color * l.color * sample_ink(in.uv * 3.0).rgb * max(dot(s.normal, l.direction), 0.0); } return c; }", { textures: { ink: CHECKS } }) }),
    surface: Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = light_at(in.world) * 0.2; return s; }"),
    shade: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(light_at(in.world) * 0.2, 1.0); }"),
    volume: Mat.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.8; return m; }", { steps: 24 }),
};

describe.skipIf(!adapter)("more than sixteen lights", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const body = (material: Material3D | VolumeMaterial3D) => (material.type === "volume"
        ? new Graphics3D().volume({ width: 1.6, height: 1.6, depth: 1.6, material })
        : new Graphics3D().plane({ width: 2, height: 2, material }).sphere({ radius: 0.5, segments: 48, material }));
    const scene = (material: Material3D | VolumeMaterial3D, lights: readonly LightData3D[]) => lights.reduce((s: Scene3D, light) => s.light(light), one.front(body(material)));
    const drawn = async (s: Scene3D) => {
        const px = Uint8Array.from(await one.draw(s));
        expect(one.issues()).toEqual([]);
        return px;
    };
    const bright = (px: Uint8Array) => px.filter((_, i) => i % 4 !== 3).reduce((sum, v) => sum + v) / (SIZE * SIZE * 3);

    it.each(Object.keys(MATERIALS))("light alike from either list: %s", { timeout: 120_000 }, async (name) => {
        for (const more of [{}, { distance: 1.2 }]) {
            const few = lamps(12, more), material = MATERIALS[name]!;
            const alone = await drawn(scene(material, few)), beside = await drawn(scene(material, [...idle(), ...few]));
            expect(bright(alone), name).toBeGreaterThan(8);
            expect(most(alone, beside), `${name} ${JSON.stringify(more)}`).toBeLessThanOrEqual(name === "toon" ? 3 : 1);
        }
    });

    it("reach as far as an exposure shows them", { timeout: 60_000 }, async () => {
        const few = lamps(12, { intensity: 0.002 }), of = (lights: LightData3D[]) => scene(LIT, lights).tone({ mapping: Tone.aces(), exposure: 60 });
        const alone = await drawn(of(few));
        expect(bright(alone)).toBeGreaterThan(8);
        expect(most(alone, await drawn(of([...idle(), ...few])))).toBeLessThanOrEqual(1);
    });

    it("add up to what sixteen at a time do", { timeout: 120_000 }, async () => {
        const all = lamps(240, { intensity: 0.02 }), sum = new Float64Array(SIZE * SIZE * 4);
        for (let i = 0; i < all.length; i += 16) (await drawn(scene(LIT, all.slice(i, i + 16)))).forEach((v, k) => (sum[k]! += linear(v)));
        const px = await drawn(scene(LIT, all));
        let off = 0, mean = 0;
        px.forEach((v, i) => { if (i % 4 !== 3 && v < 250) { const d = linear(v) - sum[i]!; off = Math.max(off, Math.abs(d)); mean += d / (SIZE * SIZE * 3); } });
        // Fifteen pictures of whole steps are each off by half a step at most.
        expect(off).toBeLessThan(0.03);
        expect(Math.abs(mean)).toBeLessThan(0.003);
        expect(bright(px)).toBeGreaterThan(40);
    });

    it("keep the shadows of those that ask, wherever they come", { timeout: 60_000 }, async () => {
        const bar = () => body(LIT).box({ width: 1.8, height: 0.1, depth: 0.1, position: [0, 0.4, 0.7], material: LIT });
        const casting: LightData3D = { type: "lamp", position: [0, 0.8, 1.6], intensity: 1, shadow: true };
        const of = (lights: LightData3D[]) => lights.reduce((s: Scene3D, l) => s.light(l), one.front(bar())).shadows();
        const alone = await drawn(of([...lamps(3), casting])), beside = await drawn(of([...lamps(3), ...idle(200), casting]));
        expect(most(alone, beside)).toBeLessThanOrEqual(1);
        expect(most(alone, await drawn(of([...lamps(3), { ...casting, shadow: false }])))).toBeGreaterThan(40);
    });

    it("are for the objects they name, and those alone", { timeout: 60_000 }, async () => {
        const row = (lights: LightData3D[], draw: (g: Graphics3D, x: number) => Graphics3D) => {
            const s = one.front(new Graphics3D());
            [-0.5, 0.5].forEach((x, i) => { s.begin({ id: `n${i}`, name: ["left", "right"][i], transform: {} }); s.draw(draw(new Graphics3D(), x)); s.end(); });
            return lights.reduce((a: Scene3D, l) => a.light(l), s);
        };
        const white = Mat.lit({ fill: "#ffffff", roughness: 1 });
        const things: ((g: Graphics3D, x: number) => Graphics3D)[] = [
            (g, x) => g.plane({ width: 0.8, height: 1.6, position: [x, 0, 0], material: white }),
            (g, x) => g.line({ points: [[x, -0.8, 0], [x, 0.8, 0]], stroke: { weight: 14 }, material: white }),
            (g, x) => g.instances(Solid.box({ width: 0.08, height: 0.08, depth: 0.02 }), { instances: Array.from({ length: 40 }, (_, i) => ({ position: [x + ((i % 5) - 2) * 0.1, (Math.floor(i / 5) - 3.5) * 0.1, 0] as Rgb })), material: white }),
        ];
        const half = (px: Uint8Array, right: boolean) => px.map((v, i) => ((Math.floor(i / 4) % SIZE >= SIZE / 2) === right ? v : 0));
        for (const thing of things) {
            const all = await drawn(row([...idle(), ...lamps(9)], thing)), some = await drawn(row([...idle(), ...lamps(9, { only: ["right"] })], thing));
            const dark = await drawn(row(idle(), thing));
            expect(most(half(some, true), half(all, true))).toBe(0);
            expect(most(half(some, false), half(dark, false))).toBe(0);
            expect(bright(half(all, false))).toBeGreaterThan(2);
        }
    });

    it("light what is seen in a mirror and what light comes back off", { timeout: 60_000 }, async () => {
        const room = (lights: LightData3D[]) => lights.reduce((s: Scene3D, l) => s.light(l), new Scene3D().perspective({ position: [0, 1.2, 3], target: [0, 0.4, 0] }).tone({ mapping: null })
            .draw(new Graphics3D().plane({ width: 4, height: 4, rotation: [-90, 0, 0], material: Mat.lit({ fill: "#888888", mirror: { amount: 0.6 } }) }).box({ width: 0.8, height: 0.8, depth: 0.8, position: [0, 0.5, 0], material: Mat.lit({ fill: "#ff8040" }) }))).indirect({});
        const near = lamps(10, { intensity: 0.4 });
        expect(most(await drawn(room(near)), await drawn(room([...idle(), ...near])))).toBeLessThanOrEqual(1);
    });

    it("light the air, and what is drawn over the picture", { timeout: 120_000 }, async () => {
        const passes: Record<string, (s: Scene3D) => Scene3D> = {
            air: (s) => s.fog(Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.05; m.albedo = vec3f(1.0); return m; }", { reach: 12, steps: 32 })),
            post: (s) => s.post(Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(light_at(vec3f(in.uv * 2.0 - 1.0, 0.0)) * 0.2, 1.0); }")),
        };
        for (const [name, over] of Object.entries(passes)) {
            const few = lamps(12), dark = Mat.lit({ fill: "#202020", roughness: 1 });
            const alone = await drawn(over(scene(dark, few))), beside = await drawn(over(scene(dark, [...idle(), ...few])));
            expect(bright(alone), name).toBeGreaterThan(8);
            expect(most(alone, beside), name).toBeLessThanOrEqual(1);
        }
    });

    it("light what a program draws of the scene", { timeout: 60_000 }, async () => {
        const program = Gpu.program({ textures: { drawn: Gpu.grid("frame") }, passes: [Gpu.scene({ into: "drawn" })] });
        const shown = Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(sample_drawn(in.uv).rgb, 1.0); }", { textures: { drawn: program.textures.drawn } });
        const alone = await drawn(scene(LIT, lamps(12)).post(shown));
        expect(bright(alone)).toBeGreaterThan(8);
        expect(most(alone, await drawn(scene(LIT, [...idle(), ...lamps(12)]).post(shown)))).toBeLessThanOrEqual(1);
    });

    describe("where rays meet things", () => {
        const matt = (fill: string) => Mat.lit({ fill, roughness: 1, ior: 1 });
        const part = (px: Uint8Array, from: number, to: number) => px.filter((_, i) => i % 4 !== 3 && (i >> 2) % SIZE >= from * SIZE && (i >> 2) % SIZE < to * SIZE);
        const mean = (px: Uint8Array) => px.reduce((sum, v) => sum + linear(v), 0) / px.length;

        it("the thirtieth of forty lights what only a mirror shows", { timeout: 120_000 }, async () => {
            const lamp = (only?: string[]) => ({ type: "lamp", position: [-1, 0, 0.6], distance: 2.5, intensity: 1, shadow: false, only }) as LightData3D;
            // Two boards behind the camera, seen in the wall ahead.
            const boards = (lights: LightData3D[]) => {
                const s = new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null).post([Post.ssr({ rays: true })])
                    .draw(new Graphics3D().box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -4.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }) }));
                for (const [id, x] of [["left", -1], ["right", 1]] as const) {
                    s.begin({ id, name: id, transform: {} });
                    s.draw(new Graphics3D().box({ width: 1.6, height: 3, depth: 0.1, position: [x, 0, 1.5], material: matt("#ffffff") }));
                    s.end();
                }
                return lights.reduce((all, light) => all.light(light), s);
            };
            const of = (light: LightData3D) => [...idle(29), light, ...idle(10)];
            const [alone, beside, others, none] = [await drawn(boards([lamp()])), await drawn(boards(of(lamp()))), await drawn(boards(of(lamp(["right"])))), await drawn(boards(idle(40)))];
            expect(Math.max(...none.filter((_, i) => i % 4 !== 3))).toBe(0);
            expect(mean(part(beside, 0.3, 0.45))).toBeGreaterThan(0.02);
            expect(most(alone, beside)).toBeLessThanOrEqual(1);
            expect(Math.max(...part(others, 0.3, 0.45))).toBe(0);
            expect(mean(part(others, 0.55, 0.7))).toBeGreaterThan(0.001);
        });

        const room = (lights: LightData3D[], how: (s: Scene3D) => Scene3D) => lights.reduce((s: Scene3D, light) => s.light(light), how(new Scene3D().perspective({ position: [0, 0.8, 3], target: [0, 0.3, 0], fov: 45 }).tone({ mapping: null }).environment(null)
            .draw(new Graphics3D()
                .box({ width: 4, height: 0.1, depth: 4, position: [0, -0.05, 0], material: Mat.lit({ fill: "#a0a0a0", roughness: 0.25 }) })
                .box({ width: 0.1, height: 2, depth: 4, position: [-1.4, 1, 0], material: matt("#e04020") })
                .box({ width: 0.7, height: 0.7, depth: 0.7, position: [-0.5, 0.35, -0.4], material: matt("#ffffff") })
                .sphere({ radius: 0.4, position: [0.6, 0.4, 0.3], material: Mat.lit({ fill: "#ffffff", roughness: 0, glass: { amount: 1 } }) }))));

        it.each<[string, (s: Scene3D) => Scene3D, (s: Scene3D) => Scene3D]>([
            ["bounced light", (s) => s.indirect({ rays: true }), (s) => s.indirect(false)],
            ["reflections and glass", (s) => s.indirect(false).post([Post.ssr({ rays: true })]), (s) => s.indirect(false)],
        ])("%s: as from among the first", { timeout: 120_000 }, async (_, rays, without) => {
            const few = lamps(12, { intensity: 0.5 }), alone = await drawn(room(few, rays));
            expect(most(alone, await drawn(room(few, without)))).toBeGreaterThan(8);
            expect(most(alone, await drawn(room([...idle(), ...few], rays)))).toBeLessThanOrEqual(1);
        });

        it("a script that sends its own has their light too", { timeout: 60_000 }, async () => {
            const shade = Mat.shader("fn shade(in: SurfaceIn) -> vec4f { let r = trace(in.world, vec3f(0.0, 0.0, 1.0)); return vec4f(light_at(in.world) * 0.2 * (0.2 + r.color), 1.0); }");
            const of = (lights: LightData3D[]) => scene(shade, lights).draw(new Graphics3D().box({ width: 1, height: 9, depth: 0.1, position: [-0.6, 0, 6], material: matt("#ffffff") }));
            const alone = await drawn(of(lamps(12)));
            expect(bright(alone)).toBeGreaterThan(4);
            expect(most(alone, await drawn(of([...idle(), ...lamps(12)])))).toBeLessThanOrEqual(1);
        });
    });

    it("say how many there may be", { timeout: 60_000 }, async () => {
        await drawn(scene(LIT, lamps(256)));
        await one.draw(scene(LIT, lamps(300)));
        expect(one.issues()).toMatchObject([{ message: expect.stringContaining("44 too many") }]);
    });
});
