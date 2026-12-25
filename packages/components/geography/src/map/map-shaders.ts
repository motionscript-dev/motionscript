import { FINISH_PARAMS, finishWgsl, Mat, PLAIN_FINISH, type FinishResolved, type SurfaceMaterial3D } from "@motionscript/sdk"

import { COVERAGE, OVER, RISE, TINTED, reader } from "./shaders"

/**
 * The world's own light and air. Everything in it is drawn unlit by the engine and lit here, from one description of the
 * hour, so the ground fades into exactly the sky behind it and nothing is lit twice.
 */

/** Fields every shader of the world starts its `Params` with; `airOf` (`scene.ts`) fills them in. */
const AIR_FIELDS = `
  sun: vec4f, sunColor: vec4f, sky: vec4f, bounce: vec4f, haze: vec4f, zenith: vec4f, glow: vec4f,
  eye: vec4f, planet: vec4f, scale: vec4f,`
/** Where a mesh stands and its size, as the engine knows them for its shadows. */
const STANDS = ` origin: vec4f, unit: vec4f,`
// eye: where the lens is, and how far the haze lets it see. planet: the globe's radius, how round it is, how far into
// space the lens is, where the haze starts. scale: px a metre, px a metre of ground height, px everything is lowered, a
// shadow texel in px. glow's fourth is how much night it is, and zenith's how much of the light falls on the map.

const AIR = `
fn toward_sun(dir: vec3f) -> vec3f {
  let d = max(dot(dir, u.sun.xyz), 0.0);
  let d4 = d * d * d * d;
  return u.glow.rgb * (d4 * 0.30 + pow(d, 40.0) * 0.55);
}
fn air(dir: vec3f) -> vec3f {
  let level = normalize(vec3f(dir.x, 0.0, dir.z) + vec3f(0.0, 1e-5, 0.0));
  return u.haze.rgb + toward_sun(level);
}
fn heaven(dir: vec3f) -> vec3f {
  let up = max(dir.y, 0.0);
  let deep = 1.0 - exp(-up * 3.6);
  return mix(u.haze.rgb, u.zenith.rgb, deep) + toward_sun(normalize(vec3f(dir.x, up, dir.z)));
}
fn hazed(c: vec3f, world: vec3f) -> vec3f {
  let to = world - u.eye.xyz;
  let far = length(to);
  let t = saturate((far - u.planet.w) / (u.eye.w - u.planet.w));
  let f = 1.0 - (1.0 - t) * (1.0 - t) * sqrt(1.0 - t);
  return mix(c, air(to / max(far, 1e-5)), f * (1.0 - u.planet.z));
}
// Bright light rolls off instead of burning out.
fn rolled(c: vec3f) -> vec3f {
  let over = max(c - 0.8, vec3f(0.0));
  return mix(c, min(c, vec3f(0.8)) + over / (1.0 + over * 2.2), u.zenith.a);
}
fn lit(n: vec3f, up: vec3f, sunny: f32) -> vec3f {
  let day = max(dot(n, u.sun.xyz), 0.0) * sunny;
  let open = dot(n, up) * 0.5 + 0.5;
  return u.sunColor.rgb * day + mix(u.bounce.rgb, u.sky.rgb, open);
}`

/** Soft cast shadows, faded out where the map of them ends. */
const SHADE = `
fn sunny(in: SurfaceIn, n: vec3f, soft: f32) -> f32 {
  let sun = u.sun.xyz;
  let facing = dot(n, sun);
  if (facing <= 0.0 || u.scale.w <= 0.0) { return 1.0; }
  let edge = saturate((length(in.world.xz - u.shadowed.xy) / u.shadowed.z - 0.75) * 4.0);
  if (edge >= 1.0) { return 1.0; }
  let step = max(u.scale.x * soft, u.scale.w * 1.5);
  let at = in.world + n * step * 0.6 + sun * step * 0.4;
  let a = normalize(cross(sun, vec3f(0.0, 1.0, 0.001)));
  let b = cross(sun, a);
  let turn = hash(in.screen * viewport()) * 6.2832;
  var sum = 0.0;
  for (var i = 0; i < 4; i++) {
    let q = f32(i) * 1.5708 + turn;
    let r = sqrt((f32(i) + 0.5) / 4.0) * step;
    sum += shadow_at(at + (a * cos(q) + b * sin(q)) * r) * 0.25;
  }
  return mix(sum, 1.0, edge);
}`

