import { describe, expect, it } from 'vitest';
import { isEngineError } from '../errors.js';
import type { Ffmpeg } from '../native/ffmpeg.js';
import { encoderFor } from '../native/sink.js';

/** An ffmpeg listing `encoders` that cannot run, so every hardware probe fails as on a machine without the hardware. */
const listing = (...encoders: string[]): Ffmpeg => ({ ffmpeg: '/nonexistent/ffmpeg', ffprobe: '/nonexistent/ffprobe', encoders: new Set(encoders) });

describe('encoderFor', () => {
    it('takes the software encoder when the listed hardware one does not run here', () => {
        expect(encoderFor(listing('h264_nvenc', 'h264_videotoolbox', 'libx264'), 'avc').name).toBe('libx264');
    });

    it('takes the software encoder first under prefer-software', () => {
        expect(encoderFor(listing('h264_videotoolbox', 'libx264'), 'avc', 'prefer-software').name).toBe('libx264');
    });

    it('keeps hvc1 tagging on every HEVC encoder, so QuickTime and Safari play it', () => {
        expect(encoderFor(listing('libx265'), 'hevc').args).toEqual(expect.arrayContaining(['-tag:v', 'hvc1']));
    });

    it('is INVALID_OPTION when nothing listed runs', () => {
        try {
            encoderFor(listing('h264_nvenc'), 'avc');
            expect.unreachable();
        } catch (error) {
            expect(isEngineError(error) && error.code).toBe('INVALID_OPTION');
        }
    });
});
