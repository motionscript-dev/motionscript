import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, Scene3D, Solid, type LitMaterial3D, type MaterialLayer3D } from "@motionscript/core";
import { adapter, boards, lab } from "./lab.js";

/** Which material shows where, and its place marked over the picture. */

const SIZE = 96;
/** What a node draws. */
type Node = readonly [id: string, draw: Graphics3D];
const drawn = (...nodes: Node[]) => nodes.reduce((scene, [key, draw]) => { scene.begin({ id: key } as never); scene.draw(draw); scene.end(); return scene; },
    new Scene3D().perspective({ position: [0, 0, 6], target: [0, 0, 0], fov: 24 }).tone({ mapping: null }).light({ type: "ambient", intensity: 1 }));
const matt = (fill: string): LitMaterial3D => ({ fill, roughness: 1, environment: 0 });
const box = (id: string, material: LitMaterial3D, at: [number, number, number] = [0, 0, 0], more: object = {}): Node => [id, new Graphics3D().mesh(Solid.box({ width: 1.5, height: 1.5, depth: 1.5 }), { material, position: at, ...more })];
type Point = readonly [x: number, y: number];
const pixel = (px: Uint8Array, ...[x, y]: Point) => [...px.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)] as number[];
const layer = (fill: string, more: Partial<MaterialLayer3D> = {}): MaterialLayer3D => ({ material: matt(fill), ...more });

describe.runIf(adapter)("the material at a point", () => {
    it("is the one that shows the most, by its place in the list as written", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const of = async (layers: MaterialLayer3D[], v = 0.5) => { await one.draw(drawn(box("a", { ...matt("#0000ff"), layers }))); return (await one.at(0.5, v))?.layer; };
        const low = layer("#ff0000", { mask: { type: "bottom", spread: 0.5 } });
        expect(await of([])).toBeNull();
        expect(await of([layer("#00ff00", { strength: 0.4 })])).toBeNull();
        expect(await of([layer("#00ff00", { strength: 0.6 })])).toBe(0);
        // What is hidden or draws nothing keeps its place.
        expect(await of([low, layer("#ffffff", { hidden: true }), layer("#00ff00")], 0.35)).toBe(2);
        expect(await of([low, layer("#ffffff", { hidden: true }), layer("#00ff00")], 0.65)).toBe(0);
        // Each hides as much of what is under it.
        expect(await of([layer("#ff0000", { strength: 0.45 }), layer("#00ff00", { strength: 0.9 })])).toBe(1);
        expect(await of([layer("#ff0000", { strength: 0.5 }), layer("#00ff00", { strength: 0.9 })])).toBe(0);
        one.free();
    });

    it("says what the picture shows, on edges, in noise and on top", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const layers = [layer("#00ff00", { mask: { type: "edges", width: 0.2, spread: 1 } }), layer("#ff0000", { mask: { type: "noise", scale: 3 } })];
        const px = await one.draw(drawn(box("a", { ...matt("#0000ff"), layers }, [0, 0, 0], { rotation: [25, 35, 0] })));
        const count = [0, 0, 0], wrong: string[] = [];
        for (let y = 6; y < SIZE; y += 7) for (let x = 6; x < SIZE; x += 7) {
            const [r, g, b] = pixel(px, x, y);
            const found = await one.at((x + 0.5) / SIZE, (y + 0.5) / SIZE);
            if (r + g + b === 0) { if (found) wrong.push(`${x},${y}: something in empty space`); continue; }
            // Where two are near even, or at the outline, the picture doesn't say either.
            const [most, next] = [r, g, b].sort((p, q) => q - p);
            if (most < 180 || most < next + 40) continue;
            const shows = [r, g, b].indexOf(most);
            count[shows]++;
            if (found?.nodeId !== "a" || found.layer !== [1, 0, null][shows]) wrong.push(`${x},${y}: ${[r, g, b]} is ${JSON.stringify(found)}`);
        }
        one.free();
        expect(wrong).toEqual([]);
        expect(Math.min(...count)).toBeGreaterThan(2);
    });

    it("tells the nearest thing, the parts that have a material of their own, and nothing beside it", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const lid = { parts: { front: { ...matt("#ffff00"), layers: [layer("#00ffff")] } } };
        await one.draw(drawn(box("back", matt("#ff0000"), [0.5, 0, -2]), box("hidden", matt("#ff0000"), [0, 0, 1], { visible: false }), box("front", matt("#00ff00"), [-0.4, 0, 0], lid)));
        expect(await one.at(0.4, 0.5)).toMatchObject({ nodeId: "front", part: "front", layer: 0 });
        expect(await one.at(0.8, 0.5)).toMatchObject({ nodeId: "back", layer: null });
        expect(await one.at(0.02, 0.02)).toBeNull();
        expect(await one.at(1.2, 0.5)).toBeNull();
        one.free();
    });

    it("knows a model's parts and an author's own shader", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const file = await boards({ name: "left" }, { name: "right" });
        await one.draw(drawn(["file", new Graphics3D().model({ src: "boards.glb", scale: 0.5, parts: { right: { layers: [layer("#00ff00")] } } } as never)]), {}, file);
        expect(await one.at(0.4, 0.5)).toMatchObject({ nodeId: "file", layer: null });
        expect(await one.at(0.6, 0.5)).toMatchObject({ nodeId: "file", part: "right", layer: 0 });
        const shader = Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }");
        await one.draw(drawn(["own", new Graphics3D().mesh(Solid.box({}), { material: shader })]));
        expect(await one.at(0.5, 0.5)).toMatchObject({ nodeId: "own", layer: null });
        one.free();
    });
});

