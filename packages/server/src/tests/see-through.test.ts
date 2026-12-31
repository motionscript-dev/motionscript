import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MotionScriptServerEngine } from '../server-engine.js';
import { BARE_ENTRY, BOOT_TIMEOUT_MS, decodePng, scratchProject, type ScratchProject } from './server.fixtures.js';

const SOFTWARE = process.platform !== 'darwin';
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const W = 160;
const H = 90;

function ffmpeg(args: string[], input?: Uint8Array): Buffer {
    const ran = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { input, maxBuffer: 1 << 28 });
    if (ran.status !== 0) throw new Error(`ffmpeg: ${ran.stderr}`);
    return ran.stdout;
}

const document = (nodes: object[], audio?: string) => ({
    kind: 'project' as const, name: 'clear', fps: 10, viewport: { width: W, height: H },
    tracks: [{
        id: 'main', duration: 1,
        clip: {
            kind: 'composition' as const, nodes,
            commands: audio ? [{ id: 'sound', type: 'play', targetId: audio, at: 0, duration: 1, args: {} }] : [],
        },
    }],
});
const box = (id: string, props: object) => ({ id, type: 'rect', parentId: null, layerOrder: 0, props });

/** The left half red, the middle nothing, the right quarter half a blue. */
const PARTS = [
    box('red', { width: W / 2, height: H, x: -W / 4, y: 0, fill: '#ff0000' }),
    box('blue', { width: W / 4, height: H, x: (W * 3) / 8, y: 0, fill: '#0000ff', opacity: 0.5 }),
];
const AT = { red: 30, none: 100, blue: 140 };

type Pixel = readonly number[];
const near = (pixel: Pixel, expected: Pixel, by = 8) => pixel.every((v, i) => Math.abs(v - expected[i]!) <= by);

/** Frame `n` of a WebM as straight RGBA. */
function frameOf(bytes: Uint8Array, n: number): (x: number) => Pixel {
    const rgba = ffmpeg(['-c:v', 'libvpx-vp9', '-i', 'pipe:0', '-vf', `select=eq(n\\,${n}),scale=in_color_matrix=bt709,format=rgba`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], bytes);
    return (x) => [...rgba.subarray((W * (H >> 1) + x) * 4, (W * (H >> 1) + x) * 4 + 4)];
}

