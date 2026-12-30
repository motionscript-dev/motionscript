// Per-frame cost of a 3D scene, drawn by the native renderer on this machine's GPU.
//
//     tsx scripts/bench-3d.ts [scene ...] [--samples 40] [--rounds 3] [--json out/bench-3d.json]
//         [--shadows off|low|medium|high]   # in place of the scene's own
//         [--indirect 'false']              # the same, as JSON: true, or '{"bounce":0}' for occlusion alone
//         [--sizes 1080,2160]
//
// GPU: the 3D scene's own passes, by the timestamps the GPU writes around each (this script turns them on with
// `MS_GPU_TIMERS=1`; an adapter without timestamp queries reports none). A tile-based GPU runs one pass's vertices
// beside another's pixels, so a pass is charged from where the one before it ended, and the parts add up to the
// whole, first pass begun to last pass ended.
//
// Wall: the scene's 3D pass is marked dirty again (`set_scene3d`, not timed), then `read_pixels` is timed, which
// records and submits the 3D pass and the 2D composite, waits for the GPU and copies the frame back. `2D + readback`
// is the same call with the 3D picture already drawn; the difference is roughly what the 3D costs. Not included:
// building the frame from the document, decoding the scene, PNG or video encoding.
//
// A GPU clocks down under a light load, so the faster of two builds can read the slower. Before each sample a second
// renderer therefore draws a heavy scene, untimed, which holds the clock up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { createServerEngine as CreateServerEngine } from '@motionscript/server';
import type { CompositionDocument, ProjectDocument } from '@motionscript/core';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Read when the GPU device is made, so before the renderer loads.
process.env.MS_GPU_TIMERS = '1';
const { createServerEngine } = await import('@motionscript/server') as { createServerEngine: typeof CreateServerEngine };
/** The same file `@motionscript/server` loads, so the prototype patched here is the one it draws with. */
const { NativeRenderer } = await import(pathToFileURL(path.join(pkgRoot, '..', 'renderer-native', 'dist', 'index.js')).href) as {
    NativeRenderer: { prototype: Renderer };
};

interface Renderer {
    set_scene3d(id: number, width: number, height: number, words: Uint32Array | number[]): void;
    read_pixels(): Promise<Uint8Array>;
    adapter_info(): string;
    stats(): Float64Array;
    scene3d_times(id: number): Array<{ pass: string; startMs: number; endMs: number }>;
}

const WARMUP = 10;
const FRAME = 29;
const HEAVY = { id: 'real-product', scale: 4 };

const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv.splice(at, 2)[1]! : fallback;
};
const samples = Number(option('--samples', '40'));
const rounds = Number(option('--rounds', '3'));
const json = option('--json', '');
const shadows = option('--shadows', '');
const indirect = option('--indirect', '');
const SIZES = option('--sizes', '1080,2160').split(',').map((lines) => ({ label: `${(Number(lines) * 16) / 9}×${lines}`, scale: Number(lines) / 540 }));
const scenes = argv.length > 0 ? argv : ['view3d-basic', 'real-product', 'real-room', 'real-outdoor', 'real-organic', 'many-trees'];

const set = NativeRenderer.prototype.set_scene3d;
const read = NativeRenderer.prototype.read_pixels;
const drawn = new Map<number, Parameters<Renderer['set_scene3d']>>();
/** Each sample's milliseconds by pass, and how many passes went by that name. */
type Passes = Array<Map<string, { ms: number; count: number }>>;
/** What holds the clock up. */
let heavy: { renderer: Renderer; scenes: Array<Parameters<Renderer['set_scene3d']>> } | undefined;
let timed: { full: number[]; cached: number[]; passes: Passes; buffers: string; adapter: string; targets: number } | undefined;

NativeRenderer.prototype.set_scene3d = function (this: Renderer, id, width, height, words) {
    const copy = Uint32Array.from(words);
    drawn.set(id, [id, width, height, copy]);
    set.call(this, id, width, height, copy);
};
NativeRenderer.prototype.read_pixels = async function (this: Renderer) {
    if (!timed) {
        heavy ??= { renderer: this, scenes: [...drawn.values()] };
        return read.call(this);
    }
    if (drawn.size === 0) throw new Error('no 3D scene was set: nothing to time');
    timed.adapter = this.adapter_info();
    timed.buffers = [...drawn.values()].map(([, w, h]) => `${w}×${h}`).join(', ');
    let pixels!: Uint8Array;
    const hold = async () => {
        for (const scene of heavy!.scenes) set.apply(heavy!.renderer, scene);
        await read.call(heavy!.renderer);
    };
    for (let i = 0; i < WARMUP + samples; i++) {
        await hold();
        for (const scene of drawn.values()) set.apply(this, scene);
        const full = performance.now();
        pixels = await read.call(this);
        const fullMs = performance.now() - full;
        const passes = charged([...drawn.keys()].map((id) => this.scene3d_times(id)));
        const cached = performance.now();
        pixels = await read.call(this);
        if (i < WARMUP) continue;
        timed.full.push(fullMs);
        timed.cached.push(performance.now() - cached);
        timed.passes.push(passes);
        // `targets3dMiB`; an older build has none.
        timed.targets = this.stats()[24] ?? NaN;
    }
    return pixels;
};

function charged(scenes: Array<ReturnType<Renderer['scene3d_times']>>): Passes[number] {
    const total: Passes[number] = new Map();
    for (const scene of scenes) {
        let done = 0;
        for (const { pass, startMs, endMs } of [...scene].sort((a, b) => a.endMs - b.endMs)) {
            const entry = total.get(pass) ?? { ms: 0, count: 0 };
            entry.ms += endMs - Math.max(startMs, done);
            entry.count++;
            total.set(pass, entry);
            done = endMs;
        }
    }
    return total;
}

