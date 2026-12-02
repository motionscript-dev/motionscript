// Textured brushes: a stroke drawn as a ribbon that runs a WGSL brush program in
// stroke coordinates.

import type { BrushResolved, StrokeResolved } from "@motionscript/core";
import type { Doc, ImageAsset, Node, Paint } from "../../doc";
import type { Spine } from "./spine";

/** The brushes drawn as ribbons: all but the ones that are outlines, and vector artwork. */
export type RibbonBrush = Extract<BrushResolved, { type: "stretch" | "pattern" | "stamp" | "bristle" | "wash" | "shader" }>;

export interface RibbonInput {
    doc: Doc;
    parent: Node;
    spines: Spine[];
    stroke: StrokeResolved;
    brush: RibbonBrush;
    /** One layer of the stroke's fill. */
    paint: Paint;
    /** The stroke's weight, px. */
    weight: number;
    /** The seed this frame, `boil` applied. */
    seed: number;
    /** The node's elapsed seconds. */
    time: number;
    /** Device px per local px. */
    scale: number;
    /** A loaded image by its `src`, or null (then the brush is skipped and reported). */
    image(src: string): ImageAsset | null;
    /** Names what could not be drawn. */
    missing: Set<string>;
}

/** Draws one fill layer of a brushed stroke under `parent`; opacity and blend are the parent's. */
export function drawRibbon(_input: RibbonInput): void {
    throw new Error("ribbon brushes are not built yet");
}
