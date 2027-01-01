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
    // width, height; around: how much of the line is left behind something
    size: vec4<f32>,
    // dof: focus, blur for each |d - focus| / d as a share of the height, widest blur (px). outline: half thickness (id texels), id texels per pixel, above 0: its edge is hard. around: width (px), how dark its edge is.
    a: vec4<f32>,
    // air: how far it goes, then proj[2][2], proj[3][2], 1 when orthographic
    // outline, mark, around: the colour
    b: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: PostU;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var src_sampler: sampler;
// view distance, object ids, how much of a mark there is, or what of a thing nothing hides (and its grid)
@group(0) @binding(3) var data: texture_2d<f32>;

// what the scene was drawn with, for the air
@group(0) @binding(4) var depth: texture_depth_multisampled_2d;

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
    let hard = u.a.z > 0.0;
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
                    let other = at(p + vec2<i32>(x, y));
                    if (other != id) {
                        // A line an odd number of pixels wide can't be even about an edge: one side has the pixel over.
                        let over = select(0.0, 0.01, hard && other > id);
                        nearest = min(nearest, f32(x * x + y * y) + over);
                    }
                }
            }
            let much = saturate(half_width - sqrt(nearest) + 1.0);
            covered = covered + select(much, step(0.4999, much), hard);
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

// How much of the thing is at `p`, where there is a picture.
fn whole(p: vec2<i32>) -> f32 {
    return textureLoad(src, p, 0).r;
}

// A line round a thing, outside its shape, and along the picture's edge where the shape goes on past it; fainter and
// thinner where something stands in front. Its grid, where it shows.
@fragment
fn fs_around(o: Out) -> @location(0) vec4<f32> {
    let p = vec2<i32>(o.pos.xy);
    let size = vec2<i32>(textureDimensions(src));
    let own = whole(p);
    let reach = i32(ceil(u.a.x + 1.5));
    // How far the shape is, and how much of what is near of it shows.
    var near = 0.5 - own + select(0.0, 1e6, own == 0.0);
    var there = own;
    var shows = textureLoad(data, p, 0).r;
    for (var y = -reach; y <= reach; y = y + 1) {
        for (var x = -reach; x <= reach; x = x + 1) {
            let q = p + vec2<i32>(x, y);
            if ((x == 0 && y == 0) || any(q < vec2<i32>(0)) || any(q >= size)) {
                continue;
            }
            let c = whole(q);
            if (c == 0.0) {
                continue;
            }
            let away = length(vec2<f32>(f32(x), f32(y)));
            near = min(near, away + 0.5 - c);
            // The nearest of it decides.
            let weight = exp(-2.0 * away);
            there = there + c * weight;
            shows = shows + textureLoad(data, q, 0).r * weight;
        }
    }
    let seen = saturate(shows / max(there, 1e-6));
    let width = u.a.x * mix(0.6, 1.0, seen);
    let edge = min(o.pos.xy, u.size.xy - o.pos.xy);
    let rim = own * saturate(width - min(edge.x, edge.y) + 0.5);
    let line = max(saturate(near + 0.5) * saturate(width - near + 0.5), rim);
    let dark = max(saturate(near + 0.5) * saturate(width - near + 1.5), own * saturate(width - min(edge.x, edge.y) + 1.5));
    let left = u.b.a * mix(u.size.z, 1.0, seen);
    let alpha = max(line * left, textureLoad(data, p, 0).g * 0.75 * u.b.a);
    let under = dark * u.a.y * left * (1.0 - alpha);
    return vec4<f32>(u.b.rgb * alpha, alpha + under);
}

fn nearness(d: f32) -> f32 {
    return 1.0 / max(min(d, u.a.x), 1e-4);
}

fn near_by(p: vec2<i32>) -> f32 {
    return nearness(at(p));
}

fn sample_near(p: vec2<i32>, i: i32) -> f32 {
    let z = textureLoad(depth, p, i);
    return nearness(select(select(u.a.z / max(z + u.a.y, 1e-9), (u.a.z - z) / u.a.y, u.a.w > 0.5), u.a.x, z <= 0.0));
}

fn air_at(p: vec2<i32>) -> vec4<f32> {
    return textureLoad(src, clamp(p, vec2<i32>(0), vec2<i32>(textureDimensions(src)) - 1), 0);
}

// What is in the air before a pixel. Any three by three each looked at other places of their steps (`ms_NINTHS`), and together at nine times
// as many. One counts that ends as far off, or with the one across from it as a flat face goes on.
@fragment
fn fs_air(o: Out) -> @location(0) vec4<f32> {
    let p = vec2<i32>(o.pos.xy);
    let own = near_by(p);
    var sum = air_at(p);
    var all = 1.0;
    for (var k = 0; k < 4; k = k + 1) {
        let to = select(vec2<i32>(k - 1, 1), vec2<i32>(1, 0), k == 3);
        let a = near_by(p + to);
        let b = near_by(p - to);
        let even = abs(a + b - own * 2.0) < own * 0.02;
        if (even || abs(a - own) < own * 0.05) {
            sum = sum + air_at(p + to);
            all = all + 1.0;
        }
        if (even || abs(b - own) < own * 0.05) {
            sum = sum + air_at(p - to);
            all = all + 1.0;
        }
    }
    let here = sum / all;
    // Before an edge some samples end elsewhere: those take the air of the pixels about that end there.
    var mixed = vec4<f32>(0.0);
    for (var i = 0; i < 4; i = i + 1) {
        let end = sample_near(p, i);
        var there = vec4<f32>(0.0);
        var found = 0.0;
        if (abs(end - own) >= own * 0.05) {
            for (var k = 0; k < 9; k = k + 1) {
                let q = p + vec2<i32>(k % 3, k / 3) - 1;
                if (abs(near_by(q) - end) < end * 0.05) {
                    there = there + air_at(q);
                    found = found + 1.0;
                }
            }
        }
        mixed = mixed + select(here, there / max(found, 1.0), found > 0.0) * 0.25;
    }
    return mixed;
}
