import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import {
    canvas3DResourceOf,
    isProjectDocument,
    migrateDocument,
    registryVocabulary,
    resolveProjectDocument,
    validateDocument,
    validateProjectDocument,
    type AssetManifest,
    type CommandArgDescriptor,
    type DataAnswers,
    type DynamicNodeConfig,
    type FrameRange,
    type FrameSampling,
    type PlaybackController,
    type NodeLayoutDescriptor,
    type NodePropertyDescriptor,
    type RegistryVocabulary,
    type RenderIssue,
    type ValidationResult,
} from '@motionscript/core';
import { componentStageDocument, Stage3DError, type ExportQuality } from '@motionscript/runtime';
import { EngineError, isEngineError } from './errors.js';
import { assetLoader } from './native/assets.js';
import { capturingConsole } from './native/console.js';
import { createNativeEngine, releaseGpu, type NativeEngine } from './native/engine.js';
import { loadProject, type ProjectModule } from './native/entry.js';
import { NativeRenderer } from '@motionscript/renderer-native';
import { exportSplitInProcess, exportVideoInProcess, mixWavInProcess } from './native/export.js';
import { locateFfmpeg } from './native/ffmpeg.js';
import { frameSpecOf, type ServerStage3D, type ServerStage3DOptions } from './native/stage3d.js';

export interface ServerEngineOptions {
    /** The project entry to render. Defaults to `<projectRoot>/src/project.ts`. */
    entry?: string;
    /** The project as a module already loaded (`{ nodes, shaders, default }`), instead of an entry file: for a host that bundles its own, which then needs no esbuild. Wins over `entry`. */
    project?: ProjectModule;
    /** How a node given as TypeScript source compiles and what it may import (see `registerNode`); native esbuild and the SDK by default. */
    dynamicNodes?: Partial<DynamicNodeConfig>;
    /** Where a kit's hosted data comes from here, by collection (`{ "geography/regions": ... }`); over what the entry exports as `data`. */
    data?: DataAnswers;
    /** Asked first for an asset's bytes, with its source as the manifest gives it; `null` falls through to `serve`, `assetsDir` and the network. For bytes only the host holds. */
    loadBytes?: (src: string) => Promise<Blob | null>;
    projectRoot?: string;
    /** Where a document's relative `src` values are read from. Defaults to `<projectRoot>/public`. */
    assetsDir?: string;
    /** Draw on wgpu's software adapter rather than the GPU (lavapipe on Linux, WARP on Windows; macOS has none), asked for process-wide through `WGPU_FORCE_FALLBACK_ADAPTER`. A GPU frame and a software frame **do not match**, so comparisons must fix this and record which mode made a baseline. */
    softwareRender?: boolean;
    /** Where the bundled entry is written. Defaults to `<entry dir>/../node_modules/.cache/motionscript`. */
    cacheDir?: string;
    /** Asset metadata the catalog resolves `src` against. Required for fonts: an undeclared family is never fetched and text shapes against a fallback. */
    manifest?: unknown;
    /** Extra files by URL path (percent-encoded), ahead of `assetsDir`. */
    serve?: Record<string, string>;
    /** The ffmpeg that encodes video and decodes video clips and audio. Defaults to `ffmpeg` on `PATH`; ffprobe is taken from beside it. */
    ffmpegPath?: string;
    /** Called for every warning and error the engine logs while it renders. Failures are mostly **soft** (an undeclared font shapes against a fallback, an undeclared image draws nothing), so a pixel-comparing harness needs this to turn them back into failures. */
    onMessage?: (message: { type: string; text: string }) => void;
    /** Called for what any render drew but not as the document says; `lacks` names a missing object or detail. Without it each is a console warning. A render's own `onIssue` comes first. */
    onIssue?: (issue: RenderIssue) => void;
}

