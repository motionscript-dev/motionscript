// A session's render surface on the wgpu renderer: the adapter's render
// context mounted on a <canvas>, with the preview knobs a host sets (pixel
// ratio, view, frame, clipToFrame, frameBackground).

import { type DrawnMaterialPlace, renderIssueKey, type RenderIssue, type Size2D, type SvgExport, type SvgExportOptions, type TextBlockLayout, type TextState } from "@motionscript/core";
import { WgpuRenderContext } from "../adapter/context";
import { WgpuBackend } from "../backend-wgpu";
import { Doc, type Node, type Xform } from "../doc";
import { partsToSvg, type Box } from "../svg/doc-to-svg";
import { imageDataUrl } from "../svg/image-href";
import { cloneInto, sceneParts } from "../svg/parts";
import { textOutlines, type OutlineShaper } from "../svg/text-outlines";
import type { WgpuStorageAdapter } from "./storage";
import { layoutTextBlock, measureText, shaperFor } from "./text";
import { addFaultTarget, crashMessage, watchDevice } from "./faults";

type Shaper = ReturnType<typeof shaperFor>;

/** What the adapter could not draw, logged once per kind per page. */
const reported = new Set<string>();

/** Kinds that mean "not loaded yet", which a settled frame waits out. */
export const TRANSIENT = /-not-(?:decoded|loaded)$/;

/** What a feature the adapter does not draw is called, by its exact kind or by its kind's prefix. */
const FEATURE_NAMES: Record<string, string> = {
    "text:path": "Text on a path",
    rasterize: "rasterize()",
    "boolean:nested": "A boolean nested in one of another kind",
    "boolean:projective": "A boolean under a 3D (projective) transform",
    "cut:compound": "A cut through a compound shape",
    "stroke:union-of-booleans": "One stroke around several booleans",
    "effect:motionBlur-shutter": "Motion blur with an off-centre shutter or over 32 samples",
    "surface:error": "A surface texture that failed to draw",
    "blend:": "The blend mode",
    "fill:blend:": "The fill blend mode",
    "op:": "The drawing op",
    "fill:": "The fill",
    "effect:": "The effect",
    "3d:": "In 3D,",
};

export function missingMessage(kind: string): string {
    if (FEATURE_NAMES[kind]) return `${FEATURE_NAMES[kind]} is not drawn by the WebGPU renderer.`;
    const prefix = Object.keys(FEATURE_NAMES).filter((p) => p.endsWith(":") && kind.startsWith(p)).sort((a, b) => b.length - a.length)[0];
    return prefix ? `${FEATURE_NAMES[prefix]} "${kind.slice(prefix.length)}" is not drawn by the WebGPU renderer.` : `Not drawn by the WebGPU renderer: ${kind}.`;
}

export interface RenderContextOptions {
    /** For a surface someone watches: what stays the same between frames is kept on the GPU (`keep.rs`). */
    live?: boolean;
}

export class WgpuSurfaceContext extends WgpuRenderContext {
    view: { zoom: number; x: number; y: number } = { zoom: 1, x: 0, y: 0 };
    frame: Size2D | null = null;
    clipToFrame = true;
    frameBackground: "black" | "transparent" = "black";

    private canvas: HTMLCanvasElement | null = null;
    /**
     * The drawing-buffer size the host gave the canvas when it last mounted.
     * wgpu writes the canvas's width and height whenever it configures, so a
     * device that finishes starting after the host resized the canvas would
     * shrink it back; this, not the canvas, is the size to draw at.
     */
    private size = { width: 1, height: 1 };
    private backend: WgpuBackend | null = null;
    private starting: Promise<void> | null = null;
    /** The last mount rejected: a settled frame has nothing to wait for. */
    private startFailed = false;
    private startToken: object | null = null;
    private lastDoc: Doc | null = null;
    private viewportKey = "";
    private readonly shaper: Shaper;
    private readonly stopFonts: () => void;
    private readonly stopLooks: () => void;
    private readonly stopSettle: () => void;
    private readonly stopFaults: () => void;
    /** Page-wide faults (a lost device, a WebGPU error, a panic) since the last takeRenderIssues. */
    private faults: RenderIssue[] = [];
    /** The renderer panicked: nothing calls into it again. */
    private halted = false;

