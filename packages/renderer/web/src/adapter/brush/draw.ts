// One fill layer of a profiled or brushed stroke. Brushes that are shapes become
// filled outlines, kept by the path and the stroke's values; textured ones are
// ribbons (ribbon.ts).

import { brushSeed, type FillResolved, type ScatterBrushResolved, type ShaderBrushResolved, type StrokeResolved } from "@motionscript/core";
import { type Doc, type ImageAsset, type Node, type Paint, type PathData, pathBounds } from "../../doc";
import { type Art, type ArtDraw, artOf, bendArt, type Copy, placeArt, scatterCopies } from "./art";
import { kept } from "./cache";
import { nibOutline } from "./nib";
import { bandOutline } from "./outline";
import { drawRibbon } from "./ribbon";
import { roughSpines } from "./rough";
import { bucket, profileKey, type Spine, type SpineOptions, spines, stretches, wholeSpine } from "./spine";

type Bounds = [number, number, number, number];

export interface BrushInput {
    doc: Doc;
    parent: Node;
    /** The whole path, as `canonical` returned it. */
    path: PathData;
    range: SpineOptions["range"];
    stroke: StrokeResolved;
    /** One layer of the stroke's fill. */
    paint: Paint;
    /** Seconds into the node's span. */
    time: number;
    /** Device px per local px. */
    scale: number;
    /** A piece of artwork's own fill, over its bounds. */
    fill(layer: FillResolved, bounds: Bounds): Paint | null;
    image(src: string): ImageAsset | null;
    missing: Set<string>;
    /** Sees a WGSL brush drawn, to check its uniforms against its `Params`. */
    checkShader?(brush: ShaderBrushResolved): void;
}

/** Draws one fill layer under `parent`; opacity and blend are the parent's. */
export function drawBrush(input: BrushInput): void {
    const { doc, parent, stroke, paint } = input;
    const brush = stroke.brush;
    if (!brush) return drawOutline(input);
    switch (brush.type) {
        case "nib":
        case "rough": return drawOutline(input);
        case "stretch":
        case "pattern": {
            if (!brush.shape) {
                if (!brush.src) return;
                break;
            }
            const art = artOf(brush.shape);
            if (art) drawArt(input, bentOf(input, art), brush.shape, true);
            return;
        }
        case "scatter": {
            if (!brush.shape) return drawScatteredImage(input, brush);
            const art = artOf(brush.shape);
            if (art) drawArt(input, scatteredOf(input, art, brush), brush.shape, false);
            return;
        }
    }
    drawRibbon({
        doc, parent, spines: spinesOf(input), stroke, brush, paint, weight: stroke.weight, seed: "seed" in brush ? brushSeed(brush, input.time) : 0,
        time: input.time, scale: input.scale, image: input.image, missing: input.missing, checkShader: input.checkShader,
    });
}

function drawOutline(input: BrushInput): void {
    const path = outlineOf(input);
    if (path.verbs.length) input.doc.compound(input.parent, { members: [{ kind: "path", path }], fill: input.paint });
}

/** The farthest a brushed stroke may draw from its path, px: enough to cover it, not its outline. */
export function brushReach(stroke: StrokeResolved): number {
    const widest = stroke.profile ? Math.max(1, ...stroke.profile.map((s) => 2 * Math.max(s.left, s.right))) : 1;
    const brush = stroke.brush;
    const times = brush?.type === "scatter" ? brush.spread + brush.size : brush?.type === "shader" ? 1 + brush.reach : brush?.type === "stamp" ? 2 + brush.scatter : 2;
    return stroke.weight * widest * times + (brush?.type === "rough" ? 2 * brush.amplitude : 0);
}

function spinesOf({ path, stroke, range, scale }: BrushInput): Spine[] {
    return spines(path, stroke, { weight: stroke.weight, range, scale });
}

/** What the stretches of a stroke depend on, its path aside. */
function strokeKey({ stroke: st, range, scale }: BrushInput): string {
    return `${st.weight}|${bucket(scale)}|${range ? `${range.start},${range.end}` : ""}|${st.dash ?? ""}|${st.dashOffset}|${st.cap}|${profileKey(st.profile)}`;
}

function outlineOf(input: BrushInput): PathData {
    const { path, stroke: st, range } = input;
    const brush = st.brush?.type === "nib" || st.brush?.type === "rough" ? st.brush : undefined;
    const seed = brush?.type === "rough" ? brushSeed(brush, input.time) : 0;
    const own = brush?.type === "nib" ? `nib|${brush.angle}|${brush.ratio}`
        : brush ? `rough|${brush.amplitude}|${brush.wavelength}|${brush.passes}|${seed}` : "band";
    // A nib has no caps or joins of its own.
    const style = brush?.type === "nib" ? "" : `${st.startCap}|${st.endCap}|${st.join}|${st.miterLimit}`;
    return kept(path, `${own}|${style}|${strokeKey(input)}`, () => {
        const list = spinesOf(input), scale = bucket(input.scale);
        if (!brush) return bandOutline(list, st, scale);
        if (brush.type === "nib") return nibOutline(list, brush, scale);
        return bandOutline(roughSpines(stretches(path, st, range), list, brush, seed, scale), st, scale);
    }, (p) => p.points.length);
}