export interface ServerImageOptions {
    /** The document to render: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    frame?: number | 'first' | 'last';
    scale?: number;
    /** Keep what is see-through instead of putting black behind it: the image is a PNG with an alpha channel. */
    transparent?: boolean;
    format?: 'png' | 'jpeg';
    /** Subframes averaged into the image, as {@link ServerVideoOptions.sampling}. */
    sampling?: FrameSampling;
}

export interface ServerImagesOptions {
    /** The document to render: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    frames: readonly number[];
    scale?: number;
    /** Keep what is see-through instead of putting black behind it: the image is a PNG with an alpha channel. */
    transparent?: boolean;
    format?: 'png' | 'jpeg';
    sampling?: FrameSampling;
}

export interface ServerTimeline {
    fps: number;
    width: number;
    height: number;
    totalFrames: number;
    /** In paint order, the first at the back; `end` is the first frame after the track. */
    tracks: Array<{ id: string; kind: string; start: number; end: number }>;
    /** What the document states and the engine leaves out, drawing the rest: a value a type doesn't have, a command no node has. */
    issues: Array<{ trackId: string; message: string; nodeId?: string; commandId?: string }>;
}

export interface ServerLayoutOptions {
    /** The document to measure: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    frames: readonly number[];
}

/** An axis-aligned box in output pixels, origin top left, y down: around the corners of a rotated node. */
export interface ServerPixelBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface ServerLayoutBox extends ServerPixelBounds {
    /** The runtime node's id: the document node's id. */
    id: string;
    /** Structural, from the track's root: `"0.2"` is the root's first child's third. */
    path: string;
    opacity: number;
}

/** Around the glyphs as set, which a fixed-size text box can be smaller than. */
export interface ServerLayoutText extends ServerPixelBounds {
    path: string;
    text: string;
    lines: number;
}

export interface ServerLayoutFrame {
    frame: number;
    /** The topmost track drawing at this frame, whose nodes these are. */
    trackId: string | null;
    /** In paint order. Hidden and fully transparent nodes are left out. */
    nodes: ServerLayoutBox[];
    texts: ServerLayoutText[];
    /** What this frame drew not as the document says and no frame asked for before it did: a shader or a solid that is wrong, a file that would not load. */
    issues: RenderIssue[];
    /** The files its tracks ask for and no frame before it did, whoever names them: a document, or a component in its code. */
    assets: ServerAsset[];
}

/** A file a track draws with, as it was named. */
export interface ServerAsset {
    trackId: string;
    kind: 'image' | 'video' | 'model' | 'sky';
    src: string;
}

export interface ServerImage {
    bytes: Uint8Array;
    frame: number;
    totalFrames: number;
}

export interface ServerVideoOptions {
    /** The document to render: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    scale?: number;
    /** Keep what is see-through instead of putting black behind it: a WebM (VP9 with an alpha channel), encoded by the CPU. */
    transparent?: boolean;
    /** Frames drawn at this multiple of the output and averaged down (default 2, or 1 where every frame has 4 `samples`, whose jitter antialiases already). */
    supersample?: number;
    /** Samples averaged into each frame, with sub-pixel jitter, where its scenes ask for fewer themselves (`samples`). Default 1. Costs that many times the drawing. */
    sampling?: FrameSampling;
    /** `'mp4'` (default; H.264 and AAC) or `'webm'` (VP9 and Opus; default with `transparent`). */
    container?: 'mp4' | 'webm';
    /** The container's own by default; one it cannot hold, or this ffmpeg has no encoder for, is `INVALID_OPTION`. */
    codec?: 'avc' | 'hevc' | 'av1' | 'vp9';
    /** `'high'` (0.8 bits per pixel per frame) or `'standard'` (half), sized for the codec: the same bitrate every platform encodes at (`exportBitrate`). Ignored when `bitrate` is given. */
    quality?: ExportQuality;
    /** Bits per second; defaults to `quality`'s, else 0.8 bits per pixel per frame. */
    bitrate?: number;
    /** Default `'no-preference'`: the machine's hardware encoder where one works (VideoToolbox on a Mac, NVENC on an NVIDIA GPU), else ffmpeg's software one. `'prefer-software'` for the same bytes across machines. */
    hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
    includeAudio?: boolean;
    /** Render only these frames (`end` excluded), timestamped from 0 and silent: one segment of a split export, which starts on a key frame. Not with `concurrency`. */
    frames?: FrameRange;
    /** Runs of frames rendered and encoded at once, joined without re-encoding (default 1). */
    concurrency?: number;
    /** This render's asset metadata, instead of the engine's (`setManifest`). */
    manifest?: unknown;
    /** In [0, 1] as frames are drawn; the audio mix and the mux are the tail. */
    onProgress?: (progress: number) => void;
    /** Aborting rejects with `ABORTED` and stops ffmpeg. */
    signal?: AbortSignal;
    /** What was drawn but not as the document says, as it is found, once per kind, feature and node; a console warning by default. A `data` issue is a picture missing something that would not load: abort `signal` to refuse such a film. */
    onIssue?: (issue: RenderIssue) => void;
}

export interface ServerVideoEncoder {
    /** The ffmpeg encoder a video export would use, or `null` when none runs here (or there is no ffmpeg). */
    encoder: string | null;
    /** Whether it is the GPU's own (VideoToolbox, NVENC, AMF, Quick Sync) rather than the CPU's. */
    hardware: boolean;
}

export interface ServerAudioOptions {
    /** The document to mix: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    manifest?: unknown;
    /** Mixdown rate (default 44100). */
    sampleRate?: number;
}

/** A node type as `nodeType` describes it: where it goes, its props, and its commands with their arguments. */
export interface ServerNodeType {
    key: string;
    /** The types it goes inside (a plot in a coordinate system); unsaid, anywhere its dimension allows. */
    within?: readonly string[];
    /** Types it needs at least one of beside it, under the same parent. */
    beside?: readonly string[];
    layout?: NodeLayoutDescriptor;
    properties: Record<string, NodePropertyDescriptor>;
    commands: Record<string, { args: readonly CommandArgDescriptor[]; entrance?: true }>;
}

type Running = NativeEngine & { project: ProjectModule };

/** The engines on this process's one GPU device, which goes with the last of them. */
const onGpu = new Set<object>();
/** The engine whose render the running code is part of. */
const within = new AsyncLocalStorage<object>();

/**
 * Renders a project from Node, in this process: the project entry is bundled
 * and imported, frames are drawn by the native renderer
 * (`@motionscript/renderer-native`) through the same storage, adapter, backend
 * and frame loop a page runs, and video is encoded by the host's ffmpeg.
 */
export class MotionScriptServerEngine {
    private running: Promise<Running> | null = null;
    private ready: Running | null = null;
    private closed = false;
    private readonly stopping = new AbortController();
    private readonly renders = new Set<Promise<unknown>>();
    private ending: Promise<void> | null = null;

