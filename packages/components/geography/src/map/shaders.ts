import { FINISH_PARAMS, finishWgsl, Mat, PLAIN_FINISH, type FinishResolved, type SurfaceMaterial3D } from "@motionscript/sdk"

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
const MAP_GROUND = `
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

const mapBuildings = (fields: string) => `
struct Params {
  wave: vec4f, highlight: vec4f, marks: array<vec4f, 8>,
  rise: f32, lift: f32, tallest: f32, meters: f32, zoom: f32, lens: f32, first: f32, whole: f32, ${fields}
}` + RISE + TINTED + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= risen(in.uv) * u.lift;
  v.color = vec3f(marked(in.uv), in.color.y, in.color.z);
  return v;
}
fn neared(depth: f32) -> f32 {
  return smoothstep(u.first, u.whole, u.zoom + log2(u.lens / max(depth, 1e-3)));
}`

/** A tile's buildings on the flat map, lit from the north-west and faded in as the map nears. */
const MAP_BUILDINGS = mapBuildings("") + `
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let c = tint(in.color.y, in.color.z, in.color.x);
  let roof = smoothstep(0.4, 0.6, n.y);
  let side = 0.86 + 0.09 * dot(n.xz, vec2f(-0.6, -0.8));
  let foot = mix(0.88, 1.0, smoothstep(0.0, 25.0, in.local.y * u.meters));
  // A wall is a deeper shade of its roof, not a greyer one.
  let hue = pow(max(c.rgb, vec3f(1e-3)) / max(max(c.r, max(c.g, c.b)), 1e-3), vec3f(0.4));
  return vec4f(to_linear(c.rgb * mix(hue * side * foot, vec3f(1.0), roof)), c.a * neared(in.depth));
}`

/**
 * Soft cast shadows read straight from the shadow map. The engine's own lookup steps a hundredth of the shadow's extent
 * off the surface, which across a city is taller than most of its buildings, so theirs would vanish.
 */
const SHADOWS = `
fn sunlit(in: SurfaceIn, n: vec3f) -> f32 {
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
  return mix(1.0, lit, facing);
}
fn shaded(in: SurfaceIn, n: vec3f) -> vec3f {
  return mix(vec3f(0.50, 0.50, 0.68), vec3f(1.0), sunlit(in, n));
}`

/** `meter` is scene units to a metre and `span` the model's width. */
const modelGround = (fields: string) => `
struct Params {
  land: vec4f, water: vec4f, park: vec4f, road: vec4f, highway: vec4f,
  relief: f32, meter: f32, span: f32, painted: f32, ${fields}
}` + COVERAGE + reader("paint") + OVER + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= u.relief;
  v.normal = normalize(vec3f(in.normal.x * u.relief, max(in.normal.y, 1e-3), in.normal.z * u.relief));
  return v;
}
/** The way the ground faces, from its heights rather than from the mesh. */
fn lie(across: vec2f, base: f32) -> vec3f {
  let facing = (sample_slopes_level(across, log2(max(base * f32(size_slopes().x) / 2048.0, 1.0))).xy * 255.0 - 128.0) / 127.0;
  let lean = facing * abs(facing);
  return normalize(vec3f(lean.x * u.relief, sqrt(max(1.0 - dot(lean, lean), 1e-4)), lean.y * u.relief));
}`

/** A tile of the model's ground, over its terrain. */
const MODEL_GROUND = modelGround("") + `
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
  let up = normalize(mix(lie(across, base), normalize(in.normal), wet));
  s.color = c.rgb * shaded(in, up);
  s.alpha = 1.0;
  s.normal = normalize(mix(up, normalize(up + vec3f(-dx, 0.0, -dz) * 0.9 * calm), wet));
  s.roughness = mix(0.95, 0.30, wet);
  s.metalness = 0.0;
  return s;
}`

const modelBuildings = (fields: string) => `
struct Params {
  wave: vec4f, highlight: vec4f, marks: array<vec4f, 8>,
  rise: f32, relief: f32, tallest: f32, meters: f32, meter: f32, ${fields}
}` + RISE + TINTED + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y = in.position.y * risen(in.uv) + in.color.x * u.relief;
  v.color = vec3f(marked(in.uv), in.color.y, in.color.z);
  return v;
}`

/** A tile's buildings standing on the model's ground: storeys and bays show up close. */
const MODEL_BUILDINGS = modelBuildings("") + `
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

const modelTrees = (fields: string) => `
struct Params { wave: vec4f, tree: vec4f, rise: f32, relief: f32, meter: f32, ${fields} }` + RISE + SHADOWS + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y = in.position.y * risen(in.uv) + in.color.x * u.relief;
  return v;
}
fn leaf(in: SurfaceIn) -> vec3f {
  let n = normalize(cross(dpdy(in.world), dpdx(in.world)));
  return select(n, -n, dot(n, in.view) < 0.0);
}
fn green(seed: f32) -> vec3f {
  return u.tree.rgb * mix(vec3f(0.93, 0.98, 0.95), vec3f(1.10, 1.06, 1.0), seed);
}`