describe.skipIf(!HAS_FFMPEG)('what is see-through', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine;

    beforeAll(() => {
        project = scratchProject('see-through');
        project.writeEntry(BARE_ENTRY);
        fs.mkdirSync(project.assetsDir, { recursive: true });
        // Left half an opaque orange, right half nothing; half of it all in the other one.
        const half = "format=yuva444p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lt(X,32),255,0)',scale=out_color_matrix=bt709:out_range=tv,format=yuva420p";
        const source = ['-f', 'lavfi', '-i', 'color=c=0xff8000:s=64x48:r=10:d=1'];
        const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-map', '0:v', '-map', '1:a', '-c:a', 'libopus'];
        const tags = ['-colorspace', 'bt709', '-color_range', 'tv'];
        ffmpeg([...source, ...tone, '-vf', half, '-c:v', 'libvpx-vp9', '-auto-alt-ref', '0', ...tags, path.join(project.assetsDir, 'vp9.webm')]);
        ffmpeg([...source, '-vf', half, '-c:v', 'libvpx', '-b:v', '1M', '-auto-alt-ref', '0', ...tags, path.join(project.assetsDir, 'vp8.webm')]);
        ffmpeg([...source, '-vf', half.replace('255,0', '128,0'), '-c:v', 'prores_ks', '-pix_fmt', 'yuva444p10le', ...tags, path.join(project.assetsDir, 'prores.mov')]);
        const video = Object.fromEntries(['vp9.webm', 'vp8.webm', 'prores.mov'].map((name) => [name, { src: `/${name}`, width: 64, height: 48, duration: 1, sizeBytes: 1 }]));
        engine = new MotionScriptServerEngine({ projectRoot: project.dir, cacheDir: project.cacheDir, softwareRender: SOFTWARE, manifest: { image: {}, video, audio: {}, font: {} } });
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
        project?.remove();
    });

    it.each([['vp9.webm', [255, 128, 0]], ['vp8.webm', [255, 128, 0]], ['prores.mov', [128, 128, 128]]] as const)('in %s shows what is behind it', { timeout: 60_000 }, async (src, over) => {
        const clip = { src, width: W, height: H, fit: 'fill' };
        const { bytes } = await engine.renderImage({ frame: 3, document: document([box('behind', { width: W, height: H, fill: '#0080ff' }), { ...box('v', clip), type: 'video' }]) });
        const { pixel } = decodePng(bytes);
        expect(near(pixel(W / 4, 45), [...over, 255], 12), `left ${pixel(W / 4, 45)}`).toBe(true);
        expect(near(pixel((W * 3) / 4, 45), [0, 128, 255, 255], 3), `right ${pixel((W * 3) / 4, 45)}`).toBe(true);
    });

    it('shows what is behind a 3D surface that lets it through', { timeout: 60_000 }, async () => {
        const nodes = [
            { ...box('stage', { width: W, height: H, orbit: 90, elevation: 0, distance: 1.6, fill: '#0080ff' }), type: 'canvas3d' },
            { ...box('screen', { width: 1.6, height: 0.9, depth: 0.01, fill: { type: 'video', src: 'vp9.webm' }, material: { transparent: true } }), type: 'box3d', parentId: 'stage' },
        ];
        const { pixel } = decodePng((await engine.renderImage({ frame: 3, document: document(nodes) })).bytes);
        expect(pixel(W / 4, 45)[0], `left ${pixel(W / 4, 45)}`).toBeGreaterThan(150);
        expect(near(pixel((W * 3) / 4, 45), [0, 128, 255, 255], 3), `right ${pixel((W * 3) / 4, 45)}`).toBe(true);
    });

    it('stays so in a PNG that is asked to, and is black in any other', { timeout: 60_000 }, async () => {
        const drawn = async (transparent?: boolean) => decodePng((await engine.renderImage({ document: document(PARTS), transparent })).bytes);
        const [clear, black, again] = [await drawn(true), await drawn(), await drawn(true)];
        expect([clear.pixel(AT.red, 45), clear.pixel(AT.none, 45)[3], clear.pixel(AT.blue, 45)]).toEqual([[255, 0, 0, 255], 0, [0, 0, 255, 128]]);
        expect(black.pixel(AT.none, 45)).toEqual([0, 0, 0, 255]);
        expect(again.pixel(AT.none, 45)[3]).toBe(0);
        await expect(engine.renderImage({ document: document(PARTS), transparent: true, format: 'jpeg' })).rejects.toMatchObject({ code: 'INVALID_OPTION' });
    });

    it.each([['at once', 1], ['in two runs', 2]])('stays so in a video, with its sound, drawn %s', { timeout: 60_000 }, async (_, concurrency) => {
        const sound = { ...box('v', { src: 'vp9.webm', width: 2, height: 2, x: AT.none - W / 2 }), type: 'video' };
        const bytes = await engine.renderVideo({ document: document([...PARTS, sound], 'v'), transparent: true, concurrency });
        for (const n of [0, 9]) {
            const at = frameOf(bytes, n);
            expect(near(at(AT.red), [255, 0, 0, 255]), `red ${at(AT.red)}`).toBe(true);
            expect(at(AT.none + 10)[3], `nothing ${at(AT.none + 10)}`).toBeLessThan(6);
            expect(near(at(AT.blue), [0, 0, 255, 128]), `blue ${at(AT.blue)}`).toBe(true);
        }
        const file = path.join(project.dir, 'out.webm');
        fs.writeFileSync(file, bytes);
        const { streams } = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name:stream_tags', '-of', 'json', file]).stdout.toString()) as { streams: { codec_name: string; tags?: Record<string, string> }[] };
        expect(streams.map((s) => s.codec_name)).toEqual(['vp9', 'opus']);
        expect(Object.entries(streams[0]!.tags ?? {}).find(([name]) => /^alpha_mode$/i.test(name))?.[1]).toBe('1');
    });

    it('has no dark rim where an edge fades into nothing', { timeout: 60_000 }, async () => {
        const disc = { id: 'disc', type: 'ellipse', parentId: null, layerOrder: 0, props: { width: 70, height: 70, fill: '#ffffff' } };
        const at = frameOf(await engine.renderVideo({ document: document([disc]), transparent: true, bitrate: 8_000_000 }), 0);
        for (let x = 0; x < W; x++) if (at(x)[3]! > 40) expect(Math.min(...at(x).slice(0, 3)), `at ${x}: ${at(x)}`).toBeGreaterThan(225);
    });

    it.each([[{ container: 'mp4' }], [{ codec: 'av1' }]] as const)('is refused with %j', async (options) => {
        await expect(engine.renderVideo({ document: document(PARTS), transparent: true, ...options })).rejects.toMatchObject({ code: 'INVALID_OPTION' });
    });
});
