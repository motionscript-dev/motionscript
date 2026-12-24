// Per-frame cost of a 3D scene, drawn by the native renderer on this machine's GPU.
//
//     tsx scripts/bench-3d.ts [scene ...] [--samples 40] [--rounds 3] [--json out/bench-3d.json]
//
// The renderer has no GPU timestamps, so a sample is wall time on the thread: the scene's 3D pass is marked
// dirty again (`set_scene3d`, not timed), then `read_pixels` is timed, which records and submits the 3D pass and
// the 2D composite, waits for the GPU and copies the frame back. `2D + readback` is the same call with the 3D
// picture already drawn; the difference is roughly what the 3D costs. Not included: building the frame from the
// document, decoding the scene, PNG or video encoding.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServerEngine } from '@motionscript/server';
import type { CompositionDocument, ProjectDocument } from '@motionscript/core';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The same file `@motionscript/server` loads, so the prototype patched here is the one it draws with. */
const { NativeRenderer } = await import(pathToFileURL(path.join(pkgRoot, '..', 'renderer-native', 'dist', 'index.js')).href) as {
    NativeRenderer: { prototype: Renderer };
};

interface Renderer {
    set_scene3d(id: number, width: number, height: number, words: Uint32Array | number[]): void;
    read_pixels(): Promise<Uint8Array>;
    adapter_info(): string;
}

const WARMUP = 10;
const SIZES = [{ label: '1920×1080', scale: 2 }, { label: '3840×2160', scale: 4 }];
const FRAME = 29;

const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv.splice(at, 2)[1]! : fallback;
};
const samples = Number(option('--samples', '40'));
const rounds = Number(option('--rounds', '3'));
const json = option('--json', '');
const scenes = argv.length > 0 ? argv : ['view3d-basic', 'real-product', 'real-room', 'real-outdoor', 'real-organic'];

const set = NativeRenderer.prototype.set_scene3d;
const read = NativeRenderer.prototype.read_pixels;
const drawn = new Map<number, Parameters<Renderer['set_scene3d']>>();
let timed: { full: number[]; cached: number[]; buffers: string; adapter: string } | undefined;

NativeRenderer.prototype.set_scene3d = function (this: Renderer, id, width, height, words) {
    const copy = Uint32Array.from(words);
    drawn.set(id, [id, width, height, copy]);
    set.call(this, id, width, height, copy);
};
NativeRenderer.prototype.read_pixels = async function (this: Renderer) {
    if (!timed) return read.call(this);
    if (drawn.size === 0) throw new Error('no 3D scene was set: nothing to time');
    timed.adapter = this.adapter_info();
    timed.buffers = [...drawn.values()].map(([, w, h]) => `${w}×${h}`).join(', ');
    let pixels!: Uint8Array;
    // Alternated, so both kinds of sample run at the same GPU clock.
    for (let i = 0; i < WARMUP + samples; i++) {
        for (const scene of drawn.values()) set.apply(this, scene);
        const full = performance.now();
        pixels = await read.call(this);
        const cached = performance.now();
        pixels = await read.call(this);
        if (i < WARMUP) continue;
        timed.full.push(cached - full);
        timed.cached.push(performance.now() - cached);
    }
    return pixels;
};

const { catalog } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'scenes', 'catalog.ts')).href) as {
    catalog: Array<{ id: string; load: () => Promise<{ default: CompositionDocument }> }>;
};
const { projectOf } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'project.ts')).href) as {
    projectOf: (id: string, clip: CompositionDocument) => ProjectDocument;
};
const engine = createServerEngine({
    projectRoot: pkgRoot,
    assetsDir: path.join(pkgRoot, 'public'),
    manifest: { image: {}, video: {}, audio: {}, font: {} },
    softwareRender: process.env.MS_E2E_GPU !== '1',
    onMessage: ({ type, text }) => { if (type === 'error') throw new Error(text); },
});

/** A canvas caps its 3D buffer at twice its layout size, which would draw 4K at 1080p and scale it up. */
function uncapped(clip: CompositionDocument): CompositionDocument {
    const copy = structuredClone(clip) as unknown as { nodes: Array<{ type: string; props: Record<string, unknown> }> };
    for (const node of copy.nodes) if (node.type === 'canvas3d') node.props.maxPixelRatio = 4;
    return copy as unknown as CompositionDocument;
}

const results = new Map<string, { full: number[][]; cached: number[][]; buffers: string; adapter: string }>();
try {
    // Rounds go through every scene in turn, so heat and background load fall on all of them alike.
    for (let round = 0; round < rounds; round++) {
        for (const id of scenes) {
            const entry = catalog.find((c) => c.id === id);
            if (!entry) throw new Error(`${id} is not in the catalog`);
            const document = projectOf(id, uncapped((await entry.load()).default));
            for (const size of SIZES) {
                drawn.clear();
                timed = { full: [], cached: [], buffers: '', adapter: '' };
                await engine.renderImage({ document, frame: FRAME, scale: size.scale, format: 'png' });
                const key = `${id} ${size.label}`;
                const total = results.get(key) ?? { full: [], cached: [], buffers: timed.buffers, adapter: timed.adapter };
                total.full.push(timed.full);
                total.cached.push(timed.cached);
                results.set(key, total);
                console.log(`round ${round + 1} ${key}: ${median(timed.full).toFixed(1)} ms`);
                timed = undefined;
            }
        }
    }
} finally {
    await engine.close();
}

function quantile(values: number[], q: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}
function median(values: number[]): number {
    return quantile(values, 0.5);
}

const rows = [...results].map(([key, r]) => {
    const perRound = r.full.map(median);
    return {
        scene: key,
        buffer: r.buffers,
        frameMs: median(r.full.flat()),
        roundMinMs: Math.min(...perRound),
        roundMaxMs: Math.max(...perRound),
        p95Ms: quantile(r.full.flat(), 0.95),
        cachedMs: median(r.cached.flat()),
    };
});
const machine = { cpu: os.cpus()[0]?.model, platform: `${process.platform} ${os.release()}`, adapter: [...results.values()][0]?.adapter };
console.log(`\n${JSON.stringify(machine)}\n`);
console.log('| Scene | 3D buffer | Frame, median | Round medians | p95 | 2D + readback | 3D |');
console.log('|---|---|---|---|---|---|---|');
for (const row of rows) {
    console.log(`| ${row.scene} | ${row.buffer} | ${row.frameMs.toFixed(1)} | ${row.roundMinMs.toFixed(1)}–${row.roundMaxMs.toFixed(1)} | ${row.p95Ms.toFixed(1)} | ${row.cachedMs.toFixed(1)} | ${(row.frameMs - row.cachedMs).toFixed(1)} |`);
}
if (json) fs.writeFileSync(path.resolve(json), JSON.stringify({ machine, samples, rounds, frame: FRAME, rows }, null, 2));
