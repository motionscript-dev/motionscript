// One still and one short video through `createServerEngine`, on whichever runtime runs this file:
//
//     node scripts/smoke.mjs <out dir>
//     bun scripts/smoke.mjs <out dir>
//     deno run --allow-ffi --allow-run --allow-read --allow-write --allow-env --allow-sys scripts/smoke.mjs <out dir>
//
// CI runs it on all three and compares the files with `compare.mjs`, so a runtime that loads the addon, spawns ffmpeg
// or mixes audio differently fails there rather than in a user's server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServerEngine } from '../dist/index.js';

const out = path.resolve(process.argv[2] ?? 'smoke-out');
const runtime = typeof globalThis.Bun !== 'undefined' ? 'bun' : typeof globalThis.Deno !== 'undefined' ? 'deno' : 'node';
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-smoke-'));
fs.mkdirSync(path.join(project, 'src'));
fs.mkdirSync(path.join(project, 'public'));
fs.writeFileSync(path.join(project, 'src', 'project.ts'), 'export const nodes = [];\n');

function toneWav(seconds, rate = 48000) {
    const frames = Math.round(seconds * rate);
    const data = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
        const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.4 * 32767);
        data.writeInt16LE(sample, i * 4);
        data.writeInt16LE(sample, i * 4 + 2);
    }
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'latin1');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8, 'latin1');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 4, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'latin1');
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

const tone = toneWav(1);
fs.writeFileSync(path.join(project, 'public', 'tone.wav'), tone);

const nodes = [{ id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: '#101014' } }];
const commands = [];
for (let i = 0; i < 6; i++) {
    nodes.push({ id: `r${i}`, type: 'rect', parentId: null, layerOrder: i + 1, props: { x: -250 + i * 100, y: 0, width: 60, height: 60, cornerRadius: 12, fill: `hsl(${i * 60}, 70%, 55%)` } });
    commands.push({ id: `m${i}`, type: 'to', targetId: `r${i}`, at: 0, duration: 1, args: { y: 120, rotation: 180 } });
}
const document = {
    kind: 'project', name: 'smoke', fps: 30, viewport: { width: 640, height: 360 },
    tracks: [
        { id: 'main', duration: 1, clip: { kind: 'composition', nodes, commands } },
        { id: 'tone', duration: 1, clip: { kind: 'audio', nodes: [{ id: 's', type: 'sound', parentId: null, layerOrder: 0, props: { src: 'tone.wav' } }], commands: [] } },
    ],
};

const engine = createServerEngine({
    projectRoot: project,
    softwareRender: process.platform !== 'darwin',
    manifest: { image: {}, video: {}, font: {}, audio: { 'tone.wav': { src: '/tone.wav', duration: 1, sizeBytes: tone.length } } },
});
try {
    fs.mkdirSync(out, { recursive: true });
    const still = await engine.renderImage({ document, frame: 15, format: 'png' });
    fs.writeFileSync(path.join(out, 'still.png'), still.bytes);
    const video = await engine.renderVideo({ document, includeAudio: true });
    fs.writeFileSync(path.join(out, 'video.mp4'), video);
    console.log(`${runtime}: still ${still.bytes.length} bytes, video ${video.length} bytes → ${out}`);
} finally {
    await engine.close();
    fs.rmSync(project, { recursive: true, force: true });
}
