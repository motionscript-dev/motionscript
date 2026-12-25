import { FIELD_REACH, TILE_BORDER, TILE_SIDE, TILE_TEXELS } from "./raster"

/**
 * Reads the distance fields of `raster.ts` as how much of a pixel each paint covers, filtered over the pixel's own
 * footprint: a street seen from far or at a slant fades into its block instead of shimmering.
 */
export const COVERAGE = `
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

export const reader = (name: string) => `
fn cover_${name}(uv: vec2f, f: Footprint) -> vec4f {
  var sum = vec4f(0.0);
  for (var i = 0; i < f.taps; i++) {
    let at = uv + f.along * ((f32(i) + 0.5) / f32(f.taps) - 0.5);
    sum += covered(sample_${name}_level(texels(at), f.level), f.width);
  }
  return sum / f32(f.taps);
}`

export const OVER = `
fn over(under: vec4f, paint: vec4f, cover: f32) -> vec4f {
  let a = paint.a * cover;
  return vec4f(under.rgb * (1.0 - a) + to_linear(paint.rgb) * a, under.a * (1.0 - a) + a);
}`

/**
 * Buildings rising in a wave from a centre, each as one piece and past its height before it settles. `wave` is the
 * centre in the mesh's units, then what brings a distance from it to 1 at the far edge.
 */
export const RISE = `
fn risen(at: vec2f) -> f32 {
  let d = distance(at, u.wave.xy) * u.wave.z;
  let k = clamp((u.rise * 1.22 - d) / 0.22, 0.0, 1.0);
  let q = k - 1.0;
  return select(max(1.0 + 2.2 * q * q * q + 1.2 * q * q, 0.0), 0.0, k <= 0.0);
}`

/** Which building this is, and the colour of its height: a marked one takes the highlight. */
export const TINTED = `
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
