import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Post, Scene3D } from "@motionscript/core";
import { adapter, lab, SIZE } from "./lab.js";

/** An outline's kinds of line, and the nodes it is for. */

describe.skipIf(!adapter)("an outline by kind", () => {
    const white = () => Mat.lit({ fill: "#ffffff" });
    /** A box with an edge toward the camera, a label before its middle, and a ball beside it. */
    const scene = (post: ReturnType<typeof Post.outline>) => {
        const s = new Scene3D().orthographic({ position: [0, 0, 5], target: [0, 0, 0], frustumHeight: 4 }).tone({ mapping: null }).lighting({ type: "unlit" }).post([post]);
        const put = (id: string, g: Graphics3D) => {
            s.begin({ id });
            s.draw(g);
            s.end();
        };
        put("box", new Graphics3D().box({ width: 1, height: 2, depth: 1, position: [-0.8, 0, 0], rotation: [0, 45, 0], material: white() }));
        put("ball", new Graphics3D().sphere({ radius: 0.6, segments: 64, position: [1, 0, 0], material: white() }));
        put("label", new Graphics3D().plane({ width: 0.6, height: 0.4, position: [-0.8, 0, 2], material: white() }));
        return s;
    };
    const shot = async (post: ReturnType<typeof Post.outline>) => {
        const one = lab(), px = await one.draw(scene(post)), issues = one.issues();
        one.free();
        const at = (x: number, y: number) => [0, 1, 2].map((c) => px[(Math.round(SIZE / 2 - y * SIZE / 4) * SIZE + Math.round(SIZE / 2 + x * SIZE / 4)) * 4 + c]!);
        return { px: Buffer.from(px), at, issues };
    };
    const WHITE = [255, 255, 255], RED = [255, 0, 0], BLUE = [0, 0, 255];
    const lines = { edge: { color: "#ff0000", weight: 4 }, crease: { color: "#0000ff", weight: 4 } };

    it("draws the kinds that are named", { timeout: 60_000 }, async () => {
        const both = await shot(Post.outline(lines)), folds = await shot(Post.outline({ crease: lines.crease })), edges = await shot(Post.outline({ edge: lines.edge })), plain = await shot(Post.outline({ color: "#ff0000", weight: 4 }));
        const rim = -0.8 - Math.SQRT1_2;
        expect([both.at(-0.8, 0.6), both.at(rim, 0.6), both.at(1, 0), both.at(1.6, 0), both.at(-0.5, 0)]).toEqual([BLUE, RED, WHITE, RED, RED]);
        expect([folds.at(-0.8, 0.6), folds.at(1, 0)]).toEqual([BLUE, WHITE]);
        expect(folds.at(1.6, 0)).not.toEqual(BLUE);
        expect(edges.at(-0.8, 0.6)).toEqual(WHITE);
        expect(edges.px.equals(plain.px)).toBe(true);
        expect([both, folds, edges, plain].flatMap((s) => s.issues)).toEqual([]);
    });

    it("leaves out what it is not for, which still hides its lines", { timeout: 60_000 }, async () => {
        const { at, issues } = await shot(Post.outline({ ...lines, only: ["box"] }));
        expect([at(-0.8, 0.6), at(-0.8, 0), at(-0.5, 0)]).toEqual([BLUE, WHITE, WHITE]);
        expect(at(1.6, 0)).not.toEqual(RED);
        expect(issues).toEqual([]);
        expect(JSON.stringify((await shot(Post.outline({ only: ["bax"] }))).issues)).toContain("bax");
    });
});
