import type { Color } from "@/attributes/shape/fill/color/parser";
import { parseColor } from "@/attributes/shape/fill/color/parser";
import { resolveColor3D } from "@/attributes/render3d/orbit";
import { Fills } from "@/attributes/shape/fill/chain";
import type { Vector2 } from "@/attributes/layout/vector2";
import { Graphics2D } from "@/render/graphics2d";
import { geometryBounds3D, transformBox3, unionBox3, type Box3 } from "@/render3d/bounds3d";
import { placesOf3D } from "@/render3d/copies";
import type { Geometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import { Mat } from "@/render3d/builders";
import { transformMatrix4 } from "@/render3d/matrix4";
import { solidOf } from "@/render3d/solid/solid";
import type { MeasureContext2D } from "@/render/measure-context";
import type { SurfaceTexture3D } from "@/render3d/texture";
import { resolveVector3, type Vector3, type Vector3Input } from "@/render3d/vector3";
import { Node3D, type Node3DProps } from "@/components/trees/three/node3d";
import { hostTextFamily } from "@/components/builtins/text/text-defaults";
import type { NodeOf } from "@/components/factory/api";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { inherit } from "@/components/modules/text-style";
import { optionalVector3 } from "@/components/modules/three-entries";

/**
 * A dot on something, a line from it and a few words, as large on screen wherever the camera is. It is drawn over the
 * scene, and dims where something stands in front of the dot: its shader looks up how far away the scene is there, so
 * whatever is drawn counts.
 */

/** Seen from a picture this high, in pixels, sizes are what they say. */
const SCREEN = 1080;
/** The size letters are drawn at for the card's picture, and that picture's height for each line. */
const EM = 64, LINE = 84;
/** Room for what stands out past where a letter says it ends, and the widest a picture may be. */
const ROOM = 16, WIDEST = 2048;

const SHADER = `
struct Params { color: vec4f, offset: vec2f, card: vec2f, width: f32, radius: f32, behind: f32, opacity: f32 }

fn at_anchor(p: vec2f) -> vec3f {
  let a = to_world(vec3f(0.0));
  let tall = abs(to_screen(billboard(vec3f(0.0, 1.0, 0.0), a, 1.0)).y - to_screen(a).y);
  return to_local(billboard(vec3f(p, 0.0), a, 1.0 / max(tall * ${SCREEN}.0, 1e-9)));
}

fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let corner = vec2f(f32(in.vertex & 1u), f32((in.vertex >> 1u) & 1u)) * 2.0 - 1.0;
  let quad = in.vertex >> 2u;
  let away = u.offset / max(length(u.offset), 1e-6);
  let pad = u.width * 0.5 + 1.5;
  let side = select(-1.0, 1.0, u.offset.x >= 0.0);
  var p: vec2f;
  if (quad == 0u) {
    let across = vec2f(-away.y, away.x);
    p = mix(away * u.radius, u.offset, corner.x * 0.5 + 0.5) + across * corner.y * pad;
    v.uv = vec2f(0.0, corner.y * pad);
  } else if (quad == 1u) {
    p = corner * (u.radius + 1.5);
    v.uv = p;
  } else {
    p = u.offset + vec2f(side * (u.card.x * 0.5 + u.card.y * 0.12), 0.0) + corner * u.card * 0.5;
    v.uv = vec2f(0.5 + corner.x * 0.5, 0.5 - corner.y * 0.5);
  }
  v.color = vec3f(f32(quad), 0.0, 0.0);
  v.position = at_anchor(p);
  return v;
}

fn seen(depth: f32) -> f32 {
  let at = to_screen(to_world(vec3f(0.0)));
  if (depth <= 0.0) { return 0.0; }
  if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) { return 1.0; }
  var sum = 0.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let d = scene_depth(at + vec2f(f32(x), f32(y)) * 0.0006);
      sum += smoothstep(0.985, 0.993, d / depth);
    }
  }
  return sum / 25.0;
}

fn shade(in: SurfaceIn) -> vec4f {
  let quad = u32(in.color.x + 0.5);
  var a: f32;
  if (quad == 0u) { a = saturate(u.width * 0.5 + 0.5 - abs(in.uv.y)); }
  else if (quad == 1u) { a = saturate(u.radius + 0.5 - length(in.uv)); }
  else { a = sample_card(in.uv).a; }
  return vec4f(to_linear(u.color.rgb), a * u.color.a * u.opacity * mix(u.behind, 1.0, seen(in.depth)));
}`;

/** Twelve corners in one place: the shader knows them by number, and where they go depends on the camera. */
const QUADS: Geometry3D = {
    type: "buffer",
    position: new Float32Array(36), normal: new Float32Array(36).map((_, i) => (i % 3 === 2 ? 1 : 0)), uv: new Float32Array(24), color: new Float32Array(36).fill(1),
    index: Uint32Array.from([0, 1, 2].flatMap((q) => [0, 1, 2, 2, 1, 3].map((i) => q * 4 + i))),
};

const cards = new Map<string, SurfaceTexture3D>();

/** What measures text for the stage a node is in. */
function measurerOf(node: Node3D): MeasureContext2D | undefined {
    for (let at: { parent: unknown } | null = node; at; at = at.parent as typeof at) {
        const pass = (at as { lastMeasure?: { measurer: MeasureContext2D } }).lastMeasure;
        if (pass) return pass.measurer;
    }
    return undefined;
}

/** The words as a picture, and how many of its pixels an em is. Text too long for one picture is drawn smaller in it. */
function card(text: string, family: string | undefined, right: boolean, measurer: MeasureContext2D | undefined): { map: SurfaceTexture3D; em: number } {
    const lines = text.split("\n");
    // No letter is wider than its height, or by little.
    const face = family || hostTextFamily();
    const wide = Math.max(...lines.map((line) => (face && measurer?.measureText(line, EM, face).width) || [...line].length * EM)) + ROOM;
    const k = Math.min(1, WIDEST / wide), em = EM * k, line = LINE * k;
    const width = Math.min(WIDEST, Math.ceil(wide / 32) * 32);
    const key = `callout3d:${right}|${family ?? ""}|${width}|${text}`;
    let made = cards.get(key);
    if (!made) {
        const height = Math.ceil(lines.length * line);
        const source = new Graphics2D()
            .text({ text, fontSize: em, ...(family && { fontFamily: family }), lineHeight: LINE / EM, wrap: false, width, height, textAlign: right ? "left" : "right", verticalAlign: "center" })
            .fill(Fills.color("white"));
        made = { source, width, height, static: true, identity: key } as SurfaceTexture3D;
        if (cards.size >= 256) cards.delete(cards.keys().next().value!);
        cards.set(key, made);
    }
    return { map: made, em };
}

/** What the node a callout is in draws itself, or the part of it called `name`, in that node's space. */
function boundsInside(node: Node3D, name: string): Box3 | null {
    const above = node.parent;
    if (!(above instanceof Node3D)) return null;
    let box: Box3 | null = null;
    for (const op of above._recordSelf().ops()) {
        if (op.kind !== "mesh" && op.kind !== "instances") continue;
        const own = name === "" ? geometryBounds3D(op.geometry) : partOf(op.geometry, name);
        if (!own) continue;
        const placed = op.kind === "mesh" ? [own] : placesOf3D(op.instances).map((t) => transformBox3(own, transformMatrix4(t, null)));
        for (const b of placed) box = unionBox3(box, transformBox3(b, transformMatrix4(op.transform, null)));
    }
    return box;
}

function partOf(g: Geometry3D, name: string): Box3 | null {
    if (g.type === "solid") return solidOf(g).boundsOf(name);
    if (g.type !== "buffer" || !g.parts) return null;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const part of g.parts) {
        if (part.name !== name) continue;
        for (let i = part.start; i < part.start + part.count; i++) {
            const at = (g.index ? g.index[i] : i) * 3;
            for (let k = 0; k < 3; k++) {
                min[k] = Math.min(min[k], g.position[at + k]);
                max[k] = Math.max(max[k], g.position[at + k]);
            }
        }
    }
    return min[0] > max[0] ? null : { min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] } };
}

