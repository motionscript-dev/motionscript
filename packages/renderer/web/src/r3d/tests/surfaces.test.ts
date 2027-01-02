import { describe, expect, it } from "vitest";
import { Geo, Gpu, Graphics3D, Mat, Scene3D, Solid, surfacesOf3D, type BufferGeometry3D, type FoundSurface3D, type GpuInputs3D, type Meshes3D } from "@motionscript/core";
import { encodeScene3D } from "../encode";
import { ProgramTable } from "../programs";
import { hostMeshes } from "../scattered";
import { SurfaceTable } from "../surfaces";
import type { UserProgram } from "../../user-shaders";

const TRIANGLE: BufferGeometry3D = { type: "buffer", position: [0, 0, 0, 1, 0, 0, 0, 1, 0] };
const TILTED: BufferGeometry3D = { type: "buffer", position: [0, 0, 0, 1, 0, 0, 0, 1, 0], normal: [0, 0, 1, 0.6, 0, 0.8, 0, -0.6, 0.8], index: [0, 1, 2] };
const meshes: Meshes3D = hostMeshes(() => null, () => null);
const program = (surfaces: GpuInputs3D["surfaces"], step?: number) => {
    const o = { buffers: { ball: Gpu.buffer({ type: "vec4f", count: 1 }) }, inputs: { surfaces }, passes: [Gpu.kernel("@compute @workgroup_size(1) fn go() {}", { over: "ball" })] };
    return step ? Gpu.sim({ ...o, step }) : Gpu.program(o);
};
const found = (of: GpuInputs3D["surfaces"]): FoundSurface3D => surfacesOf3D(new Scene3D(), "", program(of))[0]!;
const host = { program: (scope: string, source: string): UserProgram => ({ id: 0, scope: scope as never, source, state: "ready", browser: [], settled: Promise.resolve(), used: 0, report: { ok: true, diagnostics: [], fields: [], size: 16, uses: 8 } }) };

/** The normal a corner's fourth word holds, as the shader reads it. */
function unpacked(word: number): number[] {
    const [x, y] = [word & 0xffff, word >>> 16].map((v) => Math.max(((v << 16) >> 16) / 32767, -1)), z = 1 - Math.abs(x!) - Math.abs(y!), t = Math.max(-z, 0);
    const n = [x! - (x! >= 0 ? t : -t), y! - (y! >= 0 ? t : -t), z], l = Math.hypot(...n);
    return n.map((v) => v / l);
}

describe("the surfaces the renderer keeps", () => {
    it("are sent once, and again once nothing asked about them for a frame", () => {
        const table = new SurfaceTable(), land = found({ land: TILTED });
        const frame = (...of: FoundSurface3D[]) => { table.begin(); const ids = of.map((s) => table.slot(s, meshes)); return [ids, table.end().map((f) => f.id)]; };
        expect(frame(land, found({ other: TILTED }))).toEqual([[0, 0], [0]]);
        expect(frame(land)).toEqual([[0], []]);
        expect(frame()).toEqual([[], []]);
        expect(frame(land)).toEqual([[1], [1]]);
    });

    it("hold each corner with its own normal, around the side it faces", () => {
        const table = new SurfaceTable();
        table.begin();
        table.slot(found({ land: { geometry: TILTED, scale: [2, 1, 1] } }), meshes);
        const [{ words }] = table.end() as unknown as [{ words: Uint32Array }], floats = new Float32Array(words.buffer);
        expect(words).toHaveLength(12);
        expect([...floats.subarray(4, 7)]).toEqual([2, 0, 0]);
        // Leaned as much less as it is wider.
        const n = unpacked(words[7]!), l = Math.hypot(0.3, 0.8);
        [0.3 / l, 0, 0.8 / l].forEach((v, k) => expect(n[k]).toBeCloseTo(v, 3));
        table.begin();
        table.slot(found({ land: { geometry: TRIANGLE, scale: [-1, 1, 1] } }), meshes);
        const [{ words: other }] = table.end() as unknown as [{ words: Uint32Array }], c = new Float32Array(other.buffer), [a, b] = [[c[4]! - c[0]!, c[5]! - c[1]!], [c[8]! - c[0]!, c[9]! - c[1]!]];
        // Mirrored, it still faces the way its normals do.
        expect(Math.sign(a[0]! * b[1]! - a[1]! * b[0]!)).toBe(Math.sign(unpacked(other[3]!)[2]!));
    });

    it("are waited for while a mesh of them isn't here", () => {
        const table = new SurfaceTable();
        table.begin();
        expect(table.slot(found({ land: { src: "rock.glb" } }), meshes)).toBeNull();
        expect(table.slot(found({ land: { geometry: TRIANGLE, part: "top" } }), meshes)).toBe("bare");
        expect(table.end()).toEqual([]);
    });
});

describe("a program that asks about a surface", () => {
    const issues = (surfaces: GpuInputs3D["surfaces"]) => {
        const r = { unsupported: new Set<string>(), issues: [] as { nodeId?: string; feature?: string; message: string }[] }, scene = new Scene3D(), p = program(surfaces, 0.1);
        scene.begin({ id: "ball", transform: {} } as never);
        scene.draw(new Graphics3D().mesh(Solid.sphere({ radius: 1 }), { material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return ball[0]; }", { buffers: { ball: p.buffers.ball } }) }));
        scene.end();
        encodeScene3D(scene, r as never, undefined, undefined, { host: host as never, table: new ProgramTable() });
        return r.issues.map((i) => [i.nodeId, i.message]);
    };

    it("says so when there is none", () => {
        expect(issues({ land: Geo.parametric({ segments: 2, vertex: (u, v) => [u, 0, v] }) })).toEqual([]);
        expect(issues({ land: { node: "nowhere" } })).toEqual([["ball", expect.stringContaining('no node here is called "nowhere"')]]);
        // One still on its way is nothing to say anything about.
        expect(issues({ land: { src: "rock.glb" } })).toEqual([]);
        expect(issues({ land: { geometry: TRIANGLE, part: "top" } })[0]![1]).toContain('nothing of it is called "top"');
    });
});
