import { afterEach, expect, it } from "vitest";
import { Env, Graphics3D, Mat, type AssetManifest, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** The passes that send rays are ones a browser's WebGPU takes. */

const VIEWPORT = { width: 96, height: 54 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

it("a glowing wall behind the camera lights a room in a browser", async () => {
    const wall = (id: string, size: [number, number, number], position: [number, number, number], more = {}) =>
        node(id, "box3d", { width: size[0], height: size[1], depth: size[2], position, fill: "#ffffff", ...more }, "view");
    const room = comp([
        node("view", "canvas3d", { width: "fill", height: "fill", orbit: 90, elevation: 0, distance: 1.8, fov: 60, environment: null, indirect: { rays: true }, post: [{ type: "ssr", rays: true }] }, null, 1),
        wall("floor", [4.4, 0.2, 4.4], [0, -2.1, 0], { metalness: 1, roughness: 0 }), wall("ceiling", [4.4, 0.2, 4.4], [0, 2.1, 0]),
        wall("left", [0.2, 4.2, 4.2], [-2.1, 0, 0]), wall("right", [0.2, 4.2, 4.2], [2.1, 0, 0]),
        wall("back", [4.2, 4.2, 0.2], [0, 0, -2.1]), wall("front", [4.2, 4.2, 0.2], [0, 0, 2.1], { fill: "#000000", emission: "#ff0000" }),
    ] as never, [], 0.1);
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST });
    const canvas = Object.assign(document.createElement("canvas"), VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: room, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
    expect(issues).toEqual([]);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(bitmap, 0, 0);
    const [r, g] = c.getImageData(bitmap.width / 2, bitmap.height / 2, 1, 1).data;
    expect(r).toBeGreaterThan(80);
    expect(g).toBeLessThan(r! / 2);
    // The floor mirrors it.
    expect(c.getImageData(bitmap.width / 2, bitmap.height - 2, 1, 1).data[0]).toBeGreaterThan(80);
}, 60_000);

it("a room is as bright through a longer lens and from nearer by in a browser", async () => {
    const wall = Mat.lit({ fill: "#d8d4cc", roughness: 0.9 });
    // So rough a floor sends its reflections all over the room, which takes more spots than there is room for.
    const floor = Mat.shader(`fn surface(in: SurfaceIn) -> Surface {
      var s = new_surface(in);
      s.color = vec3f(0.35, 0.2, 0.1); s.roughness = 0.2;
      s.normal = normalize(s.normal + (vec3f(noise3(in.world * 90.0), 0.0, noise3(in.world * 90.0 + 7.0)) - vec3f(0.5, 0.0, 0.5)) * 0.5);
      return s;
    }`);
    const room = component3d({
        key: "room",
        render: (ctx) => ctx.draw(new Graphics3D()
            .box({ width: 5.4, height: 0.2, depth: 6.4, position: [0, -0.1, 0], material: floor }).box({ width: 5.4, height: 0.2, depth: 6.4, position: [0, 2.7, 0], material: wall })
            .box({ width: 5.4, height: 2.6, depth: 0.2, position: [0, 1.3, -3.1], material: wall }).box({ width: 5.4, height: 2.6, depth: 0.2, position: [0, 1.3, 3.1], material: wall })
            .box({ width: 0.2, height: 2.6, depth: 6, position: [2.6, 1.3, 0], material: wall })
            .box({ width: 0.2, height: 0.7, depth: 6, position: [-2.6, 0.35, 0], material: wall }).box({ width: 0.2, height: 0.4, depth: 6, position: [-2.6, 2.4, 0], material: wall })
            .box({ width: 0.2, height: 1.5, depth: 1.3, position: [-2.6, 1.45, -2.35], material: wall }).box({ width: 0.2, height: 1.5, depth: 3.2, position: [-2.6, 1.45, 1.4], material: wall })),
    });
    const sky = Env.shader("fn sky(dir: vec3f) -> vec3f { return mix(vec3f(1.1, 1.3, 0.6), vec3f(3.0, 4.0, 6.0), smoothstep(-0.1, 0.1, dir.y)); }");
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST, nodes: { room: room as unknown as NodeConstructor } });
    cleanup.push(() => engine.dispose());
    const seen: number[] = [];
    for (const [distance, fov] of [[4, 46], [4, 36], [4, 24], [2.5, 46]]) {
        const document_ = comp([
            node("view", "canvas3d", { width: "fill", height: "fill", fill: [], orbit: 90, elevation: 7, distance, fov, target: [0.6, 0.55, -3], tone: null, environment: sky, indirect: { rays: true }, post: [{ type: "ssr", rays: true }] }, null, 1),
            node("it", "room", {}, "view"),
        ] as never, [], 0.1);
        const canvas = Object.assign(document.createElement("canvas"), VIEWPORT);
        document.body.appendChild(canvas);
        const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
        const issues: RenderIssue[] = [];
        const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        c.drawImage(bitmap, 0, 0);
        const px = c.getImageData(bitmap.width / 2 - 3, bitmap.height / 2 - 3, 6, 6).data;
        seen.push(px.reduce((sum, v, i) => (i % 4 === 1 ? sum + v / 36 : sum), 0));
        expect(issues).toEqual([]);
        session.dispose();
        canvas.remove();
    }
    expect(Math.min(...seen)).toBeGreaterThan(40);
    expect(Math.max(...seen) - Math.min(...seen), seen.map((v) => v.toFixed(1)).join(" ")).toBeLessThan(8);
}, 120_000);
