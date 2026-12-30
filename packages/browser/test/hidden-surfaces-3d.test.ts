import { afterEach, expect, it, vi } from "vitest";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 192, height: 128 };
const FPS = 10;

afterEach(() => vi.restoreAllMocks());

/** The frame as a page draws it once a `pass` has gone by, and the passes it took. `vendor`: whose GPU the renderer takes it for. */
async function drawn(pass: string, vendor?: string) {
    if (vendor) vi.spyOn(GPUDevice.prototype, "adapterInfo", "get").mockReturnValue({ vendor, architecture: "", device: "", description: "", isFallbackAdapter: false, subgroupMinSize: 4, subgroupMaxSize: 4 } as never);
    const passes = new Set<string>();
    const { beginRenderPass } = GPUCommandEncoder.prototype;
    vi.spyOn(GPUCommandEncoder.prototype, "beginRenderPass").mockImplementation(function (this: GPUCommandEncoder, of) {
        passes.add(of.label ?? "");
        return beginRenderPass.call(this, of);
    });
    const document = project([track("t", {
        ...comp([
            node("view", "canvas3d", { width: "fill", height: "fill", distance: 5, elevation: 20, fov: 45, shadows: true, lights: [{ type: "sky", intensity: 0.5 }, { type: "sun", shadow: true }] }),
            node("front", "box3d", { width: 0.8, height: 0.8, depth: 0.2, x: 0.4, z: 0.8, rotationY: 30, fill: "#ff4020" }, "view"),
            node("cut", "box3d", { width: 0.8, height: 0.8, depth: 0.2, x: -0.6, z: 0.6, fill: "#20c040", material: { alphaTest: 0.5 } }, "view", 1),
            ...Array.from({ length: 40 }, (_, i) => node(`sheet${i}`, "box3d", { width: 2.5, height: 1.5, depth: 0.02, z: -i * 0.04, rotationZ: i * 3, fill: i % 2 ? "#8090a0" : "#a09080" }, "view", i + 2)),
            // What makes each frame another than the one before it: 3D that stays as it is isn't drawn again.
            { ...node("late", "box3d", { width: 0.2, height: 0.2, depth: 0.2, y: 1, z: 1, fill: "#2040ff" }, "view", 42), startAt: 0.2 },
        ] as never, [], 1),
    })]);
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: { image: {}, video: {}, audio: {}, font: {} } });
    const session = engine.open({ document, viewport: VIEWPORT, fps: FPS });
    try {
        // No frame waits for the pipelines that lay depth down first: they are compiled beside the page, and drawn with from then on.
        const still = await vi.waitFor(async () => {
            await session.image({ frame: { kind: "frame", frame: 0 } } as never);
            passes.clear();
            const image = await session.image({ frame: { kind: "frame", frame: 3 } } as never);
            expect([...passes]).toContain(pass);
            return image;
        }, { timeout: 120_000, interval: 250 });
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        copy.drawImage(bitmap, 0, 0);
        return { passes, pixels: copy.getImageData(0, 0, bitmap.width, bitmap.height).data };
    } finally {
        session.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    }
}

it("lays down a 3D scene's depth before its light, with the same picture, unless the GPU draws in tiles", { timeout: 300_000 }, async () => {
    const tiled = await drawn("r3d-scene", "apple"), first = await drawn("r3d-depth-first");
    expect([...tiled.passes]).not.toContain("r3d-depth-first");
    expect(first.pixels).toEqual(tiled.pixels);
});
