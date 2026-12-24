import type { GraphicsOp } from "@/render/graphics2d";
import type { FillResolved } from "../fill/union";
import { shaderFill } from "../fill/implementations/shader";
import { FINISH_LIBRARY, type FinishResolved } from "./finish";

const PARAMS = "struct Params { color: vec4f, ink: vec4f, paper: vec4f, toward: vec2f, outline: f32, radius: f32, size: f32, strength: f32 }\n";

/** Lights the flat shape from `u.toward`, brightest at that side, and hands the finish its place. */
const BRIDGE = `
fn fill(in: FillIn) -> vec4f {
    let c = in.uv * 2.0 - 1.0;
    var f: Finish;
    f.color = u.color.rgb;
    f.ink = u.ink.rgb;
    f.paper = u.paper.rgb;
    f.light = clamp(0.5 + 0.62 * dot(vec2f(c.x, -c.y), u.toward), -1.0, 1.0);
    f.facing = 1.0;
    f.at = vec3f(in.local, 0.0);
    f.normal = vec3f(0.0, 0.0, 1.0);
    f.px = 1.0;
    f.page = in.local;
    f.soft = 0.5 / max(in.scale, 1e-3);
    f.size = u.size;
    f.strength = u.strength;
    f.time = in.time;
    f.solid = 0.0;
    f.plane = 1.0;
    f.edge = 1e4;
    let h = in.size * 0.5;
    if (u.outline == 1.0) {
        let r = min(u.radius, min(h.x, h.y));
        let q = abs(in.local - h) - h + r;
        f.edge = -(min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0))) - r);
    } else if (u.outline == 2.0) {
        let reach = length(c);
        f.edge = max(1.0 - reach, 0.0) * reach / max(length(c / max(h, vec2f(1e-3))), 1e-6);
    }
    let o = finish(f);
    let a = clamp(o.a, 0.0, 1.0) * u.color.a;
    return vec4f(clamp(o.rgb, vec3f(0.0), vec3f(1.0)) * a, a);
}
`;

const sources = new Map<string, string>();

/** The author's own code first, so an error in it is reported at their line. */
function sourceOf(finish: FinishResolved): string {
    let source = sources.get(finish.source);
    if (!source) sources.set(finish.source, source = `${finish.source}\n${PARAMS}${FINISH_LIBRARY}\n${BRIDGE}`);
    return source;
}

/** The edge a finish knows about: a rectangle's or an ellipse's, told apart by the shape drawn. */
function outlineOf(ops: readonly GraphicsOp[] | undefined): { outline: number; radius: number } {
    const op = ops?.length === 1 ? (ops[0] as { kind: string; state?: Record<string, unknown> }) : undefined;
    if (op?.kind === "rect") {
        const corner = op.state?.cornerRadius as number | Record<string, unknown> | undefined;
        const first = typeof corner === "number" ? corner : corner ? Object.values(corner)[0] : 0;
        const radius = typeof first === "number" ? first : (first as { x?: number } | undefined)?.x ?? 0;
        return { outline: 1, radius: Number.isFinite(radius) ? radius : 0 };
    }
    if (op?.kind === "ellipse" && !op.state?.ratio && Math.abs((op.state?.sweep as number | undefined) ?? 360) >= 360) return { outline: 2, radius: 0 };
    return { outline: 0, radius: 0 };
}

const degrees = Math.PI / 180;

/**
 * `fill` with every flat colour in it painted in `finish`; pictures, gradients and shaders stay as they are. `ops`
 * is the shape it fills, whose edge the finish may draw to.
 */
export function finishFill(fill: readonly FillResolved[], finish: FinishResolved | null | undefined, ops?: readonly GraphicsOp[]): readonly FillResolved[] {
    if (!finish || !fill.some((layer) => layer?.type === "solid")) return fill;
    const edge = outlineOf(ops);
    return fill.map((layer) => {
        if (layer?.type !== "solid") return layer;
        const [r, g, b, a] = layer.color as readonly number[];
        return {
            ...shaderFill.resolve({
                type: "shader",
                source: sourceOf(finish),
                uniforms: {
                    color: [r, g, b, a ?? 1], ink: [...finish.ink], paper: [...finish.paper],
                    toward: [Math.cos(finish.light * degrees), Math.sin(finish.light * degrees)],
                    size: finish.size, strength: finish.strength, ...edge,
                },
                opacity: layer.opacity, blend: layer.blend, fallback: layer.color,
            } as never),
        } as FillResolved;
    });
}
