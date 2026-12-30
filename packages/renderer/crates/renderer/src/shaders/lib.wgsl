// The shared library every user shader may call. Each function is added only when the author's code mentions it and
// declares no such name, with the private functions (ms_lib_*) it needs. `//!` lines mark a block: its public name,
// then the blocks it builds on. An author's own `noise` never changes another block: blocks call only ms_lib_*.

//! ms_lib_exact
fn ms_lib_exact(v: f32) -> f32 {
    // The value as it is, rounded to 32 bits. A driver may run a multiply and the add beside it as one step with more
    // digits, or multiply out `(i + 1) * k`, and a hash turns the last digit into another number altogether: noise then
    // differs from card to card (NVIDIA's do this), and from `noise` in code (core `util/noise.ts`). No compiler sees
    // through a comparison of the bits, which are never above those of the lowest finite number. What goes into a hash
    // and what comes out are guarded too, or the caller's sums are folded in. The e2e scene `noise-agrees` checks it.
    return bitcast<f32>(min(bitcast<u32>(v), 0xff7fffffu));
}
fn ms_lib_exact3(v: vec3f) -> vec3f { return bitcast<vec3f>(min(bitcast<vec3u>(v), vec3u(0xff7fffffu))); }
fn ms_lib_exact4(v: vec4f) -> vec4f { return bitcast<vec4f>(min(bitcast<vec4u>(v), vec4u(0xff7fffffu))); }
fn ms_lib_mix_hash(p: vec3f, r: vec3f) -> f32 {
    let m = ms_lib_exact3(p * r);
    let q = ms_lib_exact3(p + (ms_lib_exact(m.x + m.y) + m.z));
    return ms_lib_exact(fract(ms_lib_exact(ms_lib_exact(q.x + q.y) * q.z)));
}

//! hash ms_lib_exact
fn ms_lib_hash(p: vec2f) -> f32 {
    let q = fract(ms_lib_exact3(ms_lib_exact3(p.xyx) * 0.1031));
    return ms_lib_mix_hash(q, ms_lib_exact3(q.yzx + 33.33));
}
fn hash(p: vec2f) -> f32 { return ms_lib_hash(p); }

//! hash3 ms_lib_exact
fn ms_lib_hash3(p: vec3f) -> f32 {
    let q = fract(ms_lib_exact3(ms_lib_exact3(p) * 0.1031));
    return ms_lib_mix_hash(q, ms_lib_exact3(q.zyx + 31.32));
}
fn hash3(p: vec3f) -> f32 { return ms_lib_hash3(p); }