    /** The hosted data this engine has read. `forget` lets go of an item the app has replaced: the next render reads it again. */
    readonly data = {
        forget: (collection: string, id: string): void => this.ready?.engine.data.forget(collection, id),
    };

    constructor(private readonly options: ServerEngineOptions = {}) { }

    get started(): boolean {
        return this.ready !== null;
    }

    /** Bundle and load the project entry and set up the renderer. Idempotent; every render starts the engine itself. */
    async start(): Promise<void> {
        await this.engine();
    }

    async listTracks(): Promise<string[]> {
        const { project } = await this.engine();
        return project.default?.tracks.map((track) => track.id) ?? [];
    }

    async projectName(): Promise<string> {
        const { project } = await this.engine();
        return project.default?.name ?? '';
    }

    async fps(): Promise<number> {
        const { project } = await this.engine();
        return project.default?.fps ?? 0;
    }

    async renderImage(options: ServerImageOptions = {}): Promise<ServerImage> {
        const { engine, project } = await this.engine();
        const frame = options.frame ?? 'last';
        return this.reporting(async () => {
            const session = engine.open({ document: documentOf(options.document, project) as never });
            try {
                const still = await session.image({
                    frame: typeof frame === 'number' ? { kind: 'frame', frame } : { kind: frame },
                    scale: options.scale,
                    transparent: options.transparent,
                    format: options.format,
                    sampling: options.sampling,
                    onIssue: this.options.onIssue ?? warnIssue,
                });
                return { bytes: asBuffer(still.bytes), frame: still.frame, totalFrames: still.totalFrames };
            } finally {
                session.dispose();
            }
        });
    }

