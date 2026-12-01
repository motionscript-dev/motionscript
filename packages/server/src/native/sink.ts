import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VideoFrameSink } from '@motionscript/runtime';
import type { HostRenderContext } from '@motionscript/renderer';
import { EngineError } from '../errors.js';
import { interleave } from './audio.js';
import { run, tail, writeAll, type Ffmpeg } from './ffmpeg.js';

export type VideoCodec = 'avc' | 'hevc' | 'av1' | 'vp9';

/** The ffmpeg encoder for each codec, in order of preference, and its own settings. */
const ENCODERS: Record<VideoCodec, { name: string; args: string[] }[]> = {
    avc: [{ name: 'libx264', args: [] }],
    // `hvc1` so QuickTime and Safari play it, as they would WebCodecs' output.
    hevc: [{ name: 'libx265', args: ['-tag:v', 'hvc1'] }],
    av1: [{ name: 'libsvtav1', args: [] }, { name: 'libaom-av1', args: ['-cpu-used', '6', '-row-mt', '1'] }],
    vp9: [{ name: 'libvpx-vp9', args: ['-row-mt', '1'] }],
};

/** The encoder this ffmpeg has for `codec`, or a coded error naming what is missing. */
export function encoderFor(tool: Ffmpeg, codec: VideoCodec): { name: string; args: string[] } {
    const encoder = ENCODERS[codec].find((e) => tool.encoders.has(e.name));
    if (!encoder) {
        throw new EngineError('INVALID_OPTION', `This ffmpeg has no ${codec} encoder (${ENCODERS[codec].map((e) => e.name).join(' or ')}); use another codec or an ffmpeg built with one.`);
    }
    return encoder;
}

export interface FfmpegSinkOptions {
    tool: Ffmpeg;
    /** What each frame is read back from. */
    context: HostRenderContext;
    /** The size the context draws at: a whole multiple of `output`, which ffmpeg averages down. */
    render: { width: number; height: number };
    /** The encoded size. */
    output: { width: number; height: number };
    codec: VideoCodec;
    /** Bits per second. */
    bitrate: number;
    audioBitrate: number;
}

/**
 * Frames read back from the render context and written raw to ffmpeg, which
 * downsamples, converts to BT.709 4:2:0 and encodes MP4 with a key frame every
 * second, as the page's WebCodecs sink does. The mixed audio arrives after the
 * last frame, so it is muxed in a second pass with the video copied.
 */
export class FfmpegSink implements VideoFrameSink<AudioBuffer> {
    private dir: string | null = null;
    private child: ChildProcess | null = null;
    private exit: Promise<number | null> | null = null;
    private log = '';
    private audio: { pcm: Uint8Array; sampleRate: number; channels: number } | null = null;

    constructor(private readonly options: FfmpegSinkOptions) { }

    /** `info`'s size is `viewport × scale` before rounding to even; the frames are `render`-sized. */
    async start(info: { fps: number }): Promise<void> {
        const { tool, render, output, codec, bitrate } = this.options;
        const encoder = encoderFor(tool, codec);
        this.dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-export-'));
        const keyframes = Math.max(1, Math.round(info.fps));
        this.child = spawn(tool.ffmpeg, [
            '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${render.width}x${render.height}`, '-framerate', String(info.fps), '-i', 'pipe:0',
            '-vf', `scale=${output.width}:${output.height}:flags=area:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
            '-c:v', encoder.name, ...encoder.args,
            '-b:v', String(Math.round(bitrate)), '-g', String(keyframes),
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
            '-an', '-movflags', '+faststart', path.join(this.dir, 'video.mp4'),
        ], { stdio: ['pipe', 'ignore', 'pipe'] });
        this.child.stderr!.setEncoding('utf8');
        this.child.stderr!.on('data', (chunk: string) => (this.log = (this.log + chunk).slice(-4000)));
        this.child.stdin!.on('error', () => undefined);
        this.exit = new Promise((resolve) => this.child!.on('close', resolve));
    }

    async addFrame(): Promise<void> {
        const pixels = await this.options.context.readPixels();
        try {
            await writeAll(this.child!, pixels);
        } catch (cause) {
            await this.exit;
            throw new Error(`ffmpeg stopped encoding: ${tail(this.log) || (cause as Error).message}`, { cause });
        }
    }

    async addAudio(mixed: AudioBuffer): Promise<void> {
        this.audio = { pcm: interleave(mixed), sampleRate: mixed.sampleRate, channels: mixed.numberOfChannels };
    }

    async finalize(): Promise<Uint8Array> {
        const dir = this.dir!;
        try {
            this.child!.stdin!.end();
            const code = await this.exit;
            if (code !== 0) throw new Error(`ffmpeg failed to encode (${code}): ${tail(this.log)}`);
            const video = path.join(dir, 'video.mp4');
            if (!this.audio) return new Uint8Array(await fs.promises.readFile(video));
            const muxed = path.join(dir, 'muxed.mp4');
            await muxAudio(this.options.tool, video, this.audio, this.options.audioBitrate, muxed, dir);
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

/** `video` with `audio` (interleaved f32) as its AAC track, the video copied as it is. */
export async function muxAudio(tool: Ffmpeg, video: string, audio: { pcm: Uint8Array; sampleRate: number; channels: number }, audioBitrate: number, out: string, dir: string): Promise<void> {
    const raw = path.join(dir, 'audio.f32');
    await fs.promises.writeFile(raw, audio.pcm);
    await run(tool.ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', video, '-f', 'f32le', '-ar', String(audio.sampleRate), '-ac', String(audio.channels), '-i', raw,
        '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', String(audioBitrate),
        '-movflags', '+faststart', out,
    ]);
}
