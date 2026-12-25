// Adds one drawn sample (sRGB-encoded, premultiplied) to the running sum in
// linear light, premultiplied: the average of samples is then their light's.

struct U {
    size: vec2<u32>,
    // 1 for a frame's first sample, which replaces what the sum held.
    first: u32,
    pad: u32,
    // What it counts for in the first, the inner and the last column, and row.
    columns: vec4<f32>,
    rows: vec4<f32>,
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> sum: array<vec4<f32>>;
@group(0) @binding(2) var<uniform> u: U;

fn to_linear(c: vec3<f32>) -> vec3<f32> {
    return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));
}

@compute @workgroup_size(8, 8)
fn add(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= u.size.x || id.y >= u.size.y) {
        return;
    }
    let place = select(vec2<u32>(1u), vec2<u32>(2u), id.xy == u.size - 1u);
    let at = select(place, vec2<u32>(0u), id.xy == vec2<u32>(0u));
    let counts = vec2<f32>(u.columns[at.x], u.rows[at.y]);
    // A bare pixel shows what is next to it, for a corner that every sample leaves bare.
    let inward = select(vec2<i32>(0), vec2<i32>(1) - vec2<i32>(at), counts < vec2<f32>(1.0));
    let c = textureLoad(src, vec2<i32>(id.xy) + inward, 0);
    var v = vec4<f32>(0.0);
    if (c.a > 0.0) {
        v = vec4<f32>(to_linear(clamp(c.rgb / c.a, vec3<f32>(0.0), vec3<f32>(1.0))) * c.a, c.a);
    }
    v = v * counts.x * counts.y;
    let i = id.y * u.size.x + id.x;
    if (u.first == 1u) {
        sum[i] = v;
    } else {
        sum[i] = sum[i] + v;
    }
}