    /** One image per frame, in order, from one session: what a contact sheet or a frame-by-frame check asks for. */
    async renderImages(options: ServerImagesOptions): Promise<ServerImage[]> {
        const { engine, project } = await this.engine();
        return this.reporting(async () => {
            const session = engine.open({ document: documentOf(options.document, project) as never });
            try {
                const images: ServerImage[] = [];
                for (const frame of options.frames) {
                    this.assertOpen();
                    const still = await session.image({ frame: { kind: 'frame', frame }, scale: options.scale, transparent: options.transparent, format: options.format, sampling: options.sampling, onIssue: this.options.onIssue ?? warnIssue });
                    images.push({ bytes: asBuffer(still.bytes), frame: still.frame, totalFrames: still.totalFrames });
                }
                return images;
            } finally {
                session.dispose();
            }
        });
    }

    /** The document's frame rate, size and length, and where each track sits, in frames. */
    async timeline(options: { document?: unknown } = {}): Promise<ServerTimeline> {
        const { engine, project } = await this.engine();
        return this.reporting(async () => {
            const session = engine.open({ document: documentOf(options.document, project) as never });
            try {
                const resolved = resolveProjectDocument(documentOf(options.document, project) as never, {}, engine);
                const fps = session.fps;
                return {
                    fps,
                    width: session.viewport.width,
                    height: session.viewport.height,
                    totalFrames: session.totalFrames,
                    tracks: resolved.tracks.map((track) => ({
                        id: track.id,
                        kind: track.clip.kind,
                        start: Math.round((track.startAt ?? 0) * fps),
                        end: Math.round(((track.startAt ?? 0) + track.duration) * fps),
                    })),
                    issues: session.controller.buildErrors
                        .filter((error) => error.code !== undefined)
                        .map(({ trackId, message, nodeId, commandId }) => ({ trackId, message, ...(nodeId !== undefined && { nodeId }), ...(commandId !== undefined && { commandId }) })),
                };
            } finally {
                session.dispose();
            }
        });
    }

    /**
     * Where every drawn node sits at each frame, in output pixels (origin top left, y down), and the extent of
     * each text's set glyphs: enough to find a node off the frame or two texts on top of each other.
     */
    async layout(options: ServerLayoutOptions): Promise<ServerLayoutFrame[]> {
        const { engine, project } = await this.engine();
        return this.reporting(async () => {
            const session = engine.open({ document: documentOf(options.document, project) as never });
            try {
                const { width, height } = session.viewport;
                const out: ServerLayoutFrame[] = [];
                let told = 0;
                const asked = new Set<string>();
                for (const frame of options.frames) {
                    this.assertOpen();
                    await session.seekFrame(frame);
                    const controller = session.controller;
                    const nodes: ServerLayoutBox[] = [];
                    const texts: ServerLayoutText[] = [];
                    for (const box of controller.getNodeBoxes()) {
                        const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map((p) => toPixels(p, width, height));
                        nodes.push({ id: box.id, path: box.path, opacity: box.opacity, ...boundsOf(corners) });
                        const text = textLayoutOf(controller, box.path);
                        if (text && text.carets.length > 0) {
                            const ink = text.carets.flatMap((c) => [toPixels(c.top, width, height), toPixels(c.bottom, width, height)]);
                            texts.push({ path: box.path, text: text.text, lines: text.lines.length, ...boundsOf(ink) });
                        }
                    }
                    const found = controller.buildErrors.flatMap(({ issue }) => issue ?? []);
                    out.push({ frame, trackId: controller.currentTrackId, nodes, texts, issues: found.slice(told), assets: assetsOf(controller, asked) });
                    told = found.length;
                }
                return out;
            } finally {
                session.dispose();
            }
        });
    }

