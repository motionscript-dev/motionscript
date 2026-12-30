import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetManifest, SceneView } from "@motionscript/core";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";

const FRAME = { width: 160, height: 90 };
const SURFACE = { width: 240, height: 160 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const CAMERA = { orbit: 90, elevation: 0, distance: 6 };
const BOX = { x: 30, y: 0, width: 80, height: 60 };
type Rgb = [number, number, number];

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

/** A magenta frame holding a small navy viewport: a green cube in the middle of it, a yellow one past its right edge. */
async function open() {
    const cube = (id: string, x: number, fill: string) =>
        node(id, "mesh3d", { x, geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "box" } } }, fill, material: { lighting: { type: "unlit" } } }, "view");
    const doc = comp([
        node("bg", "rect", { width: "fill", height: "fill", fill: "#ff00ff" }),
        node("view", "canvas3d", { ...CAMERA, fov: 45, x: BOX.x, y: BOX.y, width: BOX.width, height: BOX.height, fill: "#000033", tone: "none", environment: { type: "none" }, ground: false }, null, 1),
        cube("middle", 0, "#00ff00"),
        cube("beside", 5, "#ffff00"),
    ] as never, [], 1);
    const canvas = document.createElement("canvas");
    canvas.width = SURFACE.width;
    canvas.height = SURFACE.height;
    document.body.appendChild(canvas);
    const engine = await createBrowserEngine({ viewport: FRAME, fps: 10, manifest: MANIFEST });
    const session = engine.open({ document: doc, viewport: FRAME, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    session.surface.frame = FRAME;
    await session.controller.seek(0);
    await (session.surface as unknown as { whenMounted(): Promise<void> }).whenMounted();
    /** The colour at a point of the surface, from its centre, y up. */
    const at = (x: number, y: number): Rgb => {
        const copy = document.createElement("canvas");
        copy.width = SURFACE.width;
        copy.height = SURFACE.height;
        const ctx = copy.getContext("2d")!;
        session.controller.repaint();
        ctx.drawImage(canvas, 0, 0);
        const [r, g, b] = ctx.getImageData(SURFACE.width / 2 + x, SURFACE.height / 2 - y, 1, 1).data;
        return [r, g, b];
    };
    /** Looks round the scene, once that is on the canvas: its floor and its second camera are drawn with shaders of their own. */
    const look = async (seen: SceneView | null) => {
        session.controller.setSceneView(seen);
        await vi.waitFor(() => expect(session.surface.shown).toBe(true), { timeout: 30_000 });
    };
    return { session, at, look };
}

const view = (over: Partial<SceneView> = {}): SceneView => ({
    nodeId: "view", ...CAMERA, rect: BOX, inset: { x: -80, y: 50, width: 64, height: 36 }, background: "#222222", ...over,
});
/** Off the horizon, which the view's floor is drawn along at this height. */
const UP = 4;
const near = (a: Rgb, b: Rgb) => a.every((c, i) => Math.abs(c - b[i]) <= 12);

describe("a scene view on the surface", () => {
    it("shows what the viewport shows on its rect, goes on past it, and keeps the frame in the inset", async () => {
        const { session, at, look } = await open();
        expect(near(at(BOX.x, UP), [0, 255, 0])).toBe(true);
        expect(near(at(-60, 0), [255, 0, 255])).toBe(true);

        await look(view());
        expect(near(at(BOX.x, UP), [0, 255, 0])).toBe(true);
        const beside = session.controller.getNodeBox("1.1")!.center;
        expect(beside.x).toBeGreaterThan(BOX.x + BOX.width / 2);
        expect(near(at(beside.x, beside.y + UP), [255, 255, 0])).toBe(true);
        expect(session.controller.pickNode(beside)?.path).toBe("1.1");
        expect(near(at(-60, 60), [0, 0, 51])).toBe(true);
        // The frame, 0.4 of its size, centred 80 left of and 50 below the surface's centre.
        expect(near(at(-104, -50), [255, 0, 255])).toBe(true);
        expect(near(at(-80 + BOX.x * 0.4, -50), [0, 255, 0])).toBe(true);
    });

    it("turns without the frame turning, and leaves as it came", async () => {
        const { at, look } = await open();
        await look(view({ target: [5, 0, 0] }));
        expect(near(at(BOX.x, UP), [255, 255, 0])).toBe(true);
        expect(near(at(-80 + BOX.x * 0.4, -50), [0, 255, 0])).toBe(true);
        await look(null);
        expect(near(at(BOX.x, UP), [0, 255, 0])).toBe(true);
        expect(near(at(-60, 0), [255, 0, 255])).toBe(true);
    });

    it("draws its floor, and leaves it out when told to", async () => {
        const { at, look } = await open();
        const bare = () => [-4, -3, -2, -1, 0, 1, 2, 3, 4].every((y) => near(at(-60, y), [0, 0, 51]));
        await look(view());
        expect(bare()).toBe(false);
        await look(view({ grid: false }));
        expect(bare()).toBe(true);
        expect(near(at(BOX.x, UP), [0, 255, 0])).toBe(true);
    });

    it("is in no screenshot, and still there after one", async () => {
        const { session, at } = await open();
        session.controller.setSceneView(view({ target: [5, 0, 0] }));
        const url = await session.controller.screenshot();
        const image = new Image();
        image.src = url!;
        await image.decode();
        expect([image.width, image.height]).toEqual([FRAME.width, FRAME.height]);
        const copy = document.createElement("canvas");
        copy.width = FRAME.width;
        copy.height = FRAME.height;
        const ctx = copy.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const [r, g, b] = ctx.getImageData(FRAME.width / 2 + BOX.x, FRAME.height / 2, 1, 1).data;
        expect(near([r, g, b], [0, 255, 0])).toBe(true);
        expect(near(at(BOX.x, UP), [255, 255, 0])).toBe(true);
    });
});
