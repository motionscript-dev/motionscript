import { describe, expect, it } from "vitest";
import { Geo, Graphics3D, Mat, Scene3D, Solid, type FlatInstances3D, type Geometry3D, type Transform3D } from "@motionscript/core";
import { adapter, lab, most } from "./lab.js";

/** What is sent short because only some of it changed, and that no picture tells. */

const N = 160;
const stage = (g: Graphics3D, indirect: boolean) => {
    const s = new Scene3D().perspective({ position: [0, 4, 8], target: [0, 0.4, 0], fov: 40 }).tone({ mapping: null }).ground(false)
        .light({ type: "sky", intensity: 0.4 }).light({ type: "sun", intensity: 0.7, orbit: 200, elevation: 30, shadow: true }).shadows();
    return (indirect ? s.indirect(true) : s).draw(g);
};

describe.skipIf(!adapter)("copies placed by flat arrays", { timeout: 120_000 }, () => {
    const at = (t: number): Transform3D[] => Array.from({ length: 150 }, (_, i) => ({ position: [(i % 15) * 0.6 - 4.2, Math.sin(i + t) * 0.5, Math.floor(i / 15) * 0.7 - 3], rotation: [i * 7 + t * 40, i * 17, t * 9], scale: [1, 0.6 + (i % 5) * 0.2, 1] }));
    const flat = (of: Transform3D[]): FlatInstances3D => {
        const all = (k: "position" | "rotation" | "scale") => Float32Array.from(of.flatMap((p) => [...(p[k] as unknown as number[])]));
        return { positions: all("position"), rotations: all("rotation"), scales: all("scale") };
    };
    const crowd = (instances: Transform3D[] | FlatInstances3D, more: Transform3D = {}) => stage(new Graphics3D().instances(Solid.cone({ radius: 0.2, height: 0.5, segments: 6 }), { instances, colors: ["#ff8080", "#80ff80"], material: Mat.lit({ fill: "#90b0c0" }), ...more }), false);

    it("stand where a list of the same places has them, in every frame of a move", async () => {
        const [one, other] = [lab(N), lab(N)];
        let before: Uint8Array | undefined;
        for (const t of [0, 0.4, 0.8, 1.2, 1.6, 1.6, 0]) {
            const a = await one.draw(crowd(at(t))), b = await other.draw(crowd(flat(at(t))));
            expect(most(a, b)).toBe(0);
            if (before && t === 0.4) expect(most(before, b)).toBeGreaterThan(40);
            before = b;
        }
        // None are none.
        expect(most(await one.draw(crowd({ positions: [] })), await other.draw(stage(new Graphics3D(), false)))).toBe(0);
        one.free();
        other.free();
    });

    it("smear with the node they are of as a list of the same places does", async () => {
        const [one, other] = [lab(N), lab(N)], moved = (all: Transform3D[] | FlatInstances3D, way: number) => crowd(all, { position: [way, 0, 0], rotation: [0, way * 20, 0] });
        const motion = (all: Transform3D[] | FlatInstances3D) => ({ before: moved(all, -0.4), blur: { amount: 360, x: 1, y: 1, phase: 0 }, share: 1 });
        const list = at(0.7), arrays = flat(list);
        const a = await one.draw(moved(list, 0.4), {}, undefined, undefined, 64, motion(list)), b = await other.draw(moved(arrays, 0.4), {}, undefined, undefined, 64, motion(arrays));
        expect(most(a, b)).toBe(0);
        expect(most(b.slice(), await other.draw(moved(arrays, 0.4)))).toBeGreaterThan(40);
        one.free();
        other.free();
    });
});

