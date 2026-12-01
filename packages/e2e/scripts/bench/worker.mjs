// One benchmark run in a fresh process: `node worker.mjs <engine dist/index.js> <still|video|video-audio> <workdir>`.
// Plain JS so a published engine installed elsewhere can run it without this repo's tooling. Prints one JSON line.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [enginePath, scenario, workdir] = process.argv.slice(2);
const SECONDS = 10;
const FPS = 30;
const VIEWPORT = { width: 1920, height: 1080 };

function toneWav(seconds, hz = 440, rate = 48000) {
    const frames = Math.round(seconds * rate);
    const data = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
        const sample = Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 0.5 * 32767);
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

// 64 rounded squares in a grid, each sliding, turning and recolouring over the clip.
function clip() {
    const nodes = [{ id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: '#101014' } }];
    const commands = [];
    for (let i = 0; i < 64; i++) {
        const col = i % 8;
        const row = Math.floor(i / 8);
        const id = `r${i}`;
        nodes.push({
            id, type: 'rect', parentId: null, layerOrder: i + 1,
            props: {
                x: -840 + col * 240, y: -420 + row * 120, width: 90, height: 90, cornerRadius: 18,
                fill: `hsl(${(i * 37) % 360}, 70%, 55%)`,
            },
        });
        commands.push({
            id: `m${i}`, type: 'to', targetId: id, at: (i % 8) * 0.2, duration: SECONDS - 2,
            args: { x: 840 - col * 240, rotation: 360, fill: `hsl(${(i * 37 + 180) % 360}, 70%, 55%)` },
        });
    }
    return { kind: 'composition', nodes, commands };
}

function documentFor(withAudio) {
    const tracks = [{ id: 'main', duration: SECONDS, clip: clip() }];
    if (withAudio) {
        tracks.push({
            id: 'tone', duration: SECONDS,
            clip: { kind: 'audio', nodes: [{ id: 's', type: 'sound', parentId: null, layerOrder: 0, props: { src: 'tone.wav' } }], commands: [] },
        });
    }
    return { kind: 'project', name: 'bench', fps: FPS, viewport: VIEWPORT, tracks };
}

const ms = () => Math.round(performance.now());
const projectRoot = path.join(workdir, 'project');
fs.mkdirSync(path.join(projectRoot, 'src'), { recursive: true });
fs.mkdirSync(path.join(projectRoot, 'public'), { recursive: true });
fs.writeFileSync(path.join(projectRoot, 'src', 'project.ts'), 'export const nodes = [];\n');
const tone = toneWav(SECONDS);
fs.writeFileSync(path.join(projectRoot, 'public', 'tone.wav'), tone);

const { createServerEngine } = await import(pathToFileURL(enginePath).href);
const imported = ms();
const errors = [];
const engine = createServerEngine({
    projectRoot,
    cacheDir: path.join(workdir, 'cache'),
    softwareRender: process.platform !== 'darwin',
    // 1.0.0 named it onPageMessage.
    onMessage: ({ type, text }) => { if (type === 'error') errors.push(text); },
    onPageMessage: ({ type, text }) => { if (type === 'error') errors.push(text); },
    manifest: {
        image: {}, video: {}, font: {},
        audio: { 'tone.wav': { src: '/tone.wav', duration: SECONDS, sizeBytes: tone.length } },
    },
});
await engine.start();
const started = ms();
const result = { scenario, importMs: imported, startMs: started };

if (scenario === 'still') {
    const still = await engine.renderImage({ document: documentFor(false), frame: FPS * 5, format: 'png' });
    result.firstFrameMs = ms();
    result.renderMs = result.firstFrameMs - started;
    fs.writeFileSync(path.join(workdir, 'still.png'), still.bytes);
    result.bytes = still.bytes.length;
} else {
    const t = ms();
    // MS_BENCH_ACCEL: prefer-software to time the software encoder where a hardware one would be picked.
    const video = await engine.renderVideo({ document: documentFor(scenario === 'video-audio'), supersample: 2, codec: 'avc', includeAudio: scenario === 'video-audio', hardwareAcceleration: process.env.MS_BENCH_ACCEL });
    result.renderMs = ms() - t;
    result.fps = Math.round((SECONDS * FPS) / (result.renderMs / 1000));
    fs.writeFileSync(path.join(workdir, `${scenario}.mp4`), video);
    result.bytes = video.length;
}
await engine.close();
result.totalMs = ms();
result.errors = errors.slice(0, 3);
console.log(`BENCH ${JSON.stringify(result)}`);
process.exit(0);
