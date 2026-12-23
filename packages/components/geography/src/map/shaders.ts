import { FIELD_REACH, TILE_BORDER, TILE_SIDE, TILE_TEXELS } from "./raster"

/**
 * Reads the distance fields of `raster.ts` as how much of a pixel each paint covers, filtered over the pixel's own
 * footprint: a street seen from far or at a slant fades into its block instead of shimmering.
 */
const COVERAGE = `
fn texels(uv: vec2f) -> vec2f {
  return (uv * ${TILE_TEXELS}.0 + ${TILE_BORDER}.0) / ${TILE_SIDE}.0;
}
struct Footprint { along: vec2f, level: f32, width: f32, taps: i32 }
fn footprint(uv: vec2f) -> Footprint {
  let a = dpdx(uv) * ${TILE_TEXELS}.0;
  let b = dpdy(uv) * ${TILE_TEXELS}.0;
  let la = length(a);
  let lb = length(b);
  let major = max(max(la, lb), 1e-6);
  let minor = max(min(la, lb), major / 8.0);
  let taps = clamp(i32(ceil(major / max(minor, 1.0))), 1, 8);
  return Footprint(select(b, a, la > lb) / ${TILE_TEXELS}.0, log2(max(minor, 1.0)), minor, taps);
}
fn covered(field: vec4f, width: f32) -> vec4f {
  return saturate((field * 2.0 - 1.0) * ${FIELD_REACH}.0 / width + 0.5);
}`

const reader = (name: string) => `
fn cover_${name}(uv: vec2f, f: Footprint) -> vec4f {
  var sum = vec4f(0.0);
  for (var i = 0; i < f.taps; i++) {
    let at = uv + f.along * ((f32(i) + 0.5) / f32(f.taps) - 0.5);
    sum += covered(sample_${name}_level(texels(at), f.level), f.width);
  }
  return sum / f32(f.taps);
}`

const OVER = `
fn over(under: vec4f, paint: vec4f, cover: f32) -> vec4f {
  let a = paint.a * cover;
  return vec4f(under.rgb * (1.0 - a) + to_linear(paint.rgb) * a, under.a * (1.0 - a) + a);
}`

/** A tile of the flat map. `a` is its own picture and `b` the one it fades in over; each is a window of a tile. */
export const MAP_GROUND = `
struct Params {
  water: vec4f, park: vec4f, road: vec4f, highway: vec4f, border: vec4f,
  a: vec4f, b: vec4f,
  fade: f32, relief: f32,
}` + COVERAGE + reader("paintA") + reader("paintB") + reader("bordersA") + reader("bordersB") + OVER + `
fn ground(paint: vec4f, border: f32, hill: f32) -> vec4f {
  var c = over(vec4f(0.0), u.park, paint.g);
  let light = (hill * 255.0 - 128.0) / 127.0 * u.relief;
  c = over(c, vec4f(0.12, 0.10, 0.20, saturate(-light) * 0.6), 1.0);
  c = over(c, vec4f(1.0, 1.0, 1.0, saturate(light) * 0.7), 1.0);
  c = over(c, u.water, paint.r);
  c = over(c, u.border, border);
  c = over(c, u.road, paint.b);
  return over(c, u.highway, paint.a);
}
fn shade(in: SurfaceIn) -> vec4f {
  let atA = u.a.xy + in.uv * u.a.z;
  let f = footprint(atA);
  var c = ground(cover_paintA(atA, f), cover_bordersA(atA, f).r, sample_hillA(atA).r);
  if (u.fade < 1.0) {
    let atB = u.b.xy + in.uv * u.b.z;
    var g = f;
    let scale = u.b.z / u.a.z;
    g.along *= scale;
    g.width *= scale;
    g.level = log2(max(g.width, 1.0));
    let behind = ground(cover_paintB(atB, g), cover_bordersB(atB, g).r, sample_hillB(atB).r);
    c = mix(behind, c, u.fade);
  }
  return vec4f(c.rgb / max(c.a, 1e-4), c.a);
}`

/**
 * Buildings rising in a wave from a centre, each as one piece and past its height before it settles. `wave` is the
 * centre in the mesh's units, then what brings a distance from it to 1 at the far edge.
 */
const RISE = `
fn risen(at: vec2f) -> f32 {
  let d = distance(at, u.wave.xy) * u.wave.z;
  let k = clamp((u.rise * 1.22 - d) / 0.22, 0.0, 1.0);
  let q = k - 1.0;
  return select(max(1.0 + 2.2 * q * q * q + 1.2 * q * q, 0.0), 0.0, k <= 0.0);
}`

