import { describe, expect, it } from "vitest";
import { Env, Graphics3D, Mat, Scene3D, type LineStroke3D, type Vector3Input } from "@motionscript/core";
import { adapter, lab, SIZE } from "./lab.js";

/** A 3D line's width, corners, ends and dashes, measured on the picture. */

const MID = SIZE / 2;
/** Whether a pixel is drawn on, counted from the picture's middle: x to the right, y up. */
const on = (px: Uint8Array, x: number, y: number) => px[((MID - 1 - Math.floor(y)) * SIZE + MID + Math.floor(x)) * 4]! > 127;
const tall = (px: Uint8Array, x = 0) => Array.from({ length: SIZE }, (_, i) => i - MID).filter((y) => on(px, x, y)).length;
const wide = (px: Uint8Array, y = 0) => Array.from({ length: SIZE }, (_, i) => i - MID).filter((x) => on(px, x, y)).length;
const across: Vector3Input[] = [[-0.5, 0, 0], [0.5, 0, 0]];
const line = (stroke: LineStroke3D, points = across, more: object = {}) => new Graphics3D().line({ points, stroke: { fill: "white", ...stroke }, ...more });

describe.skipIf(!adapter)("a 3D line", { timeout: 60_000 }, () => {
    const seen = async (g: Graphics3D) => {
        const one = lab(SIZE, "black"), px = await one.draw(one.front(g));
        one.free();
        return px;
    };

    it("is as wide as its weight says, in pixels or in metres", async () => {
        // The picture is 2 m high: 48 px a metre.
        for (const weight of [2, 10, 30]) {
            expect(tall(await seen(line({ weight }))), `${weight} px`).toBe(weight);
            expect(tall(await seen(line({ weight }, across, { scale: 1.8 }))), `${weight} px, scaled`).toBe(weight);
            expect(tall(await seen(line({ weight: weight / 48, weightUnit: "m" }))), `${weight} px in metres`).toBe(weight);
        }
        expect(tall(await seen(line({ weight: 10 / 48, weightUnit: "m" }, across, { scale: 1.8 })))).toBe(18);
    });

    it("keeps its pixels at any distance, and its metres not", async () => {
        const one = lab(SIZE, "black");
        const at = async (stroke: LineStroke3D, z: number) => tall(await one.draw(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -1], fov: 40 }).draw(line(stroke, [[-0.2, 0, z], [0.2, 0, z]]))));
        for (const z of [-1, -4]) expect(await at({ weight: 12 }, z)).toBe(12);
        const near = await at({ weight: 0.1, weightUnit: "m" }, -1);
        expect(near / (await at({ weight: 0.1, weightUnit: "m" }, -4))).toBeGreaterThan(3);
        one.free();
    });

    it("runs from before the eye to behind it", async () => {
        const one = lab(SIZE, "black");
        const px = await one.draw(new Scene3D().perspective({ position: [0, 0.3, 0], target: [0, 0.3, -1], fov: 60 }).draw(line({ weight: 6 }, [[0, 0, -30], [0, 0, 5]])));
        for (let y = -MID; y < -2; y++) expect(wide(px, y), `${y}`).toBe(6);
        one.free();
    });

    it("ends and turns as a 2D stroke does", async () => {
        const weights: LineStroke3D[] = [{ weight: 12 }, { weight: 0.25, weightUnit: "m" }];
        const corner: Vector3Input[] = [[-0.5, -0.5, 0], [0, -0.5, 0], [0, 0.4, 0]];
        for (const weight of weights) {
            const length = async (cap: LineStroke3D) => wide(await seen(line({ ...weight, ...cap })));
            expect(await length({})).toBe(48);
            expect(await length({ cap: "square" })).toBe(60);
            expect(await length({ cap: "round" })).toBe(60);
            expect(await length({ endCap: "square" })).toBe(54);
            // The corner's outer tip is 6 px right of and below its point, which is 24 px down.
            const tip = async (join: LineStroke3D["join"], in_: number) => on(await seen(line({ ...weight, join }, corner)), 6 - in_, -30 + in_ - 1);
            expect([await tip("miter", 1), await tip("round", 1), await tip("bevel", 1)]).toEqual([true, false, false]);
            expect([await tip("round", 2.5), await tip("bevel", 2.5)]).toEqual([true, false]);
        }
    });

    it("is dashed in metres", async () => {
        for (const weight of [{ weight: 6 }, { weight: 0.125, weightUnit: "m" }] as LineStroke3D[]) {
            const px = await seen(line({ ...weight, dash: [0.25, 0.125] }));
            const row = Array.from({ length: 48 }, (_, i) => on(px, i - 24, 0));
            expect(row).toEqual(Array.from({ length: 48 }, (_, i) => i % 18 < 12));
        }
    });

    it("covers itself once where it turns, see-through", async () => {
        const zigzag: Vector3Input[] = [[-0.7, -0.4, 0], [-0.3, 0.4, 0], [0, -0.4, 0], [0.3, 0.4, 0], [0.7, -0.4, 0]];
        for (const join of ["miter", "round", "bevel"] as const) {
            const px = await seen(line({ weight: 14, join }, zigzag, { opacity: 0.5 }));
            expect(Math.max(...px.filter((_, i) => i % 4 === 0)), join).toBeLessThan(132);
        }
    });

    it("lies on a surface without a gap, and hides behind one", async () => {
        const one = lab(SIZE, "black");
        const scene = (z: number) => new Scene3D().perspective({ position: [0, 0.4, 3], target: [0, 0, 0], fov: 40 }).environment(Env.studio())
            .draw(new Graphics3D().plane({ width: 8, height: 8, rotation: [-90, 0, 0], material: Mat.lit({ fill: "black", lighting: { type: "unlit" } }) })
                .box({ width: 4, height: 0.5, depth: 0.1, position: [0, 0, -1], material: Mat.lit({ fill: "black", lighting: { type: "unlit" } }) })
                .line({ points: [[-0.8, 0, z], [0.8, 0, z + 0.4]], stroke: { fill: "white", weight: 2 } }));
        const lit = async (z: number) => {
            const px = await one.draw(scene(z));
            return Array.from({ length: SIZE }, (_, x) => Math.max(...Array.from({ length: SIZE }, (_, y) => px[(y * SIZE + x) * 4]!)));
        };
        const columns = await lit(0);
        const first = columns.findIndex((v) => v > 60), last = columns.findLastIndex((v) => v > 60);
        expect(last - first).toBeGreaterThan(50);
        expect(Math.min(...columns.slice(first + 1, last))).toBeGreaterThan(180);
        expect(Math.max(...(await lit(-3)))).toBe(0);
        one.free();
    });

    it("throws a shadow where it is in metres", async () => {
        const one = lab(SIZE, "black");
        const floor = async (stroke?: LineStroke3D) => {
            const g = new Graphics3D().plane({ width: 4, height: 4, position: [0, 0, -0.5], material: Mat.lit({ fill: "white", roughness: 1 }) });
            if (stroke) g.line({ points: [[-0.5, 0.6, 0], [0.5, 0.6, 0]], stroke: { ...stroke, fill: "white" } });
            const px = await one.draw(new Scene3D().orthographic({ position: [0, 0, 5], target: [0, 0, 0], frustumHeight: 2 }).shadows({}).light({ type: "sun", orbit: 90, elevation: 45, intensity: 1 }).draw(g));
            // Half a metre under the line.
            return px[((MID - 1 - 4) * SIZE + MID) * 4]!;
        };
        const bare = await floor();
        expect(await floor({ weight: 0.1, weightUnit: "m" })).toBeLessThan(bare / 2);
        expect(await floor({ weight: 5 })).toBe(bare);
        one.free();
    });

    it("is picked as wide as it is drawn", async () => {
        for (const stroke of [{ weight: 12 }, { weight: 0.25, weightUnit: "m" }] as LineStroke3D[]) {
            const one = lab(SIZE, "black"), scene = new Scene3D().orthographic({ position: [0, 0, 5], target: [0, 0, 0], frustumHeight: 2 });
            scene.begin({ id: "rope" });
            scene.draw(line(stroke));
            scene.end();
            await one.draw(scene);
            expect(await one.at(0.5, 0.5 + 4 / SIZE)).toMatchObject({ nodeId: "rope" });
            expect(await one.at(0.5, 0.5 + 9 / SIZE)).toBeNull();
            one.free();
        }
    });

    it("moves, grows and is drawn on with nothing compiled again", async () => {
        const one = lab(SIZE, "black");
        const at = (t: number) => one.front(line({ weight: 4 + t, dash: [0.1 + t / 10, 0.05], cap: "round" }, [[-0.5, 0, 0], [0.5 * t, t, 0], [0.5, 0, 0]])
            .line({ points: [[0, 0, 0], [t, 1, 0]], stroke: { fill: "red", weight: 0.05 + t / 50, weightUnit: "m" } }));
        await one.draw(at(0));
        const made = one.stats().pipelines3d;
        for (const t of [0.2, 0.5, 1]) await one.draw(at(t));
        expect(one.stats().pipelines3d).toBe(made);
        one.free();
    });
});
