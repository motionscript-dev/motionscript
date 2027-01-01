import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasSource } from "mediabunny";
import type { AssetManifest, CompositionDocument } from "@motionscript/core";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** A 3D stage with `antialias: false` shows one place a pixel, in a still and in what an export averages down. */

const VIEWPORT = { width: 128, height: 72 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const FILLS = ["#ff0000", "#00ff00", "#0000ff", "#ffff00"];
const cleanup: Array<() => void> = [];
afterEach(() => {
    vi.restoreAllMocks();
    while (cleanup.length) cleanup.pop()!();
});

const stage = (antialias: boolean) => comp([
    node("view", "canvas3d", { ...VIEWPORT, fill: "#000000", orbit: 25, elevation: 18, distance: 7, fov: 40, tone: null, environment: null, ground: false, lighting: { type: "unlit" }, antialias }, null, 0),
    ...FILLS.map((fill, i) => node(`b${i}`, "box3d", { x: (i - 1.5) * 1.1, width: 0.06 + i * 0.25, height: 2.6, depth: 0.3, rotationZ: 7 + i * 9, fill }, "view", i)),
] as never, [], 0.2) as CompositionDocument;

const pixels = (source: CanvasImageSource & { width: number; height: number }): ImageData => {
    const ctx = new OffscreenCanvas(source.width, source.height).getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(source, 0, 0);
    return ctx.getImageData(0, 0, source.width, source.height);
};
const colours = ({ data }: ImageData) => [...new Set(Array.from({ length: data.length / 4 }, (_, i) => `#${[...data.subarray(i * 4, i * 4 + 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`))].sort();

async function open(antialias: boolean) {
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: stage(antialias), viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    return session;
}

describe("a 3D stage without antialiasing, in a browser", () => {
    for (const scale of [1, 0.5]) {
        it(`is the same in a still and in an export, at ${scale} of its size`, async () => {
            const session = await open(false);
            const { bytes } = await session.image({ frame: { kind: "frame", frame: 0 }, scale } as never);
            const still = pixels(await createImageBitmap(new Blob([bytes as BlobPart])));
            expect(colours(still)).toEqual(["#000000", ...FILLS].sort());

            const drawn: ImageData[] = [];
            vi.spyOn(CanvasSource.prototype, "add").mockImplementation(async function (this: CanvasSource) {
                drawn.push(pixels((this as unknown as { _canvas: HTMLCanvasElement })._canvas));
            });
            await session.export({ scale, encode: { format: "webm", video: { codec: "vp9", hardwareAcceleration: "prefer-software" } } } as never).catch(() => undefined);
            const [frame] = drawn;
            expect(frame!.width).toBe(still.width * 2);
            const of = (from: ImageData, x: number, y: number) => new DataView(from.data.buffer).getUint32((y * from.width + x) * 4);
            let other = 0;
            for (let y = 0; y < frame!.height; y++) for (let x = 0; x < frame!.width; x++) if (of(frame!, x, y) !== of(still, x >> 1, y >> 1)) other++;
            expect(other).toBe(0);
        });
    }

    it("blends its edges where it is on", async () => {
        const { bytes } = await (await open(true)).image({ frame: { kind: "frame", frame: 0 } } as never);
        expect(colours(pixels(await createImageBitmap(new Blob([bytes as BlobPart])))).length).toBeGreaterThan(20);
    });
});
