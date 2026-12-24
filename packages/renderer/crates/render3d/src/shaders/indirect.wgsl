// The indirect layer: how much of its surroundings each opaque point sees (alpha), and what they bounce onto it (rgb,
// nothing yet). Drawn at half size into level 1, then brought up to level 0 along the edges of the full-size depth.

struct IndirectU {
    // proj[0][0], proj[1][1], orthographic, the distance nothing is past
    lens: vec4<f32>,
    // width, height, and where the picture's centre lies off the lens's (normalized)
    size: vec4<f32>,
    // radius, intensity
    a: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: IndirectU;
// View distance and view normal; for the second pass, level 1 in the normal's place.
@group(0) @binding(1) var distance_tex: texture_2d<f32>;
@group(0) @binding(2) var normal_tex: texture_2d<f32>;
@group(0) @binding(3) var linear_sampler: sampler;

const TAU: f32 = 6.283185307179586;
const GOLDEN: f32 = 2.399963229728653;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

fn distance_at(p: vec2<i32>) -> f32 {
    return textureLoad(distance_tex, clamp(p, vec2<i32>(0), vec2<i32>(u.size.xy) - 1), 0).r;
}

// The view-space point a pixel shows.
fn position_at(p: vec2<i32>, d: f32) -> vec3<f32> {
    let at = clamp(vec2<f32>(p) + 0.5, vec2<f32>(0.5), u.size.xy - 0.5);
    let ndc = vec2<f32>(at.x / u.size.x * 2.0 - 1.0, 1.0 - at.y / u.size.y * 2.0);
    return vec3<f32>((ndc + u.size.zw) / u.lens.xy * select(d, 1.0, u.lens.z > 0.5), -d);
}

// Jimenez's interleaved gradient noise: a steady pattern the 4x4 gather that follows averages out.
fn pattern(p: vec2<f32>) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// Level 1: visibility in alpha, view distance in red for the pass that follows.
@fragment
fn fs_occlusion(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let p = vec2<i32>(pos.xy) * 2;
    let d = distance_at(p);
    if (d > u.lens.w * 0.99) {
        return vec4<f32>(d, 0.0, 0.0, 1.0);
    }
    let c = position_at(p, d);
    let n = normalize(textureLoad(normal_tex, p, 0).xyz * 2.0 - 1.0);
    let radius = u.a.x;
    let spread = radius * u.lens.y * u.size.y * 0.5 / select(d, 1.0, u.lens.z > 0.5);
    if (spread < 1.0) {
        return vec4<f32>(d, 0.0, 0.0, 1.0);
    }
    let reach = min(spread, u.size.y * 0.25);
    let turn = pattern(floor(pos.xy)) * TAU;
    var sum = 0.0;
    for (var i = 0u; i < 24u; i = i + 1u) {
        let k = (f32(i) + 0.5) / 24.0;
        let a = f32(i) * GOLDEN + turn;
        let s = p + vec2<i32>(vec2<f32>(cos(a), sin(a)) * reach * k);
        let v = position_at(s, distance_at(s)) - c;
        let vv = dot(v, v);
        // The point itself is only rounding away, in any direction.
        let facing = dot(v, n) / sqrt(max(vv, radius * radius * 1e-6));
        sum = sum + max(facing - 0.08, 0.0) * max(1.0 - vv / (radius * radius), 0.0);
    }
    return vec4<f32>(d, 0.0, 0.0, max(1.0 - u.a.y * 2.0 * sum / 24.0, 0.0));
}

// Level 0: the sixteen half-size points around a pixel, by how near they lie to it in depth.
@fragment
fn fs_upsample(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let d = distance_at(vec2<i32>(pos.xy));
    if (d > u.lens.w * 0.99) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let texel = 1.0 / vec2<f32>(textureDimensions(normal_tex));
    let at = round(pos.xy * 0.5);
    let scale = 1.0 / (0.03 * d + 1e-3);
    var sum = 0.0;
    var weight = 0.0;
    for (var i = 0u; i < 4u; i = i + 1u) {
        let uv = (at + vec2<f32>(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0) * texel;
        let w = max(1.0 - abs(textureGather(0, normal_tex, linear_sampler, uv) - d) * scale, vec4<f32>(0.0)) + 1e-4;
        sum = sum + dot(textureGather(3, normal_tex, linear_sampler, uv), w);
        weight = weight + dot(w, vec4<f32>(1.0));
    }
    return vec4<f32>(0.0, 0.0, 0.0, sum / weight);
}
