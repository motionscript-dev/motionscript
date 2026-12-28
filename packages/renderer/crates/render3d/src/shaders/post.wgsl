// The effects that read depth or object ids beside the picture: depth of field, outlines.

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
    // width, height
    size: vec4<f32>,
    // dof: focus, blur for each |d - focus| / d as a share of the height, widest blur (px). outline: half thickness (id texels), id texels per pixel.
    a: vec4<f32>,
    // outline, mark: the colour
    b: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: PostU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var src_sampler: sampler;
// view distance, object ids, or how much of a mark there is
@group(0) @binding(3) var data: texture_2d<f32>;

const GOLDEN: f32 = 2.399963229728653;

fn at(p: vec2<i32>) -> f32 {
    return textureLoad(data, clamp(p, vec2<i32>(0), vec2<i32>(textureDimensions(data)) - 1), 0).r;
}

// How wide a point at `d` blurs, in pixels.
fn blur_of(d: f32) -> f32 {
    return min(u.a.y * abs(d - u.a.x) / max(d, 1e-4) * u.size.y, u.a.z);
}

// How far from here a blur that touches this pixel can come from, found with a few looks around: too far only costs
// samples that a nearer one would have made denser.
fn widest_near(p: vec2<f32>, own: f32) -> f32 {
    var widest = own;
    for (var i = 1.0; i <= 24.0; i = i + 1.0) {
        let r = sqrt(i / 24.0) * u.a.z;
        let size = blur_of(at(vec2<i32>(p + vec2<f32>(cos(i * GOLDEN), sin(i * GOLDEN)) * r)));
        if (size * 1.5 + 2.0 >= r) {
            widest = max(widest, size);
        }
    }
    return widest;
}

// Gathers over a disc (Gustafsson): a point counts where its own blur reaches here, and one behind never spreads over
// something sharper in front of it.
fn gathered(o: Out, share: f32, most: f32) -> vec4<f32> {
    let d = at(vec2<i32>(o.pos.xy));
    let own = blur_of(d);
    var color = textureSampleLevel(src, src_sampler, o.uv, 0.0);
    let widest = widest_near(o.pos.xy, own) * share;
    if (widest < 0.5) {
        return color;
    }
    // One for each pixel of a small blur, and no more than `most` of a large one.
    let count = ceil(min(widest * widest * 3.0 + 4.0, most));
    var total = 1.0;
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

@fragment
fn fs_dof(o: Out) -> @location(0) vec4<f32> {
    return gathered(o, 1.0, 64.0);
}

// Once more over what lies between two samples of the first, or a small bright thing shows as a disc of dots.
@fragment
fn fs_dof_fill(o: Out) -> @location(0) vec4<f32> {
    return gathered(o, 0.15, 16.0);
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

// The place of a material, tinted, over the finished picture.
@fragment
fn fs_mark(o: Out) -> @location(0) vec4<f32> {
    let alpha = at(vec2<i32>(o.pos.xy)) * u.b.a;
    return vec4<f32>(u.b.rgb * alpha, alpha);
}
