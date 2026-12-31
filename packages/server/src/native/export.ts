import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EMPTY_MANIFEST, ManifestAssetCatalog, placeTracks, totalFramesOf, type AssetManifest, type FrameRange, type FrameSampling, type ProjectDocument, type Registry, type RenderIssue } from '@motionscript/core';
import {
    DEFAULT_AUDIO_BITRATE, encodeWav, exportBitrate, exportGeometry, exportSupersample, mixAudio, mixTimelineAudio, motionGraphicsBitrate, renderTimeline,
    type AudioPlatform, type ExportQuality,
} from '@motionscript/runtime';
import type { HostRenderer } from '@motionscript/renderer';
import { splitFrames } from '../segments.js';
import { interleave } from './audio.js';
import { run, type Ffmpeg } from './ffmpeg.js';
import { codecFor, containerFor, muxAudio, NativeSink, type HardwareAcceleration, type VideoCodec, type VideoContainer } from './sink.js';

export interface InProcessVideo {
    host: HostRenderer;
    tool: Ffmpeg;
    mix: Required<AudioPlatform>;
}

export interface VideoRequest {
    /** Its fps and viewport resolved. */
    project: ProjectDocument;
    registry: Registry;
    manifest?: AssetManifest;
    scale?: number;
    supersample?: number;
    sampling?: FrameSampling;
    codec?: VideoCodec;
    container?: VideoContainer;
    transparent?: boolean;
    hardwareAcceleration?: HardwareAcceleration;
    /** Sizes the bitrate when `bitrate` is not given (`exportBitrate`); neither gives `motionGraphicsBitrate`. */
    quality?: ExportQuality;
    bitrate?: number;
    includeAudio?: boolean;
    frames?: FrameRange;
    /** Write the finished file here; the export then resolves to no bytes. */
    out?: string;
    onProgress?: (progress: number) => void;
    onIssue?: (issue: RenderIssue) => void;
    signal?: AbortSignal;
}

/**
 * One MP4 or WebM, as the page's `exportVideo` makes it: the same geometry,
 * the same frame loop (`renderTimeline`), the same mixer graph; drawn by the
 * native renderer and encoded by ffmpeg. With `frames`, those frames alone,
 * silent and timestamped from 0: one segment of a split export.
 */
export async function exportVideoInProcess(video: InProcessVideo, request: VideoRequest): Promise<Uint8Array> {
    const { project, registry, scale = 1, sampling, includeAudio = true, transparent } = request;
    const supersample = exportSupersample(request.supersample, sampling, project);
    const viewport = project.viewport!;
    const fps = project.fps!;
    const container = containerFor(request.container, transparent);
    const codec = codecFor(container, request.codec, transparent);
    const { output, oversample, renderScale } = exportGeometry(viewport, scale, supersample);
    const render = { width: output.width * oversample, height: output.height * oversample };
    const catalog = new ManifestAssetCatalog(request.manifest ?? EMPTY_MANIFEST, registry.data);
    const storage = video.host.createStorageAdapter({ catalog, viewport, fps });
    const context = video.host.createRenderContext(storage, render);
    context.frameBackground = transparent ? 'transparent' : 'black';
    const sink = new NativeSink({
        tool: video.tool,
        context,
        render,
        output,
        codec,
        container,
        transparent,
        acceleration: request.hardwareAcceleration,
        bitrate: request.bitrate ?? (request.quality
            ? exportBitrate(request.quality, output.width, output.height, fps, codec)
            : motionGraphicsBitrate(output.width, output.height, fps)),
        audioBitrate: DEFAULT_AUDIO_BITRATE,
        out: request.out,
    });
    try {
        const bytes = await renderTimeline<AudioBuffer>({
            project,
            registry,
            scale: renderScale,
            outputScale: scale,
            sampling,
            includeAudio,
            frames: request.frames,
            renderContext: context,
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
    const ext = containerFor(request.container, request.transparent);
    const segments = await Promise.all(ranges.map((frames) => exportVideoInProcess(video, { ...request, frames, includeAudio: false, onProgress: undefined, out: undefined })));
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'motionscript-join-'));
    try {
        const files = await Promise.all(segments.map(async (bytes, i) => {
            const file = path.join(dir, `segment-${i}.${ext}`);
            await fs.promises.writeFile(file, bytes);
            return file;
        }));
        const list = path.join(dir, 'segments.txt');
        await fs.promises.writeFile(list, files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));
        const joined = path.join(dir, `joined.${ext}`);
        await run(video.tool.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...(ext === 'mp4' ? ['-movflags', '+faststart'] : []), joined]);
        const audio = request.includeAudio === false ? null : await mixInProcess(video, request);
        let finished = joined;
        if (audio) {
            finished = path.join(dir, `muxed.${ext}`);
            await muxAudio(video.tool, joined, { pcm: interleave(audio), sampleRate: audio.sampleRate, channels: audio.numberOfChannels }, DEFAULT_AUDIO_BITRATE, finished, dir, ext);
        }
        if (!request.out) return new Uint8Array(await fs.promises.readFile(finished));
        await fs.promises.copyFile(finished, request.out);
        return new Uint8Array(0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/** The timeline's audio mixed alone, as a split export's coordinator mixes it once for every segment; `null` when nothing plays. */
export function mixInProcess(video: InProcessVideo, request: Pick<VideoRequest, 'project' | 'registry' | 'manifest'> & { sampleRate?: number }): Promise<AudioBuffer | null> {
    return mixTimelineAudio({
        document: request.project,
        registry: request.registry,
        manifest: request.manifest,
        sampleRate: request.sampleRate,
        renderer: video.host,
        mix: video.mix,
    });
}

/** {@link mixInProcess} as a 16-bit PCM WAV file. */
export async function mixWavInProcess(video: InProcessVideo, request: Parameters<typeof mixInProcess>[1]): Promise<Uint8Array | null> {
    const mixed = await mixInProcess(video, request);
    return mixed ? encodeWav(mixed) : null;
}
