// The post passes that read depth or object ids beside the picture: ambient occlusion, depth of field, outlines.

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> Out {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var o: Out;
    o.pos = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    o.uv = uv;
    return o;
}

struct PostU {
    // proj[0][0], proj[1][1], orthographic, the far distance
    lens: vec4<f32>,
    // width, height
    size: vec4<f32>,
    // ssao: radius, intensity. dof: focus, aperture, widest blur (px). outline: half thickness (id texels), id texels per pixel.
    a: vec4<f32>,
    // outline: the colour
    b: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: PostU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var src_sampler: sampler;
// view distance, or object ids
@group(0) @binding(3) var data: texture_2d<f32>;

const TAU: f32 = 6.283185307179586;
const GOLDEN: f32 = 2.399963229728653;

fn at(p: vec2<i32>) -> f32 {
    return textureLoad(data, clamp(p, vec2<i32>(0), vec2<i32>(textureDimensions(data)) - 1), 0).r;
}

fn view_pos(pixel: vec2<f32>, d: f32) -> vec3<f32> {
    let ndc = vec2<f32>(pixel.x / u.size.x * 2.0 - 1.0, 1.0 - pixel.y / u.size.y * 2.0);
    return vec3<f32>(ndc / u.lens.xy * select(d, 1.0, u.lens.z > 0.5), -d);
}

fn pos_at(p: vec2<i32>) -> vec3<f32> {
    return view_pos(vec2<f32>(p) + 0.5, at(p));
}

// Jimenez's interleaved gradient noise: a steady pattern the 4x4 blur that follows averages out.
fn pattern(p: vec2<f32>) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// How open each point is (r), and its distance (g).
@fragment
fn fs_ssao(o: Out) -> @location(0) vec4<f32> {
    let p = vec2<i32>(o.pos.xy);
    let d = at(p);
    if (d > u.lens.w * 0.99) {
        return vec4<f32>(1.0, d, 0.0, 1.0);
    }
    let c = pos_at(p);
    let l = pos_at(p - vec2<i32>(1, 0));
    let r = pos_at(p + vec2<i32>(1, 0));
    let t = pos_at(p - vec2<i32>(0, 1));
    let b = pos_at(p + vec2<i32>(0, 1));
    // The neighbours nearer in depth lie on the same surface.
    let dx = select(c - l, r - c, abs(r.z - c.z) < abs(c.z - l.z));
    let dy = select(c - b, t - c, abs(t.z - c.z) < abs(c.z - b.z));
    let n = normalize(cross(dx, dy));
    let radius = u.a.x;
    let spread = radius * u.lens.y * u.size.y * 0.5 / select(d, 1.0, u.lens.z > 0.5);
    if (spread < 1.0) {
        return vec4<f32>(1.0, d, 0.0, 1.0);
    }
    let reach = min(spread, u.size.y * 0.25);
    let turn = pattern(floor(o.pos.xy)) * TAU;
    var sum = 0.0;
    for (var i = 0u; i < 24u; i = i + 1u) {
        let k = (f32(i) + 0.5) / 24.0;
        let a = f32(i) * GOLDEN + turn;
        let q = pos_at(vec2<i32>(o.pos.xy + vec2<f32>(cos(a), sin(a)) * reach * k));
        let v = q - c;
        let vv = dot(v, v);
        let facing = dot(v, n) / sqrt(max(vv, 1e-12));
        sum = sum + max(facing - 0.08, 0.0) * max(1.0 - vv / (radius * radius), 0.0);
    }
    return vec4<f32>(max(1.0 - u.a.y * 2.0 * sum / 24.0, 0.0), d, 0.0, 1.0);
}

// The occlusion in `src`, blurred; the blend multiplies it onto the picture.
@fragment
fn fs_ssao_blur(o: Out) -> @location(0) vec4<f32> {
    let p = vec2<i32>(o.pos.xy);
    let edge = vec2<i32>(textureDimensions(src)) - 1;
    let here = textureLoad(src, p, 0);
    var sum = 0.0;
    var weight = 0.0;
    for (var y = -2; y < 2; y = y + 1) {
        for (var x = -2; x < 2; x = x + 1) {
            let s = textureLoad(src, clamp(p + vec2<i32>(x, y), vec2<i32>(0), edge), 0);
            let w = max(1.0 - abs(s.g - here.g) / (0.03 * here.g + 1e-3), 0.0) + 1e-4;
            sum = sum + s.r * w;
            weight = weight + w;
        }
    }
    let open = sum / weight;
    return vec4<f32>(open, open, open, 1.0);
}

// How wide a point at `d` blurs, in pixels.
fn blur_of(d: f32) -> f32 {
    return min(u.a.y * abs(d - u.a.x) / max(d, 1e-4) * u.size.y, u.a.z);
}

// Gathers over a disc (Gustafsson): a point counts where its own blur reaches here, and one behind never spreads over
// something sharper in front of it.
@fragment
fn fs_dof(o: Out) -> @location(0) vec4<f32> {
    let d = at(vec2<i32>(o.pos.xy));
    let own = blur_of(d);
    var color = textureSampleLevel(src, src_sampler, o.uv, 0.0);
    var total = 1.0;
    let widest = u.a.z;
    if (widest < 0.5) {
        return color;
    }
    let count = 160.0;
    for (var i = 1.0; i <= count; i = i + 1.0) {
        let r = sqrt(i / count) * widest;
        let a = i * GOLDEN;
        let q = o.pos.xy + vec2<f32>(cos(a), sin(a)) * r;
        let qd = at(vec2<i32>(q));
        var size = blur_of(qd);
        if (qd > d) {
            size = min(size, own * 2.0);
        }
        let reaches = smoothstep(r - 0.5, r + 0.5, size);
        color = color + mix(color / total, textureSampleLevel(src, src_sampler, q / u.size.xy, 0.0), reaches);
        total = total + 1.0;
    }
    return color / total;
}

// A line where two objects' ids meet, over the finished picture.
@fragment
fn fs_outline(o: Out) -> @location(0) vec4<f32> {
    let k = i32(u.a.y);
    let half_width = u.a.x;
    let reach = i32(ceil(half_width + 0.5));
    let origin = vec2<i32>(o.pos.xy) * k;
    var covered = 0.0;
    for (var sy = 0; sy < k; sy = sy + 1) {
        for (var sx = 0; sx < k; sx = sx + 1) {
            let p = origin + vec2<i32>(sx, sy);
            let id = at(p);
            var nearest = 1e6;
            for (var y = -reach; y <= reach; y = y + 1) {
                for (var x = -reach; x <= reach; x = x + 1) {
                    if (at(p + vec2<i32>(x, y)) != id) {
                        nearest = min(nearest, f32(x * x + y * y));
                    }
                }
            }
            covered = covered + saturate(half_width - sqrt(nearest) + 1.0);
        }
    }
    let alpha = covered / f32(k * k) * u.b.a;
    return vec4<f32>(u.b.rgb * alpha, alpha);
}
