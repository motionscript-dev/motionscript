import * as esbuild from 'esbuild';
import * as sdk from '@motionscript/core/sdk';
import {
    AudioSink,
    Engine,
    ManifestAssetCatalog,
    type AssetManifest,
    type AudioRequest,
    type EnginePlatform,
    type ExportedStill,
    type ExportStillRequest,
    type ExportVideoRequest,
    type Exporter,
    type DynamicNodeConfig,
    type NodeConstructor,
    type NodeTypeMap,
    type Registry,
    type Size2D,
} from '@motionscript/core';
import { drawFrameAt } from '@motionscript/browser';
import { createHostRenderer, type HostRenderContext, type HostRenderer, type WgpuStorageAdapter } from '@motionscript/renderer';
import { encodeJpeg, encodePng, MsText, NodeRenderer, unpremultiply } from '@motionscript/renderer-node';
import { EngineError } from '../errors.js';
import { nodeImages } from './assets.js';
import { nodeMix } from './audio.js';
import { exportVideoInProcess, type InProcessVideo } from './export.js';
import { locateFfmpeg } from './ffmpeg.js';
import type { VideoCodec } from './sink.js';
import { ffmpegVideos } from './video-clips.js';
import type { ProjectModule } from './entry.js';

const EMPTY_MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

/** A still has no sound, and a server has no speakers. */
class SilentAudio extends AudioSink {
    override get schedulesAudio(): boolean { return false; }
    has(_src: string): boolean { return true; }
    async append(_src: string, _data: ArrayBuffer): Promise<void> { }
    retain(_keep: ReadonlySet<string>): void { }
    schedule(_requests: readonly AudioRequest[]): void { }
    syncTo(_clipTime: number): void { }
    play(_time: number, _speed: number, _reverse: boolean): void { }
    stop(): void { }
}

/** One storage adapter and render context kept across stills, as the page's still renderer keeps its surface and decode cache. */
interface StillTarget {
    viewport: Size2D;
    fps: number;
    registry: Registry;
    catalog: ManifestAssetCatalog;
    storage: WgpuStorageAdapter;
    context: HostRenderContext;
}

/**
 * Stills drawn in this process: `drawFrameAt`, the pass the page runs for a
 * still and for every export frame, into a context drawing through the native
 * renderer, read back and encoded here. Calls are queued, since one surface
 * holds one frame between its draw and its read.
 */
class NodeExporter implements Exporter {
    private target: StillTarget | null = null;
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly host: HostRenderer, private readonly video: () => InProcessVideo) { }

    /** `encode` takes `codec`, `bitrate` (bits per second) and `supersample`. */
    exportVideo(request: ExportVideoRequest): Promise<Uint8Array | void> {
        const encode = (request.encode ?? {}) as { codec?: VideoCodec; bitrate?: number; supersample?: number };
        return exportVideoInProcess(this.video(), { ...request, ...encode });
    }

    exportStill(request: ExportStillRequest): Promise<ExportedStill> {
        const still = this.queue.then(() => this.drawStill(request));
        this.queue = still.catch(() => undefined);
        return still;
    }

    dispose(): void {
        this.target?.context.dispose();
        this.target = null;
    }

    private async drawStill(request: ExportStillRequest): Promise<ExportedStill> {
        const { project, registry, scale = 1, format = 'png' } = request;
        if (project.viewport === undefined || project.fps === undefined) {
            throw new Error('exportStill takes a project whose fps and viewport are resolved — see Session.');
        }
        const target = this.targetFor(project.viewport, project.fps, registry, request.manifest);
        // As a canvas sized `viewport × scale` would be.
        const width = Math.max(1, Math.trunc(project.viewport.width * scale));
        const height = Math.max(1, Math.trunc(project.viewport.height * scale));
        target.context.setSize({ width, height });
        const drawn = await drawFrameAt({
            project,
            registry,
            scale,
            renderContext: target.context as never,
            storageAdapter: target.storage,
            assetCatalog: target.catalog,
            frame: request.frame,
            onIssue: request.onIssue,
        });
        const rgba = unpremultiply(await target.context.readPixels());
        const bytes = format === 'jpeg'
            ? encodeJpeg(rgba, width, height, Math.round((request.quality ?? 0.92) * 100))
            : encodePng(rgba, width, height);
        return { bytes, frame: drawn.frame, totalFrames: drawn.totalFrames };
    }

    /** The kept target, rebuilt when the viewport, fps or registry change; a new manifest only swaps the catalog, keeping decodes. */
    private targetFor(viewport: Size2D, fps: number, registry: Registry, manifest = EMPTY_MANIFEST): StillTarget {
        const t = this.target;
        if (t && t.viewport.width === viewport.width && t.viewport.height === viewport.height && t.fps === fps && t.registry === registry) {
            t.catalog = new ManifestAssetCatalog(manifest);
            t.storage.setCatalog(t.catalog);
            return t;
        }
        t?.context.dispose();
        const catalog = new ManifestAssetCatalog(manifest);
        const storage = this.host.createStorageAdapter({ catalog, viewport, fps });
        const context = this.host.createRenderContext(storage);
        this.target = { viewport, fps, registry, catalog, storage, context };
        return this.target;
    }
}

