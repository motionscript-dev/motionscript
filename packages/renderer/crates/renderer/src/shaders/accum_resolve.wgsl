// The average of the summed samples, back in the renderer's own encoding
// (sRGB values in a unorm target; linear when the target encodes itself).

struct R {
    size: vec2<u32>,
    // 1 when the target stores encoded values, 0 when it is an sRGB format.
    encode: u32,
    pad: u32,
    // One over what was summed: by row, and column, the first, the inner and the last.
    scale: array<vec4<f32>, 3>,
}

@group(0) @binding(0) var<storage, read> sum: array<vec4<f32>>;
@group(0) @binding(1) var<uniform> r: R;

fn to_srgb(c: vec3<f32>) -> vec3<f32> {
    return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3<f32>(0.0031308));
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let x = f32((i << 1u) & 2u);
    let y = f32(i & 2u);
    return vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
    let xy = min(vec2<u32>(p.xy), r.size - vec2<u32>(1u));
    let place = select(vec2<u32>(1u), vec2<u32>(2u), xy == r.size - 1u);
    let at = select(place, vec2<u32>(0u), xy == vec2<u32>(0u));
    let v = sum[xy.y * r.size.x + xy.x] * r.scale[at.y][at.x];
    if (v.a <= 0.0) {
        return vec4<f32>(0.0);
    }
    var rgb = clamp(v.rgb / v.a, vec3<f32>(0.0), vec3<f32>(1.0));
    if (r.encode == 1u) {
        rgb = to_srgb(rgb);
    }
    let a = min(v.a, 1.0);
    return vec4<f32>(rgb * a, a);
}
