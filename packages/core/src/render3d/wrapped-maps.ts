import { colorOps } from "@/attributes/shape/fill/lerp";
import type { LitMaterial3D } from "./material";
import { resolveLitMaterial3D } from "./material-lit";
import type { ShaderInputs3D } from "./shader";
import { isDataTexture3D, isNoiseTexture3D, resolveTexture3D, type NoiseTexture3D, type Texture3D } from "./texture";

/** What `Mat.wrapped` takes of a lit material beside its colour. */
export type WrappedLook3D = Pick<LitMaterial3D, "maps" | "relief" | "roughness" | "metalness" | "emission" | "emissionStrength">;

const PICTURES = ["normal", "occlusion", "roughness", "metalness", "emission"] as const;
/** As a lit material's. */
const NOISE_BUMP = 0.25;
const KINDS = ["fbm", "ridged", "turbulence", "cells"];

// The noise of a lit material, so that a relief looks the same under photos as without them: a value 0 to 1 and its
// gradient (`render3d/src/shaders/mesh/pattern.wgsl`).
const NOISE = `
fn lattice(c: vec3i) -> vec3f {
  var v = bitcast<vec3u>(c) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v = v ^ (v >> vec3u(16u));
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3f(v >> vec3u(8u)) * (2.0 / 16777215.0) - 1.0;
}
fn wave(x: vec3f) -> vec4f {
  let i = vec3i(floor(x));
  let f = fract(x);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  var out = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let g = lattice(i + vec3i(o));
    let v = dot(g, f - vec3f(o));
    let w = select(1.0 - u, u, o == vec3u(1u));
    let d = select(-du, du, o == vec3u(1u));
    let all = w.x * w.y * w.z;
    out += vec4f(v * all, g * all + v * vec3f(d.x * w.y * w.z, w.x * d.y * w.z, w.x * w.y * d.z));
  }
  return out;
}
fn cells(x: vec3f) -> vec4f {
  let i = vec3i(floor(x));
  let f = fract(x);
  var best = 8.0;
  var to = vec3f(0.0);
  for (var k = 0; k < 27; k++) {
    let o = vec3i(k % 3, (k / 3) % 3, k / 9) - 1;
    let r = vec3f(o) + lattice(i + o) * 0.5 + 0.5 - f;
    if (dot(r, r) < best) { best = dot(r, r); to = r; }
  }
  let d = sqrt(best);
  return vec4f(d, -to / max(d, 1e-5));
}
// c: scale, octaves, seed, kind
fn pattern(c: vec4f, p: vec3f) -> vec4f {
  let kind = i32(c.w);
  let q = p * c.x + c.z * vec3f(0.5773, 0.4142, 0.3183);
  var amp = 0.5;
  var freq = 1.0;
  var norm = 0.0;
  var sum = vec4f(0.0);
  for (var o = 0; o < i32(clamp(c.y, 1.0, 8.0)); o++) {
    let at = q * freq + f32(o) * vec3f(1.7, 9.2, 3.1);
    var n: vec4f;
    if (kind == 3) { n = cells(at); } else { n = wave(at); }
    if (kind == 1) { n = vec4f(1.0 - abs(n.x), -sign(n.x) * n.yzw); }
    if (kind == 2) { n = vec4f(abs(n.x), sign(n.x) * n.yzw); }
    sum += amp * vec4f(n.x, n.yzw * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.0;
  }
  let r = vec4f(sum.x, sum.yzw * c.x) / norm;
  let spread = select(select(2.0, 1.0, kind == 3), 1.25, kind == 0);
  return vec4f(clamp(r.x * spread + select(select(0.0, -1.0, kind == 1), 0.5, kind == 0), 0.0, 1.0), r.yzw * spread);
}`;

const SPOTS = `
struct Spots { x: vec2f, y: vec2f, z: vec2f, w: vec3f, spread: f32 }
fn tiled(p: vec2f) -> vec2f { return vec2f(dot(u.across, vec3f(p, 1.0)), dot(u.up, vec3f(p, 1.0))); }
fn tilted(n: vec3f, p: vec3f, uv: vec2f, tilt: vec3f) -> vec3f {
  let a = cross(dpdy(p), n);
  let b = cross(n, dpdx(p));
  let right = a * dpdx(uv).x + b * dpdy(uv).x;
  let top = a * dpdx(uv).y + b * dpdy(uv).y;
  let long = max(max(dot(right, right), dot(top, top)), 1e-20);
  let way = sign(dot(dpdx(p), a));
  return normalize((right * tilt.x + top * tilt.y) * (way * inverseSqrt(long)) + n * tilt.z);
}`;

/** Where the pictures lie: on the mesh's uvs, or seen from three sides. */
const spotsOf = (where: "uv" | "object" | "world") => (where === "uv" ? `
fn spots(in: SurfaceIn) -> Spots {
  let at = tiled(in.uv);
  return Spots(at, at, at, vec3f(1.0, 0.0, 0.0), max(length(dpdx(at)), length(dpdy(at))));
}` : `
fn spots(in: SurfaceIn) -> Spots {
  let p = ${where === "world" ? "in.world" : "in.local"};
  let n = ${where === "world" ? "in.normal" : "normalize(to_local(in.world + in.normal) - to_local(in.world))"};
  let w = pow(abs(n), vec3f(u.sharpness));
  let s = select(vec3f(-1.0), vec3f(1.0), n >= vec3f(0.0));
  let tiles = max(length(u.across.xy), length(u.up.xy));
  return Spots(tiled(vec2f(-p.z * s.x, p.y)), tiled(vec2f(p.x, -p.z * s.y)), tiled(vec2f(p.x * s.z, p.y)), w / (w.x + w.y + w.z), max(length(dpdx(p)), length(dpdy(p))) * tiles);
}`);

