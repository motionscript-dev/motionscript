import { afterEach, describe, expect, it, vi } from "vitest";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** A frame is on the canvas with all it draws, or the one before it still is. */

const SIZE = { width: 96, height: 64 };
const FPS = 10;

/** A machine compiles a 3D shader for the first time in seconds. */
const COMPILED = { timeout: 30_000 };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
    vi.restoreAllMocks();
});

/** Holds what the device compiles beside the page until let through. */
function gate() {
    const { createRenderPipelineAsync } = GPUDevice.prototype;
    let open!: () => void, shut = Promise.resolve(), asked = 0;
    vi.spyOn(GPUDevice.prototype, "createRenderPipelineAsync").mockImplementation(async function (this: GPUDevice, of) {
        asked++;
        const made = createRenderPipelineAsync.call(this, of);
        await shut;
        return made;
    });
    return {
        close: () => { asked = 0; shut = new Promise((resolve) => (open = resolve)); },
        open: () => open(),
        asked: () => asked,
    };
}

async function mount(nodes: ReturnType<typeof node>[]) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, SIZE);
    document.body.append(canvas);
    const engine = await createBrowserEngine({ viewport: SIZE, fps: FPS, manifest: { image: {}, video: {}, audio: {}, font: {} } });
    const session = engine.open({ document: project([track("t", comp(nodes as never, [], 1))]), viewport: SIZE, fps: FPS, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const copy = document.createElement("canvas");
    Object.assign(copy, SIZE);
    const ctx = copy.getContext("2d", { willReadFrequently: true })!;
    /** The middle of the canvas at each paint its host was told of, which only the task that drew it can read. */
    const painted: number[][] = [];
    session.controller.onFramePainted = () => {
        ctx.clearRect(0, 0, SIZE.width, SIZE.height);
        ctx.drawImage(canvas, 0, 0);
        painted.push([...ctx.getImageData(SIZE.width / 2, SIZE.height / 2, 1, 1).data]);
    };
    let puts = 0;
    const { getCurrentTexture } = GPUCanvasContext.prototype;
    vi.spyOn(GPUCanvasContext.prototype, "getCurrentTexture").mockImplementation(function (this: GPUCanvasContext) {
        if (this.canvas === canvas) puts++;
        return getCurrentTexture.call(this);
    });
    return { session, canvas, controller: session.controller, painted, puts: () => puts };
}

const later = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const SHADER = (color: string) => ({ type: "shader", language: "wgsl", source: `fn fill(in: FillIn) -> vec4f { return ${color}; }` });

const SCENE = [
    node("back", "rect", { width: "fill", height: "fill", fill: "#0000ff" }),
    node("view", "canvas3d", { width: "fill", height: "fill", distance: 3, fov: 45, ground: false }, null, 1),
    node("box", "box3d", { width: 1.5, height: 1.5, depth: 1.5, fill: "#ff0000", material: { lighting: { type: "unlit" } } }, "view"),
];

describe("a frame", { timeout: 60_000 }, () => {
    it("of a 3D scene is first shown once all it draws with is compiled", async () => {
        const pipelines = gate();
        pipelines.close();
        const { controller, painted, puts } = await mount(SCENE);
        const sought = controller.seek(0);
        await vi.waitFor(() => expect(pipelines.asked()).toBeGreaterThan(0), COMPILED);
        await later();
        expect(painted).toEqual([]);
        expect(puts()).toBe(0);
        pipelines.open();
        await sought;
        expect(painted.length).toBeGreaterThan(0);
        for (const [r, g, b] of painted) expect([r > 240, g < 10, b < 10]).toEqual([true, true, true]);
    });

    it("that needs something new leaves the one before it standing until that is there", async () => {
        const pipelines = gate();
        const { controller, painted, puts } = await mount(SCENE);
        await controller.seek(0);
        pipelines.close();
        const before = [painted.length, puts()];
        controller.beginEdit().set("1.0", { fill: "#00ff00", material: { lighting: { type: "unlit" }, opacity: 0.5 } });
        await vi.waitFor(() => expect(pipelines.asked()).toBeGreaterThan(0), COMPILED);
        await later();
        expect([painted.length, puts()]).toEqual(before);
        pipelines.open();
        await vi.waitFor(() => expect(painted.length).toBeGreaterThan(before[0]), COMPILED);
        const [r, g, b] = painted.at(-1)!;
        expect([r < 10, g > 100, b > 100]).toEqual([true, true, true]);
    });

    it("that waits in a canvas being resized leaves that as it is too", async () => {
        const pipelines = gate();
        const { session, canvas, controller, painted } = await mount(SCENE);
        await controller.seek(0);
        pipelines.close();
        controller.beginEdit().set("1.0", { fill: "#00ff00", material: { lighting: { type: "unlit" }, opacity: 0.4 } });
        const taken = vi.fn(() => [canvas.width, canvas.height]);
        await vi.waitFor(() => expect(pipelines.asked()).toBeGreaterThan(0), COMPILED);
        session.surface.mount(canvas, { width: 48, height: 80, taken });
        controller.repaint();
        await later();
        expect([canvas.width, canvas.height]).toEqual([SIZE.width, SIZE.height]);
        expect(taken).not.toHaveBeenCalled();
        const before = painted.length;
        pipelines.open();
        await vi.waitFor(() => expect(painted.length).toBeGreaterThan(before), COMPILED);
        expect(taken.mock.results.map((r) => r.value)).toEqual([[48, 80]]);
    });

    it("of a view into a scene lacks nothing once that was prepared", async () => {
        const pipelines = gate();
        const { controller, painted } = await mount(SCENE);
        await controller.seek(0);
        controller.prepareSceneView();
        await vi.waitFor(() => expect(controller.waitsFor()).toBeNull(), COMPILED);
        await later(500);
        pipelines.close();
        const before = painted.length;
        controller.setSceneView({ nodeId: "view", orbit: 20, elevation: 20, distance: 4, rect: { x: 0, y: 0, ...SIZE }, inset: null, background: "#444444" });
        expect(painted.length).toBe(before + 1);
        pipelines.open();
    });

    it("with an author's shader is shown with it, never without", async () => {
        const pipelines = gate();
        const { controller, painted, puts } = await mount([node("back", "rect", { width: "fill", height: "fill", fill: SHADER("vec4f(0.0, 1.0, 0.0, 1.0)") })]);
        pipelines.close();
        const sought = controller.seek(0);
        await vi.waitFor(() => expect(pipelines.asked()).toBeGreaterThan(0), COMPILED);
        await later();
        expect(puts()).toBe(0);
        pipelines.open();
        await sought;
        expect(painted.at(-1)).toEqual([0, 255, 0, 255]);
        pipelines.close();
        const edit = controller.beginEdit();
        edit.set("0", { fill: SHADER("vec4f(1.0, 0.0, 0.0, 1.0)") });
        controller.repaint();
        // One that overtakes it is what is shown.
        edit.set("0", { fill: "#ffffff" });
        controller.repaint();
        expect(painted.at(-1)).toEqual([255, 255, 255, 255]);
        const shown = painted.length;
        pipelines.open();
        await later();
        expect(painted).toHaveLength(shown);
    });

    it("with a shader the browser refuses is shown without it, and says so", async () => {
        vi.spyOn(GPUShaderModule.prototype, "getCompilationInfo").mockResolvedValue({ messages: [{ type: "error", message: "refused", lineNum: 0, linePos: 0, offset: 0, length: 0 }] } as never);
        const { controller, painted } = await mount([
            node("back", "rect", { width: "fill", height: "fill", fill: "#0000ff" }),
            node("over", "rect", { width: "fill", height: "fill", fill: SHADER("vec4f(0.0, 1.0, 0.0, 1.0)") }, null, 1),
        ]);
        await controller.seek(0);
        expect(painted.at(-1)).toEqual([0, 0, 255, 255]);
        expect(controller.buildErrors.map((e) => e.message).join()).toContain("does not compile");
    });
});