const { catalog } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'scenes', 'catalog.ts')).href) as {
    catalog: Array<{ id: string; load: () => Promise<{ default: CompositionDocument }> }>;
};
const { projectOf } = await import(pathToFileURL(path.join(pkgRoot, 'src', 'project.ts')).href) as {
    projectOf: (id: string, clip: CompositionDocument) => ProjectDocument;
};
const newEngine = () => createServerEngine({
    projectRoot: pkgRoot,
    assetsDir: path.join(pkgRoot, 'public'),
    manifest: { image: {}, video: {}, audio: {}, font: {} },
    softwareRender: process.env.MS_E2E_GPU !== '1',
    onMessage: ({ type, text }) => { if (type === 'error') throw new Error(text); },
});
const engine = newEngine();
const holder = newEngine();

/** A canvas caps its 3D buffer at twice its layout size, which would draw 4K at 1080p and scale it up. */
function uncapped(clip: CompositionDocument): CompositionDocument {
    const copy = structuredClone(clip) as unknown as { nodes: Array<{ type: string; props: Record<string, unknown> }> };
    for (const node of copy.nodes) if (node.type === 'canvas3d') {
        node.props.maxPixelRatio = 4;
        if (shadows) node.props.shadows = shadows === 'off' ? false : shadows;
        if (indirect) node.props.indirect = JSON.parse(indirect) as unknown;
    }
    return copy as unknown as CompositionDocument;
}

async function documentOf(id: string): Promise<ProjectDocument> {
    const entry = catalog.find((c) => c.id === id);
    if (!entry) throw new Error(`${id} is not in the catalog`);
    return projectOf(id, uncapped((await entry.load()).default));
}

const results = new Map<string, { full: number[][]; cached: number[][]; passes: Passes[]; buffers: string; adapter: string }>();
try {
    await holder.renderImage({ document: await documentOf(HEAVY.id), frame: FRAME, scale: HEAVY.scale, format: 'png', sampling: { samples: 1 } });
    // Rounds go through every scene in turn, so heat and background load fall on all of them alike.
    for (let round = 0; round < rounds; round++) {
        for (const id of scenes) {
            const document = await documentOf(id);
            for (const size of SIZES) {
                drawn.clear();
                timed = { full: [], cached: [], passes: [], buffers: '', adapter: '', targets: NaN };
                await engine.renderImage({ document, frame: FRAME, scale: size.scale, format: 'png', sampling: { samples: 1 } });
                const key = `${id} ${size.label}`;
                const total = results.get(key) ?? { full: [], cached: [], passes: [], buffers: timed.buffers, adapter: timed.adapter };
                total.full.push(timed.full);
                total.cached.push(timed.cached);
                total.passes.push(timed.passes);
                results.set(key, total);
                console.log(`round ${round + 1} ${key}: GPU ${median(timed.passes.map(whole)).toFixed(2)} ms, wall ${median(timed.full).toFixed(1)} ms, targets ${timed.targets.toFixed(0)} MiB`);
                timed = undefined;
            }
        }
    }
} finally {
    await engine.close();
    await holder.close();
}

function quantile(values: number[], q: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}
function whole(sample: Passes[number]): number {
    return [...sample.values()].reduce((sum, p) => sum + p.ms, 0);
}
function median(values: number[]): number {
    return quantile(values, 0.5);
}

const rows = [...results].map(([key, r]) => {
    const perRound = r.full.map(median);
    const gpuPerRound = r.passes.map((round) => median(round.map(whole)));
    const all = r.passes.flat();
    const names = [...new Set(all.flatMap((s) => [...s.keys()]))];
    return {
        scene: key,
        buffer: r.buffers,
        gpuMs: median(all.map(whole)),
        gpuRoundMinMs: Math.min(...gpuPerRound),
        gpuRoundMaxMs: Math.max(...gpuPerRound),
        passes: names.map((pass) => ({ pass, count: all[0]!.get(pass)?.count ?? 0, ms: median(all.map((s) => s.get(pass)?.ms ?? 0)) })),
        frameMs: median(r.full.flat()),
        roundMinMs: Math.min(...perRound),
        roundMaxMs: Math.max(...perRound),
        p95Ms: quantile(r.full.flat(), 0.95),
        cachedMs: median(r.cached.flat()),
    };
});
const machine = { cpu: os.cpus()[0]?.model, platform: `${process.platform} ${os.release()}`, adapter: [...results.values()][0]?.adapter };
console.log(`\n${JSON.stringify(machine)}\n`);
console.log('| Scene | 3D buffer | GPU, median | Round medians | Wall, median | Round medians | p95 | 2D + readback | Wall, 3D |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const row of rows) {
    console.log(`| ${row.scene} | ${row.buffer} | ${row.gpuMs.toFixed(2)} | ${row.gpuRoundMinMs.toFixed(2)}–${row.gpuRoundMaxMs.toFixed(2)} | ${row.frameMs.toFixed(1)} | ${row.roundMinMs.toFixed(1)}–${row.roundMaxMs.toFixed(1)} | ${row.p95Ms.toFixed(1)} | ${row.cachedMs.toFixed(1)} | ${(row.frameMs - row.cachedMs).toFixed(1)} |`);
}
for (const row of rows) {
    console.log(`\n${row.scene}: ${[...row.passes].sort((a, b) => b.ms - a.ms).map((p) => `${p.pass}${p.count > 1 ? `×${p.count}` : ''} ${p.ms.toFixed(2)}`).join(', ')}`);
}
if (json) fs.writeFileSync(path.resolve(json), JSON.stringify({ machine, samples, rounds, frame: FRAME, rows }, null, 2));
