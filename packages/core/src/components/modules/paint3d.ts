import { Lighting } from "@/render3d/lighting";
import type { NormalizedColor } from "@/attributes/shape/fill/color/parser";
import type { FillResolved } from "@/attributes/shape/fill/union";
import type { StrokeCap, StrokeResolved } from "@/attributes/shape/stroke/stroke";
import type { Fill3D } from "@/render3d/fill3d";
import type { Geometry3D } from "@/render3d/geometry";
import { Solid } from "@/render3d/solid/solid";
import type { Graphics3D, MaterialParts3D } from "@/render3d/graphics3d";
import type { LineStroke3D } from "@/render3d/line-stroke";
import type { LitMaterial3D, Material3D } from "@/render3d/material";
import { lerpParts3D } from "@/render3d/material-lit";
import type { Transform3D } from "@/render3d/transform";
import type { Quaternion } from "@/render3d/vector3";
import { Types } from "@/components/factory/types";
import * as Paint from "@/components/modules/paint";

/**
 * A custom 3D node's paint: the same `fill` and `stroke` entries a 2D shape takes, so a 3D component never invents
 * `color`, `lineColor` or `lineWidth`. Spread `...Paint3D.state` and `...Paint3D.commands`, then draw the surface with
 * {@link material} and the lines with {@link lines}. Built-in meshes keep `Material.state`.
 */
export const state = {
    fill: Types.fill,
    // `lines` reads each layer's first solid colour, and a blended one is no colour.
    stroke: Types.stroke(undefined, { types: ["solid"], blend: false }),
};

/**
 * What a component's named parts are made of, for those a person changed: `parts: Paint3D.parts`, then lay
 * `s.parts?.name` over that part's own material. The component says which names there are.
 */
export const parts = Types.custom<MaterialParts3D | undefined>(undefined, { lerp: (from, to, t) => lerpParts3D(from, to, t), kind: "materialParts3d" });

/** `fillTo` and `strokeTo`, the same commands `Paint` has. */
export const commands = {
    fillTo: Paint.commands.fillTo,
    strokeTo: Paint.commands.strokeTo,
};

/** A point in a node's own 3D space. */
export type Vec3 = readonly [number, number, number];

/** A line segment from one point to another. */
export type Segment3D = readonly [Vec3, Vec3];

/** A stroke `weight`, `dash` or `dashOffset` of 1 is this many metres where the stroke has no `weightUnit`: weights are in millimetres. */
export const STROKE_UNIT = 0.001;

/** What {@link material} takes beside the fill. */
export type MaterialOptions = Omit<LitMaterial3D, "type" | "fill">;

/** The colour a fill layer is when it is one flat colour with no blend; `null` for anything else. */
function solidOf(layer: FillResolved | undefined): { color: NormalizedColor; alpha: number } | null {
    if (layer === undefined || layer.type !== "solid") return null;
    if (layer.blend !== undefined) return null;
    const color = layer.color;
    return { color, alpha: (color[3] ?? 1) * (layer.opacity ?? 1) };
}

/**
 * The material a surface painted with `fill` wears. Unlit unless `lighting: Lighting.realistic()` lights it.
 *
 * - **One solid layer** is a colour with its alpha as `opacity`, so `fillTo` between colours allocates nothing.
 * - **Anything else** (a gradient, an image, a stack of layers) becomes a picture.
 * - **An empty fill** gives an invisible material (`visible: false`), as an empty 2D fill paints nothing.
 *
 * Fields in `options` are laid over the result; its `opacity` multiplies the fill's.
 */
export function material(fill: readonly FillResolved[], options: MaterialOptions = {}): Material3D {
    const { opacity: scale = 1, ...rest } = options;
    const out: LitMaterial3D = { type: "lit", lighting: Lighting.unlit(), ...rest };
    if (fill.length === 0) return { ...out, visible: false };
    const solid = fill.length === 1 ? solidOf(fill[0]) : null;
    if (solid !== null) {
        const [r, g, b] = solid.color;
        return { ...out, fill: [r, g, b, 1], opacity: solid.alpha * scale };
    }
    return { ...out, fill: fill as unknown as Fill3D, ...(options.opacity !== undefined && { opacity: scale }) };
}

/** What {@link lines} takes besides the strokes and segments. */
export interface LinesOptions {
    /**
     * Draw through solids: `depthTest: false, depthWrite: false`, and blended so it draws after every opaque mesh. For
     * the hidden lines a CAD view shows dashed through the body.
     */
    readonly through?: boolean;
    /**
     * Added to both ends of every segment: a surface's normal times the gap. A line laid on a face needs a gap of at
     * least the camera distance ÷ 2000 (`docs/3d.md`, Depth rule 2); one centred on a solid's edge needs none. Leave
     * it out to place the segments yourself.
     */
    readonly lift?: Vec3;
    /** Runs a dash on from a segment to the next where that starts at its end, for a curve in short pieces. Left out, each segment starts the pattern again, and where there is none those that meet are joined. */
    readonly joined?: boolean;
    /** Multiplies every layer's own, for lines that fade with what they are drawn on. Default 1. */
    readonly opacity?: number;
    /** A transform for the whole draw, as `Graphics3D.line` takes one. */
    readonly transform?: Transform3D;
}

/** The unit box each bar scales: 1 long on x, 1 by 1 across. */
export const BAR: Geometry3D = Solid.box();

/** The turn that carries +x onto the unit direction `d`. */
function turnOnto(dx: number, dy: number, dz: number): Quaternion {
    // About +x cross d, by the angle between them; straight back along -x turns half way round y.
    if (dx <= -0.9999) return { x: 0, y: 1, z: 0, w: 0 };
    const qy = -dz;
    const qz = dy;
    const qw = 1 + dx;
    const l = Math.hypot(qy, qz, qw);
    return { x: 0, y: qy / l, z: qz / l, w: qw / l };
}

