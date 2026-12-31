import { afterEach, describe, expect, it } from "vitest";
import type { CompositionDocument, RenderIssue } from "@motionscript/core";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";
import { imageManifest, serve, stripesPng } from "./media.fixtures";

/** A picture that 3D has let go of the original of, read by 2D after. */

const SRC = "stripes.png";
const VIEWPORT = { width: 160, height: 96 };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

/** What textures of `width` x `height` with smaller levels are alive, counted from now on. */
function alive(width: number, height: number): () => number {
    const proto = GPUDevice.prototype, make = proto.createTexture;
    let n = 0;
    proto.createTexture = function (this: GPUDevice, d: GPUTextureDescriptor) {
        const t = make.call(this, d), [w, h] = Symbol.iterator in d.size ? [...(d.size as number[])] : [(d.size as GPUExtent3DDict).width, (d.size as GPUExtent3DDict).height];
        if (w === width && h === height && (d.mipLevelCount ?? 1) > 1) {
            n++;
            const destroy = t.destroy;
            let gone = false;
            t.destroy = function () { if (!gone) n--; gone = true; return destroy.call(t); };
        }
        return t;
    } as typeof make;
    cleanup.push(() => { proto.createTexture = make; });
    return () => n;
}

/** The picture on a plane for half a second, and in 2D after. */
const clip = (solid = true, flat = true): CompositionDocument => comp([
    ...(solid ? [
        { ...node("view", "canvas3d", { width: "fill", height: "fill", fill: "#000000", tone: null, environment: null, indirect: false }), endAt: 0.5 },
        { ...node("card", "mesh3d", { geometry: { type: "solid", v: 1, root: "a", nodes: { a: { op: "box", width: 2, height: 2, depth: 2 } } }, fill: SRC, material: { lighting: { type: "unlit" } } }, "view"), endAt: 0.5 },
    ] : []),
    ...(flat ? [{ ...node("flat", "rect", { width: "fill", height: "fill", fill: { type: "image", src: SRC } }), startAt: 0.5 }] : []),
] as never, [], 1);

async function open(document_: CompositionDocument) {
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: imageManifest({ [SRC]: { width: 256, height: 256 } }) });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    return async (frame: number) => {
        const issues: RenderIssue[] = [];
        const still = await session.image({ frame: { kind: "frame", frame }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        expect(issues).toEqual([]);
        const context = new OffscreenCanvas(VIEWPORT.width, VIEWPORT.height).getContext("2d", { willReadFrequently: true })!;
        context.drawImage(await createImageBitmap(new Blob([still.bytes as BlobPart])), 0, 0);
        return context.getImageData(0, 0, VIEWPORT.width, VIEWPORT.height).data;
    };
}

describe("a picture 3D had first", () => {
    it("is on the GPU once, and in 2D what it is without 3D", async () => {
        serve({ [SRC]: await stripesPng(256, 32) });
        const plain = await (await open(clip(false)))(7);
        const count = alive(256, 256), solid = await (await open(clip(true, false)))(1);
        expect(solid.some((v, i) => i % 4 < 3 && v > 100)).toBe(true);
        expect(count()).toBe(1);
        const draw = await open(clip());
        for (const at of [1, 7, 1, 7]) expect(await draw(at), `frame ${at}`).toEqual(at === 1 ? solid : plain);
    }, 120_000);
});
