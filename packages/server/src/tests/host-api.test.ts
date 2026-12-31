import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerEngine, MotionScriptServerEngine } from '../server-engine.js';
import {
    BARE_ENTRY, BOOT_TIMEOUT_MS, decodePng, engineMessages, GREEN_BOX_SOURCE, mp4Tracks, scratchProject, slidingSquareProject, solidPng,
    SOURCE_NODE_KEY, stillOf, toneWav, videoOrSkip, type ScratchProject,
} from './server.fixtures.js';

/**
 * What a host building on the engine needs beyond a whole render: one segment, progress, cancel, the audio alone, WebM,
 * nodes registered at run time, a project passed as a module and bytes only the host holds. At scale 5 (160 by 120).
 */

const SOFTWARE = process.platform !== 'darwin';
const MAGENTA: [number, number, number, number] = [255, 0, 255, 255];
const tone = toneWav(1);

function squareWithTone() {
    const project = slidingSquareProject();
    const sound = { kind: 'audio' as const, nodes: [{ id: 's', type: 'sound', parentId: null, layerOrder: 0, props: { src: 'tone.wav' } }], commands: [] };
    return { ...project, tracks: [...project.tracks, { id: 'tone', duration: 1, clip: sound }] };
}

const failureOf = (work: Promise<unknown>) => work.then(() => undefined, (error: unknown) => error);

/** The codec of each stream ffprobe finds, or `null` without an ffprobe. */
function streamsOf(bytes: Uint8Array): string[] | null {
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: bytes, encoding: 'utf8' });
    return probe.status === 0 ? probe.stdout.trim().split(/\r?\n/) : null;
}

describe('the host API', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine;
    const messages = engineMessages();

    beforeAll(async () => {
        project = scratchProject('host');
        project.writeEntry(BARE_ENTRY);
        project.writeAsset('tone.wav', tone);
        engine = new MotionScriptServerEngine({
            projectRoot: project.dir,
            cacheDir: project.cacheDir,
            softwareRender: SOFTWARE,
            onMessage: messages.onMessage,
            manifest: { image: {}, video: {}, font: {}, audio: { 'tone.wav': { src: '/tone.wav', duration: 1, sizeBytes: tone.length } } },
        });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
        project?.remove();
    });

    it('renders one segment: only those frames, silent, beginning on a key frame', { timeout: 60_000 }, async (context) => {
        const bytes = await videoOrSkip(context, engine.renderVideo({ document: squareWithTone(), scale: 5, frames: { start: 2, end: 6 } }));

        const tracks = mp4Tracks(bytes);
        expect(tracks.map((track) => track.handler)).toEqual(['vide']);
        expect(tracks[0].samples).toBe(4);
        expect(tracks[0].keyFrames[0]).toBe(0);
    });

    it('takes frames or concurrency, not both', async () => {
        const error = await failureOf(engine.renderVideo({ document: slidingSquareProject(), frames: { start: 0, end: 4 }, concurrency: 2 }));
        expect(error).toMatchObject({ code: 'INVALID_OPTION' });
    });

    it('reports progress rising to 1', { timeout: 60_000 }, async (context) => {
        const seen: number[] = [];
        await videoOrSkip(context, engine.renderVideo({ document: slidingSquareProject(), scale: 5, onProgress: (p) => seen.push(p) }));

        expect(seen.length).toBeGreaterThan(5);
        expect(seen.at(-1)).toBe(1);
        expect(seen.every((p, i) => i === 0 || p >= seen[i - 1])).toBe(true);
    });

    it('rejects with ABORTED once its signal fires', { timeout: 60_000 }, async () => {
        const controller = new AbortController();
        const error = await failureOf(engine.renderVideo({ document: slidingSquareProject(), scale: 5, signal: controller.signal, onProgress: () => controller.abort() }));
        expect(error).toMatchObject({ code: 'ABORTED' });
    });

    it('mixes the audio alone as a WAV as long as the timeline, and answers null where nothing plays', { timeout: 60_000 }, async () => {
        const wav = (await engine.mixAudio({ document: squareWithTone() }))!;
        const view = Buffer.from(wav);
        expect(view.toString('latin1', 0, 4)).toBe('RIFF');
        const channels = view.readUInt16LE(22);
        const rate = view.readUInt32LE(24);
        expect((view.readUInt32LE(40) / (rate * channels * 2))).toBeCloseTo(1, 2);

        expect(await engine.mixAudio({ document: slidingSquareProject() })).toBeNull();
    });

    it('writes WebM: VP9 with Opus', { timeout: 60_000 }, async (context) => {
        const bytes = await videoOrSkip(context, engine.renderVideo({ document: squareWithTone(), scale: 5, container: 'webm' }));

        expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
        const streams = streamsOf(bytes);
        if (streams) expect(streams).toEqual(['vp9', 'opus']);
    });

    it('refuses a codec the container cannot hold', async () => {
        const error = await failureOf(engine.renderVideo({ document: slidingSquareProject(), container: 'webm', codec: 'avc' }));
        expect(error).toMatchObject({ code: 'INVALID_OPTION' });
    });

    it('registers a node given as source at run time, and draws it', async () => {
        await engine.registerNode(GREEN_BOX_SOURCE);
        const still = await engine.renderImage({
            document: stillOf('#000000', [{ id: 'g', type: SOURCE_NODE_KEY, parentId: null, layerOrder: 0, props: {} }]),
            format: 'png',
        });
        expect(decodePng(still.bytes).pixel(16, 12)).toEqual([0, 255, 0, 255]);
    });
});