    /**
     * One 3D stage of the document at a frame, measured and ready to be drawn again from any camera and in any look
     * (`ServerStage3D.render`), for judging a model's shape. It lives while `work` runs; other renders wait for it.
     */
    async withStage3D<T>(options: ServerStage3DOptions, work: (stage: ServerStage3D) => Promise<T>): Promise<T> {
        const { engine, project, withStage3D } = await this.engine();
        // The caller's own error comes back as it was thrown, not as a failed render.
        let thrown: { error: unknown } | null = null;
        const run = this.reporting(async () => {
            const { component } = options;
            // A component needs no document, but takes the colours of the one it will stand in.
            const own = component === undefined || options.document !== undefined ? documentOf(options.document, project) : undefined;
            const document = component === undefined ? own : componentStageDocument(engine.registry, component, (own as { theme?: unknown } | undefined)?.theme);
            return withStage3D({
                project: resolveProjectDocument(document as never, {}, engine),
                registry: engine.registry,
                manifest: engine.manifest,
                frame: frameSpecOf(options.frame ?? 'last'),
                stage: options.stage,
                onIssue: this.options.onIssue ?? warnIssue,
            }, async (stage) => {
                try {
                    return await work(stage);
                } catch (error) {
                    thrown = { error };
                    throw error;
                }
            });
        });
        return run.catch((error: unknown) => {
            throw thrown ? thrown.error : error;
        });
    }

    /** Encoded by ffmpeg (`ffmpegPath`). `concurrency` runs of frames are exported at once and joined without re-encoding. */
    async renderVideo(options: ServerVideoOptions = {}): Promise<Uint8Array> {
        const { engine, project, video } = await this.engine();
        const {
            concurrency = 1, document, transparent, container, codec, quality, hardwareAcceleration, bitrate, supersample, sampling, scale, includeAudio, frames,
            onProgress, signal,
        } = options;
        if (frames && concurrency > 1) throw new EngineError('INVALID_OPTION', 'renderVideo takes `frames` or `concurrency`, not both: a segment is already one run.');
        return this.reporting(async () => {
            const request = this.videoRequest(engine, project, { document, scale, transparent, supersample, sampling, container, codec, quality, hardwareAcceleration, bitrate, includeAudio, frames, onProgress, signal, manifest: options.manifest });
            const tools = await video();
            const bytes = (concurrency > 1 ? await exportSplitInProcess(tools, request, concurrency) : null) ?? await exportVideoInProcess(tools, request);
            return asBuffer(bytes);
        }, signal);
    }

    /** {@link renderVideo} written to `out` instead of returned, so a long video is never held in memory. Resolves once the file is complete. */
    async renderVideoFile(out: string, options: ServerVideoOptions = {}): Promise<void> {
        const { engine, project, video } = await this.engine();
        const { concurrency = 1, frames, signal } = options;
        if (frames && concurrency > 1) throw new EngineError('INVALID_OPTION', 'renderVideoFile takes `frames` or `concurrency`, not both: a segment is already one run.');
        await this.reporting(async () => {
            const request = { ...this.videoRequest(engine, project, options), out };
            const tools = await video();
            if (concurrency > 1 && await exportSplitInProcess(tools, request, concurrency)) return;
            await exportVideoInProcess(tools, request);
        }, signal);
    }

