import { expect, it, vi } from 'vitest';
import { component3d, Graphics3D } from '@motionscript/core/sdk';
import type { ProjectDocument } from '@motionscript/core';
import { NativeRenderer } from '@motionscript/renderer-native';
import { createServerEngine, prepareModel3D } from '../index.js';
import { NativeSink } from '../native/sink.js';

/** Meshes the last picture drew by their clusters. */
let clustered = 0;
const CLUSTERED = 29;
const read = NativeRenderer.prototype.read_pixels;
NativeRenderer.prototype.read_pixels = async function (this: NativeRenderer) {
    const pixels = await read.call(this);
    clustered = this.stats()[CLUSTERED]!;
    return pixels;
};

/** Hills of 80,000 triangles, in 36 places. */
function hills(): Uint8Array {
    const side = 201, copies = 36;
    const position = new Float32Array(side * side * 3), normal = new Float32Array(side * side * 3), index = new Uint32Array((side - 1) ** 2 * 6), places = new Float32Array(copies * 3);
    for (let j = 0, i = 0; j < side; j++) for (let k = 0; k < side; k++, i += 3) {
        const [x, z] = [k / 200 - 0.5, j / 200 - 0.5], n = [-Math.cos(x * 20) * 0.4, 1, 0], l = Math.hypot(...n);
        position.set([x, Math.sin(x * 20) * 0.02, z], i);
        normal.set(n.map((v) => v / l), i);
    }
    for (let j = 0, i = 0; j < side - 1; j++) for (let k = 0; k < side - 1; k++, i += 6) {
        const v = j * side + k;
        index.set([v, v + side, v + 1, v + 1, v + side, v + side + 1], i);
    }
    for (let i = 0; i < copies; i++) places.set([(i % 6) * 1.1 - 2.75, 0, Math.floor(i / 6) * 1.1 - 2.75], i * 3);
    const lists = [position, normal, index, places];
    let at = 0;
    const bufferViews = lists.map((l) => ({ buffer: 0, byteOffset: (at += l.byteLength) - l.byteLength, byteLength: l.byteLength }));
    const json = new TextEncoder().encode(JSON.stringify({
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 3 } } } }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
        accessors: [[0, 5126, side * side, 'VEC3'], [1, 5126, side * side, 'VEC3'], [2, 5125, index.length, 'SCALAR'], [3, 5126, copies, 'VEC3']].map(([bufferView, componentType, count, type]) => ({ bufferView, componentType, count, type })),
        bufferViews, buffers: [{ byteLength: at }], extensionsUsed: ['EXT_mesh_gpu_instancing'],
    }));
    const head = Math.ceil(json.length / 4) * 4, out = new Uint8Array(28 + head + at), to = new DataView(out.buffer);
    [0x46546c67, 2, out.length, head, 0x4e4f534a].forEach((v, i) => to.setUint32(i * 4, v, true));
    out.fill(0x20, 20, 20 + head);
    out.set(json, 20);
    to.setUint32(20 + head, at, true);
    to.setUint32(24 + head, 0x004e4942, true);
    lists.forEach((l, i) => out.set(new Uint8Array(l.buffer), 28 + head + bufferViews[i].byteOffset));
    return out;
}

const land = component3d({ key: 'land', render: (ctx) => { ctx.draw(new Graphics3D().model({ src: 'hills.glb' })); } });
const documentOf = (view: object, moves: Record<string, object>) => ({
    kind: 'project', name: 'p', fps: 30, viewport: { width: 160, height: 90 }, theme: { colors: {} },
    tracks: [{ id: 't', duration: 1, clip: { kind: 'composition', duration: 1, commands: Object.entries(moves).map(([targetId, args], i) => ({ id: `c${i}`, type: 'to', targetId, at: 0, duration: 1, easing: { kind: 'linear' }, args })), nodes: [
        { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 160, height: 90, distance: 9, elevation: 30, ...view } },
        { id: 'land', type: 'land', parentId: 'view', layerOrder: 0, props: {} },
    ] } }],
}) as unknown as ProjectDocument;

const engineOf = (file: Uint8Array) => createServerEngine({
    project: { nodes: [land as never], shaders: {} } as never,
    loadBytes: async (src: string) => (src.endsWith('hills.glb') ? new Blob([file as BlobPart]) : null),
    manifest: { image: {}, video: {}, audio: {}, font: {}, file: { 'hills.glb': { src: 'hills.glb' } } } as never,
    softwareRender: process.platform === 'linux',
} as never);