    constructor(private readonly store: WgpuStorageAdapter, viewport: Size2D, private readonly options: RenderContextOptions = {}) {
        const shaper = shaperFor(store);
        super(viewport.width, viewport.height, (text, size, family, weight, spacing, style) => measureText(shaper, text, size, family, weight, spacing, style));
        this.shaper = shaper;
        this.storage = store;
        this.images = store.images;
        this.stopFonts = store.onFont((f) => this.backend?.registerFont(f.bytes, f.family));
        this.stopLooks = store.onLook3D((look) => this.backend?.prepare3d(look));
        // A settled frame (an export's, a seek's) is drawn again once its shaders
        // compile, or once a surface remounting after a lost device can draw.
        this.stopSettle = store.addSettler(() => {
            if (this.starting && !this.startFailed) return this.starting.catch(() => {});
            return this.backend?.shaders.hasPending() ? this.backend.whenShadersReady() : null;
        });
        this.stopFaults = addFaultTarget({
            queueIssue: (issue) => this.faults.push(issue),
            remount: () => this.remount(),
            halt: () => this.halt(),
        });
    }

    /** Renderer stats of the last frame (build/encode ms, draws, passes, …). */
    stats(): Record<string, number> | null {
        return this.backend?.stats() ?? null;
    }

    mount(target: unknown): void {
        const canvas = target as HTMLCanvasElement;
        this.size = { width: Math.max(1, canvas.width), height: Math.max(1, canvas.height) };
        if (canvas === this.canvas && (this.backend || this.starting)) {
            // A resize: the next present reconfigures to the new size.
            this.present();
            return;
        }
        this.releaseBackend();
        this.canvas = canvas;
        if (this.halted || crashMessage() !== null) return;
        const token = {};
        this.startToken = token;
        this.startFailed = false;
        const starting = (this.starting = (async () => {
            const backend = new WgpuBackend();
            await backend.init(canvas, this.size.width, this.size.height);
            if (this.startToken !== token) {
                if (!this.halted) backend.destroy();
                return;
            }
            watchDevice(backend.gpuDevice());
            // sRGB blending without dither: the engine's own look, and the canvas
            // pass draws straight into the output with no intermediate or blit.
            backend.setOptions(false, false);
            backend.setKeep(this.options.live ?? false);
            // Every frame is a new document, so unused definitions can go.
            backend.collectUnused = true;
            // A user shader that finishes compiling shows on the next draw.
            backend.onShaderReady = () => this.present();
            for (const f of this.store.fonts) backend.registerFont(f.bytes, f.family);
            for (const look of this.store.looks3d.values()) void backend.prepare3d(look);
            this.backend = backend;
            this.starting = null;
            this.present();
        })());
        starting.catch((e) => {
            if (this.starting === starting) this.startFailed = true;
            console.error("[wgpu] the renderer failed to start:", e);
        });
    }

    /** Settles once the mounted canvas has a device to draw with; rejects if it can't get one. */
    whenMounted(): Promise<void> {
        return this.starting ?? Promise.resolve();
    }

    unmount(): void {
        this.releaseBackend();
        this.canvas = null;
    }

    protected override syncSize(): void {
        this.width = this.size.width / this.pixelRatio;
        this.height = this.size.height / this.pixelRatio;
    }

    execute(callback: () => void): void {
        const canvas = this.canvas;
        if (!canvas || this.isDisposed()) return;
        if (this.averaged && !this.averaging) {
            this.averaged = false;
            this.backend?.accumClear();
        }
        try {
            super.execute(callback);
        } finally {
            this.lastDoc = this.doc;
            // While averaging, the canvas shows only the average (`endSamples`).
            if (this.averaging) this.syncDoc();
            else this.present();
            for (const kind of this.missing) {
                if (reported.has(kind) || kind.endsWith("-not-decoded")) continue;
                reported.add(kind);
                console.warn(`[wgpu] not drawn yet: ${kind}`);
            }
        }
    }

    /**
     * Since the last call: page-wide faults, user shaders that do not compile
     * or whose uniforms miss their `Params`, and every feature the last frame
     * asked for that this renderer does not draw, once per kind and node.
     */
    override takeRenderIssues(): RenderIssue[] {
        const out = new Map<string, RenderIssue>();
        const add = (issue: RenderIssue) => out.set(renderIssueKey(issue), issue);
        for (const issue of this.faults.splice(0)) add(issue);
        const backend = this.halted ? null : this.backend;
        for (const message of backend?.shaderIssues ?? []) {
            add({ kind: "shader", message });
        }
        backend?.shaderIssues.clear();
        for (const issue of this.shaderIssues) add(issue);
        for (const kind of this.missing) {
            if (TRANSIENT.test(kind)) continue;
            const issue: RenderIssue = { kind: "missing", feature: kind, message: missingMessage(kind) };
            const nodes = this.missing.nodes.get(kind);
            if (!nodes?.size) add(issue);
            else for (const nodeId of nodes) add({ ...issue, nodeId });
        }
        for (const type of backend?.missing ?? []) add({ kind: "missing", feature: `effect:${type}`, message: missingMessage(`effect:${type}`) });
        for (const what of backend?.missing3d ?? []) if (!TRANSIENT.test(what)) add({ kind: "missing", feature: `3d:${what}`, message: missingMessage(`3d:${what}`) });
        for (const issue of backend?.shaderIssues3d() ?? []) add(issue);
        return [...out.values()];
    }

