import {
    component3d,
    Geo,
    Graphics3D,
    isGradientFill3D,
    Material,
    Paint3D,
    resolveFill3D,
    Types,
    type ChildSpace3D,
    type Fill3D,
    type Geometry3D,
    type LitMaterial3D,
    type Material3D,
    type NodeOf,
    type Values,
    type Vector3,
    // Named so the emitted declaration reaches these through the sdk, not core.
    type Blend3D as _Blend3D,
    type Color as _Color,
    type Faces3D as _Faces3D,
    type Fill3D as _Fill3D,
    type Node3D as _Node3D,
    type Node3DProps as _Node3DProps,
    type NormalizedColor as _NormalizedColor,
    type Shading3D as _Shading3D,
    type Texture3D as _Texture3D,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
    type MaterialLayer3D as _MaterialLayer3D,
    type StageShader3D as _StageShader3D,
} from "@motionscript/sdk";
import { parseSurface, surfaceParams, type SurfaceEquation } from "../kit/equation3d";
import type { ExpressionScope } from "../kit/expression";
import { PLOT_COLOR } from "../kit/furniture";
import { clamp } from "../kit/geometry";
import { lerpParams, lerpSource, readSource, scopeFor, type PlotSource } from "../kit/source";
import { domainEntry, meshEntries } from "./entries";
import { graphEntry, graphOf, type GraphSpace } from "./space";

/** How finely a surface is sampled, each way. */
const SEGMENTS = 96;
/** What the lines across it weigh, in millimetres: about a pixel on axes that fill a picture. */
const LINE_WEIGHT = 12;

/** Colours by height, lowest first, as the gradient that paints them; `undefined` for none. */
function heightFill(scale: unknown): object | undefined {
    if (!Array.isArray(scale) || scale.length === 0) return undefined;
    if (scale.length === 1) return [{ type: "solid", color: scale[0] }];
    return [{ type: "linear-gradient", colors: scale, start: { x: 0, y: -1 }, end: { x: 0, y: 1 } }];
}

/** A graph point for grid coordinate `(u, v)`, both 0 to 1, written into `out`. */
type SurfaceSampler = (u: number, v: number, out: Vector3) => void;

const state = {
    ...meshEntries,
    expression: Types.custom<string | PlotSource, PlotSource>("", {
        resolve: readSource,
        lerp: lerpSource,
        kind: "surfaceEquation",
    }),
    /**
     * The span of each variable that is drawn: x and y for a height, which run
     * the width of the axes when left out, u and v for a parametric surface,
     * which run from 0 to 1.
     */
    uDomain: domainEntry(-3, 3),
    vDomain: domainEntry(-3, 3),
    /** The equation's named values: any name in it that is not a variable, a function or a constant. */
    params: Types.custom<ExpressionScope>({}, { lerp: lerpParams }),
    /** How many lines cross the surface each way, painted with `stroke`. */
    meshLines: Types.number(12, { min: 0, max: 64, step: 1, animatable: false }),
    /** The lines across the surface; empty draws none. A `weight` is in millimetres of the scene, as every 3D stroke's is. */
    stroke: Paint3D.state.stroke,
    graph: graphEntry(),
};

export type SurfaceValues = Values<typeof state> & { readonly x: number; readonly y: number; readonly z: number };

/**
 * A surface in a 3D graph: a height over x and y (`sin(x) * cos(y)`), or three
 * parts in u and v. A point put inside it rides it.
 */
export const SurfacePlot3d = component3d({
    key: "surfacePlot3d",
    state,
    defaults: { fill: PLOT_COLOR, stroke: { fill: "#0b1220", weight: LINE_WEIGHT } },
    // What engine 1 called them: a row a host wrote states the `fill` too, so the scale is read there as well.
    renamed: { colorScale: "fill", meshColor: "stroke" },
    migrate: {
        colorScale: (scale) => heightFill(scale),
        fill: (fill, row) => heightFill(row.colorScale) ?? fill,
        meshColor: (color) => (color === undefined ? undefined : [{ fill: color, weight: LINE_WEIGHT }]),
    },
    removed: {
        ...Material.removed,
        segments: "a surface is sampled finely enough by itself: leave it out.",
        floorShadow: "leave it out: the viewport's `ground` takes the surface's own shadow.",
    },
    commands: {
        ...Material.commands,
        strokeTo: Paint3D.commands.strokeTo,
        /** Change the equation, the surface bending from the one into the other. */
        morphTo: { args: ["expression"] },
        /** Animate the equation's named values. */
        paramsTo: { args: ["params"] },
        /** Animate the spans that are drawn. */
        domainTo: { args: ["uDomain", "vDomain"] },
    },
    space: (s) => surfaceSpace(s),
    render: (ctx, s) => ctx.draw(ctx.declaring ? declaredSurface(s) : drawSurface(s)),
});

export type SurfacePlot3d = NodeOf<typeof SurfacePlot3d>;

