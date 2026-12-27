// Textured brushes: a stroke drawn as a ribbon that runs a WGSL brush program in
// stroke coordinates. The renderer's own brushes are such programs too
// (crates/renderer/src/brushes).

import type { BrushResolved, GrainResolved, StrokeResolved } from "@motionscript/core";
import type { BrushProgram, Doc, ImageAsset, Node, Paint, PathData, RibbonSpec, RibbonSpine } from "../../doc";
import { VERB } from "../../doc";
import { packFill, packNamed } from "../../user-shaders";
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
    /** Seconds into the node's span. */
    time: number;
    /** Device px per local px. */
    scale: number;
    /** A loaded image by its `src`, or null (then the brush is skipped and reported). */
    image(src: string): ImageAsset | null;
    /** Names what could not be drawn. */
    missing: Set<string>;
    /** Sees a WGSL brush drawn, to check its uniforms against its `Params`. */
    checkShader?(brush: Extract<BrushResolved, { type: "shader" }>): void;
}

/** A program with how far it reaches, and whether it uses the stroke's paint at all. */
interface Drawn extends Omit<BrushProgram, "seed" | "time" | "weight"> {
    reach?: number;
    painted?: boolean;
    time?: number;
}

type Make<T extends RibbonBrush["type"]> = (brush: Extract<RibbonBrush, { type: T }>, input: RibbonInput) => Drawn | null;

const STAMP = packNamed("builtin:stamp", ["tip", "grain"]);
const WHITE: Paint = { kind: "solid", color: [1, 1, 1, 1] };
const TIPS = ["round", "soft", "rough", "chalk"];
/** Prints closer than this share of a tip, or this many device px, look no different. */
const FINEST_SHARE = 0.05, FINEST_PX = 0.75;
/** A tip drawn thinner than this share of its widest by the profile doesn't bring prints closer still. */
const THINNEST = 0.25;


/** Px between prints, and how many of those the renderer lays between the ones it draws. */
export function printStep(spacing: number, widest: number, thinnest: number, scale: number): { step: number; stride: number } {
    const unit = Math.max(1e-3, spacing * widest * Math.max(THINNEST, Math.min(1, thinnest / Math.max(widest, 1e-6))));
    const finest = Math.max(FINEST_PX / Math.max(scale, 1e-3), (unit * FINEST_SHARE) / spacing);
    let stride = 1;
    // Doubled, so what is drawn at a coarser step is every other one of the finer's.
    while (unit * stride < finest * 0.999 && stride < 1024) stride *= 2;
    return { step: unit * stride, stride };
}

function loaded(src: string, input: RibbonInput): ImageAsset | null {
    const image = src ? input.image(src) : null;
    if (src && !image) input.missing.add("brush:image-not-loaded");
    return image;
}

const MAKE: { readonly [T in RibbonBrush["type"]]: Make<T> } = {
    stamp: (b, input) => {
        // From the weight, never the profile's extremes: a press further on would move every print before it.
        const widest = input.weight;
        const tip = TIPS.indexOf(b.tip);
        const tipImage = tip < 0 ? loaded(b.tip, input) : null;
        const g: GrainResolved | null = b.grain && b.grain.src ? b.grain : null;
        const grain = !g ? 0 : g.src === "paper" ? 1 : g.src === "canvas" ? 2 : 3;
        const grainImage = grain === 3 ? loaded(g!.src, input) : null;
        if ((tip < 0 && !tipImage) || (grain === 3 && !grainImage)) return null;
        const share = 1 - b.pressure.size;
        const thinnest = input.stroke.profile ? Math.max(THINNEST, share) : 1;
        const { step, stride } = printStep(b.spacing, widest, thinnest * widest, input.scale);
        return {
            source: STAMP, textures: [tipImage, grainImage], step, isolate: true,
            // A leant tip lays prints up to 2.5 times as wide (stamp.wgsl `TILT_WIDEN`).
            reach: b.scatter * input.weight * 1.12 + (share + (tip < 0 ? 0.42 : 0) + (input.stroke.tilt ? 1.5 : 0)) * widest * 0.5,
            uniforms: {
                tip: tip < 0 ? 4 : tip, spacing: b.spacing, stride, flow: b.flow, scatter: b.scatter, size_jitter: b.sizeJitter,
                angle_jitter: (b.angleJitter * Math.PI) / 180, size_pressure: b.pressure.size, flow_pressure: b.pressure.flow, widest,
                tip_aspect: tipImage ? tipImage.width / Math.max(1, tipImage.height) : 1,
                grain, grain_scale: g?.scale ?? 1, grain_depth: g?.depth ?? 0, grain_tip: g?.anchor === "tip" ? 1 : 0,
                grain_size: grainImage ? [grainImage.width, grainImage.height] : [1, 1],
            },
        };
    },
    bristle: (b, input) => ({
        source: "builtin:bristle", textures: [], reach: (2.2 * input.weight) / b.count,
        uniforms: { count: b.count, load: b.load, variation: b.variation },
    }),
    wash: (b, input) => ({
        source: "builtin:wash", textures: [], reach: b.bleed * input.weight * 1.3 + 1, union: true,
        uniforms: { edge: b.edge, pooling: b.pooling, bleed: b.bleed * input.weight, grain: b.grain },
    }),
    stretch: (b, input) => {
        const image = loaded(b.src, input);
        return image && { source: "builtin:stretch", textures: [image], painted: b.tint, uniforms: { reverse: b.reverse ? 1 : 0, tint: b.tint ? 1 : 0 } };
    },
    pattern: (b, input) => {
        const image = loaded(b.src, input);
        return image && {
            source: "builtin:pattern", textures: [image], painted: b.tint,
            uniforms: { tint: b.tint ? 1 : 0, gap: b.gap, tile: (input.weight * image.width) / Math.max(1, image.height) },
        };
    },
    shader: (b, input) => {
        if (!b.source.trim()) return null;
        input.checkShader?.(b);
        const textures = b.textures.map((t) => loaded(t.src, input));
        if (textures.some((t) => !t)) return null;
        return {
            source: packFill(b.source, b.textures), textures, reach: b.reach * input.weight, time: input.time,
            uniforms: b.uniforms as Record<string, number | number[]>,
        };
    },
};