    /** The timeline's audio mixed alone as a 16-bit WAV, without drawing a frame (a split export's one mix); `null` when nothing plays. */
    async mixAudio(options: ServerAudioOptions = {}): Promise<Uint8Array | null> {
        const { engine, project, video } = await this.engine();
        return this.reporting(async () => {
            const wav = await mixWavInProcess(await video(), {
                project: resolveProjectDocument(documentOf(options.document, project) as never, {}, engine),
                registry: engine.registry,
                manifest: (options.manifest as AssetManifest | undefined) ?? engine.manifest,
                sampleRate: options.sampleRate,
            });
            return wav ? asBuffer(wav) : null;
        });
    }

    /** Who the hosted data drawn so far is from (`Natural Earth`), for a film to say. */
    async credits(): Promise<readonly string[]> {
        return (await this.engine()).engine.data.credits;
    }

    /** The encoder a video export of `codec` (default `'avc'`) would use with this ffmpeg on this GPU, probed once per process: for a host choosing between this engine and another route. */
    async videoEncoder(options: { codec?: 'avc' | 'hevc' | 'av1' | 'vp9'; hardwareAcceleration?: ServerVideoOptions['hardwareAcceleration'] } = {}): Promise<ServerVideoEncoder> {
        this.assertOpen();
        let ffmpeg: string;
        try {
            ffmpeg = locateFfmpeg(this.options.ffmpegPath).ffmpeg;
        } catch {
            return { encoder: null, hardware: false };
        }
        if (this.options.softwareRender) process.env.WGPU_FORCE_FALLBACK_ADAPTER = '1';
        const probe = NativeRenderer.create(1, 1);
        try {
            const { encoder, hardware } = probe.videoEncoder(ffmpeg, options.codec ?? 'avc', options.hardwareAcceleration === 'prefer-software');
            return { encoder, hardware };
        } finally {
            probe.free();
        }
    }

    /**
     * The document checked against this engine's registry, after migration: every structural problem, and every node
     * type or command it cannot build. A render draws an unknown type as an empty placeholder and skips an unknown
     * command without failing, so this is the check to run first.
     */
    async validate(document?: unknown): Promise<ValidationResult> {
        const { engine, project } = await this.engine();
        let source: unknown;
        try {
            source = documentOf(document, project);
        } catch (err) {
            if (isEngineError(err)) throw err;
            return { valid: false, issues: [{ path: '', message: `The document is not JSON: ${(err as Error).message}` }] };
        }
        let migrated: unknown;
        try {
            migrated = migrateDocument(source).document;
        } catch (err) {
            return { valid: false, issues: [{ path: 'formatVersion', message: (err as Error).message }] };
        }
        const registry = engine.registry;
        return isProjectDocument(migrated) ? validateProjectDocument(migrated, { registry }) : validateDocument(migrated, { registry });
    }

    /** Every node type this engine builds, with its props' kinds and defaults and its commands, as JSON. */
    async vocabulary(): Promise<RegistryVocabulary> {
        const { engine } = await this.engine();
        return registryVocabulary(engine.registry);
    }

    /** One node type as a document author needs it, or `null` when this engine has none by that key. */
    async nodeType(key: string): Promise<ServerNodeType | null> {
        const { engine } = await this.engine();
        const { registry } = engine;
        const record = registry.node(key);
        const descriptor = registry.describe(key);
        if (!record || !descriptor) return null;
        const commands: ServerNodeType['commands'] = {};
        for (const name of registry.commandKeys(key)) {
            const entry = record.commands.get(name);
            commands[name] = { args: entry?.args ?? [], ...(entry?.entrance && { entrance: true as const }) };
        }
        return {
            key,
            ...(descriptor.within && { within: descriptor.within }),
            ...(descriptor.beside && { beside: descriptor.beside }),
            ...(descriptor.layout && { layout: descriptor.layout }),
            properties: descriptor.properties ?? {},
            commands,
        };
    }

