import { describe, expect, it } from "vitest";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 160, height: 120 };
const FPS = 10;
const solid = (op: string, more: object) => ({ type: "solid", v: 1, root: "a", nodes: { a: { op, ...more } } });
const glow = (fill: string) => ({ fill, material: { shading: "unlit" } });

describe("scattered copies in a page", () => {
    it("stand on what is around them, alike on every seek", { timeout: 300_000 }, async () => {
        const document = project([track("t", {
            ...comp([
                node("view", "canvas3d", { width: "fill", height: "fill", distance: 4, elevation: 35, fov: 40, shadows: true, tone: "none", lights: [{ type: "sun", shadow: true }] }),
                node("block", "box3d", { width: 2, height: 1, depth: 2, fill: "#202020" }, "view"),
                node("grass", "scatter3d", {
                    things: [{ geometry: solid("sphere", { radius: 0.04 }), ...glow("#ff00ff") }, { geometry: solid("box", { width: 0.03, height: 0.25, depth: 0.03 }), ...glow("#00ff00") }],
                    density: 40, wind: 0.8, slope: 10,
                }, "block"),
            ] as never, [], 2),
        })]);
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: { image: {}, video: {}, audio: {}, font: {} } });
        const target = window.document.createElement("canvas");
        Object.assign(target, VIEWPORT);
        window.document.body.append(target);
        const session = engine.open({ document, viewport: VIEWPORT, fps: FPS, target });
        const issues: unknown[] = [];
        const shot = async (frame: number) => {
            const still = await session.image({ frame: { kind: "frame", frame }, onIssue: (issue: unknown) => issues.push(issue) } as never);
            const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
            const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
            copy.drawImage(bitmap, 0, 0);
            return copy.getImageData(0, 0, bitmap.width, bitmap.height).data;
        };
        const count = (px: Uint8ClampedArray, is: (r: number, g: number, b: number) => boolean) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (is(px[i]!, px[i + 1]!, px[i + 2]!)) n++; return n; };
        try {
            const first = await shot(3);
            expect(issues).toEqual([]);
            expect(count(first, (r, g, b) => r > 200 && g < 60 && b > 200)).toBeGreaterThan(20);
            expect(count(first, (r, g, b) => g > 200 && r < 60 && b < 60)).toBeGreaterThan(20);
            const later = await shot(12);
            expect(later).not.toEqual(first);
            expect(await shot(3)).toEqual(first);
        } finally {
            session.dispose();
            engine.dispose();
            target.remove();
        }
    });
});
