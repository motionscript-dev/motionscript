import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MotionScriptServerEngine } from '../server-engine.js';
import { BARE_ENTRY, BOOT_TIMEOUT_MS, engineMessages, scratchProject, slidingSquareProject, type ScratchProject } from './server.fixtures.js';

/**
 * Sound files as phones and editors write them. An MP4 whose index follows its media cannot be read from a pipe once it
 * outgrows ffmpeg's read buffer, so a mix that piped it was silent with no error. A minute of AAC is past that.
 */

const SOFTWARE = process.platform !== 'darwin';
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const SECONDS = 60;

function writeAac(file: string, faststart: boolean): void {
    const made = spawnSync('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`,
        '-c:a', 'aac', '-b:a', '192k', ...(faststart ? ['-movflags', '+faststart'] : []), file,
    ]);
    if (made.status !== 0) throw new Error(`ffmpeg could not make ${file}: ${made.stderr}`);
}

function withSound(src: string) {
    const project = slidingSquareProject();
    const sound = { kind: 'audio' as const, nodes: [{ id: 's', type: 'sound', parentId: null, layerOrder: 0, props: { src } }], commands: [] };
    return { ...project, tracks: [...project.tracks, { id: 'sound', duration: SECONDS, clip: sound }] };
}

/** Root mean square of a 16-bit WAV's samples, 0 to 1. */
function loudness(wav: Uint8Array): number {
    const view = Buffer.from(wav);
    const samples = (view.length - 44) / 2;
    let sum = 0;
    for (let i = 0; i < samples; i++) sum += (view.readInt16LE(44 + i * 2) / 32768) ** 2;
    return Math.sqrt(sum / samples);
}

describe.skipIf(!HAS_FFMPEG)('a sound file in the mix', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine;
    const messages = engineMessages();

    beforeAll(async () => {
        project = scratchProject('sound');
        project.writeEntry(BARE_ENTRY);
        fs.mkdirSync(project.assetsDir, { recursive: true });
        const audio: Record<string, unknown> = {};
        for (const [name, faststart] of [['late.m4a', false], ['fast.m4a', true]] as const) {
            const file = path.join(project.assetsDir, name);
            writeAac(file, faststart);
            audio[name] = { src: `/${name}`, duration: SECONDS, sizeBytes: fs.statSync(file).size };
        }
        engine = new MotionScriptServerEngine({
            projectRoot: project.dir,
            cacheDir: project.cacheDir,
            softwareRender: SOFTWARE,
            onMessage: messages.onMessage,
            manifest: { image: {}, video: {}, font: {}, audio },
        });
        await engine.start();
    }, BOOT_TIMEOUT_MS);

    afterAll(async () => {
        await engine?.close();
        project?.remove();
    });

    it.each(['late.m4a', 'fast.m4a'])('is heard from %s, its index after or before its media', { timeout: 60_000 }, async (src) => {
        const wav = (await engine.mixAudio({ document: withSound(src) }))!;
        expect(wav).not.toBeNull();
        // lavfi's sine is at 1/8 of full scale (0.088 RMS); silence is 0.
        expect(loudness(wav)).toBeGreaterThan(0.03);
    });
});
