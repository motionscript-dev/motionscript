// Render contexts with no canvas: the adapter and backend a surface uses,
// attached to any object with the WASM `Renderer`'s surface. A host that
// draws natively (`@motionscript/renderer-native`) reads its frames back; the
// native export records them as a stream for a host process instead.

import { renderIssueKey, type RenderIssue, type Size2D, type TextBlockLayout, type TextState } from "@motionscript/core";
import { WgpuRenderContext } from "../adapter/context";
import { WgpuBackend } from "../backend-wgpu";
import type { Renderer } from "../../pkg/ms_renderer.js";
import type { WgpuStorageAdapter } from "../engine/storage";
import { layoutTextBlock, measureText, shaperFor } from "../engine/text";
import { missingMessage, TRANSIENT } from "../engine/surface";
import { RecordingRenderer, REC, type StreamWriter } from "./recorder";

/** Where a {@link HostRenderContext} draws: an object with the WASM `Renderer`'s methods, and the memory `delta_buffer` points into. */
export interface HostSurface {
    renderer: object;
    memory: { buffer: ArrayBufferLike };
}

export class HostRenderContext extends WgpuRenderContext {
    protected readonly backend = new WgpuBackend();
    private readonly shaper: ReturnType<typeof shaperFor>;
    private readonly stopFonts: () => void;
    private readonly stopLooks: () => void;
    private readonly stopSettle: () => void;
    private viewportKey = "";
    /** Kinds `execute` has warned about, as a surface warns once per page. */
    private readonly reported = new Set<string>();
    /** Whether a frame drawn without something says so on the console, as a surface does. */
    protected warnNotDrawn = true;

    /** `size` is the render target in pixels: the output times its supersampling or scale. */
    constructor(private readonly store: WgpuStorageAdapter, viewport: Size2D, private readonly surfaceValue: HostSurface, private size: { width: number; height: number }) {
        const shaper = shaperFor(store);
        super(viewport.width, viewport.height, (text, s, family, weight, spacing, style) => measureText(shaper, text, s, family, weight, spacing, style));
        this.shaper = shaper;
        this.storage = store;
        this.images = store.images;
        this.backend.attach(surfaceValue.renderer as Renderer, surfaceValue.memory as WebAssembly.Memory, size.width, size.height);
        this.backend.setOptions(false, false);
        this.backend.collectUnused = true;
        for (const f of store.fonts) this.backend.registerFont(f.bytes, f.family);
        this.stopFonts = store.onFont((f) => this.backend.registerFont(f.bytes, f.family));
        for (const words of store.looks3d.values()) void this.backend.prepare3d(words);
        this.stopLooks = store.onLook3D((words) => this.backend.prepare3d(words));
        this.stopSettle = store.addSettler(() => (this.backend.shaders.hasPending() ? this.backend.whenShadersReady() : null));
    }

    mount(): void {}
    unmount(): void {}
    whenMounted(): Promise<void> {
        return Promise.resolve();
    }

    /** The next frame draws `width`×`height` px. */
    setSize(size: { width: number; height: number }): void {
        this.size = size;
    }

    protected override syncSize(): void {
        this.width = this.size.width / this.pixelRatio;
        this.height = this.size.height / this.pixelRatio;
    }

    override beginSamples(count: number): boolean {
        if (count <= 1 || this.isDisposed()) return false;
        // A full upload writes the viewport; before the sum is sized by it.
        const key = this.viewportKey;
        if (!key.startsWith(`${this.size.width}x${this.size.height}/`)) this.backend.resize(this.size.width, this.size.height);
        if (!this.backend.accumBegin()) return false;
        this.averaging = true;
        return true;
    }

    override addSample(): void {
        if (this.averaging) this.backend.accumAdd(this.sample?.jitterX ?? 0, this.sample?.jitterY ?? 0);
    }

    override endSamples(): void {
        if (!this.averaging) return;
        this.averaging = false;
        this.averaged = true;
        this.backend.accumEnd();
    }

