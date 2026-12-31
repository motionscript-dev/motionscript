import { describe, expect, it } from "vitest";
import { Gpu, Graphics3D, Lighting, Mat, Post, Scene3D, type GpuProgram3D, type LineStroke3D, type Material3D } from "@motionscript/core";
import { adapter, lab, linear, SIZE, type Rgb } from "./lab.js";

/** The scene's own objects, drawn into a grid of a GPU program. */

const WHITE = Mat.lit({ fill: "#ffffff", lighting: Lighting.unlit() });

describe.skipIf(!adapter)("a program draws the scene into a grid", () => {
    const lit = (fill: string): Material3D => Mat.lit({ fill, roughness: 1 });
    /** A red ball behind a green board, and a blue box beside them, which stands in a group. */
    const scene = (one: ReturnType<typeof lab>, own: Partial<Record<"ball" | "board" | "box", Material3D>> = {}): Scene3D => {
        const s = one.front(new Graphics3D().plane({ width: 2, height: 2, position: [0, 0, -1], material: lit("#808080") })).light({ type: "sun", orbit: 30, elevation: 40, shadow: true }).shadows();
        const node = (id: string, name: string | undefined, g: Graphics3D) => { s.begin({ id, name, transform: {} }); s.draw(g); s.end(); };
        node("n1", "ball", new Graphics3D().sphere({ radius: 0.4, position: [-0.4, 0, 0], material: own.ball ?? lit("#ff0000") }));
        node("n2", "board", new Graphics3D().plane({ width: 0.5, height: 1.6, position: [-0.6, 0, 0.8], material: own.board ?? lit("#00ff00") }));
        s.begin({ id: "n3", name: "group", transform: {} });
        node("n4", undefined, new Graphics3D().box({ width: 0.5, height: 0.5, depth: 0.5, position: [0.5, 0, 0], material: own.box ?? lit("#0000ff") }));
        s.end();
        return s;
    };
    const shown = (program: GpuProgram3D<never, "shapes">) => Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(sample_shapes(in.uv).rgb, 1.0); }", { textures: { shapes: program.textures.shapes } });
    const inks = (o: Omit<Parameters<typeof Gpu.scene>[0], "into">, size: "frame" | [number, number] = "frame") =>
        Gpu.program({ textures: { shapes: Gpu.grid(size) }, passes: [Gpu.scene({ into: "shapes", ...o })] }) as unknown as GpuProgram3D<never, "shapes">;
    const drawn = async (make: (one: ReturnType<typeof lab>) => Scene3D, issues = 0) => {
        const one = lab(), px = await one.draw(make(one)), said = one.issues(), passes = one.passes();
        one.free();
        expect(said).toHaveLength(issues);
        return { px, said, passes, at: (x: number, y: number): Rgb => { const i = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!]; } };
    };

    it("only the ones it names, whole, in the material it says", { timeout: 60_000 }, async () => {
        const { at, passes } = await drawn((one) => scene(one).post([shown(inks({ only: ["ball"], material: WHITE }))]));
        // The board is before half of it.
        expect([at(-0.4, 0), at(-0.7, 0), at(-0.6, 0.6), at(0.5, 0), at(0, 0.8)]).toEqual([[255, 255, 255], [255, 255, 255], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
        expect(passes.filter((p) => p === "r3d-shadow")).toHaveLength((await drawn((one) => scene(one))).passes.filter((p) => p === "r3d-shadow").length);
        // By its id, and with all that is in it.
        const both = await drawn((one) => scene(one).post([shown(inks({ only: ["n2", "group"], material: WHITE }))]));
        expect([both.at(-0.4, 0), both.at(-0.2, 0), both.at(0.5, 0)]).toEqual([[255, 255, 255], [0, 0, 0], [255, 255, 255]]);
    });

    it("all of them as the picture has them, shadows and all", { timeout: 60_000 }, async () => {
        const [grid, picture] = [await drawn((one) => scene(one).post([shown(inks({}))])), await drawn((one) => scene(one))];
        // Edges alone, whose samples a grid averages as light.
        const off = grid.px.reduce((n, v, i) => n + +(Math.abs(v - picture.px[i]!) > 2), 0);
        expect(off / grid.px.length).toBeLessThan(0.025);
    });

    it("in a size of its own, for a kernel after it", { timeout: 60_000 }, async () => {
        const TURNED = "@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { if (all(id.xy < size_shapes())) { let c = load_shapes(id.xy); store_out(id.xy, vec4f(c.b, c.g, c.r, c.a)); } }";
        const program = Gpu.program({ textures: { shapes: Gpu.grid([48, 48]), out: Gpu.grid([48, 48]) }, passes: [Gpu.scene({ into: "shapes", only: ["ball"], material: Mat.lit({ fill: "#ff0000", lighting: Lighting.unlit() }) }), Gpu.kernel(TURNED, { over: "out" })] });
        const { at } = await drawn((one) => scene(one).post([Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(sample_shapes(in.uv).rgb, 1.0); }", { textures: { shapes: program.textures.out } })]));
        expect([at(-0.4, 0), at(0.5, 0)]).toEqual([[0, 0, 255], [0, 0, 0]]);
    });

    it("lines as wide as the picture has them, in a grid of any size, and in the material it says", { timeout: 60_000 }, async () => {
        const strokes: LineStroke3D[] = [{ weight: 16 }, { weight: 16 / 48, weightUnit: "m" }, { weight: 16, dash: [0.4, 0.2], join: "round" }];
        const ropes = (one: ReturnType<typeof lab>, stroke: LineStroke3D) => {
            const s = one.front(new Graphics3D().plane({ width: 2, height: 2, position: [0, 0, -1], material: lit("#00ff00") }));
            s.begin({ id: "n1", name: "rope", transform: {} });
            s.draw(new Graphics3D().line({ points: [[-0.8, -0.4, 0], [0, 0.4, 0], [0.8, -0.4, 0]], stroke: { ...stroke, fill: "#ff0000" } }));
            s.end();
            s.begin({ id: "n2", name: "other", transform: {} });
            s.draw(new Graphics3D().line({ points: [[-0.8, 0.8, 0], [0.8, 0.8, 0]], stroke: { ...stroke, fill: "#0000ff" } }));
            s.end();
            return s;
        };
        const red = (px: Uint8Array) => Array.from({ length: SIZE * SIZE }, (_, i) => px[i * 4]!);
        const off = (a: number[], b: number[]) => a.filter((v, i) => Math.abs(v - b[i]!) > 128).length;
        for (const stroke of strokes) {
            const there = red((await drawn((one) => ropes(one, stroke))).px), area = there.filter((v) => v > 128).length;
            expect(area).toBeGreaterThan(600);
            for (const size of ["frame", [SIZE / 2, SIZE / 2], [SIZE * 2, SIZE]] as const) for (const material of [undefined, WHITE]) {
                const { px, at } = await drawn((one) => ropes(one, stroke).post([shown(inks({ only: ["rope"], ...(material && { material }) }, size as "frame"))]));
                const what = `${JSON.stringify(stroke)} in ${size}`;
                expect(off(red(px), there), what).toBeLessThan(area * (size === "frame" ? 0.02 : 0.1));
                expect(Math.max(...px.filter((_, i) => i % 4 === 2)), what).toBe(material ? 255 : 0);
                expect(at(0, 0.8), what).toEqual([0, 0, 0]);
            }
        }
    });

    it("a line of a pixel as one of its own where those are larger, and points as large as the picture has them", { timeout: 60_000 }, async () => {
        const sum = async (g: Graphics3D, size: "frame" | [number, number]) => (await drawn((one) => one.front(g).post([shown(inks({}, size))]))).px.reduce((all, v, i) => all + (i % 4 === 0 ? linear(v) : 0), 0);
        for (const stroke of [{ weight: 1 }, { weight: 0.001, weightUnit: "m" }] as LineStroke3D[]) {
            // Four samples tell a texel's height in quarters: over many heights that evens out.
            let [full, quarter] = [0, 0];
            for (let i = 0; i < 8; i++) {
                const y = (i + 0.3) / (SIZE / 4) / 4, g = () => new Graphics3D().line({ points: [[-0.8, y, 0], [0.8, y, 0]], stroke: { ...stroke, fill: "white" } });
                full += await sum(g(), "frame");
                quarter += await sum(g(), [SIZE / 4, SIZE / 4]);
            }
            expect(quarter / full, JSON.stringify(stroke)).toBeGreaterThan(3.5);
            expect(quarter / full, JSON.stringify(stroke)).toBeLessThan(4.5);
        }
        const dots = () => new Graphics3D().points({ type: "buffer", position: [-0.5, 0, 0, 0.5, 0, 0] }, { material: { type: "points", color: "white", size: 16, sizeAttenuation: false } });
        const [full, half] = [await sum(dots(), "frame"), await sum(dots(), [SIZE / 2, SIZE / 2])];
        expect(full).toBeGreaterThan(400);
        expect(half / full).toBeGreaterThan(0.85);
        expect(half / full).toBeLessThan(1.15);
    });

    it("for one of its own objects to show", { timeout: 60_000 }, async () => {
        const screen = async (material?: Material3D) => {
            const program = inks({ only: ["ball", "n4"], material });
            const box = Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(sample_shapes(in.uv).rgb, 1.0); }", { textures: { shapes: program.textures.shapes } });
            const { at } = await drawn((one) => scene(one, { ball: WHITE, box }));
            // The box's front, a quarter of the picture wide, has all of the picture on it: where the ball is there, and itself.
            return [at(0.4, 0), at(0.62, 0)];
        };
        expect(await screen(WHITE)).toEqual([[255, 255, 255], [255, 255, 255]]);
        // Of what it is made of itself, it can't be in it.
        expect(await screen()).toEqual([[255, 255, 255], [0, 0, 0]]);
    });

    it("twice in one frame, apart in the material alone", { timeout: 60_000 }, async () => {
        const [red, blue] = ["#ff0000", "#0000ff"].map((fill) => inks({ only: ["ball"], material: Mat.lit({ fill, lighting: Lighting.unlit() }) }));
        const { at } = await drawn((one) => scene(one).post([Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(select(sample_a(in.uv), sample_b(in.uv), in.uv.y > 0.5).rgb, 1.0); }", { textures: { a: red!.textures.shapes, b: blue!.textures.shapes } })]));
        expect([at(-0.4, 0.2), at(-0.4, -0.2)]).toEqual([[255, 0, 0], [0, 0, 255]]);
    });

    it("and says which isn't there", { timeout: 60_000 }, async () => {
        const { at, said } = await drawn((one) => scene(one).post([shown(inks({ only: ["bal"], material: WHITE }))]), 1);
        expect(at(-0.4, 0)).toEqual([0, 0, 0]);
        expect(said[0]).toMatchObject({ kind: "missing", message: expect.stringContaining('"bal"') });
    });
});
