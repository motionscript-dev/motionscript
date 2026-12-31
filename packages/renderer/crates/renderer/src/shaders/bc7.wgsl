// A level of a picture as BC7 blocks: of mode 6 (one line through RGBA, 16 steps) and mode 5 (a line through RGB and one
// through alpha, 4 steps each), what is nearer to the block.
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> out: array<vec4u>;
@group(0) @binding(2) var<uniform> row: vec4u;

var<private> px: array<vec4f, 16>;
var<private> steps: array<u32, 16>;
var<private> bits: vec4u;
var<private> at: u32;

fn put(v: u32, n: u32) {
    let w = at >> 5u;
    let s = at & 31u;
    bits[w] |= v << s;
    if (s + n > 32u) { bits[w + 1u] |= v >> (32u - s); }
    at += n;
}

fn weight(i: u32, last: u32) -> f32 {
    return floor((f32(i) * 64.0 + f32(last) * 0.5) / f32(last));
}

fn mixed(a: vec4f, b: vec4f, w: f32) -> vec4f {
    return floor((a * (64.0 - w) + b * w + 32.0) / 64.0);
}

struct Line { a: vec4f, b: vec4f }

/// The line the block's texels lie nearest to, looking only at the channels in `only`.
fn line_of(only: vec4f) -> Line {
    var mean = vec4f(0.0);
    for (var i = 0u; i < 16u; i++) { mean += px[i]; }
    mean /= 16.0;
    var m = mat4x4f();
    var axis = vec4f(0.0);
    var far = -1.0;
    for (var i = 0u; i < 16u; i++) {
        let d = (px[i] - mean) * only;
        m[0] += d * d.x; m[1] += d * d.y; m[2] += d * d.z; m[3] += d * d.w;
        let l = dot(d, d);
        if (l > far) { far = l; axis = d; }
    }
    if (far < 1e-3) { return Line(mean, mean); }
    for (var i = 0u; i < 8u; i++) {
        let v = m * axis;
        axis = v / max(max(abs(v.x), abs(v.y)), max(max(abs(v.z), abs(v.w)), 1e-6));
    }
    axis /= max(length(axis), 1e-6);
    var lo = 1e9;
    var hi = -1e9;
    for (var i = 0u; i < 16u; i++) {
        let t = dot((px[i] - mean) * only, axis);
        lo = min(lo, t);
        hi = max(hi, t);
    }
    return Line(clamp(mean + axis * lo, vec4f(0.0), vec4f(255.0)), clamp(mean + axis * hi, vec4f(0.0), vec4f(255.0)));
}

/// Picks each texel's step between `a` and `b`; how far off they are, squared.
fn pick(a: vec4f, b: vec4f, last: u32, only: vec4f) -> f32 {
    let d = (b - a) * only;
    let l = max(dot(d, d), 1e-6);
    var off = 0.0;
    for (var i = 0u; i < 16u; i++) {
        let t = clamp(dot((px[i] - a) * only, d) / l, 0.0, 1.0);
        let s = u32(t * f32(last) + 0.5);
        steps[i] = s;
        let e = (mixed(a, b, weight(s, last)) - px[i]) * only;
        off += dot(e, e);
    }
    return off;
}

/// The ends that lie best for the steps last picked.
fn refit(was: Line, last: u32) -> Line {
    var aa = 0.0; var ab = 0.0; var bb = 0.0;
    var x = vec4f(0.0); var y = vec4f(0.0);
    for (var i = 0u; i < 16u; i++) {
        let w = weight(steps[i], last) / 64.0;
        aa += (1.0 - w) * (1.0 - w); ab += (1.0 - w) * w; bb += w * w;
        x += (1.0 - w) * px[i]; y += w * px[i];
    }
    let det = aa * bb - ab * ab;
    if (abs(det) < 1e-4) { return was; }
    return Line(clamp((bb * x - ab * y) / det, vec4f(0.0), vec4f(255.0)), clamp((aa * y - ab * x) / det, vec4f(0.0), vec4f(255.0)));
}