const drawsSize = (draws: ArtDraw[]) => draws.reduce((n, d) => n + d.path.points.length, 0);

function bentOf(input: BrushInput, art: Art): ArtDraw[] {
    const { path, stroke, range, scale } = input;
    const brush = stroke.brush as Extract<StrokeResolved["brush"], { type: "stretch" | "pattern" }>;
    const own = brush.type === "stretch" ? `stretch|${brush.reverse}` : `pattern|${brush.gap}`;
    const solid = brush.shape!.map((p) => p.fill?.every((f) => f.type === "solid") ?? true);
    return kept(path, `${own}|${art.id}|${solid}|${strokeKey(input)}`, () => {
        const whole = (contour: Parameters<typeof wholeSpine>[0]) => wholeSpine(contour, stroke, { weight: stroke.weight, scale });
        return bendArt(art, brush.shape!, brush, stretches(path, stroke, range), whole, stroke.weight);
    }, drawsSize);
}

function copiesOf(input: BrushInput, brush: ScatterBrushResolved): Copy[] {
    return scatterCopies(brush, brushSeed(brush, input.time), stretches(input.path, input.stroke, input.range), input.stroke, input.stroke.weight);
}

function scatterKey(input: BrushInput, b: ScatterBrushResolved): string {
    return `scatter|${b.gap}|${b.size}|${b.spread}|${b.sizeJitter}|${b.angleJitter}|${b.rotation}|${b.colorJitter}|${brushSeed(b, input.time)}|${strokeKey(input)}`;
}

function scatteredOf(input: BrushInput, art: Art, brush: ScatterBrushResolved): ArtDraw[] {
    return kept(input.path, `${art.id}|${scatterKey(input, brush)}`, () => placeArt(art, brush.shape!, copiesOf(input, brush)), drawsSize);
}

/** The most `colorJitter` moves a copy toward black or white. */
const SHADE = 0.5;

/** `paint` shaded, where it is a colour; null where a shade has to be laid over it. */
function shaded(paint: Paint, shade: number): Paint | null {
    if (shade === 0) return paint;
    const t = Math.abs(shade) * SHADE, to = shade > 0 ? 1 : 0;
    const mix = (c: readonly [number, number, number, number]): [number, number, number, number] => [c[0] + (to - c[0]) * t, c[1] + (to - c[1]) * t, c[2] + (to - c[2]) * t, c[3]];
    if (paint.kind === "solid") return { ...paint, color: mix(paint.color as [number, number, number, number]) };
    if ("stops" in paint) return { ...paint, stops: paint.stops.map((s) => ({ ...s, color: mix(s.color as [number, number, number, number]) })) };
    return null;
}

function drawArt({ doc, parent, paint, fill }: BrushInput, draws: readonly ArtDraw[], shape: NonNullable<ScatterBrushResolved["shape"]>, bent: boolean): void {
    for (const { piece, path, shade } of draws) {
        const leaf = (p: Paint, opacity = 1) => bent
            ? doc.compound(parent, { members: [{ kind: "path", path }], fill: p, opacity })
            : doc.pathNode(parent, { path, fill: p, opacity });
        const own = shape[piece].fill;
        const layers = own ? own.map((f) => ({ paint: fill(f, pathBounds(path)), opacity: f.opacity ?? 1 })) : [{ paint, opacity: 1 }];
        for (const layer of layers) {
            if (!layer.paint) continue;
            const flat = shaded(layer.paint, shade);
            leaf(flat ?? layer.paint, layer.opacity);
            if (!flat) leaf({ kind: "solid", color: shade > 0 ? [1, 1, 1, 1] : [0, 0, 0, 1] }, layer.opacity * Math.abs(shade) * SHADE);
        }
    }
}

function drawScatteredImage(input: BrushInput, brush: ScatterBrushResolved): void {
    const { doc, parent, path, paint, stroke } = input;
    if (!brush.src) return;
    const image = input.image(brush.src);
    if (!image) {
        input.missing.add("brush:image-not-loaded");
        return;
    }
    // A copy's shade would have to stay inside the image's own alpha: a layer per copy.
    if (brush.colorJitter > 0) input.missing.add("brush:image-colorJitter");
    const copies = kept(path, scatterKey(input, brush), () => copiesOf(input, brush), (list) => list.length * 5);
    const k = 1 / Math.max(image.width, image.height), w = image.width * k, h = image.height * k;
    const place = (under: Node) => {
        for (const c of copies) {
            const cos = Math.cos(c.angle) * c.size, sin = Math.sin(c.angle) * c.size;
            doc.rect(under, {
                transform: [cos, sin, -sin, cos, c.x - (cos * w - sin * h) / 2, c.y - (sin * w + cos * h) / 2], w, h,
                fill: { kind: "image", image, box: [0, 0, w, h], fit: "stretch" },
            });
        }
    };
    if (!brush.tint) {
        place(parent);
        return;
    }
    const masked = doc.group(parent, { mask: "alpha" });
    place(doc.group(masked));
    const [x0, y0, x1, y1] = pathBounds(path), reach = brushReach(stroke);
    doc.rect(masked, { transform: [1, 0, 0, 1, x0 - reach, y0 - reach], w: x1 - x0 + 2 * reach, h: y1 - y0 + 2 * reach, fill: paint });
}
