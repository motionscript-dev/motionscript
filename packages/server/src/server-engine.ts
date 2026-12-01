import path from 'node:path';
import { resolveProjectDocument, type RenderIssue } from '@motionscript/core';
import { EngineError, isEngineError } from './errors.js';
import { assetLoader } from './native/assets.js';
import { capturingConsole } from './native/console.js';
import { createNativeEngine, releaseGpu, type NativeEngine } from './native/engine.js';
import { loadProject, type ProjectModule } from './native/entry.js';
import { exportSplitInProcess, exportVideoInProcess } from './native/export.js';

export interface ServerEngineOptions {
    /** The project entry to render. Defaults to `<projectRoot>/src/project.ts`. */
    entry?: string;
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
}

export interface ServerImageOptions {
    /** The document to render: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    frame?: number | 'first' | 'last';
    scale?: number;
    format?: 'png' | 'jpeg';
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
    /** Frames drawn at this multiple of the output and averaged down (default 2). */
    supersample?: number;
    /** Default `'avc'`; one this ffmpeg has no encoder for is `INVALID_OPTION`. */
    codec?: 'avc' | 'hevc' | 'av1' | 'vp9';
    /** Bits per second; defaults to 0.2 bits per pixel per frame. */
    bitrate?: number;
    /** Default `'no-preference'`: the machine's hardware encoder where one works (VideoToolbox on a Mac, NVENC on an NVIDIA GPU), else ffmpeg's software one. `'prefer-software'` for the same bytes across machines. */
    hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
    includeAudio?: boolean;
    /** Runs of frames rendered and encoded at once, joined without re-encoding (default 1). */
    concurrency?: number;
}

type Running = NativeEngine & { project: ProjectModule };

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

    constructor(private readonly options: ServerEngineOptions = {}) { }

    get started(): boolean {
        return this.ready !== null;
    }

    /** Bundle and load the project entry and set up the renderer. Idempotent; every render starts the engine itself. */
    start(): Promise<void> {
        this.assertOpen();
        return this.engine().then(() => undefined);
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
                    format: options.format,
                    onIssue: warnIssue,
                });
                return { bytes: asBuffer(still.bytes), frame: still.frame, totalFrames: still.totalFrames };
            } finally {
                session.dispose();
            }
        });
    }

    /** Encoded by ffmpeg (`ffmpegPath`). `concurrency` runs of frames are exported at once and joined without re-encoding. */
    async renderVideo(options: ServerVideoOptions = {}): Promise<Uint8Array> {
        const { engine, project, video } = await this.engine();
        const { concurrency = 1, document, codec, hardwareAcceleration, bitrate, supersample, scale, includeAudio } = options;
        return this.reporting(async () => {
            const request = {
                project: resolveProjectDocument(documentOf(document, project) as never, {}, engine),
                registry: engine.registry,
                manifest: engine.manifest,
                scale, supersample, codec, hardwareAcceleration, bitrate, includeAudio,
                onIssue: warnIssue,
            };
            const tools = video();
            const bytes = (concurrency > 1 ? await exportSplitInProcess(tools, request, concurrency) : null) ?? await exportVideoInProcess(tools, request);
            return asBuffer(bytes);
        });
    }

    async close(): Promise<void> {
        this.closed = true;
        const running = this.running;
        this.running = null;
        this.ready = null;
        if (running) {
            await running.then(({ engine }) => engine.dispose(), () => undefined);
            releaseGpu();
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
            throw err;
        });
        return this.running;
    }

    private async boot(): Promise<Running> {
        const projectRoot = this.options.projectRoot ?? process.cwd();
        const entry = this.options.entry ?? path.join(projectRoot, 'src', 'project.ts');
        const project = await loadProject({ entry, projectRoot, cacheDir: this.options.cacheDir });
        this.assertOpen();
        if (this.options.softwareRender) process.env.WGPU_FORCE_FALLBACK_ADAPTER = '1';
        const node = await createNativeEngine({
            project,
            manifest: this.options.manifest as never,
            ffmpegPath: this.options.ffmpegPath,
            loadBytes: assetLoader({ assetsDir: this.options.assetsDir ?? path.join(projectRoot, 'public'), serve: this.options.serve }),
        });
        if (this.closed) {
            node.engine.dispose();
            throw new EngineError('CLOSED', 'The engine was closed.');
        }
        this.ready = { ...node, project };
        return this.ready;
    }

    /** Runs a render with the engine's console going to `onMessage`, and a failure that is not already coded coded as `RENDER_FAILED`. */
    private reporting<T>(work: () => Promise<T>): Promise<T> {
        const coded = async () => {
            try {
                return await work();
            } catch (err) {
                if (isEngineError(err)) throw err;
                throw new EngineError('RENDER_FAILED', (err as Error)?.message ?? String(err), { cause: err });
            }
        };
        const listener = this.options.onMessage;
        return listener ? capturingConsole(listener, coded) : coded();
    }

    private assertOpen(): void {
        if (this.closed) throw new EngineError('CLOSED', 'The engine was closed.');
    }
}

function warnIssue(issue: RenderIssue): void {
    console.warn(`[render issue] ${issue.kind}${issue.feature ? ` ${issue.feature}` : ''}${issue.nodeId ? ` on ${issue.nodeId}` : ''}: ${issue.message}`);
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
