// The lines of a drawing: where an object ends, and where one folds.

struct LineU {
    // half the width (texels), texels per pixel, above 0: its edge is hard, the first of its kind's two bits
    a: vec4<f32>,
    color: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: LineU;
// Which way what is there faces and whose it is (`seen.part.txt`), how near it is, and how near what has no lines of its own is.
@group(0) @binding(1) var seen: texture_2d<f32>;
@group(0) @binding(2) var near: texture_2d<f32>;
@group(0) @binding(3) var before: texture_2d<f32>;
@group(0) @binding(4) var marks: texture_2d<f32>;

// A fold is at least 30 degrees from one texel to the next: a round thing turns less but for at its very rim.
const FOLD: f32 = 0.866;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

struct There {
    n: vec3<f32>,
    object: f32,
    near: f32,
    hidden: bool,
};

fn there(at: vec2<i32>) -> There {
    let p = min(at, vec2<i32>(textureDimensions(seen)) - 1);
    let s = textureLoad(seen, p, 0);
    let up = 1.0 - abs(s.x) - abs(s.y);
    let n = normalize(vec3<f32>(s.xy - saturate(-up) * select(vec2<f32>(-1.0), vec2<f32>(1.0), s.xy >= vec2<f32>(0.0)), up));
    let d = textureLoad(near, p, 0).r;
    let other = textureLoad(before, min(p, vec2<i32>(textureDimensions(before)) - 1), 0).r;
    return There(n, s.z, d, s.z != 0.0 && other > d);
}

// Between a texel and the next: 1 an edge, 4 a fold.
fn between(a: There, b: There) -> u32 {
    if (a.object != b.object) {
        // The line is the nearer one's.
        let front = b.object == 0.0 || (a.object != 0.0 && a.near >= b.near);
        return select(1u, 0u, select(b.hidden, a.hidden, front));
    }
    return select(0u, 4u, a.object != 0.0 && !a.hidden && !b.hidden && dot(a.n, b.n) < FOLD);
}

// 1, 2: an edge to the next on the right, below; 4, 8: a fold; 16: something without lines is in front.
@fragment
fn fs_lines(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let p = vec2<i32>(pos.xy);
    let here = there(p);
    let bits = between(here, there(p + vec2<i32>(1, 0))) | (between(here, there(p + vec2<i32>(0, 1))) << 1u) | select(0u, 16u, here.hidden);
    return vec4<f32>(f32(bits) / 255.0);
}

fn marked(p: vec2<i32>) -> u32 {
    let size = vec2<i32>(textureDimensions(marks));
    if (any(p < vec2<i32>(0)) || any(p >= size)) {
        return 0u;
    }
    return u32(round(textureLoad(marks, p, 0).r * 255.0));
}

@fragment
fn fs_line(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let half_width = u.a.x;
    let k = i32(u.a.y);
    let hard = u.a.z > 0.0;
    let kind = u32(u.a.w);
    let reach = i32(ceil(half_width + 0.5));
    var covered = 0.0;
    for (var s = 0; s < k * k; s++) {
        let p = vec2<i32>(pos.xy) * k + vec2<i32>(s % k, s / k);
        if ((marked(p) & 16u) != 0u) {
            continue;
        }
        var nearest = 1e6;
        for (var y = -reach; y <= reach; y++) {
            for (var x = -reach; x <= reach; x++) {
                let m = marked(p + vec2<i32>(x, y)) >> kind;
                if ((m & 3u) == 0u) {
                    continue;
                }
                let at = vec2<f32>(f32(x), f32(y));
                // A line an odd number of pixels wide can't be even about an edge: one side has the pixel over.
                if ((m & 1u) != 0u) {
                    nearest = min(nearest, length(at + vec2<f32>(0.5, 0.0)) + select(0.0, 0.01, hard && x < 0));
                }
                if ((m & 2u) != 0u) {
                    nearest = min(nearest, length(at + vec2<f32>(0.0, 0.5)) + select(0.0, 0.01, hard && y < 0));
                }
            }
        }
        let much = saturate(half_width - nearest + 0.5);
        covered += select(much, step(0.4999, much), hard);
    }
    let alpha = covered / f32(k * k) * u.color.a;
    return vec4<f32>(u.color.rgb * alpha, alpha);
}
