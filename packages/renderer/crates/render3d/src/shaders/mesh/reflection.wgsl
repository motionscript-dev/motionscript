// ─── Transmission (transmission_pars_fragment) ──────────────────────────────

fn w0(a: f32) -> f32 { return (1.0 / 6.0) * (a * (a * (-a + 3.0) - 3.0) + 1.0); }
fn w1(a: f32) -> f32 { return (1.0 / 6.0) * (a * a * (3.0 * a - 6.0) + 4.0); }
fn w2(a: f32) -> f32 { return (1.0 / 6.0) * (a * (a * (-3.0 * a + 3.0) + 3.0) + 1.0); }
fn w3(a: f32) -> f32 { return (1.0 / 6.0) * (a * a * a); }
fn g0(a: f32) -> f32 { return w0(a) + w1(a); }
fn g1(a: f32) -> f32 { return w2(a) + w3(a); }
fn h0(a: f32) -> f32 { return -1.0 + w1(a) / (w0(a) + w1(a)); }
fn h1(a: f32) -> f32 { return 1.0 + w3(a) / (w2(a) + w3(a)); }

fn bicubic(t: texture_2d<f32>, uv0: vec2<f32>, size: vec2<f32>, lod: f32) -> vec4<f32> {
    let texel = 1.0 / size;
    let uv = uv0 * size + 0.5;
    let iuv = floor(uv);
    let fuv = fract(uv);
    let g0x = g0(fuv.x);
    let g1x = g1(fuv.x);
    let h0x = h0(fuv.x);
    let h1x = h1(fuv.x);
    let h0y = h0(fuv.y);
    let h1y = h1(fuv.y);
    let p0 = (vec2<f32>(iuv.x + h0x, iuv.y + h0y) - 0.5) * texel;
    let p1 = (vec2<f32>(iuv.x + h1x, iuv.y + h0y) - 0.5) * texel;
    let p2 = (vec2<f32>(iuv.x + h0x, iuv.y + h1y) - 0.5) * texel;
    let p3 = (vec2<f32>(iuv.x + h1x, iuv.y + h1y) - 0.5) * texel;
    return g0(fuv.y) * (g0x * textureSampleLevel(t, trans_sampler, p0, lod) + g1x * textureSampleLevel(t, trans_sampler, p1, lod))
        + g1(fuv.y) * (g0x * textureSampleLevel(t, trans_sampler, p2, lod) + g1x * textureSampleLevel(t, trans_sampler, p3, lod));
}

// A mipmapped image (the opaque scene, or the mirror's) at a fractional level, smoothed between texels.
fn texture_bicubic(t: texture_2d<f32>, uv: vec2<f32>, lod: f32) -> vec4<f32> {
    let levels = i32(textureNumLevels(t)) - 1;
    let lf = min(i32(floor(lod)), levels);
    let lc = min(i32(ceil(lod)), levels);
    let f_size = vec2<f32>(textureDimensions(t, lf));
    let c_size = vec2<f32>(textureDimensions(t, lc));
    let fs = bicubic(t, uv, f_size, f32(lf));
    let cs = bicubic(t, uv, c_size, f32(lc));
    return mix(fs, cs, fract(lod));
}

// ─── Reflections ────────────────────────────────────────────────────────────

// Off in a pipeline whose frame reflects nothing, which compiles their code out: a software adapter pays for it unrun.
override REFLECTIONS: bool = true;

// In a mirror pass that fades (`frame.reflections.w`), how much of this fragment is kept, by its height off the mirror.
var<private> mirror_keep: f32 = 1.0;

// The mirror's picture at this pixel (a point on the plane is its own reflection, so it lies under the same pixel),
// blurred by roughness through its mips. Premultiplied: alpha is how much is covered, the rest is the environment.
// `bend` shifts it as a normal map tilts the surface.
fn mirror_at(frag: vec2<f32>, bend: vec2<f32>, roughness: f32) -> vec4<f32> {
    let uv = clamp(frag * frame.viewport.zw + bend, vec2<f32>(0.0), vec2<f32>(1.0));
    return texture_bicubic(mirror_tex, uv, log2(max(frame.viewport.x, frame.viewport.y)) * saturate(roughness));
}

// What the environment's `env` along `reflect(-v, n)` gives way to: this surface's mirror, or the traced scene. `tilt`
// is how far the normal leans off the geometry's, in view space, which bends where a mirror is read.
fn reflected(env: vec3<f32>, p: vec3<f32>, frag: vec2<f32>, n: vec3<f32>, v: vec3<f32>, tilt: vec2<f32>, base_roughness: f32, roughness: f32) -> vec3<f32> {
    let mirror = draw.layer1.z;
    if (mirror > 0.0) {
        let seen = mirror_at(frag, vec2<f32>(tilt.x, -tilt.y) * 0.1, base_roughness);
        return mix(env, seen.rgb + env * (1.0 - seen.a), mirror);
    }
    if (frame.reflections.x > 0.0) {
        let traced = trace_reflection(p, reflect(-v, n), v, roughness, frag);
        return mix(env, traced.rgb, traced.a * frame.reflections.z);
    }
    return env;
}

