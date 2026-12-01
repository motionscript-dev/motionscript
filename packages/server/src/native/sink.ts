import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_KEY_FRAME_INTERVAL, type VideoFrameSink } from '@motionscript/runtime';
import type { HostRenderContext } from '@motionscript/renderer';
import { EngineError } from '../errors.js';
import { interleave } from './audio.js';
import { run, tail, writeAll, type Ffmpeg } from './ffmpeg.js';

export type VideoCodec = 'avc' | 'hevc' | 'av1' | 'vp9';
export type VideoContainer = 'mp4' | 'webm';

/** What each container holds: WebM carries only the royalty-free codecs, and Opus rather than AAC. */
const CONTAINERS: Record<VideoContainer, { codecs: readonly VideoCodec[]; audio: string[]; args: string[] }> = {
    mp4: { codecs: ['avc', 'hevc', 'av1', 'vp9'], audio: ['-c:a', 'aac'], args: ['-movflags', '+faststart'] },
    // Opus runs at 48 kHz whatever the mix was rendered at.
    webm: { codecs: ['vp9', 'av1'], audio: ['-c:a', 'libopus', '-ar', '48000'], args: [] },
};

/** The codec a container defaults to, and a coded error for one it cannot hold. */
export function codecFor(container: VideoContainer, codec?: VideoCodec): VideoCodec {
    const chosen = codec ?? CONTAINERS[container].codecs[0];
    if (!CONTAINERS[container].codecs.includes(chosen)) {
        throw new EngineError('INVALID_OPTION', `${container.toUpperCase()} cannot hold ${chosen}; use ${CONTAINERS[container].codecs.join(' or ')}.`);
    }
    return chosen;
}
export type HardwareAcceleration = 'no-preference' | 'prefer-hardware' | 'prefer-software';

interface Encoder {
    name: string;
    args: string[];
    /** A GPU or media-engine encoder: listed by an ffmpeg built with it whether or not this machine has the hardware, so it is probed before use. */
    hardware?: boolean;
}

/** The ffmpeg encoders for each codec, hardware first, and their own settings. `hvc1` so QuickTime and Safari play HEVC, as they would WebCodecs' output. */
const ENCODERS: Record<VideoCodec, Encoder[]> = {
    avc: [
        { name: 'h264_videotoolbox', args: [], hardware: true },
        { name: 'h264_nvenc', args: ['-preset', 'p5'], hardware: true },
        { name: 'libx264', args: [] },
    ],
    hevc: [
        { name: 'hevc_videotoolbox', args: ['-tag:v', 'hvc1'], hardware: true },
        { name: 'hevc_nvenc', args: ['-preset', 'p5', '-tag:v', 'hvc1'], hardware: true },
        { name: 'libx265', args: ['-tag:v', 'hvc1'] },
    ],
    av1: [
        { name: 'av1_nvenc', args: ['-preset', 'p5'], hardware: true },
        { name: 'libsvtav1', args: [] },
        { name: 'libaom-av1', args: ['-cpu-used', '6', '-row-mt', '1'] },
    ],
    vp9: [{ name: 'libvpx-vp9', args: ['-row-mt', '1'] }],
};

const probed = new Map<string, boolean>();

