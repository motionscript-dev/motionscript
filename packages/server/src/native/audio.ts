import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AudioPlatform } from '@motionscript/runtime';
import { EngineError } from '../errors.js';
import { run, type Ffmpeg } from './ffmpeg.js';

type WebAudio = typeof import('node-web-audio-api');

let webAudio: Promise<WebAudio> | null = null;

/** node-web-audio-api loads PipeWire's client library on import, so only a render that mixes imports it: stills never need it. */
export function loadWebAudio(): Promise<WebAudio> {
    webAudio ??= import('node-web-audio-api').catch((cause: unknown) => {
        webAudio = null;
        const fix = process.platform === 'linux' ? ' Install PipeWire\'s client library (`apt-get install libpipewire-0.3-0`).' : '';
        throw new EngineError('START_FAILED', `The audio mixer (node-web-audio-api) failed to load: ${(cause as Error)?.message ?? cause}.${fix}`, { cause });
    });
    return webAudio;
}

/** Channels every source is decoded to: the mix is stereo, and ffmpeg's mono upmix copies the channel as Web Audio's does. */
const CHANNELS = 2;

/**
 * runtime's mixer (`mixAudio`) on a server: its graph renders in
 * node-web-audio-api's `OfflineAudioContext`, and sources decode with ffmpeg,
 * which reads what that implementation cannot (AAC in MP4, a video's own
 * soundtrack) and resamples to the mix's rate as `decodeAudioData` does. It
 * reads a file, never a pipe: an MP4 whose index follows its media (a phone's
 * recording, anything not written with `faststart`) needs a seek back, and from
 * a pipe ffmpeg decodes nothing once the file outgrows its read buffer.
 */
export function nativeAudio(audio: WebAudio, tool: Ffmpeg, loadBytes: (src: string) => Promise<Blob>): Required<AudioPlatform> {
    return {
        createContext: (channels, length, sampleRate) => new audio.OfflineAudioContext(channels, length, sampleRate) as unknown as globalThis.OfflineAudioContext,
        decode: async (bytes, context) => {
            const rate = context.sampleRate;
            const pcm = await decodeFile(tool, new Uint8Array(bytes), rate);
            const frames = Math.floor(pcm.byteLength / 4 / CHANNELS);
            if (frames === 0) throw new Error('no audio in the source');
            // Copied out: a pooled Buffer's offset need not be 4-byte aligned.
            const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + frames * CHANNELS * 4));
            const buffer = context.createBuffer(CHANNELS, frames, rate);
            for (let c = 0; c < CHANNELS; c++) {
                const channel = new Float32Array(frames);
                for (let i = 0; i < frames; i++) channel[i] = samples[i * CHANNELS + c];
                buffer.copyToChannel(channel, c);
            }
            return buffer;
        },
        loadBytes,
    };
}

async function decodeFile(tool: Ffmpeg, bytes: Uint8Array, rate: number): Promise<Buffer> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-sound-'));
    try {
        const file = path.join(dir, 'source');
        await fs.promises.writeFile(file, bytes);
        return await run(tool.ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', String(CHANNELS), '-ar', String(rate), 'pipe:1']);
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

/** A mixed `AudioBuffer` as interleaved little-endian f32: what ffmpeg reads as `-f f32le`. */
export function interleave(buffer: AudioBuffer): Uint8Array {
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    const out = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < frames; i++) out[i * channels + c] = data[i];
    }
    return new Uint8Array(out.buffer);
}
