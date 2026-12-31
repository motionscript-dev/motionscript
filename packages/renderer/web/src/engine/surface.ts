// A session's render surface on the wgpu renderer: the adapter's render
// context mounted on a <canvas>, with the preview knobs a host sets (pixel
// ratio, view, frame, clipToFrame, frameBackground).

import { type DrawnMaterialPlace, renderIssueKey, type RenderIssue, type ShaderList, type Size2D, type SurfaceSize, type SvgExport, type SvgExportOptions, type TextBlockLayout, type TextState } from "@motionscript/core";
import { WgpuRenderContext } from "../adapter/context";
import { WgpuBackend } from "../backend-wgpu";
import { breath, Compiler } from "../compiler";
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

/** Kinds that mean a file or a decode isn't there. A frame waits for one on its way, and its loader says what is wrong with one that isn't. */
export const TRANSIENT = /-not-(?:decoded|loaded)$/;

/** What a feature the adapter does not draw is called, by its exact kind or by its kind's prefix. */
const FEATURE_NAMES: Record<string, string> = {
    "text:path": "Text on a path",
    rasterize: "rasterize()",
    "boolean:nested": "A boolean nested in one of another kind",
    "boolean:projective": "A boolean under a 3D (projective) transform",
    "cut:compound": "A cut through a compound shape",
    "stroke:union-of-booleans": "One stroke around several booleans",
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

    private canvas: HTMLCanvasElement | null = null;
    /**
     * The drawing-buffer size the host gave the canvas when it last mounted.
     * wgpu writes the canvas's width and height whenever it configures, so a
     * device that finishes starting after the host resized the canvas would
     * shrink it back; this, not the canvas, is the size to draw at.
     */
    private size: SurfaceSize = { width: 1, height: 1 };
    /** `size` is not the canvas's yet: the next whole picture brings it. */
    private unsized = false;
    /** The canvas shows a whole picture. */
    private pictured = false;
    private backend: WgpuBackend | null = null;
    private starting: Promise<void> | null = null;
    /** The last mount rejected: a settled frame has nothing to wait for. */
    private startFailed = false;
    private startToken: object | null = null;
    private lastDoc: Doc | null = null;
    /** Settles once the last recording is on the canvas or may be, while it lacks something that is being made. */
    private waiting: Promise<void> | null = null;
    private isShown = false;
    private viewportKey = "";
    private readonly shaper: Shaper;
    private readonly stopFonts: () => void;
    private readonly stopLooks: () => void;
    private readonly stopEffects: () => void;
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
        this.stopEffects = store.onEffect((type) => this.backend?.prepareEffect(type));
        // A settled frame (an export's, a seek's) is one that is on the canvas.
        this.stopSettle = store.addSettler(() => ((this.starting && !this.startFailed) || this.waiting ? this.whenShown() : null));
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

    mount(target: unknown, size?: SurfaceSize): void {
        const canvas = target as HTMLCanvasElement;
        const { width, height, taken } = size ?? canvas as SurfaceSize;
        this.size = { width: Math.max(1, width), height: Math.max(1, height), taken: size && taken };
        if (canvas !== this.canvas || !this.pictured) this.takeSize(canvas);
        if (canvas === this.canvas && (this.backend || this.starting)) {
            // A resize: the next present reconfigures to the new size, which an average was not drawn at.
            if (this.averaged) {
                this.averaged = false;
                this.backend?.accumClear();
            }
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
            for (const look of this.store.looks3d.values()) {
                backend.readShaders3d(look);
                await breath();
                if (this.startToken !== token) {
                    if (!this.halted) backend.destroy();
                    return;
                }
            }
            // From here on nothing waits: what the store comes to have meanwhile would be missed.
            for (const f of this.store.fonts) backend.registerFont(f.bytes, f.family);
            for (const look of this.store.looks3d.values()) backend.prepare3d(look);
            for (const type of this.store.effects) backend.prepareEffect(type);
            this.backend = backend;
            this.starting = null;
            this.presentLate();
        })());
        starting.catch((e) => {
            if (this.starting === starting) this.startFailed = true;
            console.error("[wgpu] the renderer failed to start:", e);
        });
    }

    /** Writing a canvas's size wipes it, also where it stays the same. */
    private takeSize(canvas: HTMLCanvasElement): void {
        const { width, height, taken } = this.size;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        this.size = { width, height };
        taken?.();
    }

    /** A whole picture was drawn, on this task. */
    private landed(): void {
        this.unsized = false;
        this.pictured = true;
        if (this.canvas) this.takeSize(this.canvas);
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
        // One that throws has no whole picture: the canvas keeps the one it has.
        super.execute(callback);
        if (this.averaged && !this.averaging) {
            this.averaged = false;
            this.backend?.accumClear();
        }
        this.lastDoc = this.doc;
        this.dropped = false;
        this.present();
        if (!this.isShown) return;
        for (const kind of this.missing) {
            if (reported.has(kind)) continue;
            reported.add(kind);
            console.warn(`[wgpu] not drawn yet: ${kind}`);
        }
    }

    /** One frame on the GPU while the next is recorded is what keeps both busy; a second only waits behind the first. */
    override get behind(): boolean {
        return (this.backend?.drawing ?? 0) > 1;
    }

    override get compiling(): { done: number; total: number } | null {
        return Compiler.progress();
    }

    override shaderList(): ShaderList | null {
        return this.halted ? null : (this.backend?.drawnShaders(this.store.effects) ?? null);
    }

    override nextFrame(): Promise<void> {
        return new Promise((resolve) => {
            // A hidden page has no frames, and nobody who would see one late.
            const look = () => (this.behind && !document.hidden ? requestAnimationFrame(look) : resolve());
            if (document.hidden) resolve();
            else requestAnimationFrame(look);
        });
    }

    override get shown(): boolean {
        return this.isShown;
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
            this.landed();
        } catch (e) {
            console.error("[wgpu] frame failed:", e);
        }
    }

    override dropSamples(): void {
        if (!this.averaging) return;
        this.averaging = false;
        this.dropped = true;
        this.isShown = false;
        if (!this.halted) this.backend?.accumClear();
    }

    override get tellsMaterials(): boolean {
        return !this.halted && this.backend !== null;
    }

    override async materialAt(nodeId: string, u: number, v: number, reach = 0): Promise<DrawnMaterialPlace | null> {
        const backend = this.halted ? null : this.backend;
        // A view of the scene is drawn after the frame it is in.
        const image = this.lastDoc?.images.filter((i) => i.scene3d && !i.dropped && i.of3d?.nodeId === nodeId).at(-1);
        if (!backend || !image) return null;
        const [across, down] = image.of3d?.box ?? [1, 1];
        return backend.materialAt(image.id, 0.5 + (u - 0.5) * across, 0.5 + (v - 0.5) * down, reach * image.width * across * (image.scale3d ?? 1));
    }

    /** Settles once the frame last executed is on the canvas, or is known to need another draw to get there. */
    private async whenShown(): Promise<void> {
        await this.starting?.catch(() => {});
        while (this.waiting) await this.waiting;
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
        backend.exact = this.store.exact;
        if (backend.render()) return null;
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
     * The frame (or the whole surface) copied into a fresh 2D canvas; none while it can't be drawn whole. A WebGPU
     * canvas is only readable in the task that drew it, so this draws it again first.
     */
    snapshotCanvas(): HTMLCanvasElement | undefined {
        const canvas = this.canvas;
        if (!canvas || !this.backend || !this.lastDoc) return undefined;
        this.present();
        if (!this.isShown) return undefined;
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
        this.stopEffects();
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
        return this.frame ? [0, 0, 0, 0] : super.clearColor();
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

    /**
     * Puts the last recorded frame on the canvas, if all it takes is there. Until it is, the canvas keeps the picture it
     * has: the frame comes by itself once its shaders are compiled, and with another draw where a file or a decode is on
     * its way, which only a new recording can draw. While averaging, the canvas shows only the average (`endSamples`).
     */
    private present(): void {
        this.waiting = null;
        this.isShown = false;
        const backend = this.backend, doc = this.lastDoc;
        if (this.dropped || !backend || !this.canvas || !doc || this.halted) return;
        this.syncViewport(backend, doc);
        try {
            backend.setOversample(this.oversample);
            backend.sync(doc);
            backend.exact = this.store.exact;
            const wait = this.averaging || !this.store.complete ? backend.prepare() : backend.render();
            if (wait) this.waiting = this.after(wait);
            else {
                this.isShown = this.store.complete;
                if (this.isShown && !this.averaging) this.landed();
            }
        } catch (e) {
            console.error("[wgpu] frame failed:", e);
        }
    }

    /** Presents again after `wait`, unless another frame has been by then. */
    private after(wait: Promise<void>): Promise<void> {
        const waiting: Promise<void> = wait.then(
            () => {
                if (this.waiting === waiting) this.presentLate();
            },
            (e) => {
                if (this.waiting !== waiting) return;
                this.waiting = null;
                console.error("[wgpu] frame failed:", e);
            },
        );
        return waiting;
    }

    /** Presents a frame its host was told isn't on the canvas. */
    private presentLate(): void {
        this.present();
        if ((this.isShown || this.dropped) && !this.averaging) this.onShown?.();
    }

    /**
     * The viewport (size, scale, clear colour) is written on a full upload, which a resize asks for. A canvas left at
     * another size (see `size`) is configured back, by the picture that is drawn on it.
     */
    private syncViewport(backend: WgpuBackend, doc: Doc | null = this.lastDoc): void {
        const canvas = this.canvas;
        if (!canvas) return;
        const { width, height } = this.size;
        const key = `${width}x${height}/${doc?.width}/${doc?.background.join(",")}`;
        const fits = this.unsized || (canvas.width === width && canvas.height === height);
        if (fits && (!doc || key === this.viewportKey)) return;
        backend.resize(width, height);
        this.unsized = true;
        if (doc) this.viewportKey = key;
    }

    /** Samples are being added (`beginSamples`); the canvas waits for their average. */
    private averaging = false;
    /** The canvas shows an average: the next frame drawn once clears it. */
    private averaged = false;
    /** The document last drawn is one sample of a frame that was given up: not a picture to show. */
    private dropped = false;

    private releaseBackend(): void {
        this.starting = null;
        this.startToken = null;
        this.waiting = null;
        this.isShown = false;
        if (this.halted) this.backend?.stop();
        else this.backend?.destroy();
        this.backend = null;
        this.viewportKey = "";
        this.unsized = false;
        this.pictured = false;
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