const WATER = `
fn water(in: SurfaceIn, paint: vec3f, up: vec3f, sunlight: f32) -> vec3f {
  let v = normalize(u.eye.xyz - in.world);
  let p = in.uv * u.ripple.x + u.ripple.zw;
  let fine = 1.0 - smoothstep(0.10, 0.8, max(length(dpdx(p)), length(dpdy(p))));
  let t = u.ripple.y;
  var n = up;
  if (fine > 0.0) {
    let h = noise(p + vec2f(t, t * 0.6)) + 0.5 * noise(p * 2.3 - vec2f(t * 0.8, t));
    let dx = noise(p + vec2f(0.12 + t, t * 0.6)) + 0.5 * noise((p + vec2f(0.12, 0.0)) * 2.3 - vec2f(t * 0.8, t)) - h;
    let dz = noise(p + vec2f(t, 0.12 + t * 0.6)) + 0.5 * noise((p + vec2f(0.0, 0.12)) * 2.3 - vec2f(t * 0.8, t)) - h;
    n = normalize(up + vec3f(-dx, 0.0, -dz) * 0.42 * fine);
  }
  let r = reflect(-v, n);
  let slant = 1.0 - max(dot(n, v), 0.0);
  let mirror = (0.03 + 0.72 * slant * slant * slant * slant) * u.zenith.a;
  let back = heaven(normalize(vec3f(r.x, abs(r.y) + 0.02, r.z)));
  let body = to_linear(paint) * lit(up, up, sunlight);
  // Far off the ripples are finer than a pixel and the sun's path broadens instead.
  let tight = mix(60.0, 420.0, fine);
  let spark = pow(max(dot(r, u.sun.xyz), 0.0), tight) * mix(0.5, 2.6, fine) * sunlight * (1.0 - 0.75 * u.planet.z);
  return mix(body, mix(back, u.sky.rgb, u.planet.z), mirror) + u.sunColor.rgb * spark;
}`

