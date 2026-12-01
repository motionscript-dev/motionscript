import { afterAll, describe, expect, it } from "vitest";
import { Graphics2D } from "@motionscript/core";
import { decodeImage, encodePng, NativeRenderer } from "../index.js";

/**
 * The page's backend and render context, from the renderer's source: vitest
 * compiles it, but this package's Node tsconfig cannot check it, so only the
 * calls made here are typed. They become a public seam with the Node host.
 */
interface Backend {
    attach(renderer: unknown, memory: unknown, width: number, height: number): void;
    sync(doc: unknown): void;
    readPixels(): Promise<Uint8Array>;
}
interface Context {
    readonly doc: unknown;
    execute(callback: () => void): void;
    draw(g: Graphics2D): void;
}
const source = (path: string) => import(/* @vite-ignore */ new URL(`../../../renderer/web/src/${path}`, import.meta.url).href);
const { WgpuBackend } = (await source("backend-wgpu.ts")) as { WgpuBackend: new () => Backend };
const { WgpuRenderContext } = (await source("adapter/context.ts")) as {
    WgpuRenderContext: new (width: number, height: number, measure: () => { width: number; height: number }) => Context;
};

/** A machine with no GPU adapter (CI without lavapipe) skips these, saying so. */
const adapter = (() => {
    try {
        const probe = NativeRenderer.create(1, 1);
        probe.free();
        return true;
    } catch (e) {
        console.warn(`GPU tests skipped: ${(e as Error).message}`);
        return false;
    }
})();

const W = 64;
const H = 32;

/** What the page does per frame: draw into a context, sync its Doc into the backend, read back. */
async function frame(draw: (g: Graphics2D) => Graphics2D): Promise<Uint8Array> {
    const renderer = NativeRenderer.create(W, H);
    const backend = new WgpuBackend();
    backend.attach(renderer, renderer.memory, W, H);
    const ctx = new WgpuRenderContext(W, H, () => ({ width: 0, height: 0 }));
    ctx.execute(() => ctx.draw(draw(new Graphics2D())));
    backend.sync(ctx.doc);
    const px = await backend.readPixels();
    renderer.free();
    return px;
}

const at = (px: Uint8Array, x: number, y: number) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];

describe.skipIf(!adapter)("NativeRenderer under the page's WgpuBackend", () => {
    afterAll(() => NativeRenderer.releaseDevice());

    it("draws a rect covering the stage", async () => {
        const px = await frame((g) => g.rect({ width: W * 2, height: H * 2 }).fill("#ff0000"));
        expect(px.length).toBe(W * H * 4);
        expect(at(px, 0, 0)).toEqual([255, 0, 0, 255]);
        expect(at(px, W - 1, H - 1)).toEqual([255, 0, 0, 255]);
    });

    it("draws an ellipse in the middle and leaves the corners clear", async () => {
        const px = await frame((g) => g.ellipse({ width: 20, height: 20 }).fill("#0000ff"));
        expect(at(px, W / 2, H / 2)).toEqual([0, 0, 255, 255]);
        expect(at(px, 0, 0)).not.toEqual([0, 0, 255, 255]);
    });

    it("reads back pixels that encode to a PNG", async () => {
        const px = await frame((g) => g.rect({ width: W * 2, height: H * 2 }).fill("#00ff00"));
        expect(decodeImage(encodePng(px, W, H))).toMatchObject({ width: W, height: H });
    });

    it("reports its adapter and stats like the WASM renderer", () => {
        const r = NativeRenderer.create(8, 8);
        expect(r.adapter_info()).not.toBe("");
        expect(r.stats().length).toBe(21);
        expect(r.effect_names()).toContain("blur");
        r.free();
        expect(() => r.stats()).toThrow(/freed/);
    });

    it("refuses an image that isn't pixels", () => {
        const r = NativeRenderer.create(8, 8);
        expect(() => r.upload_image(0, {}, false)).toThrow(/pixels/);
        r.upload_image(0, { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }, false);
        r.free();
    });
});
