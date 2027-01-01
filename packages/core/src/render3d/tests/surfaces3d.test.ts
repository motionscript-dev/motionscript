import { describe, expect, it } from "vitest";
import { Geo, Mat } from "@/render3d/builders";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Gpu, programKey3D, type GpuInputs3D } from "@/render3d/gpu";
import { Graphics3D } from "@/render3d/graphics3d";
import { Scene3D } from "@/render3d/scene3d";
import { sameSurfaces3D, surfacesOf3D, SURFACE_PLACE } from "@/render3d/surfaces3d";
import { Solid } from "@/render3d/solid/solid";
import type { Transform3D } from "@/render3d/transform";

const TRIANGLE: BufferGeometry3D = { type: "buffer", position: [0, 0, 0, 1, 0, 0, 0, 1, 0] };
const sim = (surfaces: GpuInputs3D["surfaces"]) => Gpu.sim({ step: 1 / 60, buffers: { ball: Gpu.buffer({ type: "vec4f", count: 1 }) }, inputs: { surfaces }, passes: [Gpu.kernel("@compute @workgroup_size(1) fn go() {}", { over: "ball" })] });
/** Node "ball" draws with `program`; node "land" holds a triangle and, inside, another. */
function sceneOf(program: ReturnType<typeof sim>, { land = {}, inner = {}, ball = {} }: Partial<Record<"land" | "inner" | "ball", Transform3D>> = {}): Scene3D {
    const scene = new Scene3D();
    scene.begin({ id: "land", transform: land });
    scene.draw(new Graphics3D().mesh(TRIANGLE, { fill: "#fff" }));
    scene.begin({ id: "inner", transform: inner });
    scene.draw(new Graphics3D().mesh(TRIANGLE, { fill: "#fff", position: [0, 0, 2] }));
    scene.end();
    scene.end();
    scene.begin({ id: "ball", transform: ball });
    scene.draw(new Graphics3D().mesh(Solid.sphere({ radius: 1 }), { material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }", { buffers: { ball: program.buffers.ball } }) }));
    scene.end();
    return scene;
}
const at = (rows: readonly number[], [x, y, z]: number[]) => [0, 4, 8].map((r) => rows[r] * x + rows[r + 1] * y + rows[r + 2] * z + rows[r + 3]);

describe("the surfaces a program asks about", () => {
    it("are of one name each, made of one thing, and count as buffers", () => {
        expect(() => sim({ ball: TRIANGLE })).toThrow('names "ball" twice');
        expect(() => sim({ land: {} })).toThrow("one of `node`, `geometry` and `src`");
        expect(() => sim({ land: { node: "a", position: [0, 1, 0] } })).toThrow("Move the node");
        expect(() => sim(Object.fromEntries("abcdefgh".split("").map((n) => [n, TRIANGLE])))).toThrow("at most 8");
        expect(() => Gpu.program({ inputs: { surfaces: { land: TRIANGLE } }, passes: [Gpu.kernel("@compute fn a() {}", { over: "land" })] })).toThrow("none of its buffers");
    });

    it("tell programs apart by what they are of, not by their shape", () => {
        const box = (width: number) => sim({ land: Solid.box({ width }) });
        expect(programKey3D(box(1))).toBe(programKey3D(box(2)));
        expect(sameSurfaces3D(box(1), box(1))).toBe(true);
        expect(sameSurfaces3D(box(1), box(2))).toBe(false);
        expect(programKey3D(sim({ land: { node: "a" } }))).not.toBe(programKey3D(sim({ land: { node: "b" } })));
        expect(programKey3D(sim(undefined))).toBe(programKey3D(sim({})));
        const hill = (h: number) => sim({ land: Geo.parametric({ segments: 4, vertex: (u, v) => [u, h * u * v, v] }) });
        expect(sameSurfaces3D(hill(1), hill(1))).toBe(true);
        expect(sameSurfaces3D(hill(1), hill(2))).toBe(false);
    });

    it("are placed as the node that draws sees them, their size a part of their shape", () => {
        const program = sim({ land: { node: "land" } });
        const look = (parts: Parameters<typeof sceneOf>[1]) => surfacesOf3D(sceneOf(program, parts), "ball", program)[0]!;
        const turned: Transform3D = { position: [3, 1, 0], rotation: [0, 90, 0], scale: 2 }, land = look({ land: turned, ball: { position: [0, 1, 0] } });
        expect(land.pieces).toHaveLength(2);
        // (0, 0, 2) of what is inside: twice as large, turned to +x, moved.
        const [, inner] = land.pieces, p = [12, 13, 14].map((k) => inner!.at[k]!);
        at(land.place, p).forEach((v, k) => expect(v).toBeCloseTo([7, 0, 0][k]!, 6));
        expect(look({ land: { ...turned, position: [9, 9, 9], rotation: [10, 20, 30] } }).shape).toBe(land.shape);
        expect(look({ land: { ...turned, scale: 2.1 } }).shape).not.toBe(land.shape);
        expect(look({ land: turned, inner: { position: [0, 0.1, 0] } }).shape).not.toBe(land.shape);
    });

    it("say why there is none, and leave out what the node itself draws", () => {
        const problem = (surfaces: GpuInputs3D["surfaces"]) => { const p = sim(surfaces); return surfacesOf3D(sceneOf(p), "ball", p)[0]!.problem; };
        expect(problem({ land: { node: "nowhere" } })).toContain('called "nowhere"');
        expect(problem({ land: { node: "ball" } })).toContain("but what this very node draws");
        expect(problem({ land: { type: "gpu" } as never })).toContain("only the GPU");
        expect(problem({ land: { node: "land" } })).toBeUndefined();
    });

    it("go with a simulation's uniforms", () => {
        const program = sim({ land: { geometry: TRIANGLE, position: [1, 2, 3] } }), [one] = sceneOf(program).sims();
        expect(one!.track.values[0]![`${SURFACE_PLACE}land`]).toEqual([1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3]);
        expect(one!.track.surfaces).toHaveLength(1);
        expect(sceneOf(sim(undefined)).sims()[0]!.track).toEqual({ step: 1 / 60, values: [{}] });
    });
});
