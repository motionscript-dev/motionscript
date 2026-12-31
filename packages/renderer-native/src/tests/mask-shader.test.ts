import { Env, Graphics3D, Lighting, Mask, Mat, Scene3D, Solid, type LitMaterial3D, type Mask3D, type Material3D, type MaterialLayer3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab, linear, most, picture, SIZE } from "./lab.js";

const MASK = "fn mask(in: SurfaceIn) -> f32";
const RIGHT = Mask.shader(`${MASK} { return step(0.0, in.local.x); }`);

/** Black on white in even light, so that how dark a pixel is says how much of the layer there is. */
describe.skipIf(!adapter)("where a layer lies", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const black = (mask: MaterialLayer3D["mask"], more: Partial<MaterialLayer3D> = {}): MaterialLayer3D => ({ mask, material: { fill: "#000000", roughness: 1 }, ...more });
    const white = (...layers: MaterialLayer3D[]): LitMaterial3D => ({ type: "lit", fill: "#ffffff", roughness: 1, layers });
    const wall = (material: Material3D) => new Graphics3D().plane({ width: 2, height: 2, material });
    const ball = (material: Material3D) => new Graphics3D().sphere({ radius: 1, segments: 128, material });
    const even = (g: Graphics3D) => one.front(g).light({ type: "ambient", intensity: 1 });
    const value = (px: Uint8Array, x: number, y: number) => linear(px[(Math.floor(y * SIZE) * SIZE + Math.floor(x * SIZE)) * 4 + 1]!);
    const covers = async (g: Graphics3D) => { const px = (await one.draw(even(g))).slice(); return (x: number, y: number) => 1 - value(px, x, y); };

    it("is what a script says, on a lit material and on a surface shader", async () => {
        const surface = Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(1.0); s.roughness = 1.0; return s; }", { layers: [black(RIGHT)] });
        for (const material of [white(black(RIGHT)), surface, { ...white(black(RIGHT)), lighting: Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color; }") }]) {
            const at = await covers(wall(material));
            expect([at(0.25, 0.5), at(0.75, 0.5)].map((v) => Math.round(v * 50) / 50)).toEqual([0, 1]);
        }
        expect(one.issues()).toEqual([]);
    });

    it("moves by its uniforms, each layer by its own, and compiles nothing for it", async () => {
        const from = (cut: number) => black(Mask.shader(`struct Params { cut: f32 }\n${MASK} { return step(u.cut, in.world.x) * 0.5; }`, { uniforms: { cut } }));
        expect((await covers(wall(white(from(0.6)))))(0.7, 0.5)).toBeCloseTo(0, 1);
        const made = one.stats().pipelines3d;
        const two = await covers(wall(white(from(0), from(0.6))));
        expect([two(0.25, 0.5), two(0.7, 0.5), two(0.9, 0.5)]).toEqual([expect.closeTo(0, 1), expect.closeTo(0.5, 1), expect.closeTo(0.75, 1)]);
        expect(one.stats().pipelines3d).toBe(made);
    });

    it("is where all of its masks say, many regions and patterns among them", async () => {
        const grain = Mask.picture(picture(8, (x) => [x * 32, x * 32, x * 32])), folds = Mask.top({ noise: null, spread: 0.6 });
        const pairs: [Mask3D, Mask3D][] = [[Mask.facing(), Mask.bottom()], [Mask.noise({ scale: 3 }), grain], [folds, Mask.facing()], [folds, RIGHT], [Mask.noise({ scale: 3 }), RIGHT]];
        for (const [a, b] of pairs) {
            const [first, second, both] = [await covers(ball(white(black(a)))), await covers(ball(white(black(b)))), await covers(ball(white(black([a, b]))))];
            const name = `${a.type} and ${b.type}`;
            let most = 0;
            for (const [x, y] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.1], [0.6, 0.85]] as const) {
                expect(both(x, y), `${name} at ${x}, ${y}`).toBeCloseTo(first(x, y) * second(x, y), 1);
                most = Math.max(most, both(x, y));
            }
            expect(most, name).toBeGreaterThan(0.1);
        }
        expect(one.issues()).toEqual([]);
    });

    it("keeps to edges besides", async () => {
        const box = (...layers: MaterialLayer3D[]) => new Graphics3D().mesh(Solid.box({ width: 1.6, height: 1.6, depth: 0.4 }), { material: white(...layers) });
        const at = await covers(box(black([Mask.edges({ width: 0.1, spread: 1, noise: null }), RIGHT])));
        expect([at(0.11, 0.5), at(0.5, 0.5), at(0.89, 0.5)].map(Math.round)).toEqual([0, 0, 1]);
    });

    it("stands out by its height, however it is said", async () => {
        const rise = Mask.shader(`${MASK} { return in.uv.x; }`), drawn = Mask.picture(picture(256, (x) => [x, x, x], { filter: "linear" } as never));
        const seen = async (mask: Mask3D, height: number) => {
            const px = await one.draw(one.front(wall({ type: "lit", fill: "#ffffff", roughness: 1, layers: [{ mask, height, material: { fill: "#ffffff", roughness: 1 } }] })).light({ type: "sun", orbit: 45, elevation: 0, intensity: 1 }));
            return value(px, 0.5, 0.5);
        };
        const level = await seen(rise, 0);
        // Two metres of wall rise by `height`, away from a sun on the right.
        for (const height of [0.4, -0.4]) {
            const slope = height / 2, facing = (1 - slope) / Math.hypot(1, slope);
            for (const mask of [rise, drawn]) expect((await seen(mask, height)) / level, `${mask.type} ${height}`).toBeCloseTo(facing, 1);
        }
    });

    it("is known before a clip gets to it, and in what light sends back of it", async () => {
        const stage = (g: Graphics3D) => new Scene3D().perspective({ position: [0, 1, 4], target: [0, 0, 0] }).environment(Env.studio()).ground(-1).indirect({}).draw(g);
        for (const mask of [RIGHT, [Mask.rim(), Mask.facing(), Mask.noise()], [Mask.top(), RIGHT]]) {
            const other = lab(), scene = stage(ball(white(black(mask))));
            // What a frame does it is known by after one.
            await other.draw(stage(ball(white())));
            await other.ahead(scene);
            const made = other.stats().pipelines3d;
            await other.draw(scene);
            expect(other.stats().pipelines3d).toBe(made);
            expect(other.issues()).toEqual([]);
            other.free();
        }
    });

    it("is nowhere while its script is wrong, which says why", async () => {
        const wrong = Mask.shader(`${MASK} {\n    return in.uvs.x;\n}`);
        const px = await one.draw(even(wall(white(black(wrong)))));
        expect(one.issues()).toEqual([expect.objectContaining({ kind: "shader", message: expect.stringMatching(/line 2|uvs/) })]);
        expect(most(px, await one.draw(even(wall(white()))))).toBe(0);
    });
});
