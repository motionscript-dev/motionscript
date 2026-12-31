import type { MotionTrace } from "./motion-trace";
import type { ShaderList } from "@/platform/shader-list";
import type { DrawnMaterialPlace, MaterialMarkDraw } from "../runtime/material-place";
import type { OutlineDraw } from "../runtime/node-outline";
import { Graphics2D } from "./graphics2d";
import type { Clip } from "./clip";
import type { RenderIssue } from "./render-issue";
import type { TransformState } from "./descriptors/transform";
import type { FontStyle, TextStyle } from "@/attributes/text/types";
import type { Size2D } from "@/attributes/layout/size";
import type { Vector2 } from "@/attributes/layout/vector2";
import type { MaskOptions } from "@/attributes/mask/mask";
import type { BooleanOperation } from "@/attributes/mask/boolean";
import { TextState } from "./descriptors/text";
import { TextBlockLayout } from "./text-layout";
import { EMPTY_TEXT_STYLE, textOps } from "@/attributes/text/ops";
import { applyGraphicsTextDefaults } from "./text-defaults";
import type { NodeRenderState, RasterizedSurface, RenderContext2D, RenderPass2D, SpaceRects, EffectTarget, SvgExport, SvgExportOptions, TileRect } from "./render-context2d";
import type { NodeEffect } from "@/attributes/shape/effects/union";
import type { SceneViewDraw } from "@/runtime/scene-view";

/** What one subframe of a sampled frame draws differently (see `runtime/subframes`). */
export interface RenderSample {
    /** Which of the frame's {@link count} samples this is. */
    index: number;
    count: number;
    /** Sub-pixel shift of the whole picture, in logical px (the units a frame is laid out in). */
    jitterX: number;
    jitterY: number;
    /** A point on the unit lens disk: where a 3D camera with depth of field looks from. */
    lensX: number;
    lensY: number;
    /** A point across a light's area, −1…1: where a 3D light casting soft shadows shines from. */
    lightX: number;
    lightY: number;
    /** Only the shadows of soft boxes are sampled: all else draws as it does without samples. */
    softBoxes?: boolean;
}

/** The base every {@link RenderContext2D} backend extends. Owns what is the same whatever is rasterized (text-default stack, node scope stack, disposal) plus the host-facing half (`execute`, `screenshot`, `unmount`) the interface leaves out. **`draw` is final by convention**: it resolves ambient text defaults onto the op list and hands it to {@link drawGraphics}; owning that step here keeps the real renderer and the precomp asset walk agreeing on which font an under-specified `text` op uses. */
export abstract class CanvasRenderContext2D implements RenderPass2D {
    abstract measureText(text: string, fontSize: number, fontFamily: string, fontWeight?: number, letterSpacing?: number, fontStyle?: FontStyle): Size2D;

    // Inherited text-style defaults (see RenderContext2D.pushTextStyle).

    /** Defaults for the current draw scope, innermost last. Each entry is already merged onto the one below (see {@link pushTextStyle}), so the top is the effective style. */
    private readonly textStyleStack: TextStyle[] = [];

    pushTextStyle(style: TextStyle | null): void {
        this.textStyleStack.push(style === null ? EMPTY_TEXT_STYLE : textOps.mergeStyle(this.defaultTextStyle, style));
    }

    popTextStyle(): void {
        this.textStyleStack.pop();
    }

    /** The defaults in effect: innermost {@link pushTextStyle} scope, else the project's `theme.typography.default`. Carries all ten {@link TEXT_STYLE_KEYS}, but only shaping ones reach a `Graphics2D` op (see `TEXT_SHAPING_KEYS`). */
    get defaultTextStyle(): TextStyle {
        return this.textStyleStack[this.textStyleStack.length - 1] ?? textOps.preset("default");
    }

    /** See {@link RenderContext2D.draw}. Final by convention — override {@link drawGraphics}. */
    draw(graphics: Graphics2D): void {
        this.drawGraphics(applyGraphicsTextDefaults(graphics, this.defaultTextStyle));
    }

