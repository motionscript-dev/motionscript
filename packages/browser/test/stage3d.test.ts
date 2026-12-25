import { afterEach, describe, expect, it } from "vitest";
import { Graphics3D, Registry, Solid, type CompositionDocument, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { compareStage3D, createStillRenderer, givenCamera3D, reviewStage3D, solveStagePhotos3D, withStage3D, wrapStage3D, type StillRenderer } from "../src";

/** Drawn in software, a stage's first pictures take their time. */
const SLOW = 120_000;

/** A page's `withStage3D`, and the review and comparison made on it: `@motionscript/server` draws the same ones. */

const Gate = component3d({
    key: "gate",
    render: (ctx) => {
        const door = Solid.box({ width: 1, height: 1.5, depth: 3, position: [0, 0.75, 0] }).named("door");
        ctx.draw(new Graphics3D().shape(Solid.box({ width: 3, height: 2, depth: 0.5, position: [0, 1, 0] }).subtract(door), { fill: "#cc3322" }));
    },
});
const Bent = component3d({ key: "bent", render: (ctx) => ctx.draw(new Graphics3D().shape(Solid.box().subtract(Solid.box({ width: "wide" as never }).named("slot")))) });

const registry = new Registry({ nodes: { gate: Gate, bent: Bent } as unknown as Record<string, NodeConstructor> });

const scene: CompositionDocument = comp([
    node("view", "canvas3d", { environment: { type: "none" }, shadows: "off", ground: false, width: 200, height: 100, orbit: 90, elevation: 0, distance: 6, fov: 45, target: [0, 1, 0] }),
    node("model", "gate", {}, "view"),
] as never);

const lit: CompositionDocument = comp([
    node("view", "canvas3d", { environment: { type: "none" }, lights: [{ type: "ambient", intensity: 1 }], shadows: "off", ground: false, width: 200, height: 100, orbit: 90, elevation: 0, distance: 6, fov: 45, target: [0, 1, 0] }),
    node("model", "gate", {}, "view"),
] as never);

let renderer: StillRenderer | null = null;
const open = async () => (renderer = await createStillRenderer({ viewport: { width: 200, height: 100 }, registry, fps: 10 }));

afterEach(() => {
    renderer?.dispose();
    renderer = null;
});

describe("withStage3D in a page", () => {
    it("measures a stage, draws it from the side, and leaves the renderer as it was", async () => {
        const still = await open();
        await still.render(scene);
        const before = still.toDataURL();
        const seen = await withStage3D(still, scene, {}, async (stage) => {
            expect(stage).toMatchObject({ id: "view", width: 200, height: 100, frame: stage.totalFrames - 1 });
            expect(stage.bounds!.max.x).toBeCloseTo(1.5, 5);
            expect(stage.bounds!.max.y).toBeCloseTo(2, 5);
            const wide = async (orbit: number) => {
                const { data, width } = await stage.render({ look: "parts", width: 240, height: 240, antialias: false, camera: { type: "orthographic", target: [0, 1.75, 0], orbit, elevation: 0, distance: 10, frustumHeight: 4 } });
                return Array.from({ length: width }, (_, x) => data[(120 * width + x) * 4 + 2]).filter((blue) => blue > 0).length;
            };
            return [await wide(0), await wide(90)];
        });
        // 60 px a unit: 3 wide from the front, half a unit deep from the side.
        expect(seen).toEqual([180, 30]);
        await still.render(scene);
        expect([still.canvas.width, still.canvas.height]).toEqual([200, 100]);
        expect(still.toDataURL()).toBe(before);
    }, SLOW);

    it("reviews a model, and compares it with its own outline", async () => {
        const still = await open();
        const { sheet, report, text } = await withStage3D(still, scene, {}, (stage) => reviewStage3D(stage));
        expect(sheet.width).toBeLessThanOrEqual(1500);
        expect(report).toMatchObject({ size: { width: 3, height: 2, depth: 0.5 }, nodes: [{ id: "model", parts: 1 }] });
        expect(text[0]).toContain("3 wide (x), 2 high (y), 0.5 deep (z)");

        // Seen straight on from 6 units before its face, 90 px a unit there.
        const at = (x: number, y: number) => ({ pixel: [300 + x * 90, 200 - (y - 1) * 90], at: [x, y, 0.25] });
        const behind = (x: number, y: number) => ({ pixel: [300 + (x * 90 * 6) / 6.5, 200 - ((y - 1) * 90 * 6) / 6.5], at: [x, y, -0.25] });
        const solved = await solveStagePhotos3D({ size: [600, 400], within: 0, points: [at(-1.5, 0), at(1.5, 0), at(-1.5, 2), at(1.5, 2), behind(-1.5, 0), behind(1.5, 2), behind(1.5, 0)] });
        const camera = givenCamera3D({ ...solved });
        expect(solved.error.max).toBeLessThan(0.5);
        const reference = { width: 600, height: 400, data: new Uint8Array(600 * 400 * 4).fill(255) };
        const outline = [[[165, 110], [435, 110], [435, 290], [345, 290], [345, 155], [255, 155], [255, 290], [165, 290]]] as [number, number][][];
        const { report: compared } = await withStage3D(still, scene, {}, (stage) => compareStage3D(stage, { photos: [{ reference, camera, mask: { outline } }] }));
        expect(compared.photos[0].comparison!.overlap).toBeGreaterThan(0.95);
        expect(compared.photos[0].panels.map((p) => p.name)).toEqual(["reference", "render", "outline", "difference"]);
    }, SLOW);

    it("lays a photo on a model, and draws it with it", async () => {
        const still = await open(), reference = { width: 600, height: 400, data: new Uint8Array(600 * 400 * 4) };
        for (let i = 0; i < 600 * 400; i++) reference.data.set(i % 600 < 300 ? [200, 60, 40, 255] : [40, 60, 200, 255], i * 4);
        const camera = givenCamera3D({ size: { width: 600, height: 400 }, camera: { type: "perspective", position: { x: 0, y: 1, z: 6.25 }, target: { x: 0, y: 1, z: 0 }, fov: 36.87 } });
        const outline = [[[165, 110], [435, 110], [435, 290], [345, 290], [345, 155], [255, 155], [255, 290], [165, 290]]] as [number, number][][];
        const { sheet, tiled, report } = await withStage3D(still, lit, {}, (stage) => wrapStage3D(stage, { photos: [{ reference, camera, mask: { outline } }], light: 0 }));
        expect(tiled!.map.width).toBe(1024);
        expect(report).toMatchObject({ meshes: [{ node: "model", parts: [{ name: "", piece: 0 }], left: [] }] });
        // The second of the sheet's two columns is the model from the photo's side.
        const of = (x: number) => { const i = (Math.round(sheet.width * 0.03) * sheet.width + Math.round(sheet.width * (0.5 + x / 2))) * 4; return [...sheet.data.subarray(i, i + 3)]; };
        expect(of(0.3)[0]).toBeGreaterThan(of(0.3)[2] * 1.5);
        expect(of(0.7)[2]).toBeGreaterThan(of(0.7)[0] * 1.5);
    }, SLOW);

    it("tells which step of a solid is wrong, and refuses a stage that is not there", async () => {
        const still = await open();
        const issues: RenderIssue[] = [];
        await withStage3D(still, { component: "bent", registry }, { onIssue: (issue) => issues.push(issue) }, async () => 0);
        expect(issues.map((issue) => issue.message).join()).toMatch(/subtract.*slot/);
        await expect(withStage3D(still, scene, { stage: "nope" }, async () => 0)).rejects.toThrow(/no 3D stage "nope"/);
        await expect(withStage3D(still, { component: "none", registry }, {}, async () => 0)).rejects.toThrow(/no node type "none"/);
    }, SLOW);
});
