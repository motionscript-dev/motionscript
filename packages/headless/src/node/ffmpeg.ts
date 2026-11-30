import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { EngineError } from '../errors.js';

/** The user's ffmpeg and the ffprobe beside it: video is encoded and decoded with them, so nothing GPL ships in this package. */
export interface Ffmpeg {
    ffmpeg: string;
    ffprobe: string;
    /** The encoders this build has (`libx264`, `aac`, …). */
    encoders: ReadonlySet<string>;
}

const found = new Map<string, Ffmpeg>();

/** `ffmpegPath`, else `ffmpeg` on `PATH`; ffprobe from the same folder, else `PATH`. Checked once per path. */
export function locateFfmpeg(ffmpegPath?: string): Ffmpeg {
    const key = ffmpegPath ?? '';
    const known = found.get(key);
    if (known) return known;
    const ffmpeg = ffmpegPath ?? 'ffmpeg';
    const listed = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    if (listed.error || listed.status !== 0) {
        throw new EngineError(
            'START_FAILED',
            `Rendering video needs ffmpeg, and ${ffmpegPath ? `"${ffmpegPath}"` : 'none on PATH'} runs. Install ffmpeg (with ffprobe) or pass \`ffmpegPath\`.`,
            { cause: listed.error },
        );
    }
    const sibling = ffmpegPath && path.isAbsolute(ffmpegPath) ? path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : 'ffprobe';
    const encoders = new Set<string>();
    for (const line of listed.stdout.split('\n')) {
        const match = /^\s[VAS][.A-Z]{5}\s+(\S+)/.exec(line);
        if (match) encoders.add(match[1]);
    }
    const tool = { ffmpeg, ffprobe: sibling, encoders };
    found.set(key, tool);
    return tool;
}

/** Runs to completion; rejects with ffmpeg's own last lines when it fails. */
export function run(command: string, args: readonly string[], input?: Uint8Array): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) resolve(Buffer.concat(out));
            else reject(new Error(`${path.basename(command)} exited with ${code}: ${tail(Buffer.concat(err).toString('utf8'))}`));
        });
        // A pipe ffmpeg stopped reading (it failed early) must not take the process down.
        child.stdin.on('error', () => undefined);
        child.stdin.end(input);
    });
}

/** The last few lines of a tool's log, which is where it says what went wrong. */
export function tail(log: string): string {
    return log.trim().split('\n').slice(-4).join(' | ');
}

/** Exactly `size` bytes off a stream, or `null` at its end; waits for the bytes rather than taking a short read. */
export function readExactly(stream: Readable, size: number): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
        const attempt = () => {
            const chunk = stream.read(size) as Buffer | null;
            if (chunk !== null) {
                cleanup();
                // An ended stream hands back what is left, which is a truncated frame.
                resolve(chunk.length === size ? chunk : null);
                return true;
            }
            if (stream.readableEnded) {
                cleanup();
                resolve(null);
                return true;
            }
            return false;
        };
        const onEnd = () => {
            cleanup();
            // A partial frame at the end is a truncated stream, which ends it.
            resolve(null);
        };
        const onError = (error: Error) => {
            cleanup();
            reject(error);
        };
        const cleanup = () => {
            stream.off('readable', attempt);
            stream.off('end', onEnd);
            stream.off('error', onError);
        };
        stream.on('readable', attempt);
        stream.on('end', onEnd);
        stream.on('error', onError);
        attempt();
    });
}

/** Writes and waits for the pipe to take it, so a slow encoder slows the frame loop rather than filling memory. */
export function writeAll(child: ChildProcess, bytes: Uint8Array): Promise<void> {
    const stdin = child.stdin!;
    return new Promise((resolve, reject) => {
        if (stdin.destroyed) {
            reject(new Error('the encoder closed its input'));
            return;
        }
        if (stdin.write(bytes)) resolve();
        else {
            const onDrain = () => {
                stdin.off('error', onError);
                resolve();
            };
            const onError = (error: Error) => {
                stdin.off('drain', onDrain);
                reject(error);
            };
            stdin.once('drain', onDrain);
            stdin.once('error', onError);
        }
    });
}
