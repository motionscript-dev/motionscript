import {
    AssetCatalog, DEFAULT_OUTPUT, EMPTY_MANIFEST, ManifestAssetCatalog,
    Registry,
    resolveProjectDocument,
    type AssetManifest,
    type RenderIssue,
    type ProjectDocument,
    type VisualDocument,
    type Size2D,
    type FrameSampling,
    type StorageAdapter,
    type SvgExport,
    type SvgExportOptions,
    type ThemeTokens,
} from "@motionscript/core";
import { drawFrameAt, stillFrameSpec, type DrawnFrame, type FrameRef, type LiveFrame, type ScreenshotFormat } from "@motionscript/runtime";
import type { BrowserRenderContext, BrowserRenderer } from "./engine";
import { loadRenderer, type RendererWasmOption } from "./renderer";

/** Anything a still can be rendered from: a project, or a lone still or composition as the one track of one. */
export type StillSource = ProjectDocument | VisualDocument;

export type { FrameRef };

export interface StillRendererOptions extends RendererWasmOption {
    /** Omit and the renderer makes its own hidden canvas and removes it on {@link StillRenderer.dispose}; a live preview passes the one it shows. */
    canvas?: HTMLCanvasElement;
    /** Output resolution in pixels, whatever the document asks for. Defaults to 1920×1080. */
    viewport?: Size2D;
    /** Frame rate for a document that sets none. Defaults to 60. */
    fps?: number;
    /** Device pixel ratio the surface is sized at. Defaults to 1. */
    scale?: number;
    manifest?: AssetManifest;
    /** Theme for a document that carries none of its own. */
    theme?: ThemeTokens;
    /** The vocabulary a document compiles against. Defaults to a fresh one with only what the library ships; a host with custom node types passes the same one it gave its engine. */
    registry?: Registry;
}

export interface RenderStillOptions {
    /** Which frame to draw. Defaults to the timeline's first. */
    frame?: FrameRef;
    /** Seconds into the timeline, converted with the document's fps. Wins over `frame`. */
    time?: number;
    /** Draw this call at this pixel ratio instead of the renderer's. **Resizes the canvas and rebuilds the surface**, and the next call without it rebuilds back: keep it off the per-edit path. */
    scale?: number;
    /** Keep what is see-through instead of putting black behind it. A PNG or a WebP of the frame then has an alpha channel. */
    transparent?: boolean;
    /** Average samples into the image, as a video export does, where its scenes ask for fewer themselves. Without `samples`, the shadow of a `softBox` is averaged by itself over 16 more draws: pass `samples: 1` on a per-edit path. */
    sampling?: FrameSampling;
    /** What the renderer drew but not as the document says; a lost GPU device throws `RenderBackendError` instead. */
    onIssue?: (issue: RenderIssue) => void;
}

/** @internal What {@link StillRenderer.inspect} draws on. */
export interface StillSurface {
    storage: StorageAdapter;
    setSize(size: Size2D): void;
    /** The frame last drawn, in a 2D canvas of its own. */
    read(): HTMLCanvasElement;
}

export interface EncodeStillOptions {
    format?: ScreenshotFormat;
    /** JPEG or WebP quality in [0,1]; ignored for png. Defaults to 0.92. */
    quality?: number;
}

function mimeOf(format: ScreenshotFormat): string {
    return format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
}

/**
 * A long-lived single-frame renderer. Where `exportScreenshot` is one frame from a standing start, this keeps the
 * renderer module, its GPU surface and the storage adapter's decode cache alive, so re-rendering after an edit costs
 * discovering one frame and a draw. {@link render} goes through `drawFrameAt`, the pass the video exporter runs per
 * frame, so a preview and its exported image cannot drift apart.
 *
 * ```ts
 * const renderer = await createStillRenderer({ canvas, viewport, manifest, theme });
 * await renderer.render({ kind: "still", nodes: [...] });
 * const blob = await renderer.toBlob({ format: "png" });
 * renderer.dispose();
 * ```
 *
 * A document's own theme wins over the renderer's `theme`, which is only for a document that carries none. Each
 * render resolves against its own, so renderers with different themes can render interleaved.
 *
 * **One surface, one caller at a time.** The next render draws over the surface between a render and the encode of
 * its result, so callers sharing a renderer must be queued (as `session.image()` does).
 */
