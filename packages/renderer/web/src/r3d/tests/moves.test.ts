import { describe, expect, it } from "vitest";
import { Graphics3D, resolveMotionBlur, Scene3D, type MotionBlur, type Transform3D } from "@motionscript/core";
import { encodeScene3D } from "../encode";
import { Moves, type Motion3D } from "../moves";

const at = (x: number, more: Partial<Transform3D> = {}): Transform3D => ({ position: { x, y: 0, z: 0 }, ...more }) as Transform3D;
const scene = (nodes: Record<string, Transform3D>, eye = 9) => {
    const s = new Scene3D().perspective({ fov: 40, position: { x: 0, y: 0, z: eye } } as never);
    for (const [id, transform] of Object.entries(nodes)) {
        s.begin({ id, transform });
        s.draw(new Graphics3D().box({ width: 1 }));
        s.end();
    }
    return s;
};
const blur = (v: MotionBlur) => resolveMotionBlur(v)!;
const motion = (before: Scene3D, amount: MotionBlur = 360, share = 1): Motion3D => ({ before, blur: blur(amount), share });
const pushes = (s: Scene3D) => [...s.ops()].filter((op) => op.kind === "push") as { kind: "push"; transform: Transform3D }[];
const encoded = (s: Scene3D, m?: Motion3D) => encodeScene3D(s, undefined, undefined, undefined, undefined, undefined, m).length;

describe("Moves", () => {
    it("says where what moved was, by its key, though others came before it", () => {
        const now = scene({ new: at(0), a: at(3), b: at(5) }), moves = new Moves(motion(scene({ a: at(1), b: at(5) })));
        const [, a, b] = pushes(now).map((op) => { const m = moves.push(op.transform); moves.pop(); return m; });
        expect(a.was).toMatchObject({ position: { x: 1 } });
        expect(b.was).toBeUndefined();
    });

    it("gives a blur only to what has another than what it is in", () => {
        const moves = new Moves(motion(scene({}), 180));
        expect(moves.blur).toEqual([0.5, 1, 1, 0]);
        expect(moves.push(at(0, { motionBlur: blur(720) } as never)).blur).toEqual([2, 1, 1, 0]);
        expect(moves.push(at(0)).blur).toBeUndefined();
        expect(moves.push(at(0, { motionBlur: blur(0) } as never)).blur).toEqual([0, 1, 1, 0]);
    });

    it("takes a sample's share of the way, about the sample's own time", () => {
        expect(new Moves(motion(scene({}), { amount: 360, alignment: "behind" }, 1 / 16)).blur).toEqual([1 / 16, 1, 1, 0]);
        expect(new Moves(motion(scene({}), { amount: 360, alignment: "behind" })).blur).toEqual([1, 1, 1, -1]);
    });
});

describe("a scene's stream", () => {
    it("carries what moved, and nothing of it without a motion blur", () => {
        const now = scene({ a: at(3), b: at(5) }), still = encoded(now, motion(now)), plain = encoded(now);
        // The viewport's blur and the camera a frame before; then one position and its flags.
        expect(still).toBeGreaterThan(plain);
        expect(encoded(now, motion(scene({ a: at(1), b: at(5) })))).toBe(still + 4);
    });
});