/** The WGSL that does to the surface `s` what a lit material's pictures, noises and light of its own do, and what it reads. */
export function wrappedLook3D(look: WrappedLook3D): { functions: string; body: string; params: readonly string[]; uniforms: NonNullable<ShaderInputs3D["uniforms"]>; textures: Record<string, Texture3D> } {
    const { maps, placement: { projection, size, repeat, offset, rotation, sharpness }, relief, emission, emissionStrength } = resolveLitMaterial3D(look);
    const functions: string[] = [], body: string[] = [], params: string[] = [], uniforms: Record<string, number | number[]> = {}, textures: Record<string, Texture3D> = {};
    const uniform = (name: string, type: string, value: number | number[]) => { params.push(`${name}: ${type}`); uniforms[name] = value; };
    const noise = (name: string, { scale = 4, octaves = 4, seed = 0, noise: kind }: NoiseTexture3D) => {
        if (!functions.includes(NOISE)) functions.push(NOISE);
        uniform(name, "vec4f", [scale, octaves, seed, Math.max(0, KINDS.indexOf(kind))]);
    };
    const uv = projection === "uv" && size === null, given = PICTURES.flatMap((name) => { const texture = maps[name]; return texture && !isNoiseTexture3D(texture) ? [[name, texture] as const] : []; });
    if (given.length > 0) {
        const [sx, sy] = size ? [1 / size[0], 1 / size[1]] : uv ? repeat : [1, 1], a = (rotation * Math.PI) / 180;
        uniform("across", "vec3f", [sx * Math.cos(a), sx * Math.sin(a), offset[0]]);
        uniform("up", "vec3f", [-sy * Math.sin(a), sy * Math.cos(a), offset[1]]);
        if (!uv) uniform("sharpness", "f32", sharpness);
        functions.push(SPOTS, spotsOf(uv ? "uv" : projection === "world" ? "world" : "object"));
        body.push("let spot = spots(in);");
    }
    const read = new Map<Texture3D, string>();
    for (const [name, texture] of given) {
        // One picture may hold occlusion, roughness and metalness.
        const known = read.get(texture);
        if (known) { body.push(`let ${name} = ${known};`); continue; }
        read.set(texture, name);
        const source = resolveTexture3D(texture) as Exclude<ReturnType<typeof resolveTexture3D>, NoiseTexture3D>, down = source.flipY ?? !isDataTexture3D(source), key = `${name}Map`;
        textures[key] = { wrapS: "repeat", wrapT: "repeat", ...source, flipY: false, ...(name === "emission" ? {} : { colorSpace: "linear" as const }) };
        const at = (axis: string) => `sample_${key}_level(${down ? `vec2f(s.${axis}.x, 1.0 - s.${axis}.y)` : `s.${axis}`}, level)`;
        functions.push(`
fn look_${name}(s: Spots) -> ${name === "normal" ? "array<vec4f, 3>" : "vec4f"} {
  let whole = vec2f(size_${key}());
  let level = max(log2(max(s.spread * max(whole.x, whole.y), 1.0)), 0.0);
  return ${name === "normal" ? `array(${["x", "y", "z"].map(at).join(", ")})` : ["x", "y", "z"].map((axis) => `${at(axis)} * s.w.${axis}`).join(" + ")};
}`);
        body.push(`let ${name} = look_${name}(spot);`);
    }
    const has = (name: string) => given.some(([key]) => key === name);
    if (has("normal")) {
        uniform("tilt", "f32", relief.normal);
        body.push(`let still = s.normal;
  s.normal = normalize(${["x", "y", "z"].map((axis, i) => `tilted(still, in.world, spot.${axis}, (normal[${i}].xyz * 2.0 - 1.0) * vec3f(u.tilt, u.tilt, 1.0)) * spot.w.${axis}`).join(" + ")});`);
    } else if (maps.normal) {
        noise("bump", maps.normal as NoiseTexture3D);
        uniform("tilt", "f32", relief.normal * NOISE_BUMP);
        body.push(`let slope = pattern(u.bump, in.local).yzw * u.tilt;
  let steepness = length(slope) * length(dpdx(in.local)) / max(length(dpdx(in.world)), 1e-12);
  if (steepness > 1e-6) { let g = world_normal(slope) * steepness; s.normal = normalize(s.normal - (g - s.normal * dot(s.normal, g))); }`);
    }
    if (has("occlusion")) {
        uniform("hollows", "f32", relief.occlusion);
        // Against its own mean, its last level: photos are as bright as they are with their hollows in them.
        const from = read.get(maps.occlusion as Texture3D)!;
        body.push(`s.color *= mix(1.0, occlusion.r / max(sample_${from}Map_level(vec2f(0.5), 99.0).r, 0.05), u.hollows);`);
    }
    if (has("roughness")) body.push("s.roughness *= roughness.g;");
    else if (maps.roughness) { noise("grain", maps.roughness as NoiseTexture3D); body.push("s.roughness *= pattern(u.grain, in.local).x;"); }
    if (has("metalness")) body.push("s.metalness *= metalness.b;");
    if (emission !== undefined) {
        const [r, g, b] = colorOps.resolve(emission);
        uniform("glow", "vec3f", [r, g, b]);
        uniform("glowStrength", "f32", emissionStrength);
        body.push(`s.emission = to_linear(u.glow) * u.glowStrength${has("emission") ? " * emission.rgb" : ""};`);
    }
    return { functions: functions.join(""), body: body.map((line) => `\n  ${line}`).join(""), params, uniforms, textures };
}