/** Which building this is, and the colour of its height: a marked one takes the highlight. */
const TINTED = `
fn marked(at: vec2f) -> f32 {
  for (var i = 0; i < 8; i++) {
    let m = u.marks[i];
    if (m.z > 0.5 && distance(m.xy, at) < 1e-5) { return 1.0; }
  }
  return 0.0;
}
fn tint(high: f32, seed: f32, lit: f32) -> vec4f {
  let t = pow(saturate((high - 8.0) / max(u.tallest - 8.0, 1.0)), 0.6);
  let c = sample_ramp(vec2f((t * 63.0 + 0.5) / 64.0, 0.5));
  return mix(vec4f(c.rgb * (1.0 + (seed - 0.5) * 0.07), c.a), u.highlight, lit * u.highlight.a);
}`

/** A tile's buildings on the flat map, lit from the north-west and faded in as the map nears. */
export const MAP_BUILDINGS = `
struct Params {
  wave: vec4f, highlight: vec4f, marks: array<vec4f, 8>,
  rise: f32, lift: f32, tallest: f32, meters: f32, zoom: f32, lens: f32, first: f32, whole: f32,
}` + RISE + TINTED + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= risen(in.uv) * u.lift;
  v.color = vec3f(marked(in.uv), in.color.y, in.color.z);
  return v;
}
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let c = tint(in.color.y, in.color.z, in.color.x);
  let roof = smoothstep(0.4, 0.6, n.y);
  let side = 0.86 + 0.09 * dot(n.xz, vec2f(-0.6, -0.8));
  let foot = mix(0.88, 1.0, smoothstep(0.0, 25.0, in.local.y * u.meters));
  // A wall is a deeper shade of its roof, not a greyer one.
  let hue = pow(max(c.rgb, vec3f(1e-3)) / max(max(c.r, max(c.g, c.b)), 1e-3), vec3f(0.4));
  let near = u.zoom + log2(u.lens / max(in.depth, 1e-3));
  return vec4f(to_linear(c.rgb * mix(hue * side * foot, vec3f(1.0), roof)), c.a * smoothstep(u.first, u.whole, near));
}`

/**
 * Soft cast shadows read straight from the shadow map. The engine's own lookup steps a hundredth of the shadow's extent
 * off the surface, which across a city is taller than most of its buildings, so theirs would vanish.
 */
const SHADOWS = `
fn shaded(in: SurfaceIn, n: vec3f) -> vec3f {
  let sun = main_light(in).direction;
  let facing = smoothstep(0.0, 0.12, dot(n, sun));
  let at = in.world + (n * 3.5 + sun * 2.0) * u.meter;
  let a = normalize(cross(sun, vec3f(0.0, 1.0, 0.001)));
  let b = cross(sun, a);
  let turn = hash(in.screen * viewport()) * 6.2832;
  var lit = 0.0;
  for (var i = 0; i < 8; i++) {
    let q = f32(i) * 2.39996 + turn;
    let o = sqrt((f32(i) + 0.5) / 8.0) * 7.0 * u.meter;
    lit += shadow_at(at + (a * cos(q) + b * sin(q)) * o) / 8.0;
  }
  return mix(vec3f(1.0), mix(vec3f(0.50, 0.50, 0.68), vec3f(1.0), lit), facing);
}`

/** A tile of the model's ground, over its terrain. `meter` is scene units to a metre and `span` the model's width. */
export const MODEL_GROUND = `
struct Params {
  land: vec4f, water: vec4f, park: vec4f, road: vec4f, highway: vec4f,
  relief: f32, meter: f32, span: f32, painted: f32,
}` + COVERAGE + reader("paint") + OVER + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= u.relief;
  v.normal = normalize(vec3f(in.normal.x * u.relief, max(in.normal.y, 1e-3), in.normal.z * u.relief));
  return v;
}
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let f = footprint(in.uv);
  let paint = cover_paint(in.uv, f);
  let across = in.local.xz / u.span + 0.5;
  let base = 2048.0 / u.span * max(length(dpdx(in.local.xz)), length(dpdy(in.local.xz)));
  var c = select(vec4f(to_linear(u.land.rgb), 1.0), vec4f(sample_land_level(across, log2(max(base, 1.0))).rgb, 1.0), u.painted > 0.5);
  c = over(c, u.park, paint.g);
  c = over(c, u.water, paint.r);
  c = over(c, u.road, paint.b);
  c = over(c, u.highway, paint.a);
  let wet = paint.r * u.water.a * (1.0 - max(paint.b * u.road.a, paint.a * u.highway.a));
  // Ripples some sixty metres long, gone before they are finer than a pixel.
  let p = in.local.xz / u.meter / 62.0;
  let calm = 1.0 - smoothstep(0.08, 0.7, max(length(dpdx(p)), length(dpdy(p))));
  let t = in.time * 0.35;
  let h = fbm(p + vec2f(t, t * 0.6));
  let dx = fbm(p + vec2f(0.1 + t, t * 0.6)) - h;
  let dz = fbm(p + vec2f(t, 0.1 + t * 0.6)) - h;
  let facing = (sample_slopes_level(across, log2(max(base * f32(size_slopes().x) / 2048.0, 1.0))).xy * 255.0 - 128.0) / 127.0;
  let lean = facing * abs(facing);
  let ground = normalize(vec3f(lean.x * u.relief, sqrt(max(1.0 - dot(lean, lean), 1e-4)), lean.y * u.relief));
  let up = normalize(mix(ground, normalize(in.normal), wet));
  s.color = c.rgb * shaded(in, up);
  s.alpha = 1.0;
  s.normal = normalize(mix(up, normalize(up + vec3f(-dx, 0.0, -dz) * 0.9 * calm), wet));
  s.roughness = mix(0.95, 0.30, wet);
  s.metalness = 0.0;
  return s;
}`

