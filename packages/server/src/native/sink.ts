import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KEY_FRAME_INTERVAL, type VideoFrameSink } from '@motionscript/runtime';
import type { HostRenderContext } from '@motionscript/renderer';
import type { NativeRenderer, VideoExportAudio } from '@motionscript/renderer-native';
import { EngineError } from '../errors.js';
import { interleave } from './audio.js';
import { run, type Ffmpeg } from './ffmpeg.js';

export type VideoCodec = 'avc' | 'hevc' | 'av1' | 'vp9';
export type VideoContainer = 'mp4' | 'webm';

/** What each container holds: WebM carries only the royalty-free codecs, and Opus rather than AAC. */
const CONTAINERS: Record<VideoContainer, { codecs: readonly VideoCodec[]; audio: string[]; args: string[] }> = {
    mp4: { codecs: ['avc', 'hevc', 'av1', 'vp9'], audio: ['-c:a', 'aac'], args: ['-movflags', '+faststart'] },
    // Opus runs at 48 kHz whatever the mix was rendered at.
    webm: { codecs: ['vp9', 'av1'], audio: ['-c:a', 'libopus', '-ar', '48000'], args: [] },
};

/** The container asked for, else MP4, or WebM where the video is to be see-through, which an MP4 can't be. */
export function containerFor(container?: VideoContainer, transparent = false): VideoContainer {
    if (transparent && container === 'mp4') throw new EngineError('INVALID_OPTION', 'An MP4 has no alpha channel; `transparent` writes a WebM.');
    return container ?? (transparent ? 'webm' : 'mp4');
}

/** The codec a container defaults to, and a coded error for one it cannot hold. */
export function codecFor(container: VideoContainer, codec?: VideoCodec, transparent = false): VideoCodec {
    if (transparent && codec !== undefined && codec !== 'vp9') throw new EngineError('INVALID_OPTION', `A see-through video is VP9, not ${codec}.`);
    const chosen = codec ?? CONTAINERS[container].codecs[0];
    if (!CONTAINERS[container].codecs.includes(chosen)) {
        throw new EngineError('INVALID_OPTION', `${container.toUpperCase()} cannot hold ${chosen}; use ${CONTAINERS[container].codecs.join(' or ')}.`);
    }
    return chosen;
}
export type HardwareAcceleration = 'no-preference' | 'prefer-hardware' | 'prefer-software';

export interface NativeSinkOptions {
    tool: Ffmpeg;
    /** What each frame is drawn by: its surface is the native renderer the export runs on. */
    context: HostRenderContext;
    /** The size the context draws at: a whole multiple of `output`, which the GPU averages down. */
    render: { width: number; height: number };
    /** The encoded size. */
    output: { width: number; height: number };
    codec: VideoCodec;
    container?: VideoContainer;
    acceleration?: HardwareAcceleration;
    /** Keep what is see-through: VP9 in WebM. */
    transparent?: boolean;
    /** Bits per second. */
    bitrate: number;
    audioBitrate: number;
    /** Write the finished file here and resolve `finalize` to no bytes, instead of reading it into memory. */
    out?: string;
}

/**
 * Frames encoded by the native renderer's own export (`@motionscript/renderer-native`): each is drawn, averaged
 * down to the output size and converted to NV12 on the GPU, and piped into ffmpeg from a thread of the addon's, so
 * drawing and encoding overlap and 1.5 bytes per output pixel cross to the CPU. The encoder is the GPU's own where
 * one opens, else the CPU's (`'prefer-software'` the other way round). The mixed audio arrives after the last frame
 * and is muxed in a second pass with the video copied.
 */
export class NativeSink implements VideoFrameSink<AudioBuffer> {
    private dir: string | null = null;
    private out = '';
    private audio: VideoExportAudio | null = null;
    private readonly renderer: NativeRenderer;
    private readonly container: VideoContainer;

    constructor(private readonly options: NativeSinkOptions) {
        const { render, output } = options;
        if (render.width % output.width !== 0 || render.height !== output.height * (render.width / output.width)) {
            throw new Error(`NativeSink: ${render.width}x${render.height} is not a whole multiple of ${output.width}x${output.height}`);
        }
        this.renderer = options.context.hostSurface.renderer as NativeRenderer;
        this.container = options.container ?? 'mp4';
    }

    async start(info: { fps: number }): Promise<void> {
        const { tool, output, codec, bitrate, acceleration, transparent } = this.options;
        this.dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-export-'));
        this.out = this.options.out ?? path.join(this.dir, `video.${this.container}`);
        try {
            this.renderer.exportBegin({
                width: output.width,
                height: output.height,
                fps: info.fps,
                codec,
                container: this.container,
                bitrate: Math.round(bitrate),
                keyFrameInterval: DEFAULT_KEY_FRAME_INTERVAL,
                ffmpeg: tool.ffmpeg,
                preferSoftware: acceleration === 'prefer-software',
                transparent,
                out: this.out,
            });
        } catch (error) {
            this.cleanup();
            throw codedEncoderError(error);
        }
    }

    async addFrame(): Promise<void> {
        this.renderer.exportFrame();
    }

    async addAudio(mixed: AudioBuffer): Promise<void> {
        this.audio = { pcm: interleave(mixed), sampleRate: mixed.sampleRate, channels: mixed.numberOfChannels, bitrate: this.options.audioBitrate };
    }

    async finalize(): Promise<Uint8Array> {
        try {
            this.renderer.exportFinish(this.audio ?? undefined);
            return this.options.out ? new Uint8Array(0) : new Uint8Array(await fs.promises.readFile(this.out));
        } finally {
            this.cleanup();
        }
    }

    /** Stops ffmpeg and removes what it wrote, for an export that failed before `finalize`. */
    abort(): void {
        this.renderer.exportAbort();
        this.cleanup();
    }

    private cleanup(): void {
        if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
        this.dir = null;
    }
}

/** The addon marks "this ffmpeg has no encoder for the codec that runs here" with `[no-encoder]`: a request the caller can change. */
export function codedEncoderError(error: unknown): unknown {
    const message = (error as Error)?.message ?? '';
    return message.startsWith('[no-encoder] ')
        ? new EngineError('INVALID_OPTION', `${message.slice('[no-encoder] '.length)}; use another codec or an ffmpeg built with one.`, { cause: error })
        : error;
}

/** `video` with `audio` (interleaved f32) as its AAC (MP4) or Opus (WebM) track, the video copied as it is. */
export async function muxAudio(tool: Ffmpeg, video: string, audio: { pcm: Uint8Array; sampleRate: number; channels: number }, audioBitrate: number, out: string, dir: string, container: VideoContainer = 'mp4'): Promise<void> {
    const raw = path.join(dir, 'audio.f32');
    await fs.promises.writeFile(raw, audio.pcm);
    await run(tool.ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', video, '-f', 'f32le', '-ar', String(audio.sampleRate), '-ac', String(audio.channels), '-i', raw,
        '-map', '0:v', '-map', '1:a', '-c:v', 'copy', ...CONTAINERS[container].audio, '-b:a', String(audioBitrate),
        ...CONTAINERS[container].args, out,
    ]);
}
