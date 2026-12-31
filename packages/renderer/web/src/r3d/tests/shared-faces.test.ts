import { beforeAll, describe, expect, it } from "vitest";
import { Graphics3D, Mask, Scene3D, Solid, type CameraData3D, type Material3D } from "@motionscript/core";

import { type BuildSolid, connect, type ModelerExports } from "../modeler";
import { SharedFaces, type SolidMesher } from "../shared-faces";
import { SolidStore } from "../solid-store";

const { readFileSync } = await import("node:fs" as string);
let mesh: SolidMesher;
beforeAll(async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(new URL("../../../pkg/ms_model.wasm", import.meta.url)), {});
    const build: BuildSolid = connect(instance.exports as unknown as ModelerExports);
    const store = new SolidStore({ letters: () => null, playing: () => false, build });
    mesh = (s) => store.mesh(s, "", []);
});

type Thing = [node: string, solid: Solid, material: Material3D | string, at?: [number, number, number]];
const red = { fill: "#ff0000" }, blue = { fill: "#0000ff" };
function scene(things: Thing[], eye: [number, number, number] | null = [3, 4, 5]): Scene3D {
    const s = new Scene3D();
    if (eye) s.camera({ type: "perspective", position: eye, lookAt: [0, 0, 0] } as unknown as CameraData3D);
    for (const [node, solid, material, at] of things) {
        s.begin({ id: node, transform: { position: at ?? [0, 0, 0] } } as never);
        s.draw(new Graphics3D().mesh(solid, { material } as never));
        s.end();
    }
    return s;
}
const told = (things: Thing[], eye?: [number, number, number] | null) => new SharedFaces().find(scene(things, eye), (s) => mesh(s));

const slab = Solid.box({ width: 4, height: 0.2, depth: 4 });
describe("solids that share a face", () => {
    it("are told, with both names and what to do", () => {
        const [issue, ...more] = told([["floor", slab.named("slab"), red], ["mat", Solid.box({ width: 1, height: 0.2, depth: 1 }), blue]]);
        expect(more).toEqual([]);
        expect(issue).toMatchObject({ kind: "data", nodeId: "floor", feature: "3d:shared-face:mat:box" });
        expect(issue.message).toMatch(/^`slab` \(box\) of "floor" and the box of "mat" have a side in the same plane, where 1 square metres/);
        expect(issue.message).toContain("`union`");
    });

    it("are found on what is cut, turned, mirrored or round", () => {
        const cut = slab.subtract(Solid.cylinder({ radius: 0.5, height: 1 }));
        expect(told([["a", cut, red], ["b", Solid.box({ width: 1, height: 0.2, depth: 1, position: [1.2, 0, 0] }), blue]])).toHaveLength(1);
        expect(told([["a", slab, red], ["b", Solid.cylinder({ radius: 0.4, height: 0.2, scale: [-1, 1, 1] }), blue]])).toHaveLength(1);
        expect(told([["a", slab, red], ["b", Solid.box({ width: 1, height: 1, depth: 0.2, rotation: [90, 0, 30] }), blue]])).toHaveLength(1);
        // In the hole there is no floor to share.
        expect(told([["a", cut, red], ["b", Solid.cylinder({ radius: 0.4, height: 0.2 }), blue]])).toEqual([]);
    });

    it("are left alone where nothing flickers", () => {
        const mat = Solid.box({ width: 1, height: 0.2, depth: 1 });
        // On it, beside it, a little above it, of the same colour, seen from where the shared side isn't, or covered.
        expect(told([["a", slab, red], ["b", mat, blue, [0, 0.2, 0]]])).toEqual([]);
        expect(told([["a", slab, red], ["b", mat, blue, [2.5, 0, 0]]])).toEqual([]);
        expect(told([["a", slab, red], ["b", mat, blue, [0, 0.01, 0]]])).toHaveLength(0);
        expect(told([["a", slab, red], ["b", mat, red]])).toEqual([]);
        const post = Solid.box({ width: 0.3, height: 2, depth: 0.3, position: [0, 0.9, 0] });
        expect(told([["a", slab, red], ["b", post, blue]])).toEqual([]);
        expect(told([["a", slab, red], ["b", post, blue]], [3, -4, 5])).toHaveLength(1);
        expect(told([["a", slab, red], ["b", mat, blue], ["lid", slab, { fill: "#00ff00" }, [0, 0.2, 0]]])).toEqual([]);
        expect(told([["a", slab, red], ["b", mat, { ...blue, opacity: 0.5 }]])).toEqual([]);
    });

    it("are told of one colour where a pattern shows which is in front, and without a camera", () => {
        const mat = Solid.box({ width: 1, height: 0.2, depth: 1 });
        const worn = { fill: "#ff0000", layers: [{ mask: Mask.edges(), fill: "#ffffff" }] } as unknown as Material3D;
        expect(told([["a", slab, worn], ["b", mat, worn]])).toHaveLength(1);
        expect(told([["a", slab, red], ["b", mat, blue]], null).length).toBeGreaterThan(0);
    });

    it("are looked for once while they stand still, and not in playback", () => {
        const many: Thing[] = Array.from({ length: 900 }, (_, i) => [`n${i}`, Solid.box({ width: 0.9, height: 1 + (i % 7), depth: 0.9 }), { fill: `#${(i * 4001 % 0xffffff).toString(16).padStart(6, "0")}` }, [i % 30, 0, Math.floor(i / 30)]]);
        let asked = 0;
        const faces = new SharedFaces(), counted: SolidMesher = (s) => { asked++; return mesh(s); };
        expect(faces.find(scene(many), counted)).toEqual([]);
        // Plain shapes need no modeler, and nothing is asked for a second time.
        expect(asked).toBe(0);
        const cut: Thing[] = [["a", slab.shell(0.05), red], ["b", slab.shell(0.02), blue]];
        const all = [0, 1, 2].map(() => faces.find(scene(cut), counted));
        expect(asked).toBeLessThanOrEqual(2);
        expect(faces.find(scene(cut), counted, true)).toEqual([]);
        expect(all).toHaveLength(3);
    });
});