describe('a project passed as a module, with bytes only the host holds', () => {
    let engine: MotionScriptServerEngine;
    const held = solidPng(4, 4, MAGENTA);
    /** 8 × 8 px in four blocks: red, green, blue at half, white. Made by `ktx2Of` in the renderer's tests. */
    const packed = Buffer.from('q0tUWCAyMLsNChoKAAAAAAEAAAAIAAAACAAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAaAAAACwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACgAAAAAAAAAEAAAAAAAAAAQAAAAAAAAAAsAAAAAAAAAAIAKACmAQIAAwMAABAAAAAAAAAAAAB/AwAAAAAAAAAA/////wAAAAAAAAAAAAAAAPcfAOAfAAAAAAAAAAAAAAAX4B/gHwAAAAAAAAAAAAAAFwDgHxAAAAAAAAAAAAAAAPf///8fAAAAAAAAAAAAAAA=', 'base64');
    const asked: string[] = [];

    beforeAll(async () => {
        engine = createServerEngine({
            project: { nodes: [] },
            softwareRender: SOFTWARE,
            loadBytes: async (src) => {
                asked.push(src);
                if (src === '/four.ktx2') return new Blob([new Uint8Array(packed)]);
                return src === '/held.png' ? new Blob([new Uint8Array(held)]) : null;
            },
            manifest: { image: { 'held.png': { src: '/held.png', width: 4, height: 4, sizeBytes: held.length }, 'four.ktx2': { src: '/four.ktx2', width: 8, height: 8, sizeBytes: packed.length } }, video: {}, audio: {}, font: {} },
        });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
    });

    it('starts with no entry file and draws the image the host handed over', async () => {
        const still = await engine.renderImage({
            document: stillOf('#000000', [{
                id: 'frame', type: 'rect', parentId: null, layerOrder: 0,
                props: { width: 'fill', height: 'fill', fill: [{ type: 'image', src: 'held.png', fit: 'fill' }] },
            }]),
            format: 'png',
        });

        expect(asked).toContain('/held.png');
        expect(decodePng(still.bytes).pixel(16, 12)).toEqual(MAGENTA);
    });

    it('draws a KTX2 picture, its first row at the top', async () => {
        const still = await engine.renderImage({
            document: stillOf('#000000', [{
                id: 'frame', type: 'rect', parentId: null, layerOrder: 0,
                props: { width: 'fill', height: 'fill', fill: [{ type: 'image', src: 'four.ktx2', fit: 'fill' }] },
            }]),
            format: 'png',
        });

        const { pixel } = decodePng(still.bytes);
        expect([pixel(480, 270), pixel(1440, 270), pixel(480, 810), pixel(1440, 810)]).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 128, 255], [255, 255, 255, 255]]);
    });
});

describe('renderVideoFile', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine;

    beforeAll(async () => {
        project = scratchProject('file');
        project.writeEntry(BARE_ENTRY);
        engine = new MotionScriptServerEngine({ projectRoot: project.dir, cacheDir: project.cacheDir, softwareRender: SOFTWARE });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
        project?.remove();
    });

    it('writes the video to the path it is given, whole or split', { timeout: 60_000 }, async () => {
        for (const concurrency of [1, 2]) {
            const out = path.join(project.dir, `out-${concurrency}.mp4`);
            await engine.renderVideoFile(out, { document: slidingSquareProject(), scale: 5, concurrency });
            const tracks = mp4Tracks(new Uint8Array(fs.readFileSync(out)));
            expect(tracks[0].samples).toBe(10);
        }
    });
});

it('reads an item of data again once the app says it was replaced', { timeout: BOOT_TIMEOUT_MS }, async () => {
    const project = scratchProject('forget');
    project.writeEntry(BARE_ENTRY);
    let color = '#ff0000';
    const engine = new MotionScriptServerEngine({
        projectRoot: project.dir, cacheDir: project.cacheDir, softwareRender: SOFTWARE,
        data: { 'test/colors': () => ({ color }) },
    });
    const middle = async () => decodePng((await engine.renderImage({
        document: { kind: 'project', name: 'swatch', fps: 10, viewport: { width: 32, height: 24 }, tracks: [{ id: 't', duration: 1, clip: stillOf('#ffffff', [{ id: 's', type: 'swatch', parentId: null, layerOrder: 1, props: {} }]) }] },
        scale: 5,
    })).bytes).pixel(80, 60);
    try {
        engine.data.forget('test/colors', 'mine');
        await engine.registerNode(`
            import { component2d, Data, Graphics2D } from "@motionscript/sdk";
            const Colors = Data.collection({ key: "test/colors", url: "https://example.com/{id}.json" });
            export default component2d({
                key: "swatch",
                data: { mine: Colors.item("mine") },
                render: (ctx) => ctx.draw(new Graphics2D().ellipse({ width: 20, height: 20 }).fill(ctx.data.mine.color)),
            });
        `);
        expect(await middle()).toEqual([255, 0, 0, 255]);
        color = '#0000ff';
        expect(await middle()).toEqual([255, 0, 0, 255]);
        engine.data.forget('test/colors', 'mine');
        expect(await middle()).toEqual([0, 0, 255, 255]);
    } finally {
        await engine.close();
        project.remove();
    }
});
