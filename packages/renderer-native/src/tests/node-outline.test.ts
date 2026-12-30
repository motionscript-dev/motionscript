import { describe, expect, it } from "vitest";
import { Graphics3D, Scene3D, Solid, type LitMaterial3D, type OutlineDraw } from "@motionscript/core";
import { adapter, lab } from "./lab.js";

/** Lines round what a host picked out, and finding it by where it is drawn. */

const SIZE = 96;
type Node = readonly [id: string, draw: Graphics3D];
type Point = readonly [x: number, y: number];
// 32 px to the metre, 3 m each way: straight on, so a box of 1 m is 32 px square about the middle.
const drawn = (...nodes: Node[]) => nodes.reduce((scene, [key, draw]) => { scene.begin({ id: key } as never); scene.draw(draw); scene.end(); return scene; },
    new Scene3D().orthographic({ position: [0, 0, 6], target: [0, 0, 0], frustumHeight: 3 }).tone({ mapping: "none" }).light({ type: "ambient", intensity: 1 }));
const matt = (fill: string): LitMaterial3D => ({ fill, roughness: 1, environment: 0 });
const box = (id: string, fill: string, size: number, at: [number, number, number] = [0, 0, 0], more: object = {}): Node => [id, new Graphics3D().mesh(Solid.box({ width: size, height: size, depth: size }), { material: matt(fill), position: at, ...more })];
const pixel = (px: Uint8Array, ...[x, y]: Point) => [...px.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)] as number[];
const around = (nodeIds: string[], more: Partial<OutlineDraw> = {}): OutlineDraw => ({ nodeIds, color: "#ff0000", width: 3, hidden: 0.4, shade: 0, grid: 0, ...more });
const RED = [255, 0, 0, 255];

describe.runIf(adapter)("a line round a node", () => {
    it("runs outside its shape and leaves the shape as it was", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const scene = () => drawn(box("a", "#0000ff", 1));
        const plain = await one.draw(scene());
        one.outline([around(["a"])]);
        const px = await one.draw(scene());
        // The box is 32 to 64; the line the 3 px round it.
        for (const at of [[30, 48], [65, 48], [48, 30], [48, 65]] as Point[]) expect(pixel(px, ...at)).toEqual(RED);
        for (const at of [[33, 48], [48, 48], [62, 62], [26, 48], [48, 70]] as Point[]) expect(pixel(px, ...at)).toEqual(pixel(plain, ...at));
        // Its own dark edge is past the line, never over the shape.
        one.outline([around(["a"], { shade: 0.4 })]);
        const edged = await one.draw(scene());
        for (const at of [[33, 48], [48, 48], [62, 62]] as Point[]) expect(pixel(edged, ...at)).toEqual(pixel(plain, ...at));
        expect(pixel(edged, 30, 48)).toEqual(RED);
        expect(pixel(edged, 28, 48)[3]).toBeGreaterThan(40);
        one.outline([]);
        expect(await one.draw(scene())).toEqual(plain);
        one.free();
    });

    it("goes round all of them as one, and is dimmed behind something", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const scene = () => drawn(box("a", "#0000ff", 1, [-0.5, 0, 0]), box("b", "#0000ff", 1, [0.5, 0, 0]), box("wall", "#00ff00", 0.5, [0, 0.5, 1.5]));
        const plain = await one.draw(scene());
        one.outline([around(["a", "b"])]);
        const px = await one.draw(scene());
        expect(pixel(px, 48, 60)).toEqual(pixel(plain, 48, 60));
        expect(pixel(px, 14, 48)).toEqual(RED);
        const [r, g] = pixel(px, 48, 31) as [number, number];
        expect(r).toBeGreaterThan(50);
        expect(r).toBeLessThan(160);
        expect(g).toBeGreaterThan(90);
        one.free();
    });

    it("runs along the picture's edge where the shape goes on past it, with a grid over it if asked", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const floor = () => drawn(["ground", new Graphics3D().mesh(Solid.box({ width: 40, height: 0.2, depth: 40 }), { material: matt("#0000ff"), rotation: [40, 0, 0] })]);
        const plain = await one.draw(floor());
        one.outline([around(["ground"])]);
        const px = await one.draw(floor());
        for (const at of [[1, 48], [94, 48], [48, 94], [48, 1]] as Point[]) expect(pixel(px, ...at)).toEqual(RED);
        expect(pixel(px, 40, 40)).toEqual(pixel(plain, 40, 40));
        const red = (from: Uint8Array) => Array.from({ length: SIZE - 20 }, (_, i) => pixel(from, i + 10, 40)[0]!).filter((v) => v > 40).length;
        expect(red(px)).toBe(0);
        one.outline([around(["ground"], { grid: 0.5 })]);
        const lines = red(await one.draw(floor()));
        expect(lines).toBeGreaterThan(3);
        expect(lines).toBeLessThan(30);
        one.free();
    });

    it("costs nothing until there is one", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const scene = () => drawn(box("a", "#0000ff", 1));
        const plain = await one.draw(scene());
        expect(one.passes().filter((p) => /outlined|around/.test(p))).toEqual([]);
        one.outline([around(["nobody"]), around([])]);
        expect(await one.draw(scene())).toEqual(plain);
        one.free();
    });
});