/** The backdrop: the sky from the ground, and the planet's lit rim from space. */
const MAP_SKY = `
struct Params {${AIR_FIELDS} }` + AIR + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  v.position = u.eye.xyz + in.position * u.eye.w * 40.0;
  return v;
}
fn stars(dir: vec3f) -> f32 {
  let p = dir * 190.0;
  let cell = floor(p);
  let h = hash3(cell);
  let at = fract(p) - 0.5 - (hash3v(cell) - 0.5) * 0.6;
  return step(0.985, h) * smoothstep(0.20, 0.02, length(at)) * (0.35 + 0.65 * fract(h * 917.0));
}
fn shade(in: SurfaceIn) -> vec4f {
  let dir = normalize(in.world - u.eye.xyz);
  var c = heaven(dir);
  let disc = smoothstep(0.99955, 0.9998, dot(dir, u.sun.xyz));
  c += u.sunColor.rgb * disc * mix(3.0, 9.0, u.glow.a) * step(0.0, dir.y);
  c += vec3f(0.8, 0.88, 1.0) * stars(dir) * u.glow.a * smoothstep(0.02, 0.35, dir.y);
  if (u.planet.z > 0.0) {
    let start = u.eye.xyz - vec3f(0.0, -u.planet.x - u.scale.z, 0.0);
    let past = start - dot(start, dir) * dir;
    let over = max(length(past) / u.planet.x - 1.0, 0.0);
    let side = 0.35 + 0.65 * smoothstep(-0.5, 0.6, dot(normalize(past), u.sun.xyz));
    let rim = (exp(-over * 42.0) * 0.55 + exp(-over * 9.0) * 0.16) * side;
    var space = vec3f(0.0035, 0.005, 0.012) + vec3f(0.8, 0.88, 1.0) * stars(dir) * 0.8;
    space += mix(u.zenith.rgb, u.haze.rgb, 0.45) * rim * (1.0 - 0.6 * u.glow.a);
    c = mix(c, space, u.planet.z);
  }
  return vec4f(rolled(c), 1.0);
}
fn hash3v(p: vec3f) -> vec3f {
  return vec3f(hash3(p + 7.1), hash3(p + 19.7), hash3(p + 43.3));
}`

/**
 * A tile of ground, on the plane or on the globe. `a` is its own picture and `b` the one it fades in over; each is a
 * window of a tile, as is the shade its buildings leave.
 */
const mapGround = (fields: string) => `
struct Params {${AIR_FIELDS}
  land: vec4f, water: vec4f, park: vec4f, road: vec4f, highway: vec4f, border: vec4f,
  a: vec4f, b: vec4f, leanA: vec4f, leanB: vec4f, feet: vec4f, tile: vec4f, turn: vec4f, middle: vec4f, ripple: vec4f, shadowed: vec4f, mixed: vec4f, lats: vec4f, ${fields}
}
// tile: corner x and z and size in px, and the hem's depth. turn: how far east it starts in radians, its north edge and
// size in worlds, the pole it ends at. middle: the sine and cosine of the latitude below the lens, and how much of the
// roads and borders of either picture shows.
// leanA, leanB: the same of its slopes. mixed: how far its picture has faded in, whether there are hills, and how far
// its shape and its slopes have. lats: how near the pole its edges lie. feet: a window and
// how dark. ripple: waves across the tile, seconds, and where they start.
` + AIR + SHADE + WATER + COVERAGE + reader("paintA") + reader("paintB") + reader("bordersA") + reader("bordersB") + OVER + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let hem = in.color.y;
  let metres = mix(in.color.x, in.position.y, u.mixed.z);
  let up = metres * u.scale.y - hem * u.tile.w;
  v.position = vec3f(u.tile.x + in.position.x * u.tile.z, up - u.scale.z, u.tile.y + in.position.z * u.tile.z);
  v.normal = vec3f(0.0, 1.0, 0.0);
  if (u.planet.y > 0.0) {
    let east = u.turn.x + in.position.x * u.turn.z * 6.2831853;
    let m = (0.5 - (u.turn.y + in.position.z * u.turn.z)) * 6.2831853;
    var north = 2.0 * atan(exp(m)) - 1.5707963;
    // The map stops short of the poles: the hem of the last row closes over them.
    let last = hem * abs(u.turn.w) * step(0.5, select(in.position.z, 1.0 - in.position.z, u.turn.w > 0.0));
    north = mix(north, u.turn.w * 1.5707963, last);
    let k = cos(north);
    let ahead = k * cos(east);
    let n = vec3f(k * sin(east), sin(north) * u.middle.x + ahead * u.middle.y, ahead * u.middle.x - sin(north) * u.middle.y);
    let r = u.planet.x + mix(up, 0.0, last);
    let round = n * r - vec3f(0.0, u.planet.x + u.scale.z, 0.0);
    v.position = mix(v.position, round, u.planet.y);
    v.normal = normalize(mix(v.normal, n, u.planet.y));
  } else {
    // From where the engine stands the flat tile, for its shadows.
    v.position = vec3f(in.position.x, up / max(u.scale.y, 1e-12), in.position.z);
  }
  v.color = vec3f(metres, mix(u.lats.x, u.lats.y, in.position.z), 0.0);
  return v;
}
/** What the pictures say of a point: how much of each paint, how much of a border, and how the ground leans. */
struct Laid { paint: vec4f, edge: f32, lean: vec2f }
fn laid(in: SurfaceIn) -> Laid {
  let atA = u.a.xy + in.uv * u.a.z;
  let f = footprint(atA);
  var paint = cover_paintA(atA, f);
  var edge = cover_bordersA(atA, f).r * u.middle.z;
  paint = vec4f(paint.rg, paint.ba * u.middle.z);
  var lean = sample_slopesA(u.leanA.xy + in.uv * u.leanA.z).xy;
  if (u.mixed.w < 1.0) { lean = mix(sample_slopesB(u.leanB.xy + in.uv * u.leanB.z).xy, lean, u.mixed.w); }
  if (u.mixed.x < 1.0) {
    let atB = u.b.xy + in.uv * u.b.z;
    var g = f;
    let scale = u.b.z / u.a.z;
    g.along *= scale;
    g.width *= scale;
    g.level = log2(max(g.width, 1.0));
    let under = cover_paintB(atB, g);
    paint = mix(vec4f(under.rg, under.ba * u.middle.w), paint, u.mixed.x);
    edge = mix(cover_bordersB(atB, g).r * u.middle.w, edge, u.mixed.x);
  }
  lean = (lean * 255.0 - 128.0) / 127.0;
  return Laid(paint, edge, lean * abs(lean) * u.scale.y / u.scale.x);
}
fn dimmed(in: SurfaceIn) -> f32 {
  return select(0.0, sample_feet(u.feet.xy + in.uv * u.feet.z).r * u.feet.w, u.feet.w > 0.0);
}`