//! noise hash
fn ms_lib_noise(p: vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let a = ms_lib_hash(i);
    let b = ms_lib_hash(i + vec2f(1.0, 0.0));
    let c = ms_lib_hash(i + vec2f(0.0, 1.0));
    let d = ms_lib_hash(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
fn noise(p: vec2f) -> f32 { return ms_lib_noise(p); }

//! noise3 hash3
fn ms_lib_noise3(p: vec3f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let e = vec2f(0.0, 1.0);
    let x00 = mix(ms_lib_hash3(i + e.xxx), ms_lib_hash3(i + e.yxx), w.x);
    let x10 = mix(ms_lib_hash3(i + e.xyx), ms_lib_hash3(i + e.yyx), w.x);
    let x01 = mix(ms_lib_hash3(i + e.xxy), ms_lib_hash3(i + e.yxy), w.x);
    let x11 = mix(ms_lib_hash3(i + e.xyy), ms_lib_hash3(i + e.yyy), w.x);
    return mix(mix(x00, x10, w.y), mix(x01, x11, w.y), w.z);
}
fn noise3(p: vec3f) -> f32 { return ms_lib_noise3(p); }

//! fbm noise ms_lib_exact
fn ms_lib_fbm(p0: vec2f) -> f32 {
    var p = p0;
    var sum = 0.0;
    var amp = 0.5;
    for (var i = 0; i < 5; i++) {
        sum += amp * ms_lib_noise(p);
        let m = ms_lib_exact4(vec4f(p * 1.6, p * 1.2));
        p = vec2f(m.x - m.w, m.z + m.y);
        amp *= 0.5;
    }
    return sum;
}
fn fbm(p: vec2f) -> f32 { return ms_lib_fbm(p); }

//! fbm3 noise3 ms_lib_exact
fn ms_lib_fbm3(p0: vec3f) -> f32 {
    var p = p0;
    var sum = 0.0;
    var amp = 0.5;
    for (var i = 0; i < 5; i++) {
        sum += amp * ms_lib_noise3(p);
        p = ms_lib_exact3(p.zxy * 2.03) + vec3f(17.1, 9.2, 3.7);
        amp *= 0.5;
    }
    return sum;
}
fn fbm3(p: vec3f) -> f32 { return ms_lib_fbm3(p); }

//! curl noise3
fn ms_lib_curl_field(p: vec3f) -> vec3f {
    return vec3f(ms_lib_noise3(p), ms_lib_noise3(p + vec3f(31.4, 17.9, 5.3)), ms_lib_noise3(p + vec3f(11.7, 43.1, 29.6)));
}
fn ms_lib_curl(p: vec3f) -> vec3f {
    let e = 0.05;
    let x = ms_lib_curl_field(p + vec3f(e, 0.0, 0.0)) - ms_lib_curl_field(p - vec3f(e, 0.0, 0.0));
    let y = ms_lib_curl_field(p + vec3f(0.0, e, 0.0)) - ms_lib_curl_field(p - vec3f(0.0, e, 0.0));
    let z = ms_lib_curl_field(p + vec3f(0.0, 0.0, e)) - ms_lib_curl_field(p - vec3f(0.0, 0.0, e));
    return vec3f(y.z - z.y, z.x - x.z, x.y - y.x) / (2.0 * e);
}
fn curl(p: vec3f) -> vec3f { return ms_lib_curl(p); }

//! voronoi hash
fn ms_lib_voronoi(p: vec2f) -> vec2f {
    let cell = floor(p);
    var best = vec2f(8.0, 8.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let at = cell + vec2f(f32(x), f32(y));
            let seed = vec2f(ms_lib_hash(at), ms_lib_hash(at + vec2f(57.3, 113.1)));
            let d = distance(p, at + seed);
            if (d < best.x) {
                best = vec2f(d, best.x);
            } else if (d < best.y) {
                best.y = d;
            }
        }
    }
    return best;
}
fn voronoi(p: vec2f) -> vec2f { return ms_lib_voronoi(p); }

//! fresnel
fn fresnel(cos_theta: f32, f0: f32) -> f32 {
    return f0 + (1.0 - f0) * pow(1.0 - clamp(cos_theta, 0.0, 1.0), 5.0);
}

//! rotate
fn rotate(p: vec2f, angle: f32) -> vec2f {
    let c = cos(angle);
    let s = sin(angle);
    return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

//! palette
fn palette(t: f32, a: vec3f, b: vec3f, c: vec3f, d: vec3f) -> vec3f {
    return a + b * cos(6.2831853 * (c * t + d));
}

//! to_linear
fn to_linear(c: vec3f) -> vec3f {
    let x = max(c, vec3f(0.0));
    return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}

//! to_srgb
fn to_srgb(c: vec3f) -> vec3f {
    let x = max(c, vec3f(0.0));
    return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}

//! sd_sphere
fn sd_sphere(p: vec3f, radius: f32) -> f32 { return length(p) - radius; }

//! sd_box
fn sd_box(p: vec3f, size: vec3f) -> f32 {
    let q = abs(p) - size;
    return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

//! smin
fn smin(a: f32, b: f32, k: f32) -> f32 {
    let h = max(k - abs(a - b), 0.0) / max(k, 1e-6);
    return min(a, b) - h * h * k * 0.25;
}
