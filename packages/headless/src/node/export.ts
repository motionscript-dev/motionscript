import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ManifestAssetCatalog, placeTracks, totalFramesOf, type AssetManifest, type FrameRange, type ProjectDocument, type Registry, type RenderIssue } from '@motionscript/core';
import { exportGeometry, mixAudio, mixTimelineAudio, renderTimeline, type MixAudioOptions } from '@motionscript/browser';
import type { HostRenderer } from '@motionscript/renderer';
import { splitFrames } from '../segments.js';
import { interleave } from './audio.js';
import { run, type Ffmpeg } from './ffmpeg.js';
import { FfmpegSink, muxAudio, type VideoCodec } from './sink.js';

/** The page's own defaults (`@motionscript/browser`'s exporter): frames drawn at twice the output and averaged down, AAC at 192 kbps. */
const DEFAULT_SUPERSAMPLE = 2;
const AUDIO_BITRATE = 192_000;

/** The page's default video bitrate (`motionGraphicsBitrate` in `@motionscript/browser`'s exporter, kept off its public surface): bits per pixel per frame, scaled by both axes and the frame rate, clamped. Change both together. */
function defaultBitrate(width: number, height: number, fps: number): number {
    return Math.round(Math.min(100_000_000, Math.max(2_000_000, width * height * fps * 0.2)));
}

export interface InProcessVideo {
    host: HostRenderer;
    tool: Ffmpeg;
    mix: Required<Pick<MixAudioOptions, 'createContext' | 'decode' | 'loadBytes'>>;
}

export interface VideoRequest {
    /** Its fps and viewport resolved. */
    project: ProjectDocument;
    registry: Registry;
    manifest?: AssetManifest;
    scale?: number;
    supersample?: number;
    codec?: VideoCodec;
    bitrate?: number;
    includeAudio?: boolean;
    frames?: FrameRange;
    onProgress?: (progress: number) => void;
    onIssue?: (issue: RenderIssue) => void;
    signal?: AbortSignal;
}

const EMPTY_MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

/**
 * One MP4, as the page's `exportVideo` makes it: the same geometry, the same
 * frame loop (`renderTimeline`), the same mixer graph; drawn by the native
 * renderer and encoded by ffmpeg.
 */
export async function exportVideoInProcess(video: InProcessVideo, request: VideoRequest): Promise<Uint8Array> {
    const { project, registry, scale = 1, supersample = DEFAULT_SUPERSAMPLE, includeAudio = true } = request;
    const viewport = project.viewport!;
    const fps = project.fps!;
    const { output, oversample, renderScale } = exportGeometry(viewport, scale, supersample);
    const render = { width: output.width * oversample, height: output.height * oversample };
    const catalog = new ManifestAssetCatalog(request.manifest ?? EMPTY_MANIFEST);
    const storage = video.host.createStorageAdapter({ catalog, viewport, fps });
    const context = video.host.createRenderContext(storage, render);
    const sink = new FfmpegSink({
        tool: video.tool,
        context,
        render,
        output,
        codec: request.codec ?? 'avc',
        bitrate: request.bitrate ?? defaultBitrate(output.width, output.height, fps),
        audioBitrate: AUDIO_BITRATE,
    });
    try {
        const bytes = await renderTimeline<AudioBuffer>({
            project,
            registry,
            scale: renderScale,
            includeAudio,
            frames: request.frames,
            renderContext: context as never,
            storageAdapter: storage,
            assetCatalog: catalog,
            sink,
            mixer: { mix: (requests, duration) => mixAudio(requests, duration, { ...video.mix, catalog }) },
            onProgress: request.onProgress,
            onIssue: request.onIssue,
            signal: request.signal,
        });
        if (!bytes) throw new Error('The project has no tracks to render.');
        return bytes;
    } catch (error) {
        sink.abort();
        throw error;
    } finally {
        context.dispose();
    }
}

/**
 * Ranges of frames exported at once, each a silent MP4 of its own, joined
 * without re-encoding (ffmpeg's concat demuxer) under one audio track mixed
 * over the whole timeline, as the page's split export does. Every segment is
 * encoded alike in this process, so the parts always join. `null` when there
 * is nothing to split.
 */
export async function exportSplitInProcess(video: InProcessVideo, request: VideoRequest, concurrency: number): Promise<Uint8Array | null> {
    const { project } = request;
    const ranges = splitFrames(totalFramesOf(placeTracks(project.tracks, project.fps!)), concurrency);
    if (ranges.length < 2) return null;
    const segments = await Promise.all(ranges.map((frames) => exportVideoInProcess(video, { ...request, frames, includeAudio: false, onProgress: undefined })));
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-join-'));
    try {
        const files = await Promise.all(segments.map(async (bytes, i) => {
            const file = path.join(dir, `segment-${i}.mp4`);
            await fs.promises.writeFile(file, bytes);
            return file;
        }));
        const list = path.join(dir, 'segments.txt');
        await fs.promises.writeFile(list, files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));
        const joined = path.join(dir, 'joined.mp4');
        await run(video.tool.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', joined]);
        const audio = request.includeAudio === false ? null : await mixTimelineAudio({
            document: project,
            registry: request.registry,
            manifest: request.manifest,
            renderer: video.host as never,
            mix: video.mix,
        });
        if (!audio) return new Uint8Array(await fs.promises.readFile(joined));
        const muxed = path.join(dir, 'muxed.mp4');
        await muxAudio(video.tool, joined, { pcm: interleave(audio), sampleRate: audio.sampleRate, channels: audio.numberOfChannels }, AUDIO_BITRATE, muxed, dir);
        return new Uint8Array(await fs.promises.readFile(muxed));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
