import type { AudioRequest } from "@motionscript/core";
import * as webAudio from "node-web-audio-api";
import type { ScheduledAudioRequest } from "../src/frame-loop";
import { encodeWav, type AudioPlatform } from "../src/audio/mixer";

/**
 * Audio rendered to samples in Node, on `node-web-audio-api`, the Web Audio implementation a server passes in. A source
 * whose level is a known function of time says, in the rendered output, which part of it sounded and how it was
 * processed. Sources live in memory under made-up addresses, and the addresses the mix asked for are recorded.
 */

// Its classes stand in for the DOM's, whose types the mixer is written against.
export const OfflineAudioContext = webAudio.OfflineAudioContext as unknown as typeof globalThis.OfflineAudioContext;
export const AudioBuffer = webAudio.AudioBuffer as unknown as typeof globalThis.AudioBuffer;

export const SAMPLE_RATE = 44100;

const sources = new Map<string, Uint8Array>();
/** Every address `loadBytes` was asked for since the last {@link resetFetched}. */
export const fetched: string[] = [];
export const resetFetched = () => void (fetched.length = 0);

/** Bytes kept under a new address, the form a request's `src` takes. */
export function addressOf(bytes: Uint8Array): string {
    const address = `mem://source-${sources.size}`;
    sources.set(address, bytes);
    return address;
}

export const urlOf = (buffer: AudioBuffer): string => addressOf(encodeWav(buffer));

export const PLATFORM: AudioPlatform = {
    createContext: (channels, length, sampleRate) => new OfflineAudioContext(channels, length, sampleRate),
    loadBytes: async (src) => {
        fetched.push(src);
        const bytes = sources.get(src);
        if (!bytes) throw new Error(`no source at ${src}`);
        return new Blob([bytes as Uint8Array<ArrayBuffer>]);
    },
};

/** A buffer whose channels hold `fill(frame, channel)`. */
export function bufferOf(seconds: number, fill: (t: number, channel: number) => number, channels = 1, rate = SAMPLE_RATE): AudioBuffer {
    const length = Math.round(seconds * rate);
    const buffer = new AudioBuffer({ length, numberOfChannels: channels, sampleRate: rate });
    for (let c = 0; c < channels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < length; i++) data[i] = fill(i / rate, c);
    }
    return buffer;
}

/** Constant amplitude for `seconds`. */
export const toneBuffer = (seconds: number, amplitude: number, channels = 1): AudioBuffer =>
    bufferOf(seconds, () => amplitude, channels);

/** Constant amplitude per slice: `levels[i]` for `[i * each, (i + 1) * each)`, so a level says which slice sounded. */
export const stepBuffer = (levels: readonly number[], each: number, channels = 1): AudioBuffer =>
    bufferOf(levels.length * each, (t) => levels[Math.min(levels.length - 1, Math.floor(t / each + 1e-9))], channels);

export const sineBuffer = (seconds: number, hz: number, amplitude: number): AudioBuffer =>
    bufferOf(seconds, (t) => amplitude * Math.sin(2 * Math.PI * hz * t));

export function peakBetween(buffer: AudioBuffer, from: number, to: number): number {
    const start = Math.max(0, Math.floor(from * buffer.sampleRate));
    const end = Math.min(Math.floor(to * buffer.sampleRate), buffer.length);
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
    }
    return peak;
}

/** The level of a constant tone around `t`: its peak over the next 10 ms. */
export const levelAt = (buffer: AudioBuffer, t: number): number => peakBetween(buffer, t, t + 0.01);

/** The smallest absolute sample between `from` and `to`: where an oscillating level troughs. */
export function troughBetween(buffer: AudioBuffer, from: number, to: number): number {
    const data = buffer.getChannelData(0);
    let low = Infinity;
    for (let i = Math.floor(from * buffer.sampleRate); i < Math.min(Math.floor(to * buffer.sampleRate), buffer.length); i++) {
        low = Math.min(low, Math.abs(data[i]));
    }
    return low;
}

export function request(src: string, over: Partial<AudioRequest> = {}): AudioRequest {
    return {
        id: over.id ?? `${src}|${over.startAt ?? 0}`,
        src, startAt: 0, endAt: 2, trimStart: 0, volume: 1, loop: false,
        ...over,
    };
}

export const scheduled = (req: AudioRequest, globalOffset = 0): ScheduledAudioRequest => ({ request: req, globalOffset });
