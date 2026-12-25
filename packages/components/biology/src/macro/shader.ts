import { inkProgram, type InkProgram } from "../draw/ink"
import { ION_SLOT, LIGAND_SLOT, PICKED, RIBBON_ROWS, SHOWN } from "./model"

/** What the balls and the ribbon share: where a part stands, what is cut away, what is drawn yet, and colour. */
const shared = (ink: string, functions: string) => `
struct Params {
  colors: array<vec4f, 16>, picked: vec4f, ${ink},
  atoms: f32, apart: f32, open: f32, start: f32, end: f32, shape: f32, grow: f32, radius: f32, pieces: f32,
  count: u32,
}
${functions}
fn place(copy: u32, p: vec3f) -> vec3f {
  let at = vec4f(p, 1.0);
  return vec3f(dot(copies[copy * 3u], at), dot(copies[copy * 3u + 1u], at), dot(copies[copy * 3u + 2u], at));
}
fn turn(copy: u32, d: vec3f) -> vec3f {
  return vec3f(dot(copies[copy * 3u].xyz, d), dot(copies[copy * 3u + 1u].xyz, d), dot(copies[copy * 3u + 2u].xyz, d));
}

/** 1 where a part at \`at\` of the way along lies between the start and the end, easing over \`soft\` of it. */
fn between(at: f32, soft: f32) -> f32 {
  let last = clamp((u.end * (1.0 + soft) - at) / soft, 0.0, 1.0);
  let first = clamp((at + soft - u.start * (1.0 + soft)) / soft, 0.0, 1.0);
  return smoothstep(0.0, 1.0, last) * smoothstep(0.0, 1.0, first);
}

/** The middle of one chain of one copy. */
fn middle_of(copy: u32, chain: u32) -> vec3f { return place(copy, mix(chains[chain * 2u].xyz, chains[chain * 2u + 1u].xyz, u.shape)); }

/** How far a chain with that middle has moved, and in w its size, from 0 before it comes in to 1. */
fn part(middle: vec3f, copy: u32, chain: u32) -> vec4f {
  let away = length(middle);
  let out = middle / max(away, 1e-4);
  var shift = out * u.apart * (away * 0.7 + u.radius * 0.4) * smoothstep(0.0, 0.12 * u.radius, away);
  var here = 1.0;
  if (u.pieces > 0.5) {
    // From the bottom up, not quite in line.
    let turn_of = clamp(middle.y / u.radius * 0.5 + 0.5, 0.0, 1.0) * 0.82 + 0.18 * hash(vec2f(f32(copy) + 0.5, f32(chain) + 0.5));
    here = between(turn_of, 0.2);
    let left = 1.0 - here;
    shift += out * u.radius * 1.1 * left * left;
  }
  return vec4f(shift, here);
}

/** 0 for a point the cut has taken: everything nearer the camera than a plane that sinks to the middle. */
fn kept(p: vec3f) -> f32 {
  if (u.open <= 0.0) { return 1.0; }
  let middle = to_world(vec3f(0.0));
  let near = dot(to_world(p) - middle, to_camera(middle)) / max(unit_scale() * u.radius, 1e-6);
  return 1.0 - smoothstep(0.0, 0.05, near - (1.0 - u.open));
}

fn along(order: f32) -> f32 { return select(between(order, 0.06), 1.0, u.pieces > 0.5); }

fn color_of(slot: f32) -> vec3f {
  let marked = slot > ${PICKED - 0.5};
  let own = u.colors[u32(slot + 0.5) % ${PICKED}u].rgb;
  return to_linear(select(own, mix(own, u.picked.rgb, u.picked.a), marked));
}
`

/** Three rows to a ball: its place and size in the first shape, in the second, then order, chain, colour and burial. */
export const ballsWgsl: InkProgram = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let copy = in.instance / u.count;
  let i = (in.instance % u.count) * 3u;
  let a = atoms[i]; let b = atoms[i + 1u]; let says = atoms[i + 2u];
  let chain = u32(says.y + 0.5);
  let hub = middle_of(copy, chain);
  let moved = part(hub, copy, chain);
  let rest = place(copy, mix(a.xyz, b.xyz, u.shape));
  let at = hub + moved.xyz + (rest - hub) * moved.w;
  let slot = u32(says.z + 0.5) % ${PICKED}u;
  // What a chain carries is there in the ribbon too, and stays when the rest is cut away.
  let carried = slot == ${LIGAND_SLOT}u || slot == ${ION_SLOT}u;
  let alone = select(0.0, u.picked.a, says.z > ${SHOWN - 0.5});
  let swell = max(1.0 - pow(1.0 - clamp(u.atoms, 0.0, 1.0), 2.0), alone);
  let size = mix(a.w, b.w, u.shape) * u.grow * moved.w * along(says.x) * select(swell * kept(at), 1.0, carried);
  v.position = at + in.position * select(0.0, size + edge(at, size), size > 0.004);
  v.uv = vec2f(says.z, says.w);
  v.color = rest + in.position * size;
  return v;
}
fn shade(in: SurfaceIn) -> vec4f { return inked(color_of(in.uv.x), in.normal, in.uv.y, in); }
`)

/** \`RIBBON_ROWS\` rows to a vertex: place, facing and the line it closes onto, for each shape. */
export const ribbonWgsl: InkProgram = inkProgram((ink, functions) => `${shared(ink, functions)}
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let copy = in.instance;
  let i = in.vertex * ${RIBBON_ROWS}u;
  let a = ribbon[i]; let n = ribbon[i + 1u]; let m = ribbon[i + 2u]; let b = ribbon[i + 3u];
  let chain = u32(m.w + 0.5);
  let hub = middle_of(copy, chain);
  let moved = part(hub, copy, chain);
  let line = place(copy, mix(m.xyz, ribbon[i + 5u].xyz, u.shape));
  let out = place(copy, mix(a.xyz, b.xyz, u.shape)) - line;
  let middle = hub + moved.xyz + (line - hub) * moved.w;
  let swell = 1.0 - pow(clamp(u.atoms, 0.0, 1.0), 2.0);
  let size = u.grow * moved.w * along(n.w) * swell * kept(middle);
  v.normal = turn(copy, normalize(mix(n.xyz, ribbon[i + 4u].xyz, u.shape)));
  let at = middle + out * size;
  v.position = at + v.normal * select(0.0, edge(at, 0.09 * size), size > 0.02);
  v.uv = vec2f(a.w, b.w);
  v.color = line + out * size;
  return v;
}
fn shade(in: SurfaceIn) -> vec4f {
  let own = color_of(floor(in.uv.x + 0.5));
  // A base is its strand's colour, lighter.
  return inked(mix(own, vec3f(1.0), 0.45 * in.uv.y), in.normal, 0.0, in);
}
`)
