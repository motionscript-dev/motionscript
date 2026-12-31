import { afterEach, describe, expect, it } from "vitest";
import { BufferSource, EncodedPacketSink, Input, WEBM } from "mediabunny";
import type { AssetManifest, ProjectDocument } from "@motionscript/core";
import { comp, node, project, still, track } from "./document.fixtures";
import { FPS, render } from "./export-video.fixtures";
import { near, serve, type RGBA } from "./media.fixtures";
import { setAssetByteSource } from "../src/asset-bytes";
import { StillRenderer } from "../src/still";
import { i420a, seeThroughSamples } from "../src/see-through";
import { loadRenderer } from "../src/renderer";
import { exportVideoParallel } from "../src/parallel/export-parallel";
import { localLane } from "../src/parallel/lanes";

/** What a document leaves see-through stays so in a WebM and a PNG that are asked to, and in a video a node shows. */

afterEach(() => setAssetByteSource(null));

const VIEWPORT = { width: 128, height: 64 };
const RED: RGBA = [255, 0, 0, 255], NOTHING = 0;

/** The left half red, a strip of half a blue at the right, nothing between them. */
const parts = () => still(
    node("red", "rect", { width: 64, height: 64, x: -32, fill: "#ff0000" }),
    node("blue", "rect", { width: 32, height: 64, x: 48, fill: "#0000ff", opacity: 0.5 }),
);
const document = (frames = 3): ProjectDocument => project([track("t", parts(), { duration: frames / FPS })], { fps: FPS, viewport: VIEWPORT });

const pixels = (source: CanvasImageSource) => {
    const canvas = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(source, 0, 0);
    return (x: number) => [...ctx.getImageData(x, 32, 1, 1).data] as RGBA;
};

async function samples(bytes: Uint8Array, start = 0): Promise<{ timestamp: number; at: (x: number) => RGBA }[]> {
    const input = new Input({ source: new BufferSource(bytes), formats: [WEBM] });
    const video = (await input.getPrimaryVideoTrack())!;
    const out = [];
    for await (const sample of seeThroughSamples(video, new EncodedPacketSink(video), start)) {
        out.push({ timestamp: sample.timestamp, at: pixels(await sample.image() as ImageBitmap) });
        sample.close();
    }
    return out;
}
const frames = async (bytes: Uint8Array) => (await samples(bytes)).map(({ at }) => at);

function expectParts(at: (x: number) => RGBA): void {
    expect(near(at(20), RED, 10), `red ${at(20)}`).toBe(true);
    expect(at(80)[3], `nothing ${at(80)}`).toBeLessThan(6);
    expect(near(at(112), [0, 0, 255, 128], 12), `blue ${at(112)}`).toBe(true);
}

describe("a see-through export", () => {
    it("is a WebM whose every frame has its alpha", async () => {
        const drawn = await frames(await render({ document: document(), transparent: true, supersample: 2 }));
        expect(drawn).toHaveLength(3);
        drawn.forEach(expectParts);
    });

    it("is read from the frame showing at a time on", async () => {
        const read = await samples(await render({ document: document(15), transparent: true }), 1.15);
        expect(read.map(({ timestamp }) => Math.round(timestamp * 10))).toEqual([11, 12, 13, 14]);
        read.forEach(({ at }) => expectParts(at));
    });

    it("gives a pixel nothing is on the colour beside it", () => {
        const [w, h] = [4, 2], rgba = new Uint8ClampedArray(w * h * 4);
        for (const i of [0, 4]) rgba.set([255, 255, 255, 255], i * 4);
        const planes = i420a(rgba, w, h);
        expect([...planes.subarray(0, 8)]).toEqual(Array(8).fill(235));
        expect([...planes.subarray(8, 12)]).toEqual([128, 128, 128, 128]);
        expect([...planes.subarray(12)]).toEqual([255, 0, 0, 0, 255, 0, 0, 0]);
    });

    it("keeps it over the joins of a parallel one", async () => {
        const bytes = await exportVideoParallel({
            document: document(20), transparent: true, supersample: 1, chunkSeconds: 1, lanes: [localLane({})],
            video: { codec: "vp9", hardwareAcceleration: "prefer-software" },
        });
        const drawn = await frames(bytes as Uint8Array);
        expect(drawn).toHaveLength(20);
        [drawn[0], drawn[9], drawn[10], drawn[19]].forEach((at) => expectParts(at!));
    });

    it("has black behind it unless asked, and is refused as an MP4", async () => {
        const [first] = await frames(await render({ document: document(1), format: "webm" }));
        expect(near(first!(80), [0, 0, 0, 255])).toBe(true);
        await expect(render({ document: document(1), transparent: true, format: "mp4" })).rejects.toThrow(/webm/i);
    });

    it("is what a video node shows, with what is behind it", async () => {
        const bytes = await render({ document: document(10), transparent: true });
        const src = "clear.webm";
        serve({ [src]: new Blob([bytes as BlobPart], { type: "video/webm" }) });
        const manifest: AssetManifest = { image: {}, audio: {}, font: {}, video: { [src]: { src, ...VIEWPORT, duration: 1, sizeBytes: bytes.length } } };
        const over = comp([
            node("behind", "rect", { width: "fill", height: "fill", fill: "#00ff00" }),
            node("v", "video", { src, fit: "fill", width: "fill", height: "fill" }),
        ], [], 0.5);
        const [, at] = await frames(await render({ document: project([track("t", over)], { fps: FPS, viewport: VIEWPORT }), manifest, format: "webm", includeAudio: false }));
        expect(near(at!(20), RED, 14), `${at!(20)}`).toBe(true);
        expect(near(at!(80), [0, 255, 0, 255], 14), `${at!(80)}`).toBe(true);
        expect(near(at!(112), [0, 127, 128, 255], 16), `${at!(112)}`).toBe(true);
    });
});

describe("a see-through still", () => {
    it("has its alpha, and black behind the next one that does not ask", async () => {
        const renderer = new StillRenderer(await loadRenderer({}), { viewport: VIEWPORT, fps: FPS });
        try {
            const drawn = async (transparent?: boolean) => {
                await renderer.render(document(1), { transparent });
                return pixels(await createImageBitmap(await renderer.toBlob()));
            };
            expectParts(await drawn(true));
            expect((await drawn())(80)).toEqual([0, 0, 0, 255]);
            expect((await drawn(true))(80)[3]).toBe(NOTHING);
        } finally {
            renderer.dispose();
        }
    });
});
