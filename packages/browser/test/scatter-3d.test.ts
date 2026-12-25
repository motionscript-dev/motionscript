import { describe, expect, it } from "vitest";
import { resolveScatter3D } from "@motionscript/core";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 96, height: 72 };
const FPS = 10;
const solid = (op: string, more: object) => ({ type: "solid", v: 1, root: "a", nodes: { a: { op, ...more } } });
const glow = (fill: string) => ({ fill, material: { shading: "unlit" } });

describe("scattered copies in a page", () => {
    it("stand in the places the renderer's own test pins in Node", async () => {
        const source = (file: string) => import(/* @vite-ignore */ new URL(`../../renderer/web/src/r3d/${file}`, import.meta.url).href);
        const { place } = await source("scatter.ts") as {
            place(plan: unknown, feet: unknown[], surface: unknown): { sets: { data: Float32Array }[] };
        };
        const { surfaceOf } = await source("scatter-surface.ts") as { surfaceOf(meshes: unknown[]): unknown };
        const cube = Array.from({ length: 6 }, (_, side) => { const axis = side >> 1, sign = side & 1 ? 1 : -1; return [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]].flatMap(([a, b]) => { const p = [0, 0, 0]; p[axis] = sign; p[(axis + 1) % 3] = a! * sign; p[(axis + 2) % 3] = b!; return p; }); }).flat();
        const plan = resolveScatter3D({ density: 60, size: [0.5, 1.5], tilt: 20, clumps: 0.7, spacing: 0, slope: 80, colorVariation: 0.3, colors: ["#4a6b2f", "#7d8f3e"], mask: { noise: 1 } }, [{}] as never);
        const { sets } = place(plan, [{ min: [-0.1, 0, -0.1], max: [0.1, 0.2, 0.1] }], surfaceOf([{ mesh: { type: "buffer", position: cube, computeNormals: true }, at: null }]));
        const hash = sets.flatMap(({ data }) => [...new Uint32Array(data.buffer)]).reduce((h, v) => Math.imul(h ^ v, 0x01000193) >>> 0, 0x811c9dc5);
        expect(hash.toString(16)).toBe("6713197f");
    });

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
            expect(count(first, (r, g, b) => r > 200 && g < 60 && b > 200)).toBeGreaterThan(8);
            expect(count(first, (r, g, b) => g > 200 && r < 60 && b < 60)).toBeGreaterThan(8);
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