/** A tile's buildings standing on the model's ground: storeys and bays show up close. */
export const MODEL_BUILDINGS = `
struct Params {
  wave: vec4f, highlight: vec4f, marks: array<vec4f, 8>,
  rise: f32, relief: f32, tallest: f32, meters: f32, meter: f32,
}` + RISE + TINTED + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y = in.position.y * risen(in.uv) + in.color.x * u.relief;
  v.color = vec3f(marked(in.uv), in.color.y, in.color.z);
  return v;
}
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let n = normalize(in.normal);
  let roof = step(0.5, n.y);
  let c = tint(in.color.y, in.color.z, in.color.x);
  let at = in.local * u.meters;
  let y = at.y / 4.0;
  let w = fwidth(y);
  let band = smoothstep(0.30, 0.30 + w + 0.05, abs(fract(y) - 0.5));
  let bay = dot(at.xz, normalize(vec2f(-n.z, n.x) + vec2f(1e-5))) / 4.5;
  let bw = fwidth(bay);
  let pier = smoothstep(0.34, 0.34 + bw + 0.05, abs(fract(bay) - 0.5));
  let near = (1.0 - smoothstep(0.25, 0.7, max(w, bw))) * (1.0 - roof);
  var face = mix(c.rgb, c.rgb * vec3f(0.80, 0.82, 0.90), near * (1.0 - max(band, pier)) * 0.75);
  // Streets are darker than rooftops.
  face *= mix(mix(0.80, 1.0, smoothstep(0.0, 35.0, at.y)), 1.03, roof);
  s.color = to_linear(face) * shaded(in, n);
  s.alpha = c.a;
  s.normal = n;
  s.roughness = 0.85;
  s.metalness = 0.0;
  return s;
}`

/** Trees of the model's parks, rising with the buildings around them. */
export const MODEL_TREES = `
struct Params { wave: vec4f, tree: vec4f, rise: f32, relief: f32, meter: f32 }` + RISE + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y = in.position.y * risen(in.uv) + in.color.x * u.relief;
  return v;
}
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  var n = normalize(cross(dpdy(in.world), dpdx(in.world)));
  n = select(n, -n, dot(n, in.view) < 0.0);
  let c = u.tree.rgb * mix(vec3f(0.93, 0.98, 0.95), vec3f(1.10, 1.06, 1.0), in.color.z);
  s.color = to_linear(c * mix(0.72, 1.06, in.color.y)) * shaded(in, vec3f(0.0, 1.0, 0.0));
  s.alpha = u.tree.a;
  s.normal = normalize(mix(n, vec3f(0.0, 1.0, 0.0), 0.35));
  s.roughness = 0.95;
  s.metalness = 0.0;
  return s;
}`

/** The model's cut sides: earth from the ground's edge down to a flat foot. `color.r` is 1 along the edge. */
export const MODEL_BASE = `
struct Params { base: vec4f, relief: f32 }
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= mix(1.0, u.relief, in.color.x);
  return v;
}
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  s.color = to_linear(u.base.rgb);
  s.alpha = u.base.a;
  s.normal = normalize(in.normal);
  s.roughness = 0.9;
  s.metalness = 0.0;
  return s;
}`
