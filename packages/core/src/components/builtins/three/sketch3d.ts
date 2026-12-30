import { Lighting } from "@/render3d/lighting";
import type { NormalizedColor } from "@/attributes/shape/fill/color/parser";
import type { FillResolved } from "@/attributes/shape/fill/union";
import { profileOps } from "@/attributes/shape/stroke/profile";
import type { StrokeResolved } from "@/attributes/shape/stroke/stroke";
import { inkStroke, place, reveal, type InkPath, type Shown, type SketchStroke } from "@/components/builtins/geometry/sketch-ink";
import * as Drawing from "@/components/builtins/geometry/sketch-state";
import type { SketchDrawingProps } from "@/components/builtins/geometry/sketch-state";
import { inkGeometry, INK_UNIT, type InkShape } from "@/components/builtins/three/ink3d";
import type { NodeOf } from "@/components/factory/api";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import type { Node3DProps } from "@/components/trees/three/node3d";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import type { Material3D } from "@/render3d/material";

/** What a stroke is drawn with: its width, and its colour as a material. */
interface Ink {
    stroke: StrokeResolved;
    material: Material3D;
    opaque: boolean;
}

type Pens = Readonly<Record<string, StrokeResolved>>;

// Kept by what was drawn, so a stroke that is added or grows leaves every other one's triangles as they are.
const laidCache = new WeakMap<readonly SketchStroke[], { width: number; height: number; laid: ReturnType<typeof place> }>();
const inkCache = new WeakMap<SketchStroke, { pens: Pens; path: InkPath; ink: Ink | null }>();
const shapeCache = new WeakMap<SketchStroke, { shape: InkShape; geometry: BufferGeometry3D | null }[]>();
/** Shapes kept of a stroke: a drawing may stand in a scene more than once, at two sizes say. */
const SHAPES = 4;

function laidOut(strokes: readonly SketchStroke[], width: number, height: number): ReturnType<typeof place> {
    const known = laidCache.get(strokes);
    if (known && known.width === width && known.height === height) return known.laid;
    const laid = place(strokes, width, height);
    laidCache.set(strokes, { width, height, laid });
    return laid;
}

/** The topmost flat colour of a pen, or the first of its topmost gradient. */
function colorOf(fill: readonly FillResolved[]): { color: NormalizedColor; alpha: number } | null {
    const topmost = [...fill].reverse();
    const top = topmost.find((layer) => layer.type === "solid") ?? topmost.find((layer) => "colors" in layer);
    const color = top && ("colors" in top ? top.colors[0] : "color" in top ? top.color : undefined);
    return color ? { color, alpha: (color[3] ?? 1) * (top.opacity ?? 1) } : null;
}

function inkOf(shown: Shown, pens: Pens): Ink | null {
    const { stroke, ink: path } = shown.item;
    const known = inkCache.get(stroke);
    if (known && known.pens === pens && known.path === path) return known.ink;
    const painted = inkStroke(shown, pens);
    const paint = painted && painted.weight > 0 ? colorOf(painted.fill) : null;
    let ink: Ink | null = null;
    if (painted && paint && paint.alpha > 0) {
        const [r, g, b] = paint.color;
        const opaque = paint.alpha > 0.999;
        ink = { stroke: painted, opaque, material: { ...FLAT, fill: [r, g, b, 1], opacity: opaque ? 1 : paint.alpha } };
    }
    inkCache.set(stroke, { pens, path, ink });
    return ink;
}

function geometryOf({ item, start, end }: Shown, { stroke: { weight, profile }, opaque }: Ink, width: number, height: number): BufferGeometry3D | null {
    const shape: InkShape = { weight, profile, width, height, start, end, once: !opaque };
    let kept = shapeCache.get(item.stroke);
    if (!kept) shapeCache.set(item.stroke, (kept = []));
    const known = kept.find((k) => sameShape(k.shape, shape));
    if (known) return known.geometry;
    const geometry = inkGeometry(item.ink, shape);
    kept.unshift({ shape, geometry });
    kept.length = Math.min(kept.length, SHAPES);
    return geometry;
}

function sameShape(a: InkShape, b: InkShape): boolean {
    return a.weight === b.weight && a.width === b.width && a.height === b.height && a.start === b.start && a.end === b.end && a.once === b.once
        && (a.profile === b.profile || (!!a.profile && !!b.profile && profileOps.equals(a.profile, b.profile)));
}

/**
 * Strokes of one sheet lie in one plane, where depth can't order them. So all of them are blended, which writes no depth
 * and keeps the order they are drawn in, and opaque ones leave their depth after the last, for what the scene draws next.
 */
const FLAT = { type: "lit", lighting: Lighting.unlit(), transparent: true, depthWrite: false } as const;
const DEPTH: Material3D = { type: "lit", lighting: Lighting.unlit(), transparent: true, depthWrite: true, opacity: 0 };
const PLACED = { shadow: false } as const;

/** A freehand drawing on a sheet that stands in a 3D scene: a `sketch`, whose ink is flat colour whatever the light. */
export const Sketch3D = component3d({
    key: "sketch3d",
    state: {
        width: Types.number(4, { min: 0, step: 0.1 }),
        height: Types.number(2.25, { min: 0, step: 0.1 }),
        ...Drawing.state,
    },
    commands: Drawing.commands,
    render: (ctx, s) => {
        if (s.strokes.length === 0) return;
        const width = s.width / INK_UNIT, height = s.height / INK_UNIT;
        const g = new Graphics3D(), solid: BufferGeometry3D[] = [];
        for (const shown of reveal(laidOut(s.strokes, width, height), s.start, s.end, s.pace)) {
            if (shown.item.stroke.erase) continue;
            const ink = inkOf(shown, s.pens);
            const geometry = ink && geometryOf(shown, ink, width, height);
            if (!ink || !geometry) continue;
            g.mesh(geometry, { material: ink.material, ...PLACED });
            if (ink.opaque) solid.push(geometry);
        }
        for (const geometry of solid) g.mesh(geometry, { material: DEPTH, ...PLACED });
        ctx.draw(g);
    },
});
export type Sketch3D = NodeOf<typeof Sketch3D>;

export interface Sketch3DProps extends Node3DProps, SketchDrawingProps {
    /** The sheet's width in world units: a stroke's `x` runs across it from -0.5 to 0.5, left to right. Default 4. */
    width: number;
    /** Its height: a stroke's `y` runs from -0.5 at the top to 0.5 at the bottom, as in a flat sketch. Default 2.25. */
    height: number;
}