    override beginSamples(count: number): boolean {
        const backend = this.halted ? null : this.backend;
        if (!backend || count <= 1 || !this.canvas) return false;
        this.syncViewport(backend);
        if (!backend.accumBegin()) return false;
        this.averaging = true;
        return true;
    }

    override addSample(): void {
        if (this.averaging && !this.halted) this.backend?.accumAdd(this.sample?.jitterX ?? 0, this.sample?.jitterY ?? 0);
    }

    override endSamples(): void {
        if (!this.averaging) return;
        this.averaging = false;
        this.averaged = true;
        if (this.halted) return;
        try {
            this.backend?.accumEnd();
        } catch (e) {
            console.error("[wgpu] frame failed:", e);
        }
    }

    override async materialAt(nodeId: string, u: number, v: number): Promise<DrawnMaterialPlace | null> {
        const backend = this.halted ? null : this.backend;
        // A view of the scene is drawn after the frame it is in.
        const image = this.lastDoc?.images.filter((i) => i.scene3d && !i.dropped && i.of3d?.nodeId === nodeId).at(-1);
        if (!backend || !image) return null;
        const [across, down] = image.of3d?.box ?? [1, 1];
        return backend.materialAt(image.id, 0.5 + (u - 0.5) * across, 0.5 + (v - 0.5) * down);
    }

    /** Settles once every user shader the last frames used has compiled (or failed); an export waits on it. */
    whenShadersReady(): Promise<void> {
        return this.backend?.whenShadersReady() ?? Promise.resolve();
    }

    override layoutTextBlock(state: Partial<TextState>): TextBlockLayout | null {
        return layoutTextBlock(this.shaper, state);
    }

    /** The frame (or the whole surface) as an image data URL. */
    screenshot(mime = "image/png", quality?: number): string | undefined {
        return this.snapshotCanvas()?.toDataURL(mime, quality);
    }

    /**
     * The frame last drawn as SVG (see `SvgExportOptions`): the frame's box, or
     * just around the picked nodes. Text is laid out by the shaper the renderer
     * draws with; a part SVG has no form for is drawn alone by the renderer,
     * on this canvas, and embedded as an image, the frame then drawn again.
     */
    override svg(options: SvgExportOptions = {}): SvgExport | undefined {
        const doc = this.lastDoc, scene = this.scene;
        if (!doc || !scene) return undefined;
        const parts = sceneParts(scene, options.nodes);
        if (options.nodes && !parts.length) return undefined;
        const frame = this.frame ?? { width: this.width, height: this.height };
        const shaper = this.shaper as typeof this.shaper & Partial<OutlineShaper>;
        let drewParts = false;
        try {
            const out = partsToSvg(parts, {
                textOutlines: shaper.text_outlines ? (spec) => textOutlines(shaper as OutlineShaper, spec) : undefined,
                imageHref: imageDataUrl,
                raster: (node, transform, box) => {
                    drewParts = true;
                    return this.drawPart(doc, node, transform, box);
                },
            }, { text: options.text, viewBox: options.nodes ? undefined : [-frame.width / 2, -frame.height / 2, frame.width, frame.height] });
            return { svg: out.svg, width: out.viewBox[2], height: out.viewBox[3], rasterized: out.rasterized };
        } finally {
            if (drewParts && this.backend) {
                this.backend.resize(this.size.width, this.size.height);
                this.present();
            }
        }
    }

    /** `node` alone under `transform`, drawn over `box` (frame space) at up to 2 px a unit, as a PNG data URL. */
    private drawPart(from: Doc, node: Node, transform: Xform, box: Box): string | null {
        const backend = this.halted ? null : this.backend, canvas = this.canvas;
        if (!backend || !canvas) return null;
        const { width, height } = this.size;
        const k = width / from.width;
        const perUnit = Math.min(2, width / box[2], height / box[3]);
        const s = perUnit / k;
        const part = new Doc(from.width, from.height, [0, 0, 0, 0]);
        const top = part.group(part.root, { transform: [s, 0, 0, s, -box[0] * s, -box[1] * s] });
        cloneInto(part, node, part.group(top, { transform }));
        // A resize makes the next sync a full upload, viewport and clear colour included.
        backend.resize(width, height);
        backend.sync(part);
        backend.render();
        const pw = Math.max(1, Math.round(box[2] * perUnit)), ph = Math.max(1, Math.round(box[3] * perUnit));
        const out = document.createElement("canvas");
        out.width = pw;
        out.height = ph;
        const ctx = out.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(canvas, 0, 0, pw, ph, 0, 0, pw, ph);
        return out.toDataURL("image/png");
    }

