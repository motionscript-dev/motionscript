// ─── Reflections ────────────────────────────────────────────────────────────

// Off in a pipeline whose frame reflects nothing, which compiles their code out: a software adapter pays for it unrun.
override REFLECTIONS: bool;

// The mirror's picture at this pixel (a point on the plane is its own reflection, so it lies under the same pixel),
// blurred by roughness through its mips. Premultiplied: alpha is how much is covered, the rest is the environment.
// `bend` shifts it as a normal map tilts the surface.
fn mirror_at(frag: vec2<f32>, bend: vec2<f32>, roughness: f32) -> vec4<f32> {
    let uv = clamp(frag * frame.viewport.zw + bend, vec2<f32>(0.0), vec2<f32>(1.0));
    return layer_bicubic(frame.places.y, uv, log2(max(frame.viewport.x, frame.viewport.y)) * saturate(roughness));
}

// How rough a surface is where rays begin to say less of what it reflects, and where they say nothing: as in reflected.wgsl.
const RAYS_FADE: f32 = 0.35;
const RAYS_END: f32 = 0.5;

// How much of what is reflected here rays said, the environment where they met nothing with it.
var<private> reflection_told: f32 = 0.0;

// The scene along `reflect(-v, n)`, premultiplied by how much of the environment it takes the place of: this surface's
// mirror, or what a ray finds. `tilt` is how far the normal leans off the geometry's, in view space, which bends where a
// mirror is read.
fn reflected(p: vec3<f32>, frag: vec2<f32>, n: vec3<f32>, v: vec3<f32>, tilt: vec2<f32>, base_roughness: f32, roughness: f32) -> vec4<f32> {
    let mirror = draw.layer1.z;
    if (mirror > 0.0) {
        return mirror_at(frag, vec2<f32>(tilt.x, -tilt.y) * 0.1, base_roughness) * mirror;
    }
    let layer = select(frame.rays.z, frame.glass.y, GLASSY);
    if (layer > 0.0 && has(F_FACING)) {
        // As rough as this, light comes from so wide around that the light at the surface says it as well.
        let told = 1.0 - smoothstep(RAYS_FADE, RAYS_END, base_roughness);
        reflection_told = told * frame.reflections.z;
        return textureLoad(layers, vec2<i32>(frag), i32(layer) - 1, 0) * reflection_told;
    }
    if (frame.reflections.x > 0.0) {
        let traced = trace_reflection(p, reflect(-v, n), v, roughness, frag);
        return vec4<f32>(traced.rgb, 1.0) * (traced.a * frame.reflections.z);
    }
    return vec4<f32>(0.0);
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
// reversed-Z already undone) and read from its picture (the capture layer), blurred by roughness and how far the ray went.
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
    let c = layer_bicubic(frame.places.z, uv, log2(max(px, 1.0)));
    let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    let trust = smoothstep(0.0, 0.08, edge) * (1.0 - smoothstep(0.8, 1.0, landed.x)) * rough * toward * saturate(c.a * 2.0);
    return vec4<f32>(c.rgb / max(c.a, 1e-3), trust);
}