/**
 * The surface's height above its own origin at graph `(x, y)`, or `NaN`
 * where it has none or is not a height. What a point riding it reads.
 */
export function surfaceValueAt(surface: Pick<SurfaceValues, "expression" | "params">, x: number, y: number): number {
    const { source, blend } = surface.expression;
    const value = heightOf(surface, source, x, y);
    if (!blend) return value;
    const from = heightOf(surface, blend.from, x, y);
    return from + (value - from) * blend.t;
}

/** A point inside a surface stands on it: its `x` and `y` say where, and its height is the surface's. */
function surfaceSpace(s: SurfaceValues): ChildSpace3D | null {
    const space = graphOf(s);
    if (!space) return null;
    return {
        toLocal: (x, y, z) => {
            const height = surfaceValueAt(s, x, y);
            return space.offset(x, y, Number.isFinite(height) ? height : z);
        },
    };
}

/** Its paint on a stand-in: only a material loads, and reading no equation keeps a morph from re-declaring. */
function declaredSurface(s: SurfaceValues): Graphics3D {
    const g3 = new Graphics3D().plane(Material.shorthand(s));
    return s.meshLines > 0 ? Paint3D.lines(g3, s.stroke, [[[0, 0, 0], [1, 0, 0]]]) : g3;
}

function drawSurface(s: SurfaceValues): Graphics3D {
    const g3 = new Graphics3D();
    const space = graphOf(s);
    const grid = space ? gridOf(s, space) : null;
    if (!space || !grid) return g3;
    const lines = s.stroke.length > 0 ? meshLines(s, space) : [];
    // Seen from both sides, unless its material says otherwise.
    const surface = { ...s, ...paintOver(s, space, grid) };
    for (const op of Material.mesh(surface, surfaceGeometry(grid)).ops()) {
        if (op.kind !== "mesh") continue;
        g3.mesh(op.geometry, {
            ...op.transform,
            parts: op.parts,
            material: {
                ...op.material,
                // Pushed back a hair so the lines drawn on it are not fought for, and blended rather than a hole when faded.
                ...(lines.length > 0 ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}),
                ...((s.opacity ?? 1) < 1 ? { depthWrite: false } : {}),
            } as Material3D,
        });
    }
    return Paint3D.lines(g3, s.stroke, lines, { joined: true, opacity: s.opacity ?? 1 });
}

/**
 * What the surface is painted with. A gradient runs over the axes and not over the surface, bottom to top of the z
 * range and along y: one colour is one height on every surface in a graph, and stays put while one bends.
 */
function paintOver(s: SurfaceValues, space: GraphSpace, { low, high }: SurfaceGrid): Pick<SurfaceValues, "fill" | "material"> {
    const material = { faces: "both", ...s.material } as LitMaterial3D;
    const map = material.fillSpan === undefined && isGradientFill3D(s.fill) ? resolveFill3D(s.fill).map : undefined;
    if (map === undefined) return { fill: s.fill, material };
    const from = space.offset(0, space.yRange[0] - s.y, space.zRange[0] - s.z);
    const to = space.offset(0, space.yRange[1] - s.y, space.zRange[1] - s.z);
    // The renderer lays a picture over the mesh's own box, so it is told which piece of the axes that is.
    const share = (at: "x" | "y"): [number, number] => {
        const span = to[at] - from[at];
        return span > 0 ? [(high[at] - low[at]) / span, (low[at] - from[at]) / span] : [1, 0];
    };
    const [across, up] = [share("x"), share("y")];
    const fill = { ...(map as object), repeat: [across[0], up[0]], offset: [across[1], up[1]] } as unknown as Fill3D;
    return { fill, material: { ...material, fillSpan: "object" } };
}

/** A surface's points, `SEGMENTS` a side in its own space, and the box they lie in. */
interface SurfaceGrid {
    readonly key: string;
    readonly points: readonly Vector3[];
    readonly low: Vector3;
    readonly high: Vector3;
}

/** The last points worked out for each surface, kept while its equation and its graph are unchanged. */
const grids = new WeakMap<object, SurfaceGrid>();

function gridOf(s: SurfaceValues, space: GraphSpace): SurfaceGrid | null {
    const key = keyOf(s, space);
    const kept = grids.get(s);
    if (kept?.key === key) return kept;
    const sample = sampler(s, space);
    if (!sample) return null;
    const points: Vector3[] = [];
    const at: Vector3 = { x: 0, y: 0, z: 0 };
    const low = { x: Infinity, y: Infinity, z: Infinity };
    const high = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (let j = 0; j <= SEGMENTS; j++) {
        for (let i = 0; i <= SEGMENTS; i++) {
            sample(i / SEGMENTS, j / SEGMENTS, at);
            const point = space.offset(at.x, at.y, at.z);
            points.push(point);
            for (const axis of ["x", "y", "z"] as const) {
                if (point[axis] < low[axis]) low[axis] = point[axis];
                if (point[axis] > high[axis]) high[axis] = point[axis];
            }
        }
    }
    const grid = { key, points, low, high };
    grids.set(s, grid);
    return grid;
}