export interface NodeEngineOptions {
    project: ProjectModule;
    /** An asset's bytes by its document `src`. */
    loadBytes(src: string): Promise<Blob>;
    manifest?: AssetManifest;
    /** Defaults to `ffmpeg` on `PATH`; only video, video clips and audio need it. */
    ffmpegPath?: string;
}

export interface NodeEngine {
    engine: Engine<WgpuStorageAdapter>;
    /** What a video export draws, encodes and mixes with; locates ffmpeg, so it throws `START_FAILED` without one. */
    video(): InProcessVideo;
}

/** A node given as TypeScript source, compiled as the page's default compiler does (`@motionscript/browser`'s `dynamic-nodes.ts`), with native esbuild. */
const dynamicNodes: DynamicNodeConfig = {
    sdk,
    compile: async (source) => (await esbuild.transform(source, { loader: 'ts', format: 'cjs', target: 'es2020' })).code,
};

/**
 * A core `Engine` on this process's GPU: the page's storage, adapter and
 * backend (`createHostRenderer`) over `@motionscript/renderer-node`. Sessions
 * have no playback (`createTicker` is `null`). A node the entry lists as
 * TypeScript source is compiled and registered, in order, before it resolves.
 */
export async function createNodeEngine(options: NodeEngineOptions): Promise<NodeEngine> {
    const { project } = options;
    const raw = project.nodes;
    const classes = Array.isArray(raw) ? raw.filter((n) => typeof n !== 'string') : raw;
    const sources = Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
    const host = createHostRenderer({
        createSurface: (width, height) => {
            const renderer = NodeRenderer.create(width, height);
            return { renderer, memory: renderer.memory };
        },
        createShaper: () => new MsText(),
        images: nodeImages,
        // Opened lazily, so a project without video clips never needs ffmpeg.
        videos: { open: (src, access) => ffmpegVideos(locateFfmpeg(options.ffmpegPath)).open(src, access) },
        loadBytes: options.loadBytes,
    });
    const video = (): InProcessVideo => {
        const tool = locateFfmpeg(options.ffmpegPath);
        return { host, tool, mix: nodeMix(tool, options.loadBytes) };
    };
    const exporter = new NodeExporter(host, video);
    const platform: EnginePlatform<WgpuStorageAdapter> = {
        createStorageAdapter: (deps) => host.createStorageAdapter(deps),
        createRenderContext: (storage) => host.createRenderContext(storage),
        createMeasureContext: (storage) => host.createMeasureContext(storage),
        createAudioSink: () => new SilentAudio(),
        createTicker: () => null,
        createExporter: () => exporter,
        dispose: () => exporter.dispose(),
    };
    const engine = new Engine<WgpuStorageAdapter>(platform, {
        nodes: classes as NodeTypeMap | readonly NodeConstructor[] | undefined,
        shaders: project.shaders as never,
        viewport: project.default?.viewport,
        fps: project.default?.fps,
        manifest: options.manifest,
        dynamicNodes,
    });
    for (const source of sources) {
        try {
            await engine.registerNode(source);
        } catch (cause) {
            engine.dispose();
            throw new EngineError('START_FAILED', `The project entry failed to load: a source node did not compile: ${(cause as Error).message}`, { cause });
        }
    }
    return { engine, video };
}

/** Drops the process's GPU device. Call once every engine is disposed. */
export function releaseGpu(): void {
    NodeRenderer.releaseDevice();
}