/** Whether a hardware encoder this ffmpeg lists encodes here: a tenth of a second of black, once per process. */
function encodesHere(tool: Ffmpeg, name: string): boolean {
    const key = `${tool.ffmpeg}\0${name}`;
    let works = probed.get(key);
    if (works === undefined) {
        const probe = spawnSync(tool.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=0.1', '-pix_fmt', 'yuv420p', '-c:v', name, '-f', 'null', '-'], { timeout: 15_000 });
        works = probe.status === 0;
        probed.set(key, works);
    }
    return works;
}

/**
 * The encoder for `codec`: the machine's hardware encoder where it has one that works (VideoToolbox on a Mac, NVENC
 * on an NVIDIA GPU), else ffmpeg's software one, as the browser's `'no-preference'` picks; `'prefer-software'` tries
 * the software ones first. A coded error when this ffmpeg has none.
 */
export function encoderFor(tool: Ffmpeg, codec: VideoCodec, acceleration: HardwareAcceleration = 'no-preference'): Encoder {
    const listed = ENCODERS[codec].filter((e) => tool.encoders.has(e.name));
    const ordered = acceleration === 'prefer-software' ? [...listed.filter((e) => !e.hardware), ...listed.filter((e) => e.hardware)] : listed;
    const encoder = ordered.find((e) => !e.hardware || encodesHere(tool, e.name));
    if (!encoder) {
        throw new EngineError('INVALID_OPTION', `This ffmpeg has no ${codec} encoder that runs here (${ENCODERS[codec].map((e) => e.name).join(', ')}); use another codec or an ffmpeg built with one.`);
    }
    return encoder;
}

export interface FfmpegSinkOptions {
    tool: Ffmpeg;
    /** What each frame is read back from. */
    context: HostRenderContext;
    /** The size the context draws at: a whole multiple of `output`, which the GPU averages down before the readback. */
    render: { width: number; height: number };
    /** The encoded size. */
    output: { width: number; height: number };
    codec: VideoCodec;
    container?: VideoContainer;
    acceleration?: HardwareAcceleration;
    /** Bits per second. */
    bitrate: number;
    audioBitrate: number;
}

/**
 * Frames averaged down to the output size on the GPU, read back and written
 * raw to ffmpeg, which converts to BT.709 4:2:0 and encodes MP4 or WebM with
 * a key frame every `DEFAULT_KEY_FRAME_INTERVAL`, as the page's WebCodecs sink does. One frame's write is
 * left in flight while the next is drawn, so drawing and encoding overlap. The
 * mixed audio arrives after the last frame, so it is muxed in a second pass
 * with the video copied.
 */
export class FfmpegSink implements VideoFrameSink<AudioBuffer> {
    private dir: string | null = null;
    private child: ChildProcess | null = null;
    private exit: Promise<number | null> | null = null;
    private log = '';
    private audio: { pcm: Uint8Array; sampleRate: number; channels: number } | null = null;
    /** The previous frame's write, settled with its failure (never rejecting, so nothing goes unhandled while a frame draws). */
    private writing: Promise<unknown> = Promise.resolve();
    private readonly downsample: number;
    private readonly container: VideoContainer;

    constructor(private readonly options: FfmpegSinkOptions) {
        this.container = options.container ?? 'mp4';
        const { render, output } = options;
        this.downsample = render.width / output.width;
        if (!Number.isInteger(this.downsample) || render.height !== output.height * this.downsample) {
            throw new Error(`FfmpegSink: ${render.width}x${render.height} is not a whole multiple of ${output.width}x${output.height}`);
        }
    }

    /** `info`'s size is `viewport × scale` before rounding to even; the frames are `render`-sized. */
    async start(info: { fps: number }): Promise<void> {
        const { tool, output, codec, bitrate } = this.options;
        const encoder = encoderFor(tool, codec, this.options.acceleration);
        this.dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-export-'));
        const keyframes = Math.max(1, Math.round(info.fps * DEFAULT_KEY_FRAME_INTERVAL));
        this.child = spawn(tool.ffmpeg, [
            '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${output.width}x${output.height}`, '-framerate', String(info.fps), '-i', 'pipe:0',
            '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
            '-c:v', encoder.name, ...encoder.args,
            '-b:v', String(Math.round(bitrate)), '-g', String(keyframes),
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
            '-an', ...CONTAINERS[this.container].args, path.join(this.dir, `video.${this.container}`),
        ], { stdio: ['pipe', 'ignore', 'pipe'] });
        this.child.stderr!.setEncoding('utf8');
        this.child.stderr!.on('data', (chunk: string) => (this.log = (this.log + chunk).slice(-4000)));
        this.child.stdin!.on('error', () => undefined);
        this.exit = new Promise((resolve) => this.child!.on('close', resolve));
    }

    async addFrame(): Promise<void> {
        const pixels = await this.options.context.readPixels(this.downsample);
        await this.settleWrite();
        this.writing = writeAll(this.child!, pixels).then(() => null, (cause: Error) => cause);
    }

    /** Waits for the frame in flight; throws ffmpeg's own words if it stopped taking frames. */
    private async settleWrite(): Promise<void> {
        const cause = await this.writing;
        if (cause instanceof Error) {
            await this.exit;
            throw new Error(`ffmpeg stopped encoding: ${tail(this.log) || cause.message}`, { cause });
        }
    }

    async addAudio(mixed: AudioBuffer): Promise<void> {
        this.audio = { pcm: interleave(mixed), sampleRate: mixed.sampleRate, channels: mixed.numberOfChannels };
    }

    async finalize(): Promise<Uint8Array> {
        const dir = this.dir!;
        try {
            await this.settleWrite();
            this.child!.stdin!.end();
            const code = await this.exit;
            if (code !== 0) throw new Error(`ffmpeg failed to encode (${code}): ${tail(this.log)}`);
            const video = path.join(dir, `video.${this.container}`);
            if (!this.audio) return new Uint8Array(await fs.promises.readFile(video));
            const muxed = path.join(dir, `muxed.${this.container}`);
            await muxAudio(this.options.tool, video, this.audio, this.options.audioBitrate, muxed, dir, this.container);
            return new Uint8Array(await fs.promises.readFile(muxed));
        } finally {
            this.cleanup();
        }
    }

    /** Ends ffmpeg and removes what it wrote, for an export that failed before `finalize`. */
    abort(): void {
        if (this.child && this.child.exitCode === null) this.child.kill('SIGKILL');
        this.cleanup();
    }

    private cleanup(): void {
        if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
        this.dir = null;
    }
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