describe.runIf(adapter)("a marked material", () => {
    it("is tinted as much as it shows and nowhere else, and gone without a trace", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const scene = () => drawn(box("a", { ...matt("#0000ff"), layers: [layer("#ff0000", { mask: { type: "bottom", spread: 0.5 } })] }), box("b", matt("#00ff00"), [0.7, 0, 1.6]));
        const plain = await one.draw(scene());
        const marked = async (layer: number | null, nodeId = "a") => { one.mark({ nodeId, layer, color: "#ffffff" }); return one.draw(scene()); };
        const up: Point = [30, 22], down: Point = [30, 77], other: Point = [75, 48], out: Point = [2, 2];
        const over = await marked(0), own = await marked(null), second = await marked(null, "b");
        expect(pixel(over, ...down)).toEqual([255, 255, 255, 255]);
        expect(pixel(over, ...up)).toEqual(pixel(plain, ...up));
        expect(pixel(own, ...up)).toEqual([255, 255, 255, 255]);
        expect(pixel(own, ...down)).toEqual(pixel(plain, ...down));
        // What stands in front of it hides it.
        for (const px of [over, own]) for (const at of [other, out]) expect(pixel(px, ...at)).toEqual(pixel(plain, ...at));
        expect(pixel(second, ...other)).toEqual([255, 255, 255, 255]);
        expect(pixel(second, ...up)).toEqual(pixel(plain, ...up));
        one.mark(null);
        expect(await one.draw(scene())).toEqual(plain);
        one.free();
    });

    it("costs nothing until there is one, and asking leaves the picture as it was", { timeout: 60_000 }, async () => {
        const one = lab(SIZE);
        const scene = () => drawn(box("a", { ...matt("#0000ff"), layers: [layer("#ff0000", { mask: { type: "noise" } })] }));
        const plain = await one.draw(scene()), passes = one.passes();
        for (const u of [0.3, 0.5, 0.7]) await one.at(u, 0.5);
        expect(await one.draw(scene())).toEqual(plain);
        expect(passes.filter((p) => /mark|pick/.test(p))).toEqual([]);
        one.mark({ nodeId: "nobody", layer: null, color: "#ffffff" });
        expect(await one.draw(scene())).toEqual(plain);
        one.free();
    });
});
