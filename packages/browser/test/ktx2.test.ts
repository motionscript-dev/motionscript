import { afterEach, expect, it } from "vitest";
import type { CompositionDocument, RenderIssue } from "@motionscript/core";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";
import { imageManifest, serve } from "./media.fixtures";

/** 8 × 8 px in four blocks: red, green, blue at half, white. Made by `ktx2Of` in the renderer's tests. */
const FOUR = "q0tUWCAyMLsNChoKAAAAAAEAAAAIAAAACAAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAaAAAACwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACgAAAAAAAAAEAAAAAAAAAAQAAAAAAAAAAsAAAAAAAAAAIAKACmAQIAAwMAABAAAAAAAAAAAAB/AwAAAAAAAAAA/////wAAAAAAAAAAAAAAAPcfAOAfAAAAAAAAAAAAAAAX4B/gHwAAAAAAAAAAAAAAFwDgHxAAAAAAAAAAAAAAAPf///8fAAAAAAAAAAAAAAA=";

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

it("draws a KTX2 picture as any other, its first row at the top", async () => {
    const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], WHITE = [255, 255, 255, 255], size = { width: 64, height: 64 };
    serve({ "four.ktx2": new Blob([Uint8Array.from(atob(FOUR), (c) => c.charCodeAt(0))]) });
    const document_ = comp([
        node("back", "rect", { width: "fill", height: "fill", fill: "#000000" }),
        node("flat", "rect", { width: "fill", height: "fill", fill: { type: "image", src: "four.ktx2" } }),
    ] as never, [], 1) as CompositionDocument;
    const engine = await createBrowserEngine({ viewport: size, fps: 10, manifest: imageManifest({ "four.ktx2": { width: 8, height: 8 } }) });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, size);
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: size, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    expect(issues).toEqual([]);
    const context = new OffscreenCanvas(64, 64).getContext("2d")!;
    context.drawImage(await createImageBitmap(new Blob([still.bytes as BlobPart])), 0, 0);
    const at = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)];
    expect([at(8, 8), at(56, 8), at(56, 56)]).toEqual([RED.slice(0, 3), GREEN.slice(0, 3), WHITE.slice(0, 3)]);
    expect(Math.abs(at(8, 56)[2]! - 128)).toBeLessThan(3);
});