    /**
     * The frame (or the whole surface) copied into a fresh 2D canvas. A WebGPU
     * canvas is only readable in the task that drew it, so this draws it again first.
     */
    snapshotCanvas(): HTMLCanvasElement | undefined {
        const canvas = this.canvas;
        if (!canvas || !this.backend || !this.lastDoc) return undefined;
        this.present();
        let [x, y, w, h] = [0, 0, canvas.width, canvas.height];
        if (this.frame) {
            const pr = this.pixelRatio, z = this.view.zoom;
            const cx = canvas.width / 2 + this.view.x * pr, cy = canvas.height / 2 + this.view.y * pr;
            const fw = this.frame.width * z * pr, fh = this.frame.height * z * pr;
            x = Math.max(0, Math.round(cx - fw / 2));
            y = Math.max(0, Math.round(cy - fh / 2));
            w = Math.max(1, Math.min(canvas.width - x, Math.round(fw)));
            h = Math.max(1, Math.min(canvas.height - y, Math.round(fh)));
        }
        const out = document.createElement("canvas");
        out.width = w;
        out.height = h;
        const ctx = out.getContext("2d");
        if (!ctx) return undefined;
        ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
        return out;
    }

    override dispose(): void {
        this.releaseBackend();
        this.stopFonts();
        this.stopLooks();
        this.stopSettle();
        this.stopFaults();
        this.canvas = null;
        this.lastDoc = null;
        this.store.dispose();
        super.dispose();
    }

    protected override rootTransform(): Xform {
        const z = this.view.zoom;
        return [z, 0, 0, z, this.width / 2 + this.view.x, this.height / 2 + this.view.y];
    }

    protected override clearColor(): [number, number, number, number] {
        // Transparent around a frame, so the host's panel shows there.
        return this.frame ? [0, 0, 0, 0] : [0, 0, 0, 1];
    }

    protected override frameGroup(root: Node): Node {
        const frame = this.frame;
        if (!frame) return root;
        const box = { x: -frame.width / 2, y: -frame.height / 2, w: frame.width, h: frame.height };
        if (this.frameBackground === "black") {
            this.doc.rect(root, { transform: [1, 0, 0, 1, box.x, box.y], w: box.w, h: box.h, fill: { kind: "solid", color: [0, 0, 0, 1] } });
        }
        return this.clipToFrame ? this.doc.group(root, { clip: { ...box, r: 0 } }) : root;
    }

    protected override frameSize(): Size2D {
        return this.frame ?? super.frameSize();
    }

    /** Hands the last recorded frame to the renderer, once it has started. */
    private present(): void {
        if (!this.syncDoc()) return;
        try {
            this.backend!.render();
        } catch (e) {
            console.error("[wgpu] frame failed:", e);
        }
    }

    /** The last recorded frame, synced but not drawn; whether there was one to sync. */
    private syncDoc(): boolean {
        const backend = this.backend, canvas = this.canvas, doc = this.lastDoc;
        if (!backend || !canvas || !doc || this.halted) return false;
        this.syncViewport(backend, doc);
        try {
            backend.sync(doc);
            return true;
        } catch (e) {
            console.error("[wgpu] frame failed:", e);
            return false;
        }
    }

    /**
     * The viewport (size, scale, clear colour) is written on a full upload, which a resize asks for. A canvas left at
     * another size (see `size`) is configured back.
     */
    private syncViewport(backend: WgpuBackend, doc: Doc | null = this.lastDoc): void {
        const canvas = this.canvas;
        if (!canvas) return;
        const { width, height } = this.size;
        const key = `${width}x${height}/${doc?.width}/${doc?.background.join(",")}`;
        if (doc && key === this.viewportKey && canvas.width === width && canvas.height === height) return;
        if (!doc && canvas.width === width && canvas.height === height) return;
        backend.resize(width, height);
        if (doc) this.viewportKey = key;
    }

    /** Samples are being added (`beginSamples`); the canvas waits for their average. */
    private averaging = false;
    /** The canvas shows an average: the next frame drawn once clears it. */
    private averaged = false;

    private releaseBackend(): void {
        this.starting = null;
        this.startToken = null;
        if (!this.halted) this.backend?.destroy();
        this.backend = null;
        this.viewportKey = "";
    }

    /** The device was lost: the same canvas, mounted again on the new one (fonts, pipelines and shaders rebuilt). */
    private remount(): void {
        const canvas = this.canvas;
        if (!canvas || this.isDisposed() || this.halted) return;
        this.releaseBackend();
        this.mount(canvas);
    }

    /** The renderer panicked: its WASM is not called again, so the backend is dropped, not freed. */
    private halt(): void {
        this.halted = true;
        this.releaseBackend();
    }
}
