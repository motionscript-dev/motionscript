import * as sdk from '@motionscript/core/sdk';
import {
    EMPTY_MANIFEST,
    Engine,
    ManifestAssetCatalog,
    type AssetManifest,
    type DataAnswers,
    type EnginePlatform,
    type ExportedStill,
    type ExportStillRequest,
    type ExportVideoRequest,
    type DynamicNodeConfig,
    type Exporter,
    type NodeConstructor,
    type NodeTypeMap,
    type Registry,
    type Size2D,
} from '@motionscript/core';
import { DYNAMIC_NODE_TRANSFORM, drawFrameAt, dynamicNodeConfig, NoopAudioSink } from '@motionscript/runtime';
import { createHostRenderer, type HostRenderContext, type HostRenderer, type WgpuStorageAdapter } from '@motionscript/renderer';
import { buildSolid, encodeJpeg, encodePng, MsText, NativeRenderer, unpremultiply } from '@motionscript/renderer-native';
import { EngineError } from '../errors.js';
import { nativeImages } from './assets.js';
import { loadWebAudio, nativeAudio } from './audio.js';
import { exportVideoInProcess, type InProcessVideo } from './export.js';
import { locateFfmpeg } from './ffmpeg.js';
import type { HardwareAcceleration, VideoCodec } from './sink.js';
import { ffmpegVideos } from './video-clips.js';
import type { ProjectModule } from './entry.js';
import { openStage, type ServerStage3D } from './stage3d.js';

/** Lets the event loop turn once. What the addon handed over (a still's pixels, a solid's mesh) is freed only then, and a caller that awaits one still after another never gets there by itself. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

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
class NativeExporter implements Exporter {
    private target: StillTarget | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private stopped = false;

    constructor(private readonly host: HostRenderer, private readonly video: () => Promise<InProcessVideo>) { }

    /** `encode` takes `codec`, `bitrate` (bits per second), `supersample` and `hardwareAcceleration`. */
    async exportVideo(request: ExportVideoRequest): Promise<Uint8Array | void> {
        const encode = (request.encode ?? {}) as { codec?: VideoCodec; bitrate?: number; supersample?: number; hardwareAcceleration?: HardwareAcceleration };
        return exportVideoInProcess(await this.video(), { ...request, ...encode });
    }

    exportStill(request: ExportStillRequest): Promise<ExportedStill> {
        return this.queued(() => this.drawStill(request));
    }

    /** Draws `request`'s frame, then runs `work` with its 3D stage `stage` still live. */
    withStage3D<T>(request: ExportStillRequest & { stage?: string }, work: (stage: ServerStage3D) => Promise<T>): Promise<T> {
        return this.queued(async () => {
            const { project, registry, stage } = request;
            const target = this.targetFor(project.viewport!, project.fps!, registry, request.manifest);
            target.context.setSize(project.viewport!);
            target.context.frameBackground = 'black';
            let result: { value: T } | null = null;
            await drawFrameAt({
                project,
                registry,
                renderContext: target.context,
                storageAdapter: target.storage,
                assetCatalog: target.catalog,
                frame: request.frame,
                onIssue: request.onIssue,
                inspect: async (live) => {
                    result = { value: await work(openStage(live, target.context, target.storage, stage)) };
                },
            });
            return result!.value;
        });
    }

    /** What waits for its turn is refused, and nothing is drawn anew. */
    stop(): void {
        this.stopped = true;
    }

    dispose(): void {
        this.stop();
        this.target?.context.dispose();
        this.target = null;
    }

    private queued<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(() => {
            if (this.stopped) throw new EngineError('CLOSED', 'The engine was closed.');
            return work();
        });
        this.queue = run.catch(() => undefined).then(turn);
        return this.queue.then(() => run);
    }

    private async drawStill(request: ExportStillRequest): Promise<ExportedStill> {
        const { project, registry, scale = 1, format = 'png', transparent = false } = request;
        if (transparent && format === 'jpeg') throw new EngineError('INVALID_OPTION', 'A JPEG has no alpha channel; `transparent` takes a PNG.');
        if (project.viewport === undefined || project.fps === undefined) {
            throw new Error('exportStill takes a project whose fps and viewport are resolved — see Session.');
        }
        const target = this.targetFor(project.viewport, project.fps, registry, request.manifest);
        // As a canvas sized `viewport × scale` would be.
        const width = Math.max(1, Math.trunc(project.viewport.width * scale));
        const height = Math.max(1, Math.trunc(project.viewport.height * scale));
        target.context.setSize({ width, height });
        target.context.frameBackground = transparent ? 'transparent' : 'black';
        const drawn = await drawFrameAt({
            project,
            registry,
            scale,
            renderContext: target.context,
            storageAdapter: target.storage,
            assetCatalog: target.catalog,
            frame: request.frame,
            sampling: request.sampling,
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
            t.catalog = new ManifestAssetCatalog(manifest, registry.data);
            t.storage.setCatalog(t.catalog);
            return t;
        }
        t?.context.dispose();
        const catalog = new ManifestAssetCatalog(manifest, registry.data);
        const storage = this.host.createStorageAdapter({ catalog, viewport, fps });
        const context = this.host.createRenderContext(storage);
        this.target = { viewport, fps, registry, catalog, storage, context };
        return this.target;
    }
}