/** Steps of tilt a point carries, beside its pressure. */
const TILT_STEPS = 255;

/** By the points: a whole contour's are the same list while its stroke is (`spine.ts`). */
const packed = new WeakMap<Spine["points"], RibbonSpine>();

/** A spine as the renderer takes it; a point's last value is its pressure plus twice its tilt step, negated less one at a corner (ribbon.rs). */
export function packSpine(s: Spine): RibbonSpine {
    const known = packed.get(s.points);
    if (known && known.closed === s.closed && known.length === s.length) return known;
    const points = new Float32Array(s.points.length * 8);
    s.points.forEach((p, i) => {
        const carried = Math.min(1, Math.max(0, p.pressure)) + 2 * Math.round(Math.min(1, Math.max(0, p.tilt)) * TILT_STEPS);
        points.set([p.x, p.y, p.tx, p.ty, p.left, p.right, p.d, p.corner ? -1 - carried : carried], i * 8);
    });
    const spine = { points, closed: s.closed, length: s.length };
    packed.set(s.points, spine);
    return spine;
}

const opaque = (p: Paint): boolean => p.kind === "solid" ? p.color[3] >= 1 : "stops" in p ? p.tile !== "decal" && p.stops.every((s) => s.color[3] >= 1) : false;

/** Whether `paint` can be read by the program itself: an image's or a shader's bindings are the program's own, and a see-through paint would build up under prints. */
function readable(paint: Paint, brush: RibbonBrush): boolean {
    if (paint.kind === "image" || paint.kind === "shader") return false;
    return brush.type !== "stamp" || opaque(paint);
}

/** Draws one fill layer of a brushed stroke under `parent`; opacity and blend are the parent's. */
export function drawRibbon(input: RibbonInput): void {
    const { doc, stroke, brush, weight } = input;
    const spines = input.spines.filter((s) => s.points.length > 1);
    if (!spines.length || !(weight > 0)) return;
    const made = (MAKE[brush.type] as Make<RibbonBrush["type"]>)(brush, input);
    if (!made) return;
    const { reach = 0, painted = true, time = 0, ...program } = made;
    const own = brush.type === "shader";
    const ribbon: RibbonSpec = {
        spines: spines.map(packSpine), reach,
        cap: own && (stroke.cap === "round" || stroke.cap === "square") ? stroke.cap : "butt",
        brush: { ...program, time, weight, seed: own ? input.seed : ((input.seed % 512) + 512) % 512 },
    };
    if (!painted) {
        doc.ribbonNode(input.parent, { ribbon });
        return;
    }
    let paint = input.paint, opacity = 1;
    if (paint.kind === "solid" && paint.color[3] < 1) {
        // The stroke is translucent as a whole, not print by print.
        opacity = paint.color[3];
        paint = { kind: "solid", color: [paint.color[0], paint.color[1], paint.color[2], 1] };
    }
    if (readable(paint, brush)) {
        doc.ribbonNode(input.parent, { ribbon, fill: paint, opacity });
        return;
    }
    const group = doc.group(input.parent, { mask: "alpha" });
    doc.ribbonNode(group, { ribbon, fill: WHITE });
    doc.pathNode(group, { path: cover(spines, reach + weight), fill: paint });
}

/** A rectangle over everything the ribbon may draw. */
function cover(spines: readonly Spine[], margin: number): PathData {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of spines) {
        for (const p of s.points) {
            const m = margin + Math.max(p.left, p.right);
            x0 = Math.min(x0, p.x - m); y0 = Math.min(y0, p.y - m);
            x1 = Math.max(x1, p.x + m); y1 = Math.max(y1, p.y + m);
        }
    }
    return { verbs: Uint8Array.of(VERB.move, VERB.line, VERB.line, VERB.line, VERB.close), points: Float32Array.of(x0, y0, x1, y0, x1, y1, x0, y1) };
}