export class StillRenderer {
    readonly canvas: HTMLCanvasElement;

    private renderContext: BrowserRenderContext;
    private storageAdapter: StorageAdapter;
    private catalog: AssetCatalog;

    private readonly backend: BrowserRenderer;
    private readonly ownsCanvas: boolean;

    private viewportValue: Size2D;
    private readonly fpsValue: number;
    private readonly scaleValue: number;
    /** What the canvas is sized at now, which a call's own `scale` changes. */
    private surfaceScale: number;
    private manifest: AssetManifest;
    private theme?: ThemeTokens;
    private readonly registry: Registry;
    private disposed = false;
    /** False until a frame has been drawn onto the current surface; a remount clears it. */
    private drawn = false;

    /** @internal Use {@link createStillRenderer}, which loads the renderer first. */
    constructor(
        backend: BrowserRenderer,
        options: StillRendererOptions,
    ) {
        this.backend = backend;
        this.viewportValue = options.viewport ?? DEFAULT_OUTPUT.viewport;
        this.fpsValue = options.fps ?? DEFAULT_OUTPUT.fps;
        this.scaleValue = options.scale ?? 1;
        this.surfaceScale = this.scaleValue;
        this.manifest = options.manifest ?? EMPTY_MANIFEST;
        this.theme = options.theme;
        this.registry = options.registry ?? new Registry();

        this.ownsCanvas = options.canvas === undefined;
        this.canvas = options.canvas ?? document.createElement("canvas");
        if (this.ownsCanvas) {
            this.canvas.style.display = "none";
            document.body.appendChild(this.canvas);
        }
        this.sizeCanvas();

        this.catalog = new ManifestAssetCatalog(this.manifest, this.registry.data);
        this.storageAdapter = this.backend.createStorageAdapter({
            catalog: this.catalog, viewport: this.viewportValue, fps: this.fpsValue,
        });
        this.renderContext = this.backend.createRenderContext(this.storageAdapter);
        this.renderContext.mount(this.canvas);
    }

    get viewport(): Size2D { return this.viewportValue; }
    get fps(): number { return this.fpsValue; }
    get scale(): number { return this.scaleValue; }

    /** The surface is the output, so this renderer's viewport wins over any size the document asks for. */
    render(source: StillSource, options?: RenderStillOptions): Promise<DrawnFrame> {
        return this.drawFrame(source, options);
    }

    /** @internal Draws a frame, and gives `work` what draws it while its nodes are live, to draw something else on ({@link withStage3D}). */
    async inspect(source: StillSource, options: RenderStillOptions, work: (live: LiveFrame, surface: StillSurface) => Promise<void>): Promise<void> {
        const { canvas } = this;
        try {
            await this.drawFrame(source, options, (live) => work(live, {
                storage: this.storageAdapter,
                setSize: ({ width, height }) => {
                    this.renderContext.pixelRatio = 1;
                    canvas.width = width;
                    canvas.height = height;
                    this.renderContext.mount(canvas);
                },
                read: () => this.snapshotToCanvas(),
            }));
        } finally {
            // The surface holds what `work` drew last.
            if (!this.disposed) this.remount(this.surfaceScale);
        }
    }

    private async drawFrame(source: StillSource, options?: RenderStillOptions, inspect?: (live: LiveFrame) => Promise<void>): Promise<DrawnFrame> {
        this.assertLive();
        const scale = options?.scale ?? this.scaleValue;
        if (scale !== this.surfaceScale) this.remount(scale);
        this.renderContext.frameBackground = options?.transparent ? "transparent" : "black";
        await this.renderContext.whenMounted?.();

        const project = resolveProjectDocument(
            source, { viewport: this.viewportValue }, { viewport: this.viewportValue, fps: this.fpsValue },
        );

        const frame = await drawFrameAt({
            project,
            registry: this.registry,
            theme: this.theme,
            scale,
            renderContext: this.renderContext,
            storageAdapter: this.storageAdapter,
            assetCatalog: this.catalog,
            frame: stillFrameSpec(options, project.fps!),
            sampling: options?.sampling,
            onIssue: options?.onIssue,
            inspect: inspect && ((live) => {
                this.drawn = true;
                return inspect(live);
            }),
        });
        this.drawn = true;
        return frame;
    }