    /** Paint a `Graphics2D` whose text ops have already been resolved against the
     *  ambient defaults. Backends implement this instead of {@link draw}. */
    protected abstract drawGraphics(graphics: Graphics2D): void;

    /** `null` by default, so a backend that never reports glyph positions only gives up on-canvas text editing. See {@link RenderContext2D.layoutTextBlock}. */
    layoutTextBlock(state: Partial<TextState>): TextBlockLayout | null {
        return null;
    }

    protected currentNodeStack: string[] = [];

    protected currentNodeId(): string {
        if (this.currentNodeStack.length === 0) {
            throw new Error("No current node in context");
        }

        return this.currentNodeStack[this.currentNodeStack.length - 1];
    }

    /** Remove all renderer-side resources for the current node (called on unmount). */
    abstract unmount(): void;

    private _disposed = false;
    /** `true` after `dispose()` — the context must not be used after this point. */
    isDisposed(): boolean {
        return this._disposed;
    }
    dispose(): void {
        this._disposed = true;
    }

    /**
     * Runs `callback`, which issues shape/paint calls, then flushes to the render target. A frame is shown whole or
     * not at all: one that has to wait (for a shader still compiling, for a decode) leaves the frame before it standing,
     * and so does one whose callback throws, which still throws, and the next pass starts clean. See {@link shown}.
     */
    abstract execute(callback: () => void): void;
    /** Whether the frame last executed is what the surface shows. */
    get shown(): boolean {
        return true;
    }
    /** Called synchronously as a frame that had to wait comes onto the surface by itself. */
    onShown: (() => void) | null = null;
    /** Device pixels per viewport unit. */
    pixelRatio = 1;
    /** Device pixels across that are averaged into one of what is written: more than 1 in an export that draws its frames larger. */
    oversample = 1;
    /** Of the shaders and pipelines being compiled for the frames to come, how many are there; `null` while none are. */
    get compiling(): { done: number; total: number } | null {
        return null;
    }
    /** What the frames so far were drawn with, or `null` where there is nothing to prepare from it. See {@link ShaderList}. */
    shaderList(): ShaderList | null {
        return null;
    }
    /** Whether the GPU has fallen behind: it is still at a frame before the last one it was handed. A frame it is handed now would show late. */
    get behind(): boolean {
        return false;
    }
    /** Settles at the display's next frame that finds the GPU caught up (see {@link behind}). */
    nextFrame(): Promise<void> {
        return Promise.resolve();
    }
    /** What the frames since the last call drew without failing but not as the document says (a missing blend mode, a shader that doesn't compile, a lost GPU device), once per kind, feature and node. Playback reports them as render errors, export hands them to `onIssue`. */
    takeRenderIssues(): RenderIssue[] {
        return [];
    }
    /**
     * Starts averaging what the next {@link execute}s draw, `count` of them, each finished by {@link addSample}; a
     * sink reads the average once {@link endSamples} puts it on the surface. `false` (the default) when this backend
     * cannot, and each frame is then drawn once.
     */
    beginSamples(count: number): boolean {
        return false;
    }
    /** What the next draws shift by and sample from, or `null` for none. */
    setSample(sample: RenderSample | null): void { }
    /** Where what is drawn from here on stood a frame before, for what has a motion blur; `null` where nothing has. */
    setMotion(before: MotionTrace | null): void { }
    /** Whether the frame last drawn has a soft box that casts a shadow, which averaging makes smooth. */
    drewSoftBoxShadows(): boolean {
        return false;
    }
    /** Adds the frame last drawn to the average. */
    addSample(): void { }
    /** Puts the average on the surface and stops averaging. */
    endSamples(): void { }
    /** Stops averaging with samples missing: the surface keeps what it shows, and {@link onShown} tells when what they waited for is there and the frame can be drawn again. */
    dropSamples(): void { }
    /**
     * Draws `draw` aside, keeping what it drew for each of `nodeIds`: the next {@link execute} draws that in place of
     * the node, so a node can be seen at another time than the rest of the frame. A backend that cannot keeps
     * nothing, and returns `false`.
     */
    captureNodes(nodeIds: readonly string[], draw: () => void): boolean {
        return false;
    }

