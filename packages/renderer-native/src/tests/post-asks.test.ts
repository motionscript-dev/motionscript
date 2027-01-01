import { describe, expect, it } from "vitest";
import { Graphics3D, Lighting, Mat, Post, Scene3D } from "@motionscript/core";
import { adapter, lab, linear, most, SIZE, type Rgb } from "./lab.js";

/** What a pass over the picture may ask about each pixel. */

describe.skipIf(!adapter)("a post pass asks about a pixel", () => {
    /** Two boards, the left one turned a little to the left, a box in front of the right one's half, nothing past them. */
    const scene = (one: ReturnType<typeof lab>, source: string) => {
        const g = new Graphics3D()
            .plane({ width: 0.8, height: 1.6, position: [-0.45, 0, 0], rotation: [0, -30, 0], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) })
            .plane({ width: 0.8, height: 1.6, position: [0.45, 0, 0], material: Mat.lit({ fill: "#ff0000", roughness: 1, layers: [{ mask: { type: "noise", scale: 4 }, material: { fill: "#00ff00" } }] }) })
            .box({ width: 0.2, height: 0.2, depth: 0.2, position: [0.45, 0.6, 0.6], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) });
        return one.front(g).light({ type: "sun", orbit: 90, elevation: 45, shadow: true }).shadows().post([Post.shader(`fn post(in: PostIn) -> vec4f { ${source} }`)]);
    };
    const drawn = async (source: string) => {
        const one = lab(), px = await one.draw(scene(one, source)), issues = one.issues(), passes = one.passes();
        one.free();
        expect(issues).toEqual([]);
        return { passes, at: (x: number, y: number): Rgb => { const i = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!]; } };
    };

    it("which way it faces", { timeout: 60_000 }, async () => {
        const { at, passes } = await drawn("return vec4f(in.normal * 0.5 + 0.5, 1.0);");
        const [left, right, none] = [at(-0.45, 0), at(0.45, 0), at(0.95, 0.95)];
        const seen = (n: Rgb): Rgb => n.map((v) => Math.round(255 * (1.055 * (v * 0.5 + 0.5) ** (1 / 2.4) - 0.055))) as Rgb;
        seen([-0.5, 0, Math.sqrt(3) / 2]).forEach((v, i) => expect(Math.abs(left[i]! - v)).toBeLessThan(3));
        seen([0, 0, 1]).forEach((v, i) => expect(Math.abs(right[i]! - v)).toBeLessThan(3));
        seen([0, 0, 0]).forEach((v, i) => expect(Math.abs(none[i]! - v)).toBeLessThan(3));
        expect(passes).toContain("r3d-asked");
    });

    it("whose it is, and which material shows", { timeout: 60_000 }, async () => {
        const colour = (n: string) => `let i = ${n}; return vec4f(f32(i & 1u), f32((i >> 1u) & 1u), f32((i >> 2u) & 1u), 1.0);`;
        const number = ([r, g, b]: Rgb) => +(r > 128) + 2 * +(g > 128) + 4 * +(b > 128);
        const object = await drawn(colour("in.object"));
        const of = [object.at(-0.45, 0), object.at(0.45, 0), object.at(0.45, 0.6), object.at(0.95, 0.95)].map(number);
        expect(new Set(of.slice(0, 3)).size).toBe(3);
        expect([of.slice(0, 3).includes(0), of[3]]).toEqual([false, 0]);
        const material = await drawn(colour("scene_material(in.uv)"));
        // The board to the left and the box are of one material; the other's layer covers half of it.
        const [left, box] = [number(material.at(-0.45, 0)), number(material.at(0.45, 0.6))];
        expect(left).toBe(box);
        const right = new Set(Array.from({ length: 200 }, (_, i) => number(material.at(0.15 + (i % 20) * 0.03, -0.7 + Math.floor(i / 20) * 0.1))));
        expect(right.size).toBe(2);
        expect(right.has(left)).toBe(false);
    });

    it("the same of a line in pixels, dashes and all, as of one in metres", { timeout: 60_000 }, async () => {
        const asked = async (source: string, stroke: object) => {
            const one = lab(), g = new Graphics3D()
                .plane({ width: 1.6, height: 1.6, rotation: [0, -30, 0], position: [0, 0, -1], material: Mat.lit({ fill: "#ff0000", roughness: 1 }) })
                .line({ points: [[-0.75, 0, 0], [0.75, 0, 0]], stroke: { fill: "#00ff00", ...stroke } })
                .line({ points: [[-0.75, 0.5, 0], [0.75, 0.5, 0]], stroke: { fill: "#0000ff", ...stroke } });
            const px = await one.draw(one.front(g).post([Post.shader(`fn post(in: PostIn) -> vec4f { ${source} }`)])), issues = one.issues();
            one.free();
            expect(issues).toEqual([]);
            return (x: number, y: number) => px[(Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4]!;
        };
        const number = (of: string) => `return vec4f(vec3f(f32(${of}) / 8.0), 1.0);`;
        for (const stroke of [{ weight: 6 }, { weight: 6 / 48, weightUnit: "m" }]) {
            const what = JSON.stringify(stroke);
            for (const of of ["in.object", "in.material"]) {
                const at = await asked(number(of), stroke), said = [at(0, -0.4), at(0, 0), at(0, 0.5)];
                expect(new Set(said).size, `${of} of ${what}`).toBe(3);
                expect(said, `${of} of ${what}`).not.toContain(0);
            }
            const facing = await asked("return vec4f(vec3f(in.normal.z), 1.0);", stroke);
            expect(facing(0, 0), what).toBeGreaterThan(250);
            expect(facing(0, -0.4), what).toBeLessThan(250);
            const dashed = await asked(number("in.object"), { ...stroke, dash: [0.5, 0.5] });
            expect([dashed(-0.5, 0) === dashed(0, 0), dashed(0, 0)], what).toEqual([false, dashed(0, -0.4)]);
        }
    });

    it("what is in the shade", { timeout: 60_000 }, async () => {
        const { at } = await drawn("return vec4f(vec3f(in.shadow), 1.0);");
        // Of the box, as far under it as it stands in front.
        expect(at(0.45, 0)[0]).toBeLessThan(20);
        expect([at(0.45, -0.6)[0], at(-0.45, 0)[0], at(0.95, 0.95)[0]]).toEqual([255, 255, 255]);
    });

    it("where it is, through either camera", { timeout: 60_000 }, async () => {
        const SAYS = "fn surface(in: SurfaceIn) -> Surface { return new_surface(in); }";
        const g = () => new Graphics3D().plane({ width: 6, height: 6, rotation: [-90, 0, 0], position: [0, -1, 0], material: Mat.shader(SAYS) }).sphere({ radius: 0.8, position: [0.5, 0, 0], material: Mat.shader(SAYS) });
        const lens = { position: [3, 2, 5] as Rgb, target: [0, 0, 0] as Rgb };
        for (const through of [(s: Scene3D) => s.perspective({ ...lens, fov: 40 }), (s: Scene3D) => s.orthographic({ ...lens, frustumHeight: 4 })]) {
            const one = lab(), post = Post.shader("fn post(in: PostIn) -> vec4f { let there = in.object != 0u; return vec4f(select(0.0, 1.0, there && min(abs(in.world.y + 1.0), abs(distance(in.world, vec3f(0.5, 0.0, 0.0)) - 0.8)) < 0.01), select(0.0, 1.0, there), select(0.0, 1.0, distance(scene_world(in.uv), vec3f(3.0, 2.0, 5.0)) > 9e4), 1.0); }");
            const px = await one.draw(through(new Scene3D()).tone({ mapping: null }).draw(g()).post([post])), issues = one.issues();
            one.free();
            expect(issues).toEqual([]);
            const count = (c: number, when = (_: number) => true) => Array.from({ length: SIZE * SIZE }, (_, i) => +(px[i * 4 + c]! > 128 && when(i))).reduce((a, b) => a + b);
            expect(count(1)).toBeGreaterThan(2000);
            // But for a few at the ball's rim.
            expect(count(1, (i) => px[i * 4]! < 128)).toBeLessThan(count(1) * 0.01);
            expect(count(2)).toBeGreaterThan(100);
            expect(count(2, (i) => px[i * 4 + 1]! > 128)).toBeLessThan(count(1) * 0.02);
        }
    });

    describe("what scripts pass on", () => {
        const SENDS = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.data = vec4f(0.25, 0.5, 1.0, 0.0); return s; }";
        const RELIT = "fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { set_data(vec4f(1.0, s.data.yz, 0.0)); return s.color; }";
        const READS = "return vec4f(in.data.rgb, 1.0);";
        const board = (material: object, x = 0, z = 0) => (g: Graphics3D) => g.plane({ width: 0.8, height: 1.6, position: [x, 0, z], material: material as never });
        const told = async (source: string, things: readonly ((g: Graphics3D) => Graphics3D)[], set: (s: ReturnType<ReturnType<typeof lab>["front"]>) => typeof s = (s) => s, one = lab()) => {
            const px = await one.draw(set(one.front(things.reduce((g, thing) => thing(g), new Graphics3D()))).post([Post.shader(`fn post(in: PostIn) -> vec4f { ${source} }`)])), issues = one.issues(), passes = one.passes();
            one.free();
            expect(issues).toEqual([]);
            return { passes, at: (x: number, y = 0): Rgb => { const i = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4; return [0, 1, 2].map((c) => Math.round(linear(px[i + c]!) * 100) / 100) as Rgb; } };
        };
        const ink = Mat.shader(SENDS), plain = Mat.lit({ fill: "#ff0000" });

        it("a surface's, a lighting's over it, and nothing of what has none", { timeout: 60_000 }, async () => {
            const both = await told(READS, [board(ink, -0.5), board(plain, 0.5)]);
            expect([both.at(-0.5), both.at(0.5), both.at(0, 0.9)]).toEqual([[0.25, 0.5, 1], [0, 0, 0], [0, 0, 0]]);
            expect(both.passes).toContain("r3d-data");
            const relit = await told(READS, [board(ink, -0.5), board(plain, 0.5)], (s) => s.lighting(Lighting.shader(RELIT)));
            expect([relit.at(-0.5), relit.at(0.5)]).toEqual([[1, 0.5, 1], [1, 0, 0]]);
            const other = await told("return vec4f(scene_data(in.uv - vec2f(0.5, 0.0)).rgb, 1.0);", [board(ink, -0.5), board(plain, 0.5)]);
            expect([other.at(0.5), other.at(-0.5)]).toEqual([[0.25, 0.5, 1], [0, 0, 0]]);
        });

        it("beside the other things a pass asks", { timeout: 60_000 }, async () => {
            const { at } = await told("return vec4f(in.data.r, in.normal.z * in.data.g, length(in.motion), 1.0);", [board(ink)]);
            expect(at(0)).toEqual([0.25, 0.5, 0]);
        });

        it("of the nearest that passes any on or hides it", { timeout: 60_000 }, async () => {
            const pane = (more: object) => Mat.lit({ fill: "#00ff00", opacity: 0.5, transparent: true, ...more });
            const seen = await told(READS, [board(ink, -0.5), board(pane({}), -0.5, 0.5), board(ink, 0.5), board(plain, 0.5, 0.5)]);
            expect([seen.at(-0.5), seen.at(0.5)]).toEqual([[0.25, 0.5, 1], [0, 0, 0]]);
        });

        it("as the mean of an edge's samples, or one of them", { timeout: 60_000 }, async () => {
            const turned = (g: Graphics3D) => g.plane({ width: 1, height: 1, rotation: [0, 0, 10], material: ink });
            const values = async (single: boolean) => { const { at } = await told(READS, [turned], (s) => s, lab(SIZE, undefined, 1, !single)); return new Set(Array.from({ length: SIZE }, (_, i) => at(((i + 0.5) / SIZE) * 2 - 1, 0.5)[2])); };
            expect((await values(false)).size).toBeGreaterThan(2);
            expect([...(await values(true))].sort()).toEqual([0, 1]);
        });

        it("and leaves the picture as it is", { timeout: 60_000 }, async () => {
            const draw = async (source: string, post: string) => {
                const one = lab(), g = new Graphics3D().sphere({ radius: 0.7, material: Mat.shader(source) }).plane({ width: 2, height: 1, position: [0, 0, 0.9], material: Mat.lit({ fill: "#00ff00", opacity: 0.4, transparent: true }) });
                const px = await one.draw(one.front(g).light({ type: "sun", orbit: 60, elevation: 45, shadow: true }).shadows().tone({ mapping: { type: "aces" } }).post([Post.shader(`fn post(in: PostIn) -> vec4f { ${post} }`)])), passes = one.passes();
                one.free();
                return { px, passes };
            };
            const without = await draw(SENDS, "return in.color;"), written = await draw(SENDS, "return in.color + vec4f(in.data.w);");
            expect(most(without.px, written.px)).toBeLessThanOrEqual(1);
            expect([without.passes.includes("r3d-data"), written.passes.includes("r3d-data")]).toEqual([false, true]);
            expect((await draw(SENDS.replace(/s\.data[^;]*;/, ""), "return in.color + in.data;")).passes).not.toContain("r3d-data");
        });
    });

    it("nothing, and pays for nothing", { timeout: 60_000 }, async () => {
        const { passes } = await drawn("let normal = in.uv.x; return vec4f(vec3f(normal), 1.0);");
        expect(passes).not.toContain("r3d-asked");
        expect(passes).not.toContain("r3d-motion");
    });
});