    setTheme(theme?: ThemeTokens): void { this.theme = theme; }

    setManifest(manifest: AssetManifest): void {
        this.assertLive();
        this.manifest = manifest;
        this.catalog = new ManifestAssetCatalog(manifest, this.registry.data);
        this.storageAdapter.setCatalog(this.catalog);
    }

    /** A full reset, unlike {@link setManifest}: cached decodes were made at the old viewport's resolution and the render context's handlers captured the adapter, so both are rebuilt. Call when the output format changes, not per edit. */
    setViewport(viewport: Size2D): void {
        this.assertLive();
        if (viewport.width === this.viewportValue.width && viewport.height === this.viewportValue.height) {
            return;
        }
        this.viewportValue = viewport;
        // Disposing the context disposes the adapter it holds, so this releases
        // the old surface, its handlers and every decode in one call.
        this.renderContext.dispose();
        this.storageAdapter = this.backend.createStorageAdapter({
            catalog: this.catalog, viewport, fps: this.fpsValue,
        });
        this.renderContext = this.backend.createRenderContext(this.storageAdapter);
        this.remount(this.scaleValue);
    }

    /** Encode the frame currently on the surface. */
    async toBytes(options?: EncodeStillOptions): Promise<Uint8Array> {
        const blob = await this.toBlob(options);
        return new Uint8Array(await blob.arrayBuffer());
    }

    toBlob(options?: EncodeStillOptions): Promise<Blob> {
        const canvas = this.snapshotToCanvas();
        const { format = "png", quality = 0.92 } = options ?? {};
        return new Promise((resolve, reject) => {
            canvas.toBlob(
                (blob) => blob
                    ? resolve(blob)
                    : reject(new Error("Still encode produced no data.")),
                mimeOf(format),
                quality,
            );
        });
    }

    /** The frame on the surface as SVG vectors (see `SvgExportOptions`); `undefined` when none of `nodes` is drawn. */
    toSvg(options?: SvgExportOptions): SvgExport | undefined {
        this.assertLive();
        if (!this.drawn) throw new Error("Nothing has been rendered yet.");
        return this.renderContext.svg(options);
    }

    toDataURL(options?: EncodeStillOptions): string {
        const { format = "png", quality = 0.92 } = options ?? {};
        return this.snapshotToCanvas().toDataURL(mimeOf(format), quality);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.renderContext.dispose();
        if (this.ownsCanvas) this.canvas.remove();
    }

    /** Reads the surface back into a 2D canvas, which does the encoding: the renderers ship no image encoders. */
    private snapshotToCanvas(): HTMLCanvasElement {
        this.assertLive();
        if (!this.drawn) throw new Error("Nothing has been rendered yet.");
        const canvas = this.renderContext.snapshotCanvas?.();
        if (!canvas) throw new Error("Still encode: could not read the surface into a 2d canvas.");
        return canvas;
    }

    private sizeCanvas(): void {
        this.canvas.width = this.viewportValue.width * this.surfaceScale;
        this.canvas.height = this.viewportValue.height * this.surfaceScale;
    }

    private remount(scale: number): void {
        this.surfaceScale = scale;
        this.drawn = false;
        this.sizeCanvas();
        this.renderContext.mount(this.canvas);
    }

    private assertLive(): void {
        if (this.disposed) throw new Error("This StillRenderer has been disposed.");
    }
}

/** Create a {@link StillRenderer}; rejects with `WebGpuUnavailableError` without WebGPU. */
export async function createStillRenderer(
    options: StillRendererOptions = {},
): Promise<StillRenderer> {
    return new StillRenderer(await loadRenderer(options), options);
}