function surfaceGeometry({ key, points }: SurfaceGrid): Geometry3D {
    return Geo.parametric({
        segments: SEGMENTS,
        vertex: (u, v) => points[Math.round(v * SEGMENTS) * (SEGMENTS + 1) + Math.round(u * SEGMENTS)],
        changes: [key],
    });
}

function heightOf(surface: Pick<SurfaceValues, "params">, source: string, x: number, y: number): number {
    const equation = equationOf(source);
    if (equation?.kind !== "height") return NaN;
    return equation.f(x, y, scopeFor(surfaceParams(source), surface.params));
}

function keyOf(s: SurfaceValues, space: GraphSpace): string {
    const { source, blend } = s.expression;
    return [source, blend?.from, blend?.t, space.revision, s.uDomain, s.vDomain, JSON.stringify(s.params), s.x, s.y, s.z].join("|");
}

function sampler(s: SurfaceValues, space: GraphSpace): SurfaceSampler | null {
    const { source, blend } = s.expression;
    const to = surfaceOf(s, source, space);
    if (!to || !blend) return to;
    const from = surfaceOf(s, blend.from, space);
    if (!from) return to;
    const start: Vector3 = { x: 0, y: 0, z: 0 };
    return (u, v, out) => {
        from(u, v, start);
        to(u, v, out);
        out.x = start.x + (out.x - start.x) * blend.t;
        out.y = start.y + (out.y - start.y) * blend.t;
        out.z = start.z + (out.z - start.z) * blend.t;
    };
}

/** `source` as graph points, measured from the surface's own position. */
function surfaceOf(s: SurfaceValues, source: string, space: GraphSpace): SurfaceSampler | null {
    const equation = equationOf(source);
    if (!equation) return null;
    const params = scopeFor(surfaceParams(source), s.params);
    if (equation.kind === "parametric") {
        const [u0, u1] = s.uDomain ?? [0, 1];
        const [v0, v1] = s.vDomain ?? [0, 1];
        const { x, y, z } = equation;
        return (u, v, out) => {
            const a = u0 + (u1 - u0) * u;
            const b = v0 + (v1 - v0) * v;
            out.x = finite(x(a, b, params));
            out.y = finite(y(a, b, params));
            out.z = finite(z(a, b, params));
        };
    }
    const [x0, x1] = s.uDomain ?? [space.xRange[0] - s.x, space.xRange[1] - s.x];
    const [y0, y1] = s.vDomain ?? [space.yRange[0] - s.y, space.yRange[1] - s.y];
    // Held inside the axes: a pole would otherwise stretch one triangle across the scene.
    const low = space.zRange[0] - s.z;
    const high = space.zRange[1] - s.z;
    const { f } = equation;
    return (u, v, out) => {
        out.x = x0 + (x1 - x0) * u;
        out.y = y0 + (y1 - y0) * v;
        out.z = clamp(finite(f(out.x, out.y, params)), low, high);
    };
}

/** The last lines drawn for each surface, kept while what they are drawn from is unchanged. */
const linesDrawn = new WeakMap<object, { readonly key: string; readonly lines: Paint3D.Segment3D[] }>();

function meshLines(s: SurfaceValues, space: GraphSpace): Paint3D.Segment3D[] {
    const count = Math.round(s.meshLines);
    const sample = count > 0 ? sampler(s, space) : null;
    if (!sample) return [];
    const key = `${keyOf(s, space)}|${count}`;
    const kept = linesDrawn.get(s);
    if (kept?.key === key) return kept.lines;
    const lines: Paint3D.Segment3D[] = [];
    const point: Vector3 = { x: 0, y: 0, z: 0 };
    const at = (u: number, v: number): Paint3D.Vec3 => {
        sample(u, v, point);
        const { x, y, z } = space.offset(point.x, point.y, point.z);
        return [x, y, z];
    };
    const run = (along: (t: number) => Paint3D.Vec3) => {
        let from = along(0);
        for (let j = 1; j <= SEGMENTS; j++) {
            const to = along(j / SEGMENTS);
            lines.push([from, to]);
            from = to;
        }
    };
    for (let i = 0; i <= count; i++) {
        const fixed = i / count;
        run((t) => at(fixed, t));
        run((t) => at(t, fixed));
    }
    linesDrawn.set(s, { key, lines });
    return lines;
}

function equationOf(source: string): SurfaceEquation | null {
    const equation = parseSurface(source, surfaceParams(source));
    return equation instanceof Error ? null : equation;
}

// A hole in the data is drawn flat rather than as a hole in the mesh.
function finite(value: number): number {
    return Number.isFinite(value) ? value : 0;
}
