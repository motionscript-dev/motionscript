// A 3D picture in a frame that is drawn `n` times as large and averaged down: every `n` by `n` pixels of the frame that are
// averaged into one get the average of their light first, so that averaging what is stored gives that too.

struct A {
    // Pixels across that are averaged into one, and where on their grid the picture's first pixel is.
    n: u32,
    pad: u32,
    first: vec2<u32>,
    size: vec2<u32>,
    pad2: vec2<u32>,
    // The plain colour painted under the picture, encoded; a: how much of it there is.
    under: vec4<f32>,
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: A;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    return vec4<f32>(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0);
}

fn light(c: vec3<f32>) -> vec3<f32> {
    return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));
}

fn stored(c: vec3<f32>) -> vec3<f32> {
    return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3<f32>(0.0031308));
}

@fragment
fn fs_average(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
    let block = vec2<u32>(p.xy) * u.n;
    // A block on the picture's edge has only a part of it.
    let from_ = max(block, u.first) - u.first;
    let to = min(block + u.n - u.first, u.size);
    let c0 = textureLoad(src, from_, 0);
    var same = true;
    var own = vec3<f32>(0.0);
    var over = vec3<f32>(0.0);
    var a = 0.0;
    for (var y = from_.y; y < to.y; y++) {
        for (var x = from_.x; x < to.x; x++) {
            let c = textureLoad(src, vec2<u32>(x, y), 0);
            same = same && all(c == c0);
            own += light(min(c.rgb / max(c.a, 1e-6), vec3<f32>(1.0))) * c.a;
            over += light(c.rgb + u.under.rgb * (1.0 - c.a));
            a += c.a;
        }
    }
    if (same) {
        return c0;
    }
    let n = f32((to.x - from_.x) * (to.y - from_.y));
    let alone = stored(own / a) * (a / n);
    a /= n;
    if (a >= 1.0 || u.under.a <= 0.0) {
        return vec4<f32>(alone, a);
    }
    // The frame lays it over what is under it by stored values: that is taken off again.
    let laid = max(stored(over / n) - u.under.rgb * (1.0 - a), vec3<f32>(0.0));
    return vec4<f32>(mix(alone, laid, u.under.a), a);
}

@fragment
fn fs_spread(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(src, (vec2<u32>(p.xy) + u.first) / u.n, 0);
}