describe.skipIf(!adapter)("a mesh filled again each frame", { timeout: 120_000 }, () => {
    const S = 24, index = Uint32Array.from(Array.from({ length: (S - 1) ** 2 }, (_, k) => k + Math.floor(k / (S - 1))).flatMap((k) => [k, k + S, k + 1, k + 1, k + S, k + S + 1]));
    const uv = Float32Array.from({ length: S * S * 2 }, (_, i) => (i % 2 ? Math.floor(i / 2 / S) : (i >> 1) % S) / (S - 1));
    const color = Float32Array.from({ length: S * S * 3 }, (_, i) => 0.4 + (i % 7) * 0.08);
    const position = new Float32Array(S * S * 3);
    const fill = (t: number) => {
        for (let i = 0; i < S * S; i++) position.set([uv[i * 2]! * 6 - 3, 0.6 * Math.sin(uv[i * 2]! * 7 + t) * Math.cos(uv[i * 2 + 1]! * 5 + t), uv[i * 2 + 1]! * 6 - 3], i * 3);
    };
    let revision = 0;
    const sea = (more: object = {}): Geometry3D => Geo.buffer({ position, uv, color, index, revision: ++revision, ...more });
    const drawn = (of: Geometry3D[], indirect = false) => stage(of.reduce((g, one, k) => g.mesh(one, { material: Mat.lit({ fill: "#5090b0", roughness: 0.6, faces: "both" }), position: [0, k * 0.8, 0] }), new Graphics3D().mesh(Solid.box({ width: 12, height: 0.2, depth: 12 }), { material: Mat.lit({ fill: "#a0a0a0" }), position: [0, -1, 0] })), indirect);
    /** Every frame by one renderer that saw them all, and by one that sees it first. */
    const same = async (frames: (() => Scene3D)[]) => {
        const seen = lab(N), pictures: Uint8Array[] = [];
        for (const frame of frames) {
            const scene = frame(), a = await seen.draw(scene), fresh = lab(N), b = await fresh.draw(scene);
            expect(most(a, b), `frame ${pictures.length}`).toBeLessThanOrEqual(1);
            pictures.push(a.slice());
            fresh.free();
        }
        seen.free();
        return pictures;
    };

    for (const indirect of [false, true]) {
        it(`is what it was just filled with${indirect ? ", with light from around it" : ""}`, async () => {
            const pictures = await same([0, 1, 2, 3, 4].map((t) => () => { fill(t); return drawn([sea()], indirect); }));
            expect(most(pictures[2]!, pictures[3]!)).toBeGreaterThan(20);
        });
    }

    it("is right when its other arrays change too, one of its numbers is none, or it is drawn twice", async () => {
        const at = (t: number, ...of: (object | undefined)[]) => () => { fill(t); return drawn(of.map((more) => sea(more))); };
        const fewer = index.map((v, i) => (i < 300 ? 0 : v)), dyed = color.map((v) => 1 - v), nowhere = () => { fill(6); position[31] = NaN; return drawn([sea()]); };
        await same([at(0, {}), at(1, {}), at(2, {}), at(3, { index: fewer }), at(4, { index: fewer }), at(5, { color: dyed }), at(6, { color: dyed }), nowhere, at(7, {}), at(8, {}, {}), at(9, {}, {}), at(10, {}, {})]);
    });

    it("smears as it moves with its node, by a renderer that has it filled and one that sees it first", async () => {
        const seen = lab(N), at = (t: number, way: number) => { fill(t); return stage(new Graphics3D().mesh(sea(), { material: Mat.lit({ fill: "#5090b0", faces: "both" }), position: [way, 0, 0] }), false); };
        for (const t of [0, 1, 2, 3, 4]) {
            const before = at(t - 1, t * 0.2 - 0.6), now = at(t, t * 0.2 - 0.4), fresh = lab(N), motion = { before, blur: { amount: 360, x: 1, y: 1, phase: 0 }, share: 1 };
            const a = await seen.draw(now, {}, undefined, undefined, 64, motion), b = await fresh.draw(now, {}, undefined, undefined, 64, motion);
            expect(most(a, b), `frame ${t}`).toBeLessThanOrEqual(1);
            fresh.free();
        }
        seen.free();
    });

    it("keeps the one before where that is still drawn", async () => {
        const kept = () => Geo.buffer({ position: position.slice(), index, uv, revision: 1 });
        fill(0);
        const one = kept(), frames: (() => Scene3D)[] = [() => drawn([one])];
        for (const t of [1, 2, 3, 4]) frames.push(() => { fill(t); return drawn([sea(), one]); });
        await same(frames);
    });
});