export interface NativeEngineOptions {
    project: ProjectModule;
    /** An asset's bytes by its document `src`. */
    loadBytes(src: string): Promise<Blob>;
    manifest?: AssetManifest;
    /** Defaults to `ffmpeg` on `PATH`; only video, video clips and audio need it. */
    ffmpegPath?: string;
    /** How a node given as TypeScript source compiles, and the modules it may import; native esbuild and the SDK by default. */
    dynamicNodes?: Partial<DynamicNodeConfig>;
    /** Over what the entry exports as `data`. */
    data?: DataAnswers;
}

export interface NativeEngine {
    engine: Engine<WgpuStorageAdapter>;
    /** What a video export draws, encodes and mixes with; locates ffmpeg and loads the mixer, so it rejects with `START_FAILED` without them. */
    video(): Promise<InProcessVideo>;
    /** A frame's 3D stage, live while `work` runs. */
    withStage3D: NativeExporter['withStage3D'];
    /** Refuses the stills that wait for their turn, for an engine about to be disposed. */
    stop(): void;
}

/**
 * A core `Engine` on this process's GPU: the page's storage, adapter and
 * backend (`createHostRenderer`) over `@motionscript/renderer-native`. Sessions
 * have no playback (`createTicker` is `null`). A node the entry lists as
 * TypeScript source is compiled and registered, in order, before it resolves.
 */
export async function createNativeEngine(options: NativeEngineOptions): Promise<NativeEngine> {
    const { project } = options;
    const raw = project.nodes;
    const classes = Array.isArray(raw) ? raw.filter((n) => typeof n !== 'string') : raw;
    const sources = Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
    const host = createHostRenderer({
        createSurface: (width, height) => {
            const renderer = NativeRenderer.create(width, height);
            return { renderer, memory: renderer.memory };
        },
        createShaper: () => new MsText(),
        buildSolid,
        images: nativeImages,
        // Opened lazily, so a project without video clips never needs ffmpeg.
        videos: { open: (src, access) => ffmpegVideos(locateFfmpeg(options.ffmpegPath)).open(src, access) },
        loadBytes: options.loadBytes,
    });
    const video = async (): Promise<InProcessVideo> => {
        const tool = locateFfmpeg(options.ffmpegPath);
        return { host, tool, mix: nativeAudio(await loadWebAudio(), tool, options.loadBytes) };
    };
    const exporter = new NativeExporter(host, video);
    const platform: EnginePlatform<WgpuStorageAdapter> = {
        createStorageAdapter: (deps) => host.createStorageAdapter(deps),
        createRenderContext: (storage) => host.createRenderContext(storage),
        createMeasureContext: (storage) => host.createMeasureContext(storage),
        createAudioSink: () => new NoopAudioSink(),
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
        data: { ...project.data, ...options.data },
        dynamicNodes: dynamicNodeConfig(options.dynamicNodes, { sdk, compile: compileWithEsbuild }),
    });
    for (const source of sources) {
        try {
            await engine.registerNode(source);
        } catch (cause) {
            engine.dispose();
            throw new EngineError('START_FAILED', `The project entry failed to load: a source node did not compile: ${(cause as Error).message}`, { cause });
        }
    }
    return { engine, video, withStage3D: (request, work) => exporter.withStage3D(request, work), stop: () => exporter.stop() };
}

/** Native esbuild, loaded on the first source node: a host passing its own compiler (or none) never loads it. */
async function compileWithEsbuild(source: string): Promise<string> {
    const esbuild = await import('esbuild');
    return (await esbuild.transform(source, DYNAMIC_NODE_TRANSFORM)).code;
}

/** Drops the process's GPU device. Call once every engine is disposed. */
export function releaseGpu(): void {
    NativeRenderer.releaseDevice();
}