    /**
     * Within {@link execute}: draws a host's view of a 3D scene over the whole surface, and `draw` (the frame) small in
     * its inset. A backend that cannot draws nothing, and returns `false`.
     */
    drawSceneView(view: SceneViewDraw, draw: () => void): boolean {
        return false;
    }

    /** What the next {@link execute}s mark over 3D scenes, or `null` for nothing. A backend that cannot ignores it. */
    markMaterial(mark: MaterialMarkDraw | null): void { }

    /** What the next {@link execute}s draw lines round in 3D scenes. A backend that cannot ignores it. */
    outlineNodes(outlines: readonly OutlineDraw[]): void { }

    /** Whether {@link materialAt} knows. */
    get tellsMaterials(): boolean {
        return false;
    }

    /**
     * Which material shows at a point of the 3D scene `nodeId` drew last, `u` and `v` across and down its box from 0 to 1, or
     * nearest to it at most `reach` box widths off. `null` where there is none, and from a backend that cannot tell.
     */
    materialAt(nodeId: string, u: number, v: number, reach?: number): Promise<DrawnMaterialPlace | null> {
        return Promise.resolve(null);
    }

    /** Capture the current frame as a base-64 PNG data URL, or `undefined` if unsupported. */
    abstract screenshot(): string | undefined;
    /** The frame last drawn as SVG, or `undefined` when this backend can't write one (the default) or no picked node was drawn. */
    svg(options?: SvgExportOptions): SvgExport | undefined {
        return undefined;
    }

    abstract transform(state: Partial<TransformState>): RenderContext2D;

    abstract beginBoolean(op: BooleanOperation): void;
    abstract endBoolean(): void;

    abstract beginMask(options?: MaskOptions): void;
    abstract applyMask(): void;
    abstract endMask(): void;

    abstract beginClip(clip: Clip): void;
    abstract endClip(): void;

    /** See {@link RenderContext2D.beginEffects}. No-op by default. */
    beginEffects(effects: NodeEffect[], target: EffectTarget, width: number, height: number): void { }
    endEffects(): void { }

    /** See {@link RenderContext2D.rasterize}. Returns `null` by default. */
    rasterize(
        width: number,
        height: number,
        draw: () => void,
        pixelRatio?: number,
    ): RasterizedSurface | null {
        return null;
    }

    /** See {@link RenderContext2D.paintTiled}. Returns `false` by default, and the caller draws copies. */
    paintTiled(tile: TileRect, cover: TileRect, draw: () => void): boolean {
        return false;
    }

    abstract beginCamera(viewport: { x: number; y: number; width: number; height: number }, lookAt: Vector2, zoom: number, heading: number): void;
    abstract endCamera(): void;

    /** Render state per node on the draw stack, parallel to `currentNodeStack`, so `space: 'parent'` fills can resolve their reference rect and motion effects read the node's velocity. */
    protected renderStateStack: NodeRenderState[] = [];

    readonly readsSpaceRects: boolean = true;

    readonly drawsVisibleOnly: boolean = true;

    begin(state: NodeRenderState): void {
        this.currentNodeStack.push(state.id);
        this.renderStateStack.push(state);
    }

    end(): void {
        this.currentNodeStack.pop();
        this.renderStateStack.pop();
    }

    /** Reference rects for the node currently being drawn (parent / viewport). */
    protected currentSpaceRects(): SpaceRects {
        return this.renderStateStack[this.renderStateStack.length - 1]?.rects ?? {};
    }

    /** Full render state (incl. velocity) for the node currently being drawn, if any. */
    protected currentRenderState(): NodeRenderState | undefined {
        return this.renderStateStack[this.renderStateStack.length - 1];
    }

    /** Closes every node and text-style scope still open; a backend calls it when a pass ends so a pass that threw can't leave the next inside its scopes. */
    protected _resetScopes(): void {
        this.textStyleStack.length = 0;
        this.currentNodeStack.length = 0;
        this.renderStateStack.length = 0;
    }
}