fn screen_of(c: vec4<f32>) -> vec2<f32> {
    return (c.xy / c.w * vec2<f32>(0.5, -0.5) + 0.5) * frame.viewport.xy;
}

// The ray `a + dir * reach * u` (view space) at screen fraction `t`: perspective-correct `u`, and its view distance.
fn ray_at(t: f32, a: vec3<f32>, b: vec3<f32>, ka: f32, kb: f32) -> vec2<f32> {
    let k = mix(ka, kb, t);
    return vec2<f32>(t * kb / k, -mix(a.z * ka, b.z * kb, t) / k);
}

fn scene_distance(s: vec2<f32>) -> f32 {
    return textureLoad(depth_tex, clamp(vec2<i32>(s), vec2<i32>(0), vec2<i32>(frame.viewport.xy) - 1), 0).r;
}

// Screen-space reflection: the reflected ray `r` from `p` marched over the opaque scene's view distance (`depth_tex`,
// reversed-Z already undone) and read from its picture (`trans_tex`), blurred by roughness and how far the ray went.
// Alpha is how far to trust it: none where the ray misses, leaves the picture, turns back toward the camera or the
// surface is too rough for one ray to stand for its lobe.
fn trace_reflection(p: vec3<f32>, r: vec3<f32>, v: vec3<f32>, roughness: f32, frag: vec2<f32>) -> vec4<f32> {
    let rough = 1.0 - smoothstep(0.4, 0.7, roughness);
    let toward = 1.0 - smoothstep(0.25, 0.75, dot(r, v));
    if (rough * toward <= 0.0) {
        return vec4<f32>(0.0);
    }
    let a = (frame.view * vec4<f32>(p, 1.0)).xyz;
    let dir = (frame.view * vec4<f32>(r, 0.0)).xyz;
    var reach = frame.reflections.x;
    if (frame.camera.w < 0.5 && dir.z > 0.0) {
        // The infinite far plane takes any length away from the camera; toward it, stop short of the lens.
        reach = min(reach, -a.z * 0.9 / dir.z);
    }
    let b = a + dir * reach;
    let ca = frame.proj * vec4<f32>(a, 1.0);
    let cb = frame.proj * vec4<f32>(b, 1.0);
    let ka = 1.0 / ca.w;
    let kb = 1.0 / cb.w;
    let sa = screen_of(ca);
    let d = screen_of(cb) - sa;
    // Only the stretch of the line on the picture.
    var t_end = 1.0;
    let size = frame.viewport.xy;
    if (d.x > 0.0) { t_end = min(t_end, (size.x - sa.x) / d.x); } else if (d.x < 0.0) { t_end = min(t_end, -sa.x / d.x); }
    if (d.y > 0.0) { t_end = min(t_end, (size.y - sa.y) / d.y); } else if (d.y < 0.0) { t_end = min(t_end, -sa.y / d.y); }
    let pixels = length(d) * t_end;
    if (pixels < 2.0) {
        return vec4<f32>(0.0);
    }
    let steps = clamp(pixels * 0.5, 12.0, 64.0);
    // A step's worth of jitter, and a start two pixels out so the surface doesn't find itself.
    let start = 2.0 / pixels * t_end;
    let jitter = interleaved_gradient_noise(frag);
    let thickness = frame.reflections.y;
    var prev = start;
    var prev_depth = ray_at(start, a, b, ka, kb).y;
    var hit = -1.0;
    for (var i = 0.0; i < 64.0; i = i + 1.0) {
        if (i >= steps) {
            break;
        }
        let t = mix(start, t_end, (i + jitter) / steps);
        let q = ray_at(t, a, b, ka, kb);
        let behind = q.y - scene_distance(sa + d * t);
        if (behind > 0.0 && behind < max(thickness, q.y - prev_depth)) {
            hit = t;
            break;
        }
        prev = t;
        prev_depth = q.y;
    }
    if (hit < 0.0) {
        return vec4<f32>(0.0);
    }
    var lo = prev;
    var hi = hit;
    for (var j = 0; j < 5; j = j + 1) {
        let mid = (lo + hi) * 0.5;
        if (ray_at(mid, a, b, ka, kb).y > scene_distance(sa + d * mid)) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let landed = ray_at(hi, a, b, ka, kb);
    let uv = (sa + d * hi) * frame.viewport.zw;
    // The lobe's width where the ray lands, in pixels: how far the picture is blurred.
    let spread = reach * landed.x * roughness * roughness * 1.5;
    let px = spread * frame.proj[1][1] * 0.5 * size.y / select(max(landed.y, 1e-4), 1.0, frame.camera.w > 0.5);
    let c = texture_bicubic(trans_tex, uv, log2(max(px, 1.0)));
    let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    let trust = smoothstep(0.0, 0.08, edge) * (1.0 - smoothstep(0.8, 1.0, landed.x)) * rough * toward * saturate(c.a * 2.0);
    return vec4<f32>(c.rgb / max(c.a, 1e-3), trust);
}
