import { afterEach, describe, expect, it } from "vitest";
import type { AssetManifest } from "@motionscript/core";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";

const FRAME = { width: 160, height: 90 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const CAMERA = { orbit: 90, elevation: 0, distance: 6 };
type Rgb = [number, number, number];

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

/** A blue cube in a turned viewport off the frame's middle, green over its lower half, with a 2D label over its left. */
async function open() {
    const material = { roughness: 1, layers: [{ where: "bottom", spread: 0.5, material: { fill: "#00ff00" } }] };
    const doc = comp([
        node("bg", "rect", { width: "fill", height: "fill", fill: "#ff00ff" }),
        node("view", "canvas3d", { ...CAMERA, fov: 20, x: 30, y: 5, width: 80, height: 60, rotation: 90, fill: "#000033", tone: "none", ground: false }, null, 1),
        node("cube", "mesh3d", { geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "box" } } }, fill: "#0000ff", material }, "view"),
        node("label", "rect", { x: 30, y: -10, width: 8, height: 8, fill: "#ffffff" }, null, 2),
    ] as never, [], 1);
    const canvas = document.createElement("canvas");
    canvas.width = FRAME.width;
    canvas.height = FRAME.height;
    document.body.appendChild(canvas);
    const engine = await createBrowserEngine({ viewport: FRAME, fps: 10, manifest: MANIFEST });
    const session = engine.open({ document: doc, viewport: FRAME, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    session.surface.frame = FRAME;
    await session.controller.seek(0);
    await (session.surface as unknown as { whenMounted(): Promise<void> }).whenMounted();
    const read = (from: CanvasImageSource, x: number, y: number): Rgb => {
        const ctx = Object.assign(document.createElement("canvas"), FRAME).getContext("2d")!;
        ctx.drawImage(from, 0, 0);
        const [r, g, b] = ctx.getImageData(FRAME.width / 2 + x, FRAME.height / 2 - y, 1, 1).data;
        return [r, g, b];
    };
    return { session, controller: session.controller, read, at: (x: number, y: number) => { session.controller.repaint(); return read(canvas, x, y); } };
}

// Turned a quarter clockwise, the cube's lower half is on the left.
const LOWER = [18, 8] as const, UPPER = [42, 8] as const;

describe("the material at a point of the frame", () => {
    it("is told by the node's path, through the viewport's own turn", async () => {
        const { controller } = await open();
        const at = ([x, y]: readonly [number, number]) => controller.materialAt({ x, y });
        expect(await at(LOWER)).toEqual({ path: "1.0", layer: 0 });
        expect(await at(UPPER)).toEqual({ path: "1.0", layer: null });
        // Under a label, beside the cube, off the viewport.
        expect(await at([30, -10])).toBeNull();
        expect(await at([30, 38])).toBeNull();
        expect(await at([-60, 0])).toBeNull();
    });

    it("answers for a view of the scene, past the viewport's box", async () => {
        const { controller } = await open();
        controller.setSceneView({ nodeId: "view", ...CAMERA, target: [0.6, 0, 0], rect: { x: 40, y: 0, width: 40, height: 30 }, inset: null, background: "#222222" });
        const box = controller.getNodeBox("1.0")!;
        expect(await controller.materialAt({ x: box.center.x, y: box.center.y + box.height * box.scaleY * 0.25 })).toEqual({ path: "1.0", layer: null });
        expect(await controller.materialAt({ x: box.center.x, y: box.center.y - box.height * box.scaleY * 0.25 })).toEqual({ path: "1.0", layer: 0 });
        expect(await controller.materialAt({ x: -70, y: 30 })).toBeNull();
    });

    it("is marked where it shows, in no screenshot, until it is let go", async () => {
        const { controller, at, read } = await open();
        const [lower, upper] = [at(...LOWER), at(...UPPER)];
        controller.markMaterial({ path: "1.0", layer: 0, color: "#ff0000" });
        expect(at(...LOWER)).toEqual([255, 0, 0]);
        expect(at(...UPPER)).toEqual(upper);
        const image = new Image();
        image.src = (await controller.screenshot())!;
        await image.decode();
        expect(read(image, ...LOWER)).toEqual(lower);
        expect(at(...LOWER)).toEqual([255, 0, 0]);
        controller.markMaterial(null);
        expect(at(...LOWER)).toEqual(lower);
    });
});