async function drawn(file: Uint8Array, view = {}, moves: Record<string, object> = {}, frame = 0): Promise<{ bytes: Uint8Array; clustered: number }> {
    const e = engineOf(file);
    try {
        const { bytes } = await e.renderImage({ document: documentOf(view, moves), frame }) as unknown as { bytes: Uint8Array };
        return { bytes, clustered };
    } finally {
        await e.close();
    }
}

const adapter = await drawn(hills()).then(() => true, (cause: Error) => (console.warn(`prepared models skipped: ${cause.message}`), false));

it.skipIf(!adapter)('a model is drawn by what its file has saved, and whole where it has nothing', async () => {
    const file = hills(), saved = await prepareModel3D(file);
    expect(saved.length).toBeGreaterThan(file.length * 1.5);
    expect(await prepareModel3D(saved)).toBe(saved);
    const [plain, prepared] = [await drawn(file), await drawn(saved)];
    expect(plain.clustered).toBe(0);
    expect(prepared.clustered).toBeGreaterThan(0);
    // Another renderer finds the same.
    expect(Buffer.from((await drawn(saved)).bytes).equals(Buffer.from(prepared.bytes))).toBe(true);
    // A list that is none is of no use, and only shows that the file's was taken.
    const list = new DataView(saved.buffer), json = JSON.parse(new TextDecoder().decode(saved.subarray(20, 20 + list.getUint32(12, true)))) as { bufferViews: { byteOffset: number }[] };
    list.setUint32(28 + list.getUint32(12, true) + json.bufferViews.at(-1)!.byteOffset, 1, true);
    expect((await drawn(saved)).clustered).toBe(0);
}, 120_000);

it.skipIf(!adapter)('a model on a clock stands as at its step, whichever clusters a free camera picks', async () => {
    const file = await prepareModel3D(hills()), clock = { fps: 5 }, along = { land: { x: 4 } };
    const [held, step, loose] = [await drawn(file, { clock }, along, 10), await drawn(file, {}, along, 6), await drawn(file, {}, along, 10)];
    expect([held.clustered, step.clustered, loose.clustered].every((n) => n > 0)).toBe(true);
    expect(Buffer.from(held.bytes).equals(Buffer.from(step.bytes))).toBe(true);
    expect(Buffer.from(held.bytes).equals(Buffer.from(loose.bytes))).toBe(false);
    // The camera goes on, and the model beneath it doesn't.
    const [free, there] = [await drawn(file, { clock }, { ...along, view: { orbit: 60 } }, 10), await drawn(file, { clock: { ...clock, camera: true } }, { ...along, view: { orbit: 60 } }, 10)];
    expect(free.clustered).toBe(there.clustered);
    expect(Buffer.from(free.bytes).equals(Buffer.from(there.bytes))).toBe(false);
}, 120_000);

it.skipIf(!adapter)('a model in a sampled export that is drawn larger is by its clusters what it is whole', async () => {
    const file = await prepareModel3D(hills()), frames: { px: Uint8Array; clustered: number }[] = [];
    vi.spyOn(NativeSink.prototype, 'start').mockImplementation(async () => {});
    vi.spyOn(NativeSink.prototype, 'addFrame').mockImplementation(async function (this: NativeSink) {
        const px = new Uint8Array(await this['options'].context.readPixels());
        frames.push({ px, clustered });
    });
    vi.spyOn(NativeSink.prototype, 'finalize').mockImplementation(async () => new Uint8Array(1));
    const exported = async (range: { start: number; end: number }) => {
        const e = engineOf(file);
        frames.length = 0;
        try {
            await e.renderVideo({ document: documentOf({}, { land: { x: 4 }, view: { orbit: 60 } }), supersample: 2, samples: 4, frames: range } as never);
            return frames.slice();
        } finally {
            await e.close();
        }
    };
    try {
        const all = await exported({ start: 8, end: 11 }), alone = await exported({ start: 10, end: 11 });
        expect(all.map((f) => f.clustered > 0)).toEqual([true, true, true]);
        expect(all[2]!.px).toEqual(alone[0]!.px);
        process.env.MS_CLUSTERS = '0';
        const [whole] = await exported({ start: 10, end: 11 });
        expect(whole!.clustered).toBe(0);
        const off = whole!.px.reduce((n, v, i) => n + Math.abs(v - alone[0]!.px[i]!), 0) / whole!.px.length;
        expect(off).toBeLessThan(0.5);
        expect(new Set(whole!.px).size).toBeGreaterThan(20);
    } finally {
        delete process.env.MS_CLUSTERS;
        vi.restoreAllMocks();
    }
}, 120_000);