const MAP_GROUND = mapGround("") + `
fn painted(paint: vec4f, border: f32) -> vec4f {
  var c = vec4f(to_linear(u.land.rgb), 1.0);
  c = over(c, u.park, paint.g);
  c = over(c, u.border, border * (1.0 - paint.r));
  return c;
}
fn shade(in: SurfaceIn) -> vec4f {
  let own = laid(in);
  let paint = own.paint;
  let edge = own.edge;
  let lean = own.lean;
  // The hem of a tile is seen from behind too, which turns its normal over: up is away from the globe's middle.
  let out = in.world + vec3f(0.0, u.planet.x + u.scale.z, 0.0);
  let up = normalize(in.normal) * select(-1.0, 1.0, dot(in.normal, out) >= 0.0);
  // East and south along the ground, which on the globe turn with it.
  let pole = vec3f(0.0, u.middle.x, -u.middle.y);
  let across = select(vec3f(1.0, 0.0, 0.0), normalize(cross(pole, up) + vec3f(1e-5, 0.0, 0.0)), u.planet.y > 0.0);
  let down = cross(across, up);
  let dry = 1.0 - paint.r * u.water.a;
  let n = normalize(up + (across * lean.x + down * lean.y) * dry * 1.25);
  let sunlight = sunny(in, up, 2.2);
  var c = painted(paint, edge).rgb;
  // High ground pales to rock and then to snow, lower towards the poles.
  let high = in.color.x;
  let line = mix(3300.0, 900.0, smoothstep(0.35, 0.95, in.color.y));
  let steep = 1.0 - saturate(dot(n, up));
  c = mix(c, vec3f(0.36, 0.34, 0.33), smoothstep(line * 0.45, line * 0.8, high) * 0.55 * u.mixed.y * u.zenith.a);
  c = mix(c, vec3f(0.90, 0.93, 0.98), smoothstep(line * 0.85, line * 1.1, high) * (1.0 - smoothstep(0.12, 0.34, steep)) * u.mixed.y * u.zenith.a);
  // Without a sun the hills are shaded as a map shades them, from the north-west.
  let drawn = 1.0 + (dot(n, vec3f(-0.5, 0.71, -0.5)) - 0.71 * n.y) * 1.1;
  c = c * lit(n, up, sunlight) * mix(drawn, 1.0, u.zenith.a);
  if (paint.r > 0.002) { c = mix(water(in, u.water.rgb, up, sunlight), c, dry); }
  let night = u.glow.a;
  let light = lit(up, up, sunlight);
  c = mix(c, to_linear(u.road.rgb) * (light + vec3f(1.0, 0.74, 0.46) * 0.055 * night), paint.b * u.road.a);
  c = mix(c, to_linear(u.highway.rgb) * (light + vec3f(1.0, 0.66, 0.34) * 0.42 * night), paint.a * u.highway.a);
  c *= 1.0 - dimmed(in) * 0.42 * mix(0.35, 1.0, u.zenith.a);
  if (u.planet.z > 0.0) {
    // The air over a planet's edge, seen from outside it.
    let v = normalize(u.eye.xyz - in.world);
    let thin = 1.0 - max(dot(up, v), 0.0);
    c = mix(c, mix(u.zenith.rgb, u.haze.rgb, 0.6), (0.06 + 0.62 * thin * thin * thin * thin) * u.planet.z);
  }
  return vec4f(rolled(hazed(c, in.world)), 1.0);
}`

