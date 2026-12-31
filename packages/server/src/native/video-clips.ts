import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenedVideo, ReaderSample, VideoOpener } from '@motionscript/renderer';
import { readExactly, run, type Ffmpeg } from './ffmpeg.js';

interface Probe {
    streams?: { width?: number; height?: number; duration?: string; codec_name?: string; pix_fmt?: string; color_space?: string; tags?: Record<string, string>; side_data_list?: { rotation?: number }[] }[];
    format?: { duration?: string };
}

const ALPHA_DECODERS: Record<string, string> = { vp8: 'libvpx', vp9: 'libvpx-vp9' };

/**
 * Video clips decoded by ffmpeg. A clip's bytes are written to a temporary
 * file (seeking needs one) and each stream is one ffmpeg process seeking to
 * its start and piping display-size RGBA frames; `showinfo` on stderr gives
 * each frame's time. An untagged clip is read as BT.709, as browsers read HD
 * video; ffmpeg's own default is BT.601.
 */
export function ffmpegVideos(tool: Ffmpeg): VideoOpener {
    return {
        async open(src, access): Promise<OpenedVideo> {
            const url = access.address();
            const blob = (access.local ? await access.local(url).catch(() => null) : null) ?? await access.bytes(url);
            const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-clip-'));
            const file = path.join(dir, 'clip');
            await fs.promises.writeFile(file, new Uint8Array(await blob.arrayBuffer()));
            // On Windows a decoder still exiting holds the file (EPERM): retry, and never fail a render over a temp folder.
            const remove = () => {
                try {
                    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
                } catch {
                    // Left for the OS to clean up.
                }
            };
            try {
                const probe = JSON.parse((await run(tool.ffprobe, [
                    '-v', 'error', '-select_streams', 'v:0',
                    '-show_entries', 'stream=codec_name,pix_fmt,width,height,duration,color_space:stream_tags=alpha_mode:stream_side_data=rotation:format=duration',
                    '-of', 'json', file,
                ])).toString('utf8')) as Probe;
                const stream = probe.streams?.[0];
                if (!stream?.width || !stream.height) throw new Error(`loadVideo(${src}): no video track`);
                const rotation = Math.abs(stream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0) % 180;
                // ffmpeg turns a rotated clip upright, so its frames come out display-size.
                const [width, height] = rotation === 90 ? [stream.height, stream.width] : [stream.width, stream.height];
                const duration = Number(stream.duration ?? probe.format?.duration ?? 0);
                // ffmpeg's own VP8 and VP9 decoders leave the alpha channel out; libvpx reads it.
                const seeThrough = Object.entries(stream.tags ?? {}).some(([name, value]) => name.toLowerCase() === 'alpha_mode' && value === '1');
                const decoder = seeThrough ? ALPHA_DECODERS[stream.codec_name ?? ''] : undefined;
                const alpha = seeThrough || /^(yuva|ya|gbrap|rgba|bgra|argb|abgr|pal8)/.test(stream.pix_fmt ?? '');
                const matrix = ['unknown', 'bt709'].includes(stream.color_space ?? 'unknown') ? 'bt709' : 'auto';
                return {
                    duration,
                    width,
                    height,
                    frames: {
                        samples: (start) => frames(tool, file, start, width, height, matrix, alpha, decoder),
                        // ffmpeg seeks accurately from any time, so a far ask always opens a stream there.
                        keyFrameAt: async (time) => time,
                    },
                    dispose: remove,
                };
            } catch (error) {
                remove();
                throw error;
            }
        },
    };
}

async function* frames(tool: Ffmpeg, file: string, start: number, width: number, height: number, matrix: string, alpha: boolean, decoder?: string): AsyncGenerator<ReaderSample, void, unknown> {
    const child = spawn(tool.ffmpeg, [
        '-hide_banner', '-loglevel', 'info', '-nostats',
        '-ss', String(Math.max(0, start)), '-copyts', ...(decoder ? ['-c:v', decoder] : []), '-i', file,
        '-map', '0:v:0', '-an',
        '-vf', `scale=in_color_matrix=${matrix}:flags=accurate_rnd+full_chroma_int,${alpha ? 'format=gbrap,premultiply=inplace=1,' : ''}format=rgba,showinfo`,
        '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const times: number[] = [];
    let waiting: (() => void) | null = null;
    let log = '';
    let lines = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
        lines += chunk;
        log = (log + chunk).slice(-4000);
        let newline: number;
        while ((newline = lines.indexOf('\n')) >= 0) {
            const line = lines.slice(0, newline);
            lines = lines.slice(newline + 1);
            const match = /Parsed_showinfo.*pts_time:\s*(-?[\d.]+)/.exec(line);
            if (match) {
                times.push(Number(match[1]));
                waiting?.();
            }
        }
    });
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    const size = width * height * 4;
    try {
        for (;;) {
            const pixels = await readExactly(child.stdout, size);
            if (!pixels) break;
            // Its time arrives on stderr, possibly just after the frame.
            while (times.length === 0) {
                const done = await Promise.race([new Promise<'line'>((resolve) => (waiting = () => resolve('line'))), exited.then(() => 'exit' as const)]);
                waiting = null;
                if (done === 'exit' && times.length === 0) throw new Error(`ffmpeg gave a frame of ${file} without its time`);
            }
            const timestamp = times.shift()!;
            const data = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
            yield { timestamp, image: async () => ({ width, height, data }), close() {} };
        }
        const code = await exited;
        if (code !== 0 && code !== null) throw new Error(`ffmpeg could not decode ${file}: ${log.trim().split('\n').slice(-3).join(' | ')}`);
    } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
    }
}