/** Trees of the model's parks, rising with the buildings around them. */
const MODEL_TREES = modelTrees("") + `
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let n = leaf(in);
  s.color = to_linear(green(in.color.z) * mix(0.72, 1.06, in.color.y)) * shaded(in, vec3f(0.0, 1.0, 0.0));
  s.alpha = u.tree.a;
  s.normal = normalize(mix(n, vec3f(0.0, 1.0, 0.0), 0.35));
  s.roughness = 0.95;
  s.metalness = 0.0;
  return s;
}`

/** `color.r` is 1 along the ground's edge. */
const modelBase = (fields: string) => `
struct Params { base: vec4f, relief: f32, ${fields} }
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position.y *= mix(1.0, u.relief, in.color.x);
  return v;
}`

/** The model's cut sides: earth from the ground's edge down to a flat foot. */
const MODEL_BASE = modelBase("") + `
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  s.color = to_linear(u.base.rgb);
  s.alpha = u.base.a;
  s.normal = normalize(in.normal);
  s.roughness = 0.9;
  s.metalness = 0.0;
  return s;
}`

/** The programs both maps are drawn with. */
export interface MapPrograms {
  readonly mapGround: string
  readonly mapBuildings: string
  readonly modelGround: string
  readonly modelBuildings: string
  readonly modelTrees: string
  readonly modelBase: string
}

const PLAIN: MapPrograms = {
  mapGround: MAP_GROUND,
  mapBuildings: MAP_BUILDINGS,
  modelGround: MODEL_GROUND,
  modelBuildings: MODEL_BUILDINGS,
  modelTrees: MODEL_TREES,
  modelBase: MODEL_BASE,
}

const SPREAD = `
/** What one picture pixel covers of ground lying flat, along the way it runs off: a finish's lines stay apart to the horizon. */
fn spread(at: vec2f) -> f32 {
  return max(length(dpdx(at)), length(dpdy(at))) * viewport().y / u.fxStage;
}`

/**
 * A map lies flat, so one light would leave all of it one tone: each paint is given its own instead, as an engraver
 * leaves the land bare and rules the water. Lines and streets are laid over the finish, not in it.
 */
const TONES = `
fn toned(paint: vec4f) -> f32 {
  return mix(mix(0.68, 0.45, paint.g * u.park.a), 0.2, paint.r * u.water.a);
}`

const finishedMapGround = (chunk: string) => `
struct Params {
  land: vec4f, water: vec4f, park: vec4f, road: vec4f, highway: vec4f, border: vec4f,
  a: vec4f, b: vec4f, tile: vec4f,
  fade: f32, relief: f32, ${FINISH_PARAMS}
}` + COVERAGE + reader("paintA") + reader("paintB") + reader("bordersA") + reader("bordersB") + OVER + chunk + SPREAD + TONES + `
struct Ground { fill: vec4f, light: f32, lines: vec4f }
fn ground(paint: vec4f, border: f32, hill: f32) -> Ground {
  var g: Ground;
  g.fill = over(over(over(vec4f(0.0), u.land, 1.0), u.park, paint.g), u.water, paint.r);
  // Held under a highlight, which would break sunny slopes into patches.
  g.light = min(toned(paint) + (hill * 255.0 - 128.0) / 127.0 * u.relief * 2.2 * (1.0 - paint.r), 0.84);
  g.lines = over(over(over(vec4f(0.0), u.border, border), u.road, paint.b), u.highway, paint.a);
  return g;
}
fn shade(in: SurfaceIn) -> vec4f {
  let atA = u.a.xy + in.uv * u.a.z;
  let f = footprint(atA);
  var g = ground(cover_paintA(atA, f), cover_bordersA(atA, f).r, sample_hillA(atA).r);
  if (u.fade < 1.0) {
    let atB = u.b.xy + in.uv * u.b.z;
    var far = f;
    let scale = u.b.z / u.a.z;
    far.along *= scale;
    far.width *= scale;
    far.level = log2(max(far.width, 1.0));
    let behind = ground(cover_paintB(atB, far), cover_bordersB(atB, far).r, sample_hillB(atB).r);
    g = Ground(mix(behind.fill, g.fill, u.fade), mix(behind.light, g.light, u.fade), mix(behind.lines, g.lines, u.fade));
  }
  // Measured across the tiles, so the texture runs on from one to the next.
  var on = in;
  on.local += vec3f(u.tile.x, 0.0, u.tile.y);
  // The flat map's scene has no light, which reads as one straight above: \`buried\` takes it down to the tone wanted.
  let c = finished_spread(g.fill.rgb / max(g.fill.a, 1e-4), vec3f(0.0, 1.0, 0.0), (1.0 - g.light) / 0.55, 1e4, spread(in.local.xz), on);
  let base = c.a * g.fill.a;
  let a = base * (1.0 - g.lines.a) + g.lines.a;
  return vec4f((c.rgb * base * (1.0 - g.lines.a) + g.lines.rgb) / max(a, 1e-4), a);
}`

