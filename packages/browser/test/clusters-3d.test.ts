import { afterEach, expect, it } from "vitest";
import { Graphics3D, Solid } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 96, height: 96 };
const beads = Array.from({ length: 240 }, (_, i) => ({ position: [(i % 16) - 7.5, Math.floor(i / 16) - 7, 0] as [number, number, number] }));
// Unlit and coarser than is ever drawn: this is about who makes the clusters, and a picture by them has to differ from one without.
const Beads = component3d({
    key: "beads",
    render: (ctx) => ctx.draw(new Graphics3D().instances(Solid.sphere({ radius: 0.45, segments: [120, 60] }).subtract(Solid.box({ width: 0.3, height: 0.3, depth: 2 })), { material: { fill: "red", lighting: { type: "unlit" } }, instances: beads })),
});
const stage = { width: "fill", height: "fill", shadows: false, indirect: false, tone: null, distance: 22, lights: [] };
const document = comp([node("view", "canvas3d", stage, null, 1), node("it", "beads", {}, "view")] as never, [] as never);

const page = globalThis as { MS_CLUSTERS?: number };
afterEach(() => { delete page.MS_CLUSTERS; });

async function still(pixels?: number): Promise<Uint8ClampedArray> {
    if (pixels) page.MS_CLUSTERS = pixels;
    else delete page.MS_CLUSTERS;
    const engine = await createBrowserEngine({ nodes: { beads: Beads } as never });
    const target = window.document.body.appendChild(window.document.createElement("canvas"));
    const session = engine.open({ document, target, viewport: VIEWPORT, fps: 10 });
    try {
        const { bytes } = await session.image({ frame: 0 } as never);
        expect(session.controller.buildErrors).toEqual([]);
        const picture = await createImageBitmap(new Blob([bytes as BlobPart]));
        const ctx = new OffscreenCanvas(96, 96).getContext("2d")!;
        ctx.drawImage(picture, 0, 0);
        return ctx.getImageData(0, 0, 96, 96).data;
    } finally {
        session.dispose();
        engine.dispose();
        target.remove();
    }
}

it("a still waits for the clusters that workers make, and is the same whether the page has them already", { timeout: 300_000 }, async () => {
    const whole = await still();
    const first = await still(6);
    expect(first).not.toEqual(whole);
    expect(await still(6)).toEqual(first);
    const red = (px: Uint8ClampedArray) => { let n = 0; for (let i = 0; i < px.length; i += 4) n += px[i]!; return n / 255; };
    expect(red(whole)).toBeGreaterThan(1000);
    expect(Math.abs(red(first) / red(whole) - 1)).toBeLessThan(0.1);
});

it("workers that share a large mesh make of it what one alone does", { timeout: 120_000 }, async () => {
    const source = (file: string) => import(/* @vite-ignore */ new URL(`../../renderer/web/src/r3d/${file}`, import.meta.url).href);
    const { ClusterWorkers } = await source("clusters.ts") as {
        ClusterWorkers: new (module: () => Promise<WebAssembly.Module>) => { build(mesh: unknown): Promise<Uint32Array | null>; stop(): void };
    };
    const module = WebAssembly.compileStreaming(fetch(new URL("../../renderer/dist/ms_model.wasm", import.meta.url)));
    // Hills of 460,800 triangles: four tiles.
    const side = 481, positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), indices: number[] = [];
    for (let j = 0, i = 0; j < side; j++) for (let k = 0; k < side; k++, i += 3) {
        positions.set([k / 48, Math.sin(k / 30) * Math.cos(j / 41), j / 48], i);
        normals.set([0, 1, 0], i);
        const v = j * side + k;
        if (j + 1 < side && k + 1 < side) indices.push(v, v + side, v + 1, v + 1, v + side, v + side + 1);
    }
    const mesh = { key: "hills", lists: () => [positions.slice(), normals.slice(), new Float32Array(side * side * 2), new Uint32Array(indices)] };
    const cores = Object.getOwnPropertyDescriptor(Navigator.prototype, "hardwareConcurrency")!;
    const made: (Uint32Array | null)[] = [];
    try {
        for (const n of [2, 6]) {
            Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { ...cores, get: () => n });
            const workers = new ClusterWorkers(() => module);
            made.push(await workers.build(mesh));
            workers.stop();
        }
    } finally {
        Object.defineProperty(Navigator.prototype, "hardwareConcurrency", cores);
    }
    expect(made[0]!.length).toBeGreaterThan(indices.length / 3);
    expect(made[1]).toEqual(made[0]);
});