    /** Asset metadata for the renders that start after this; decodes already cached are kept. */
    async setManifest(manifest: unknown): Promise<void> {
        const { engine } = await this.engine();
        engine.setManifest(manifest as AssetManifest);
    }

    /** Compiles a node given as TypeScript source (`dynamicNodes`) and registers it under the key it declares; `replace` swaps one already registered. */
    async registerNode(source: string, options: { replace?: boolean } = {}): Promise<void> {
        const { engine } = await this.engine();
        await this.reporting(async () => { await engine.registerNode(source, options); });
    }

    /**
     * Ends the engine and, with the last one, the process's GPU device. A render still under way stops after the frame
     * it is drawing and rejects with `CLOSED`, as do those waiting for their turn; `close()` resolves when they have.
     * Called from inside a render of its own (`withStage3D`), it resolves at once and the rest follows that render.
     */
    async close(): Promise<void> {
        this.closed = true;
        this.ending ??= this.end();
        if (within.getStore() !== this) await this.ending;
    }

    private async end(): Promise<void> {
        const running = this.running;
        this.ready?.stop();
        this.stopping.abort();
        this.running = null;
        this.ready = null;
        if (running) {
            const booted = await running.catch(() => null);
            await Promise.allSettled(this.renders);
            booted?.engine.dispose();
            onGpu.delete(this);
            if (onGpu.size === 0) releaseGpu();
        }
    }

    private engine(): Promise<Running> {
        try {
            this.assertOpen();
        } catch (error) {
            return Promise.reject(error);
        }
        this.running ??= this.boot().catch((err: unknown) => {
            this.running = null;
            onGpu.delete(this);
            throw err;
        });
        return this.running;
    }

    private async boot(): Promise<Running> {
        const projectRoot = this.options.projectRoot ?? process.cwd();
        const entry = this.options.entry ?? path.join(projectRoot, 'src', 'project.ts');
        const project = this.options.project ?? await loadProject({ entry, projectRoot, cacheDir: this.options.cacheDir });
        this.assertOpen();
        if (this.options.softwareRender) process.env.WGPU_FORCE_FALLBACK_ADAPTER = '1';
        onGpu.add(this);
        const node = await createNativeEngine({
            project,
            manifest: this.options.manifest as never,
            ffmpegPath: this.options.ffmpegPath,
            dynamicNodes: this.options.dynamicNodes,
            data: this.options.data,
            loadBytes: assetLoader({ assetsDir: this.options.assetsDir ?? path.join(projectRoot, 'public'), serve: this.options.serve, loadBytes: this.options.loadBytes }),
        });
        if (this.closed) {
            node.stop();
            node.engine.dispose();
            throw new EngineError('CLOSED', 'The engine was closed.');
        }
        this.ready = { ...node, project };
        return this.ready;
    }

    private videoRequest(engine: Running['engine'], project: ProjectModule, options: ServerVideoOptions) {
        const { document, scale, transparent, supersample, sampling, container, codec, quality, hardwareAcceleration, bitrate, includeAudio, frames, onProgress, onIssue = this.options.onIssue ?? warnIssue } = options;
        const signal = options.signal ? AbortSignal.any([options.signal, this.stopping.signal]) : this.stopping.signal;
        return {
            project: resolveProjectDocument(documentOf(document, project) as never, {}, engine),
            registry: engine.registry,
            manifest: (options.manifest as AssetManifest | undefined) ?? engine.manifest,
            scale, transparent, supersample, sampling, container, codec, quality, hardwareAcceleration, bitrate, includeAudio, frames, onProgress, signal,
            onIssue,
        };
    }