describe.runIf(adapter)("what is near a point", () => {
    it("is what is under it, else the nearest within reach", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        await one.draw(drawn(box("a", "#0000ff", 1), box("thin", "#00ff00", 0.05, [1, 0, 0])));
        const near = async (x: number, y: number, reach: number) => (await one.at((x + 0.5) / SIZE, (y + 0.5) / SIZE, reach))?.nodeId;
        expect(await near(48, 48, 6)).toBe("a");
        expect(await near(67, 48, 0)).toBeUndefined();
        expect(await near(67, 48, 3)).toBeUndefined();
        expect(await near(67, 48, 5)).toBe("a");
        expect(await near(83, 48, 4)).toBe("thin");
        // The one it is on, whatever is nearer the middle of anything.
        expect(await near(63, 48, 15)).toBe("a");
        expect(await near(73, 48, 15)).toBe("thin");
        // Where on it: 32 px to the metre, on the face half a metre toward the camera.
        const { at } = (await one.at(40.5 / SIZE, 56.5 / SIZE))!;
        expect(at!.x).toBeCloseTo(-7.5 / 32, 4);
        expect(at!.y).toBeCloseTo(-8.5 / 32, 4);
        expect(at!.z).toBeCloseTo(0.5, 4);
        // Past the picture's edge there is nothing to find.
        expect(await near(0, 0, 15)).toBeUndefined();
        one.free();
    });
});

/** So many equal boxes are one draw for the GPU: each is still a node of its own to a host. */
describe.runIf(adapter)("one of many equal nodes", () => {
    const wall = () => drawn(...Array.from({ length: 49 }, (_, i) => box(`n${i}`, "#0000ff", 0.2, [((i % 7) - 3) * 0.4, (Math.floor(i / 7) - 3) * 0.4, 0])));

    it("is found by itself, and a line goes round it alone", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const plain = await one.draw(wall());
        expect(one.stats().draws3d).toBeLessThan(5);
        // 12.8 px from one to the next, the first at the bottom left.
        const id = async (column: number, row: number) => (await one.at((48 + (column - 3) * 12.8) / SIZE, (48 - (row - 3) * 12.8) / SIZE))?.nodeId;
        expect([await id(0, 0), await id(3, 3), await id(4, 3), await id(6, 6)]).toEqual(["n0", "n24", "n25", "n48"]);
        for (const [round, column] of [["n24", 3], ["n0", 0]] as const) {
            one.outline([around([round], { width: 2 })]);
            const px = await one.draw(wall());
            const middle = [48 + (column - 3) * 12.8, 48 - (column - 3) * 12.8] as const;
            const changed = [...Array(SIZE * SIZE).keys()].map((i) => [i % SIZE, Math.floor(i / SIZE)] as Point).filter((at) => pixel(px, ...at).some((v, k) => v !== pixel(plain, ...at)[k]));
            expect(changed.length).toBeGreaterThan(30);
            expect(changed.every(([x, y]) => Math.abs(x + 0.5 - middle[0]) < 8 && Math.abs(y + 0.5 - middle[1]) < 8)).toBe(true);
        }
        one.outline([]);
        expect(await one.draw(wall())).toEqual(plain);
        one.free();
    });
});