const finishedMapBuildings = (chunk: string) => mapBuildings(FINISH_PARAMS) + chunk + `
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let c = tint(in.color.y, in.color.z, in.color.x);
  let roof = smoothstep(0.4, 0.6, n.y);
  let foot = 1.0 - smoothstep(0.0, 25.0, in.local.y * u.meters);
  let light = mix(dot(n.xz, vec2f(-0.6, -0.8)) * 0.42 - 0.08 - foot * 0.12, 0.34, roof);
  let o = finished(to_linear(c.rgb), n, (n.y - light) / 0.55, in);
  return vec4f(o.rgb, o.a * c.a * neared(in.depth));
}`

const finishedModelGround = (chunk: string) => modelGround(FINISH_PARAMS) + chunk + SPREAD + `
fn shade(in: SurfaceIn) -> vec4f {
  let paint = cover_paint(in.uv, footprint(in.uv));
  let across = in.local.xz / u.span + 0.5;
  let base = 2048.0 / u.span * max(length(dpdx(in.local.xz)), length(dpdy(in.local.xz)));
  let wet = paint.r * u.water.a;
  let up = normalize(mix(lie(across, base), normalize(in.normal), wet));
  let c = over(over(vec4f(to_linear(u.land.rgb), 1.0), u.park, paint.g), u.water, paint.r);
  let buried = (1.0 - sunlit(in, up)) * 1.5 + mix(paint.g * u.park.a * 0.25, 0.75, wet);
  let o = finished_spread(c.rgb, up, buried, 1e4, spread(in.local.xz), in);
  let lines = over(over(vec4f(0.0), u.road, paint.b), u.highway, paint.a);
  return vec4f(o.rgb * (1.0 - lines.a) + lines.rgb * mix(0.55, 1.0, sunlit(in, up)), 1.0);
}`

const finishedModelBuildings = (chunk: string) => modelBuildings(FINISH_PARAMS) + chunk + `
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let c = tint(in.color.y, in.color.z, in.color.x);
  // Two walls and a roof under one sun can come out in one tone, so each wall stands in a shade of its own, deeper at the street.
  let wall = 1.0 - step(0.5, n.y);
  let street = 1.0 - smoothstep(0.0, 35.0, in.local.y * u.meters);
  let buried = (1.0 - sunlit(in, n)) * 1.5 + wall * (0.6 + 0.4 * dot(n.xz, vec2f(0.6, 0.8)) + street * 0.3);
  let o = finished(to_linear(c.rgb), n, buried, in);
  return vec4f(o.rgb, o.a * c.a);
}`

const finishedModelTrees = (chunk: string) => modelTrees(FINISH_PARAMS) + chunk + `
fn shade(in: SurfaceIn) -> vec4f {
  let buried = (1.0 - sunlit(in, vec3f(0.0, 1.0, 0.0))) * 1.5 + (1.0 - in.color.y) * 0.6;
  let o = finished(to_linear(green(in.color.z)), normalize(mix(leaf(in), vec3f(0.0, 1.0, 0.0), 0.35)), buried, in);
  return vec4f(o.rgb, o.a * u.tree.a);
}`

const finishedModelBase = (chunk: string) => modelBase(FINISH_PARAMS) + chunk + `
fn shade(in: SurfaceIn) -> vec4f {
  let o = finished(to_linear(u.base.rgb), normalize(in.normal), 0.0, in);
  return vec4f(o.rgb, o.a * u.base.a);
}`

const laid = new Map<string, MapPrograms>()

/** The maps' programs with their surfaces laid on in `finish`, written once for each: a source is its program's identity. */
export function mapPrograms(finish: Pick<FinishResolved, "source"> | null | undefined): MapPrograms {
  if (!finish) return PLAIN
  let made = laid.get(finish.source)
  if (!made) {
    const chunk = finishWgsl(finish)
    made = {
      mapGround: finishedMapGround(chunk),
      mapBuildings: finishedMapBuildings(chunk),
      modelGround: finishedModelGround(chunk),
      modelBuildings: finishedModelBuildings(chunk),
      modelTrees: finishedModelTrees(chunk),
      modelBase: finishedModelBase(chunk),
    }
    laid.set(finish.source, made)
    if (finish !== PLAIN_FINISH) {
      const plain = mapPrograms(PLAIN_FINISH)
      for (const key of Object.keys(made) as (keyof MapPrograms)[]) plainOf.set(made[key], plain[key])
    }
  }
  return made
}

/** Each finished program's stand-in, for a finish that does not compile. */
const plainOf = new Map<string, string>()

/** `Mat.shader` over one of {@link mapPrograms}, with its stand-in. */
export function mapSurface(program: string, options: Parameters<typeof Mat.shader>[1]): SurfaceMaterial3D {
  const plain = plainOf.get(program)
  const surface = Mat.shader(program, options)
  return plain && plain !== program ? { ...surface, fallback: Mat.shader(plain, options) } : surface
}