/** Rises a thing at `at` (in its tile) out of the ground as the lens nears it: `need` is the zoom it stands whole at. */
const NEARED = `
fn neared(at: vec2f, need: f32) -> f32 {
  let spot = vec3f(u.tile.x + at.x * u.tile.z, 0.0, u.tile.y + at.y * u.tile.z);
  let d = u.near.y / max(length(spot - u.eye.xyz), 1e-4);
  let l = log2(max(d, 1e-4));
  let sharp = u.near.x + select(l, l * 1.25, l < 0.0);
  let k = saturate((sharp - need + 0.7) / 0.7);
  return k * k * (3.0 - 2.0 * k);
}
// One after another out of the ground as their tile comes in, each by its own seed.
fn landed(seed: f32) -> f32 {
  let k = 1.0 - saturate(u.near.z * 2.0 - seed);
  return 1.0 - k * k * k;
}`

const BLOCK_FIELDS = `
  wave: vec4f, tile: vec4f, near: vec4f, shadowed: vec4f,`
// tile: corner x and z, size in px, metres across. near: the camera's zoom and distance, and how far the tile has come in.

/** A tile's buildings, their windows lit as it gets dark. */
const mapBuildings = (fields: string) => `
struct Params {${AIR_FIELDS}${STANDS}${BLOCK_FIELDS} highlight: vec4f, marks: array<vec4f, 8>, rise: f32, tallest: f32, ${fields} }
` + AIR + SHADE + RISE + TINTED + NEARED + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let tall = in.color.y;
  let need = 14.9 - 2.1 * smoothstep(8.0, 140.0, tall);
  let grown = risen(in.uv) * neared(in.uv, need) * landed(in.color.z);
  // The feet reach down past the ground, which may lie lower than the point they were measured at.
  let foot = select(0.0, 30.0 * step(1e-3, grown), in.position.y <= 0.0);
  let metres = in.color.x * u.scale.y / u.scale.x + in.position.y * u.tile.w * grown - foot - 2.0 * (1.0 - step(1e-3, grown));
  v.position = vec3f(u.tile.x + in.position.x * u.tile.z, metres * u.scale.x - u.scale.z, u.tile.y + in.position.z * u.tile.z);
  v.position = (v.position - u.origin.xyz) / u.unit.xyz;
  v.uv = vec2f(in.position.y * u.tile.w * grown, dot(in.position.xz, normalize(vec2f(-in.normal.z, in.normal.x) + vec2f(1e-5))) * u.tile.w);
  v.color = vec3f(marked(in.uv), tall, in.color.z);
  return v;
}`

const MAP_BUILDINGS = mapBuildings("") + `
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let up = vec3f(0.0, 1.0, 0.0);
  let roof = step(0.5, n.y);
  let paint = tint(in.color.y, in.color.z, in.color.x);
  let high = in.uv.x;
  let storey = high / 3.6;
  let bay = in.uv.y / 3.4;
  let w = max(fwidth(storey), 1e-4);
  let bw = max(fwidth(bay), 1e-4);
  let near = (1.0 - smoothstep(0.22, 0.6, max(w, bw))) * (1.0 - roof);
  let band = smoothstep(0.31, 0.31 + w + 0.04, abs(fract(storey) - 0.5));
  let pier = smoothstep(0.35, 0.35 + bw + 0.04, abs(fract(bay) - 0.5));
  let glass = (1.0 - max(band, pier)) * (1.0 - roof);
  let tower = smoothstep(28.0, 110.0, in.color.y);
  let sunlight = sunny(in, n, 1.6);
  var base = to_linear(paint.rgb);
  base *= mix(1.0, 0.74, glass * near * (0.45 + 0.4 * tower) * u.zenith.a);
  var c = base * lit(n, up, sunlight);
  // Streets are darker than rooftops: the sky is a slot between walls down there.
  let open = mix(mix(mix(0.85, 0.56, u.zenith.a), 1.0, smoothstep(0.0, 26.0, high)), 1.0, roof);
  c *= open;
  let v = normalize(u.eye.xyz - in.world);
  let r = reflect(-v, n);
  let slant = 1.0 - max(dot(n, v), 0.0);
  let shine = (0.05 + 0.5 * slant * slant * slant) * (0.25 + 0.75 * tower) * (1.0 - roof) * mix(0.6, glass, near) * u.zenith.a;
  c = mix(c, heaven(normalize(vec3f(r.x, abs(r.y) + 0.03, r.z))), shine * open);
  c += u.sunColor.rgb * pow(max(dot(r, u.sun.xyz), 0.0), 70.0) * tower * (1.0 - roof) * sunlight * 0.9;
  let night = u.glow.a;
  if (night > 0.0 && roof < 0.5) {
    let cell = vec2f(floor(storey), floor(bay)) + floor(in.color.z * 977.0) + floor(n.xz * 13.0) * 31.0;
    let pick = hash(cell);
    let busy = mix(0.20, 0.42, hash(vec2f(in.color.z * 531.0, 7.0)));
    let warm = mix(vec3f(1.0, 0.70, 0.36), vec3f(0.92, 0.94, 1.0), step(0.78, hash(cell + 17.0)) * 0.8);
    let on = smoothstep(1.0 - busy, 1.02 - busy, pick) * glass * (0.55 + 0.75 * hash(cell + 5.0));
    // From afar the windows blend into the glow they add up to.
    let lamp = mix(vec3f(1.0, 0.76, 0.46) * busy * 0.36, warm * on * 1.5, near);
    c += lamp * night * night * smoothstep(-0.5, 2.5, high) * (1.0 - in.color.x * 0.5);
  }
  c = mix(c, to_linear(u.highlight.rgb) * (0.35 + 0.65 * max(c.g, 0.25)), in.color.x * u.highlight.a * 0.35);
  return vec4f(rolled(hazed(c, in.world)), 1.0);
}`

/** Trees of the parks, in round crowns. */
const mapTrees = (fields: string) => `
struct Params {${AIR_FIELDS}${STANDS}${BLOCK_FIELDS} tree: vec4f, rise: f32, ${fields} }
` + AIR + SHADE + RISE + NEARED + `
fn vertex(in: VertexIn) -> Vertex {
  var v = new_vertex(in);
  let grown = risen(in.uv) * neared(in.uv, 15.0) * landed(in.color.z);
  let at = in.uv + (in.position.xz - in.uv) * grown;
  let metres = in.color.x * u.scale.y / u.scale.x + in.position.y * u.tile.w * grown - 2.0 * (1.0 - step(1e-3, grown));
  v.position = vec3f(u.tile.x + at.x * u.tile.z, metres * u.scale.x - u.scale.z, u.tile.y + at.y * u.tile.z);
  v.position = (v.position - u.origin.xyz) / u.unit.xyz;
  let out = in.position.xz - in.uv;
  v.normal = normalize(vec3f(out.x, (in.color.y - 0.35) * 0.012, out.y) * u.tile.w * 0.2 + vec3f(0.0, 0.25, 0.0));
  v.color = in.color;
  return v;
}
fn green(seed: f32) -> vec3f {
  return to_linear(u.tree.rgb) * mix(vec3f(0.82, 0.92, 0.80), vec3f(1.16, 1.08, 0.95), seed);
}`

const MAP_TREES = mapTrees("") + `
fn shade(in: SurfaceIn) -> vec4f {
  let up = vec3f(0.0, 1.0, 0.0);
  let n = normalize(in.normal);
  let paint = green(in.color.z);
  let c = paint * lit(n, up, sunny(in, up, 2.5)) * mix(0.55, 1.12, in.color.y);
  return vec4f(rolled(hazed(c, in.world)), 1.0);
}`

/** The programs a map is drawn with. `sky` is empty in a finish, where the map runs out into what is behind it. */
export interface MapPrograms {
  readonly sky: string
  readonly ground: string
  readonly buildings: string
  readonly trees: string
}

const PLAIN: MapPrograms = { sky: MAP_SKY, ground: MAP_GROUND, buildings: MAP_BUILDINGS, trees: MAP_TREES }

/** How much is left of what is far off, where the haze would take it. */
const FADED = `
fn faded(world: vec3f) -> f32 {
  let t = saturate((length(world - u.eye.xyz) - u.planet.w) / (u.eye.w - u.planet.w));
  return mix((1.0 - t) * (1.0 - t) * sqrt(1.0 - t), 1.0, u.planet.z);
}`

/**
 * A map lies flat, so one light would leave all of it one tone: each paint is given its own instead, as an engraver
 * leaves the land bare and rules the water. Lines and streets are laid over the finish, not in it. The scene has no
 * light of its own, which a finish reads as one straight above: `buried` takes it down to the tone wanted.
 */
const finishedGround = (chunk: string) => mapGround(`within: vec4f, ${FINISH_PARAMS}`) + chunk + FADED + `
/** What one picture pixel covers of ground lying flat, along the way it runs off: a finish's lines stay apart to the horizon. */
fn spread(at: vec2f) -> f32 {
  return max(length(dpdx(at)), length(dpdy(at))) * viewport().y / u.fxStage;
}
fn shade(in: SurfaceIn) -> vec4f {
  let own = laid(in);
  let paint = own.paint;
  var fill = over(over(over(vec4f(0.0), u.land, 1.0), u.park, paint.g), u.water, paint.r);
  let lean = normalize(vec3f(own.lean.x * 1.25, 1.0, own.lean.y * 1.25));
  let slope = dot(lean, vec3f(-0.5, 0.0, -0.5)) * (1.0 - paint.r) * 1.6;
  let toned = mix(mix(0.68, 0.45, paint.g * u.park.a), 0.2, paint.r * u.water.a);
  // Held under a highlight, which would break sunny slopes into patches.
  let light = min(toned + slope, 0.84) - dimmed(in) * 0.3;
  let lines = over(over(over(vec4f(0.0), u.border, own.edge * (1.0 - paint.r)), u.road, paint.b), u.highway, paint.a);
  // Measured across the tiles, so the texture runs on from one to the next.
  var on = in;
  on.local = vec3f(in.uv.x + u.within.x, 0.0, in.uv.y + u.within.y);
  let c = finished_spread(fill.rgb / max(fill.a, 1e-4), vec3f(0.0, 1.0, 0.0), (1.0 - light) / 0.55, 1e4, spread(in.uv), on);
  let base = c.a * fill.a;
  let a = base * (1.0 - lines.a) + lines.a;
  return vec4f((c.rgb * base * (1.0 - lines.a) + lines.rgb) / max(a, 1e-4), a * faded(in.world));
}`

const finishedBuildings = (chunk: string) => mapBuildings(FINISH_PARAMS) + chunk + FADED + `
fn shade(in: SurfaceIn) -> vec4f {
  let n = normalize(in.normal);
  let c = tint(in.color.y, in.color.z, in.color.x);
  let roof = smoothstep(0.4, 0.6, n.y);
  let foot = 1.0 - smoothstep(0.0, 25.0, in.uv.x);
  // Two walls and a roof under one sun can come out in one tone, so each stands in a shade of its own.
  let light = mix(dot(n.xz, vec2f(-0.6, -0.8)) * 0.42 - 0.08 - foot * 0.12, 0.34, roof);
  let o = finished(to_linear(c.rgb), n, (n.y - light) / 0.55, in);
  return vec4f(o.rgb, o.a * c.a * faded(in.world));
}`

const finishedTrees = (chunk: string) => mapTrees(FINISH_PARAMS) + chunk + FADED + `
fn shade(in: SurfaceIn) -> vec4f {
  let o = finished(green(in.color.z), normalize(mix(normalize(in.normal), vec3f(0.0, 1.0, 0.0), 0.35)), (1.0 - in.color.y) * 0.9, in);
  return vec4f(o.rgb, o.a * u.tree.a * faded(in.world));
}`

const made = new Map<string, MapPrograms>()
/** Each finished program's stand-in, for a finish that does not compile. */
const plainOf = new Map<string, string>()

/** The map's programs with their surfaces laid on in `finish`, written once for each: a source is its program's identity. */
export function mapPrograms(finish: Pick<FinishResolved, "source"> | null | undefined): MapPrograms {
  if (!finish) return PLAIN
  let programs = made.get(finish.source)
  if (!programs) {
    const chunk = finishWgsl(finish)
    programs = { sky: "", ground: finishedGround(chunk), buildings: finishedBuildings(chunk), trees: finishedTrees(chunk) }
    made.set(finish.source, programs)
    if (finish !== PLAIN_FINISH) {
      const plain = mapPrograms(PLAIN_FINISH)
      for (const key of ["ground", "buildings", "trees"] as const) plainOf.set(programs[key], plain[key])
    }
  }
  return programs
}

/** `Mat.shader` over one of {@link mapPrograms}, with its stand-in. */
export function mapSurface(program: string, options: Parameters<typeof Mat.shader>[1]): SurfaceMaterial3D {
  const plain = plainOf.get(program)
  const surface = Mat.shader(program, options)
  return plain && plain !== program ? { ...surface, fallback: Mat.shader(plain, options) } : surface
}
