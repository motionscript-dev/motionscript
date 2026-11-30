import { OfflineAudioContext } from 'node-web-audio-api';
import type { MixAudioOptions } from '@motionscript/browser';
import { run, type Ffmpeg } from './ffmpeg.js';

/** Channels every source is decoded to: the mix is stereo, and ffmpeg's mono upmix copies the channel as Web Audio's does. */
const CHANNELS = 2;

/**
 * How the page's mixer (`mixAudio`) runs in Node: its graph renders in
 * node-web-audio-api's `OfflineAudioContext`, and sources decode with ffmpeg,
 * which reads what that implementation cannot (AAC in MP4, a video's own
 * soundtrack) and resamples to the mix's rate as `decodeAudioData` does.
 */
export function nodeMix(tool: Ffmpeg, loadBytes: (src: string) => Promise<Blob>): Required<Pick<MixAudioOptions, 'createContext' | 'decode' | 'loadBytes'>> {
    return {
        createContext: (channels, length, sampleRate) => new OfflineAudioContext(channels, length, sampleRate) as unknown as globalThis.OfflineAudioContext,
        decode: async (bytes, context) => {
            const rate = context.sampleRate;
            const pcm = await run(tool.ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-map', '0:a:0', '-f', 'f32le', '-ac', String(CHANNELS), '-ar', String(rate), 'pipe:1'], new Uint8Array(bytes));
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
