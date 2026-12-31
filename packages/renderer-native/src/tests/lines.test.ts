import { describe, expect, it } from "vitest";
import { Env, Graphics3D, Lighting, Mat, Scene3D, Tone, type LineStroke3D, type ToneData3D, type Vector3Input } from "@motionscript/core";
import { adapter, lab, linear, SIZE } from "./lab.js";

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

    it("has dashes as long whichever way it runs", async () => {
        for (const weight of [{ weight: 1 }, { weight: 5 }, { weight: 0.004, weightUnit: "m" }] as LineStroke3D[]) for (const degrees of [0, 17, 45, 62, 90]) {
            const [x, y] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
            const px = await seen(line({ ...weight, dash: [0.25, 0.125] }, [[-0.75 * x, -0.75 * y, 0], [0.75 * x, 0.75 * y, 0]]));
            // Of each 18 pixels along it 12 are drawn, all but their ends.
            for (let i = 2; i < 72; i++) {
                const [u, v] = [(i - 36 + 0.5) * x, (i - 36 + 0.5) * y], at = i % 18;
                const most = Math.max(...[-0.5, 0, 0.5].flatMap((a) => [-0.5, 0, 0.5].map((b) => px[((MID - 1 - Math.floor(v + b)) * SIZE + MID + Math.floor(u + a)) * 4]!)));
                if (at > 1 && at < 10) expect(most, `${JSON.stringify(weight)} at ${degrees}, ${i} along`).toBeGreaterThan(90);
                if (at > 13 && at < 16) expect(most, `${JSON.stringify(weight)} at ${degrees}, ${i} along`).toBe(0);
            }
        }
    });

    it("is never thinner than a pixel, so it doesn't break up", async () => {
        const at = (degrees: number): Vector3Input[] => [[-0.8 * Math.cos(degrees), -0.8 * Math.sin(degrees), 0], [0.8 * Math.cos(degrees), 0.8 * Math.sin(degrees), 0]];
        const light = (px: Uint8Array) => px.reduce((all, v, i) => all + (i % 4 === 0 ? linear(v) : 0), 0);
        for (const angle of [0, 0.3, 0.8, 1.2, Math.PI / 2]) {
            const one = light(await seen(line({ weight: 1 }, at(angle))));
            for (const [weight, scale] of [[0.001, 1], [0.012, 1], [0.0004, 2]] as const) {
                const bar = light(await seen(line({ weight, weightUnit: "m" }, at(angle).map((p) => (p as readonly number[]).map((v) => v / scale) as unknown as Vector3Input), { scale })));
                expect(bar / one, `${weight} m at ${angle}`).toBeGreaterThan(0.85);
                expect(bar / one, `${weight} m at ${angle}`).toBeLessThan(1.15);
            }
        }
    });

    it("smears as a box as wide does, whatever its width is in, and a dashed one keeps its gaps", async () => {
        const one = lab(SIZE, "black"), black = Mat.lit({ fill: "black", lighting: Lighting.unlit() });
        const ends: Vector3Input[] = [[0, -0.6, 0], [0, 0.6, 0]];
        type Make = (more: object) => Graphics3D;
        const at = (make: Make, way: number, turn: number) => one.front(new Graphics3D().plane({ width: 4, height: 4, position: [0, 0, -1], material: black })
            .line({ points: [[-0.75, -0.75, 0], [0.75, -0.75, 0]], stroke: { fill: "white", weight: 2 } })).draw(make({ position: [way, 0, 0], rotation: [0, 0, turn] }));
        const light = (px: Uint8Array) => Float64Array.from({ length: SIZE * SIZE }, (_, i) => linear(px[i * 4]!));
        const off = (a: Float64Array, b: Float64Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0);
        /** It on its way, sharp and smeared over the whole frame's movement, half of it behind. */
        const drawn = async (make: Make) => ({
            sharp: light(await one.draw(at(make, 0.2, 4))),
            fast: light(await one.draw(at(make, 0.2, 4), {}, undefined, undefined, 64, { before: at(make, -0.2, -4), blur: { amount: 360, x: 1, y: 1, phase: 0 }, share: 1 })),
        });
        for (const weight of [1, 6]) {
            const box = await drawn((more) => new Graphics3D().box({ width: weight / 48, height: 1.2, depth: 0.01, material: Mat.lit({ lighting: Lighting.unlit() }), ...more }));
            for (const stroke of [{ weight }, { weight: weight / 48, weightUnit: "m" }] as LineStroke3D[]) {
                const { sharp, fast } = await drawn((more) => line(stroke, ends, more));
                expect(off(fast, sharp), JSON.stringify(stroke)).toBeGreaterThan(20);
                expect(off(fast, box.fast), JSON.stringify(stroke)).toBeLessThan(off(box.fast, box.sharp) / 20);
                // The one that stands still is as sharp as it was.
                for (let i = (MID + 33) * SIZE; i < SIZE * SIZE; i++) expect(Math.abs(fast[i]! - sharp[i]!)).toBeLessThan(0.02);
            }
        }
        for (const stroke of [{ weight: 6 }, { weight: 0.125, weightUnit: "m" }] as LineStroke3D[]) {
            const make: Make = (more) => line({ ...stroke, dash: [0.3, 0.15] }, ends, more), { sharp, fast } = await drawn(make), exact = new Float64Array(SIZE * SIZE), draws = 32;
            for (let i = 0; i < draws; i++) {
                const t = (i + 0.5) / draws - 0.5;
                light(await one.draw(at(make, 0.2 + 0.4 * t, 4 + 8 * t))).forEach((v, k) => { exact[k]! += v / draws; });
            }
            expect(off(fast, exact)).toBeLessThan(off(sharp, exact) / 4);
        }
        one.free();
    });

    it("ends in an author's tone, and takes an author's lighting where it is a lit bar", async () => {
        const one = lab(SIZE, "black");
        const middle = async (scene: Scene3D) => [...(await one.draw(scene)).subarray((MID * SIZE + MID) * 4, (MID * SIZE + MID) * 4 + 3)].map(linear);
        const near = (is: number[], want: number[]) => is.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 1));
        const red = { weight: 12, fill: "#ff0000" } as const;
        const swapped = Tone.shader("fn tone(in: ToneIn) -> vec3f { return in.color.bgr; }");
        const blue = Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return vec3f(0.0, 0.0, 1.0); }\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return vec3f(0.0); }");
        const sun = { type: "sun", orbit: 90, elevation: 0, intensity: 1 } as const;
        const bar = { weight: 0.25, weightUnit: "m", fill: "#ff0000" } as const;
        // No light falls on what is drawn in a plain colour, and no curve changes it.
        for (const stroke of [red, bar]) for (const tone of [null, swapped]) near(await middle(one.front(line(stroke)).light(sun).lighting(blue).tone({ mapping: tone })), [1, 0, 0]);
        const lit = (tone: ToneData3D | null) => one.front(line(bar, across, { material: Mat.lit({ fill: "#ff0000" }) })).light(sun).lighting(blue).tone({ mapping: tone });
        near(await middle(lit(null)), [0, 0, 1]);
        near(await middle(lit(swapped)), [1, 0, 0]);
        expect(one.issues()).toEqual([]);
        one.free();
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