/// An end as mode 6 can hold it: seven bits a channel and one they share.
fn end6(e: vec4f, solid: bool) -> vec4f {
    let odd = clamp(round((e - 1.0) / 2.0), vec4f(0.0), vec4f(127.0)) * 2.0 + 1.0;
    let even = clamp(round(e / 2.0), vec4f(0.0), vec4f(127.0)) * 2.0;
    return select(even, odd, solid || dot(odd - e, odd - e) <= dot(even - e, even - e));
}

fn end5(e: vec4f) -> vec4f {
    let q = clamp(round(e * 127.0 / 255.0), vec4f(0.0), vec4f(127.0));
    return vec4f(q.rgb * 2.0 + floor(q.rgb / 64.0), round(e.a));
}

struct Fit { a: vec4f, b: vec4f, off: f32, steps: array<u32, 16> }

fn fit(mode6: bool, last: u32, only: vec4f, solid: bool) -> Fit {
    var line = line_of(only);
    var best: Fit;
    best.off = 1e12;
    for (var k = 0u; k < 3u; k++) {
        var a = end5(line.a);
        var b = end5(line.b);
        if (mode6) { a = end6(line.a, solid); b = end6(line.b, solid); }
        let off = pick(a, b, last, only);
        if (off < best.off) { best = Fit(a, b, off, steps); }
        line = refit(line, last);
    }
    return best;
}

/// A mode's first step has no top bit: where it would be set, the ends swap.
fn anchored(f: Fit, last: u32) -> Fit {
    var g = f;
    if (f.steps[0] * 2u > last) {
        g.a = f.b;
        g.b = f.a;
        for (var i = 0u; i < 16u; i++) { g.steps[i] = last - f.steps[i]; }
    }
    return g;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(src);
    if (any(id.xy >= (size + 3u) / 4u)) { return; }
    var low = 255.0;
    for (var i = 0u; i < 16u; i++) {
        let p = min(id.xy * 4u + vec2u(i & 3u, i >> 2u), size - 1u);
        px[i] = round(textureLoad(src, p, 0) * 255.0);
        low = min(low, px[i].a);
    }
    let solid = low == 255.0;
    // In one loop, or a compiler writes the fit out three times over.
    var fits: array<Fit, 3>;
    for (var k = 0u; k < 3u; k++) {
        let last = select(3u, 15u, k == 0u);
        fits[k] = anchored(fit(k == 0u, last, vec4f(vec3f(f32(k < 2u)), f32(k != 1u)), solid), last);
    }
    let all = fits[0];
    let rgb = fits[1];
    let alpha = fits[2];
    if (all.off <= rgb.off + alpha.off) {
        let a = vec4u(all.a);
        let b = vec4u(all.b);
        put(64u, 7u);
        for (var c = 0u; c < 4u; c++) { put(a[c] >> 1u, 7u); put(b[c] >> 1u, 7u); }
        put(a.x & 1u, 1u);
        put(b.x & 1u, 1u);
        for (var i = 0u; i < 16u; i++) { put(all.steps[i], select(4u, 3u, i == 0u)); }
    } else {
        put(32u, 8u);
        let a = vec4u(rgb.a);
        let b = vec4u(rgb.b);
        for (var c = 0u; c < 3u; c++) { put(a[c] >> 1u, 7u); put(b[c] >> 1u, 7u); }
        put(u32(alpha.a.a), 8u);
        put(u32(alpha.b.a), 8u);
        for (var i = 0u; i < 16u; i++) { put(rgb.steps[i], select(2u, 1u, i == 0u)); }
        for (var i = 0u; i < 16u; i++) { put(alpha.steps[i], select(2u, 1u, i == 0u)); }
    }
    out[id.y * row.x + id.x] = bits;
}