    /** Runs a render with the engine's console going to `onMessage`, and a failure that is not already coded coded as `RENDER_FAILED` (`ABORTED` once `signal` has fired). */
    private reporting<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        const coded = async () => {
            try {
                this.assertOpen();
                return await within.run(this, work);
            } catch (err) {
                if (isEngineError(err)) throw err;
                if (err instanceof Stage3DError) throw new EngineError('INVALID_OPTION', err.message, { cause: err });
                if (this.closed) throw new EngineError('CLOSED', 'The engine was closed.', { cause: err });
                if (signal?.aborted) throw new EngineError('ABORTED', 'The render was aborted.', { cause: signal.reason });
                throw new EngineError('RENDER_FAILED', (err as Error)?.message ?? String(err), { cause: err });
            }
        };
        const listener = this.options.onMessage;
        // Node exits when nothing it tracks is pending, and a render's work runs where it cannot see it: ffmpeg spawned
        // by the addon, the audio mix on node-web-audio-api's thread. One handle per render keeps the process waiting.
        const alive = setInterval(() => {}, 1 << 30);
        const running = listener ? capturingConsole(listener, coded) : coded();
        const render = running.finally(() => {
            clearInterval(alive);
            this.renders.delete(render);
        });
        this.renders.add(render);
        return render;
    }

    private assertOpen(): void {
        if (this.closed) throw new EngineError('CLOSED', 'The engine was closed.');
    }
}

function warnIssue(issue: RenderIssue): void {
    console.warn(`[render issue] ${issue.kind}${issue.feature ? ` ${issue.feature}` : ''}${issue.nodeId ? ` on ${issue.nodeId}` : ''}: ${issue.message}`);
}

/** `null` for a text the renderer cannot set (no font family): the draw reports that, not the measurement. */
function textLayoutOf(controller: { getTextLayout(path: string): ReturnType<PlaybackController['getTextLayout']> }, path: string) {
    try {
        return controller.getTextLayout(path);
    } catch {
        return null;
    }
}

/** Scene space is centred, y up. */
function toPixels(point: { x: number; y: number }, width: number, height: number): { x: number; y: number } {
    return { x: width / 2 + point.x, y: height / 2 - point.y };
}

const KINDS = { image: 'image', hdr: 'sky', exr: 'sky', gltf: 'model' } as const;

/** The files the tracks discovered so far ask for, without those in `asked`, which it adds them to. */
function assetsOf(controller: PlaybackController, asked: Set<string>): ServerAsset[] {
    const out: ServerAsset[] = [];
    const add = (asset: ServerAsset) => {
        const key = `${asset.trackId}|${asset.kind}|${asset.src}`;
        if (asked.has(key)) return;
        asked.add(key);
        out.push(asset);
    };
    for (const { id: trackId, assetRecords } of controller.precomp.tracks) {
        for (const { type, src } of assetRecords.values()) {
            const file = type === 'loader' ? canvas3DResourceOf(src) : null;
            if (file) add({ trackId, kind: KINDS[file.kind], src: file.src });
            else if (type === 'image' || type === 'video') add({ trackId, kind: type, src });
        }
    }
    // What the manifest doesn't have is no record.
    for (const { trackId, asset } of controller.precomp.buildErrors) if (asset) add({ trackId, ...asset });
    return out;
}

function boundsOf(points: Array<{ x: number; y: number }>): ServerPixelBounds {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function asBuffer(bytes: Uint8Array): Buffer {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The request's document (an object or its JSON text), else the entry's default. */
function documentOf(document: unknown, project: ProjectModule): unknown {
    const source = typeof document === 'string' ? JSON.parse(document) : document ?? project.default;
    if (!source) {
        throw new EngineError(
            'INVALID_OPTION',
            'This request named no document, and the project entry has no default export to fall back on. Either pass a document, or have the entry `export default` a project document.',
        );
    }
    return source;
}

/** Build a server engine. Call `start()` (or any render) to boot it. */
export function createServerEngine(options: ServerEngineOptions = {}): MotionScriptServerEngine {
    return new MotionScriptServerEngine(options);
}