    /** Samples are being added; what is read back once they end is their average. */
    private averaging = false;
    private averaged = false;

    execute(callback: () => void): void {
        if (this.isDisposed()) return;
        if (this.averaged && !this.averaging) {
            this.averaged = false;
            this.backend.accumClear();
        }
        try {
            super.execute(callback);
        } finally {
            const doc = this.doc;
            const key = `${this.size.width}x${this.size.height}/${doc.width}/${doc.background.join(",")}`;
            if (key !== this.viewportKey) {
                this.backend.resize(this.size.width, this.size.height);
                this.viewportKey = key;
            }
            this.backend.sync(doc);
            if (this.warnNotDrawn) {
                for (const kind of this.missing) {
                    if (this.reported.has(kind) || kind.endsWith("-not-decoded")) continue;
                    this.reported.add(kind);
                    console.warn(`[wgpu] not drawn yet: ${kind}`);
                }
            }
        }
    }

    /** The frame last drawn, as the renderer's RGBA8 readback (premultiplied alpha). */
    readPixels(): Promise<Uint8Array> {
        return this.backend.readPixels();
    }

    /** What this context draws on, for a host that drives it beyond a readback (the native renderer's video export). */
    get hostSurface(): HostSurface {
        return this.surfaceValue;
    }

    /** Settles once every user shader the last frames used has compiled (or failed). */
    whenShadersReady(): Promise<void> {
        return this.backend.whenShadersReady();
    }

    override takeRenderIssues(): RenderIssue[] {
        const out = new Map<string, RenderIssue>();
        const add = (issue: RenderIssue) => out.set(renderIssueKey(issue), issue);
        for (const message of this.backend.shaderIssues) {
            add({ kind: "shader", message });
        }
        this.backend.shaderIssues.clear();
        for (const issue of this.shaderIssues) add(issue);
        for (const kind of this.missing) {
            if (TRANSIENT.test(kind)) continue;
            const issue: RenderIssue = { kind: "missing", feature: kind, message: missingMessage(kind) };
            const nodes = this.missing.nodes.get(kind);
            if (!nodes?.size) add(issue);
            else for (const nodeId of nodes) add({ ...issue, nodeId });
        }
        for (const type of this.backend.missing) add({ kind: "missing", feature: `effect:${type}`, message: missingMessage(`effect:${type}`) });
        for (const what of this.backend.missing3d) if (!TRANSIENT.test(what)) add({ kind: "missing", feature: `3d:${what}`, message: missingMessage(`3d:${what}`) });
        for (const issue of this.backend.shaderIssues3d() ?? []) add(issue);
        return [...out.values()];
    }

    override layoutTextBlock(state: Partial<TextState>): TextBlockLayout | null {
        return layoutTextBlock(this.shaper, state);
    }

    override dispose(): void {
        this.stopFonts();
        this.stopLooks();
        this.stopSettle();
        this.store.dispose();
        this.backend.destroy();
        super.dispose();
    }
}

/** A render context whose frames go to a native host process: the export's sink marks each finished frame (`frameDone`), and the host replays, renders and encodes it. */
export class NativeExportContext extends HostRenderContext {
    readonly recorder: RecordingRenderer;
    private frameCount = 0;
    protected override warnNotDrawn = false;

    /** `effects`: the host renderer's built-in effect names in its index order (`NativeRenderer::effect_names`). */
    constructor(store: WgpuStorageAdapter, viewport: Size2D, readonly out: StreamWriter, effects: readonly string[], size: { width: number; height: number }) {
        const recorder = new RecordingRenderer(out, effects, size.width, size.height);
        super(store, viewport, { renderer: recorder, memory: recorder.memory }, size);
        this.recorder = recorder;
    }

    /** The scene as last synced is the next video frame. */
    frameDone(): void {
        this.out.record(REC.FRAME, [this.frameCount++]);
    }
}
