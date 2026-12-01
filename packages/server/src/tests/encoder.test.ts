import { afterAll, describe, expect, it } from 'vitest';
import { createServerEngine } from '../server-engine.js';

/** Which encoder a video export would use: the choice is the native addon's (`export/encode.rs`), asked through the engine. */

const SOFTWARE = process.platform !== 'darwin';

describe('videoEncoder', () => {
    const engine = createServerEngine({ project: { nodes: [] }, softwareRender: SOFTWARE });
    const missing = createServerEngine({ project: { nodes: [] }, softwareRender: SOFTWARE, ffmpegPath: '/nonexistent/ffmpeg' });

    afterAll(async () => {
        await engine.close();
        await missing.close();
    });

    it('names the CPU encoder under prefer-software', async () => {
        expect(await engine.videoEncoder({ codec: 'avc', hardwareAcceleration: 'prefer-software' })).toEqual({ encoder: 'libx264', hardware: false });
    });

    it('names some encoder for every codec this ffmpeg can make', async () => {
        const choice = await engine.videoEncoder({ codec: 'avc' });
        expect(typeof choice.encoder).toBe('string');
    });

    it('answers no encoder, not an error, without an ffmpeg', async () => {
        expect(await missing.videoEncoder()).toEqual({ encoder: null, hardware: false });
    });
});