/** `at` in a box, from -1 to 1 along each of its sides. */
function within({ min, max }: Box3, at: Vector3): Vector3 {
    const on = (a: number, b: number, t: number) => (a + b) / 2 + ((b - a) / 2) * t;
    return { x: on(min.x, max.x, at.x), y: on(min.y, max.y, at.y), z: on(min.z, max.z, at.z) };
}

export const Callout3D = component3d({
    key: "callout3d",
    state: {
        text: "Label",
        /** A named part of what the node it is in draws; empty is all of it. */
        part: "",
        /** Where on that part: -1 to 1 along each side of the box around it, so `[0, 1, 0]` is the middle of its top. Unset, and with no part, it is at the node's own origin. `position` moves it on from there. */
        at: optionalVector3("origin"),
        /** From the dot to the words, across and up. Like every size here in pixels of a picture 1080 high. */
        offset: Types.vector2({ x: 90, y: 60 }),
        fontSize: Types.number(32, { min: 1, step: 1, unit: "px" }),
        fontFamily: Types.custom<string | undefined>(undefined, { inherit: inherit("fontFamily") }),
        fill: Types.custom<Color, readonly number[]>("white", { resolve: (c) => resolveColor3D(c) as readonly number[] }),
        lineWidth: Types.number(2.5, { min: 0, step: 0.5, unit: "px" }),
        /** How much of it shows while something stands in front of the dot; 0 hides it. */
        behind: Types.number(0.15, { min: 0, max: 1, step: 0.05 }),
        opacity: Types.number(1, { min: 0, max: 1, step: 0.05 }),
    },
    load: (loader, s) => {
        if (s.fontFamily) loader.font(s.fontFamily);
    },
    render: (ctx, s) => {
        const node = (ctx as unknown as { host: Node3D }).host;
        const box = s.part !== "" || s.at !== undefined ? boundsInside(node, s.part) : null;
        const anchor = box ? within(box, resolveVector3(s.at ?? [0, 0, 0])) : { x: 0, y: 0, z: 0 };
        const { map, em } = card(s.text, s.fontFamily, s.offset.x >= 0, measurerOf(node));
        const size = s.fontSize / em;
        const [r, g, b, a = 1] = typeof s.fill === "string" ? parseColor(s.fill) : s.fill;
        ctx.draw(new Graphics3D().mesh(QUADS, { material: Mat.shader(SHADER, {
            uniforms: {
                color: [r, g, b, a], offset: [s.offset.x, s.offset.y], card: s.text === "" ? [0, 0] : [map.width * size, map.height * size],
                width: s.lineWidth, radius: s.lineWidth * 2.4, behind: s.behind, opacity: s.opacity,
            },
            textures: { card: map },
            transparent: true, depthTest: false, depthWrite: false, toneMapped: false, faces: "both",
        }), position: anchor, shadow: false, renderOrder: 1000 }).about(s.part));
    },
});
export type Callout3D = NodeOf<typeof Callout3D>;

export interface Callout3DProps extends Node3DProps {
    text: string;
    /** A named part of what the node it is in draws; empty is all of it. */
    part: string;
    /** Where on that part: -1 to 1 along each side of the box around it, so `[0, 1, 0]` is the middle of its top. */
    at: Vector3Input;
    /** From the dot to the words, across and up, in pixels of a picture 1080 high. */
    offset: Vector2;
    fontSize: number;
    fontFamily: string;
    fill: Color;
    lineWidth: number;
    /** How much of it shows while something stands in front of the dot; 0 hides it. */
    behind: number;
    opacity: number;
}