/** A square bar from `p` to `q`, `w` across, running `extend` past each end. */
export function bar(p: Vec3, q: Vec3, w: number, extend = 0): Transform3D {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const dz = q[2] - p[2];
    const len = Math.hypot(dx, dy, dz) || 1e-9;
    return {
        position: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2],
        quaternion: turnOnto(dx / len, dy / len, dz / len),
        scale: [len + extend * 2, w, w],
    };
}

/** The stretches `[from, to]` along a segment `length` long that a dash pattern draws, starting `offset` into it. */
export function dashes(length: number, pattern: readonly number[], offset = 0): [number, number][] {
    const period = pattern.reduce((sum, d) => sum + d, 0);
    const out: [number, number][] = [];
    if (period <= 0 || length <= 0) return out;
    // Start at the beginning of the period the offset falls in, before the segment.
    let at = -(((offset % period) + period) % period);
    let i = 0;
    const end = length - 1e-9;
    while (at < end) {
        const d = pattern[i % pattern.length]!;
        if (i % 2 === 0 && d > 0) {
            const from = Math.max(0, at);
            const to = Math.min(length, at + d);
            if (to - from > 1e-9) out.push([from, to]);
        }
        at += d;
        i++;
    }
    return out;
}

/** One layer of a 2D stroke as a line in space takes it, `unit` metres to a unit of its weight and dashes where it has no `weightUnit`. Its paint is not in it. */
export function lineStroke({ weight, weightUnit, dash, dashOffset, cap, startCap, endCap, join, miterLimit, brush, profile }: StrokeResolved, unit = STROKE_UNIT): LineStroke3D {
    if (weightUnit) unit = 1;
    return {
        weight: weight * unit, weightUnit: weightUnit ?? "m", ...(dash?.length && { dash: dash.map((d) => d * unit) }), dashOffset: dashOffset * unit,
        // A marker, a brush and a profile are told of by the line, which has none.
        cap, startCap: startCap as StrokeCap | undefined, endCap: endCap as StrokeCap | undefined, join, miterLimit, ...(brush && { brush }), ...(profile && { profile }),
    };
}

/** `segments` one after another, moved by `lift`. */
function flatten(segments: readonly Segment3D[], lift: Vec3 = [0, 0, 0]): Float32Array {
    const out = new Float32Array(segments.length * 6);
    let i = 0;
    for (const segment of segments) for (const point of segment) for (let k = 0; k < 3; k++) out[i++] = point[k]! + lift[k]!;
    return out;
}

/** The unlit material one stroke layer draws with, or `null` when it would draw nothing. */
function strokeMaterial(stroke: StrokeResolved, through: boolean, fade: number): Material3D | null {
    const solid = stroke.fill.map(solidOf).find((s) => s !== null) ?? null;
    const alpha = (solid?.alpha ?? 0) * fade;
    if (solid === null || alpha <= 0) return null;
    const [r, g, b] = solid.color;
    const blended = alpha < 1 || through;
    return {
        type: "lit",
        lighting: Lighting.unlit(),
        fill: [r, g, b, 1],
        opacity: alpha,
        ...(blended ? { transparent: true, depthWrite: false } : {}),
        ...(through ? { depthTest: false } : {}),
    } as Material3D;
}

/** Draws one line with each layer of `stroke`, or with its top one made of `material`. */
/** @internal */
export function lineOf(g3: Graphics3D, stroke: readonly StrokeResolved[], line: Pick<Parameters<Graphics3D["line"]>[0], "points" | "geometry" | "closed" | "segments">, { material, opacity = 1 }: { material?: Material3D; opacity?: number }): Graphics3D {
    for (const layer of material ? stroke.slice(-1) : stroke) {
        const ink = layer.weight > 0 ? material ?? strokeMaterial(layer, false, opacity) : null;
        if (ink) g3.line({ ...line, stroke: lineStroke(layer), material: ink });
    }
    return g3;
}

/**
 * Draws `segments` with each layer of `stroke`, one `g3.line` per layer, bottom to top.
 *
 * - **`weight`, `dash` and `dashOffset` are in millimetres**: weight 5.5 is a 0.0055-wide bar, a CAD
 *   hairline on a model a few units across. A layer with a `weightUnit` counts its weight in that and its dashes in metres.
 * - **Caps and joins** are the stroke's. Segments that meet are joined where nothing is dashed, or with `joined`.
 * - **Colour** is the layer's first solid fill, its alpha the line's `opacity` (below 1 the lines blend and stop writing
 *   depth). A layer with no solid fill, or nothing opaque in it, draws nothing; so does an empty `stroke`.
 * - `align` is a 2D path's idea and is ignored; a marker, a `brush` and a `profile` are left out, and said to be.
 */
export function lines(g3: Graphics3D, stroke: readonly StrokeResolved[], segments: readonly Segment3D[], options: LinesOptions = {}): Graphics3D {
    if (segments.length === 0) return g3;
    let geometry: Geometry3D | undefined;
    for (const layer of stroke) {
        if (!(layer.weight > 0)) continue;
        const ink = strokeMaterial(layer, options.through ?? false, options.opacity ?? 1);
        if (ink === null) continue;
        geometry ??= { type: "buffer", position: flatten(segments, options.lift) };
        g3.line({ ...options.transform, geometry, segments: true, joined: options.joined ?? !layer.dash?.length, stroke: lineStroke(layer), material: ink });
    }
    return g3;
}
