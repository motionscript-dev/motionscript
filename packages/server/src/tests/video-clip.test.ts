import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MotionScriptServerEngine } from '../server-engine.js';
import { BARE_ENTRY, BOOT_TIMEOUT_MS, DEFAULT_PROJECT, decodePng, mp4Tracks, engineMessages, scratchProject, type ScratchProject } from './server.fixtures.js';

/** A software adapter where there is one: macOS has none, so a Mac draws on its GPU. */
const SOFTWARE = process.platform !== 'darwin';
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const SECONDS = 2;

/** Two seconds of 64 by 48: red, then blue from one second, over a 440 Hz tone (AAC in MP4), tagged BT.709 as a camera writes it. */
function writeClip(file: string): void {
    const made = spawnSync('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=30:d=1',
        '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=30:d=1',
        '-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`,
        '-filter_complex', '[0][1]concat=n=2:v=1:a=0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]', '-map', '[v]', '-map', '2:a',
        '-c:v', 'libx264', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-c:a', 'aac', file,
    ]);
    if (made.status !== 0) throw new Error(`ffmpeg could not make the test clip: ${made.stderr}`);
}

/** The clip filling the stage for its two seconds, its sound playing from the start. */
function clipProject() {
    return {
        kind: 'project' as const,
        name: 'clip',
        fps: DEFAULT_PROJECT.fps,
        viewport: DEFAULT_PROJECT.viewport,
        tracks: [{
            id: 'main',
            duration: SECONDS,
            clip: {
                kind: 'composition' as const,
                nodes: [
                    { id: '', type: 'canvas2d', parentId: null, layerOrder: 0, props: { fill: '#000000' } },
                    { id: 'v', type: 'video', parentId: null, layerOrder: 0, props: { src: 'clip.mp4', width: 'fill', height: 'fill', fit: 'fill' } },
                ],
                commands: [{ id: 'sound', type: 'play', targetId: 'v', at: 0, duration: SECONDS, args: {} }],
            },
        }],
    };
}

const near = (pixel: number[], expected: number[]) => pixel.every((v, i) => Math.abs(v - expected[i]) <= 12);

describe.skipIf(!HAS_FFMPEG)('a video clip, drawn and heard in process', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine;
    const messages = engineMessages();

    beforeAll(() => {
        project = scratchProject('clip');
        project.writeEntry(BARE_ENTRY);
        fs.mkdirSync(project.assetsDir, { recursive: true });
        const file = path.join(project.assetsDir, 'clip.mp4');
        writeClip(file);
        engine = new MotionScriptServerEngine({
            projectRoot: project.dir,
            cacheDir: project.cacheDir,
            softwareRender: SOFTWARE,
            onMessage: messages.onMessage,
            manifest: {
                image: {},
                video: { 'clip.mp4': { src: '/clip.mp4', width: 64, height: 48, duration: SECONDS, sizeBytes: fs.statSync(file).size } },
                audio: {},
                font: {},
            },
        });
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
        project?.remove();
    });

    it('draws the frame the clip shows at the asked time', { timeout: 30_000 }, async () => {
        const early = decodePng((await engine.renderImage({ document: clipProject(), frame: 5 })).bytes);
        const late = decodePng((await engine.renderImage({ document: clipProject(), frame: 15 })).bytes);
        const centre = (png: ReturnType<typeof decodePng>) => png.pixel(DEFAULT_PROJECT.viewport.width / 2, DEFAULT_PROJECT.viewport.height / 2);

        expect(near(centre(early), [255, 0, 0, 255]), `0.5 s: ${centre(early)}`).toBe(true);
        expect(near(centre(late), [0, 0, 255, 255]), `1.5 s: ${centre(late)}`).toBe(true);
    });

    it('plays on a 3D surface', { timeout: 60_000 }, async () => {
        const document = clipProject();
        document.tracks[0].clip = {
            kind: 'composition',
            commands: [],
            nodes: [
                { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: { ...DEFAULT_PROJECT.viewport, orbit: 90, elevation: 0, distance: 2, fill: '#000000' } } as never,
                { id: 'screen', type: 'box3d', parentId: 'stage', layerOrder: 0, props: { fill: { type: 'video', src: 'clip.mp4' } } } as never,
            ],
        };
        const centre = async (frame: number) => decodePng((await engine.renderImage({ document, frame })).bytes).pixel(DEFAULT_PROJECT.viewport.width / 2, DEFAULT_PROJECT.viewport.height / 2);
        const [early, late] = [await centre(5), await centre(15)];
        expect(early[0], `0.5 s: ${early}`).toBeGreaterThan(3 * early[2]);
        expect(late[2], `1.5 s: ${late}`).toBeGreaterThan(3 * late[0]);
    });

    it('exports its frames and its own soundtrack, as long as the timeline', { timeout: 60_000 }, async () => {
        const bytes = await engine.renderVideo({ document: clipProject(), scale: 5 });
        const tracks = mp4Tracks(bytes);

        expect(tracks.map((track) => track.handler)).toEqual(['vide', 'soun']);
        expect(tracks[0].samples).toBe(SECONDS * DEFAULT_PROJECT.fps);
        expect(tracks[1].seconds).toBeCloseTo(SECONDS, 1);
        expect(messages.matching(/error|failed/i)).toEqual([]);
    });
});
