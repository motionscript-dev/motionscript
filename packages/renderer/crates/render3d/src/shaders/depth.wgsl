// The scene's view distance, from its multisampled depth: what `scene_depth` reads.

struct DepthU {
    // proj[2][2], proj[3][2], 1 when orthographic, the distance nothing is past
    a: vec4<f32>,
    // above 0: the nearest of a pixel's samples, not its first
    b: vec4<f32>,
};
@group(0) @binding(0) var<uniform> depth_u: DepthU;
@group(0) @binding(1) var depth: texture_depth_multisampled_2d;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    var z = textureLoad(depth, vec2<i32>(pos.xy), 0);
    if (depth_u.b.x > 0.0) {
        for (var i = 1; i < 4; i = i + 1) {
            z = max(z, textureLoad(depth, vec2<i32>(pos.xy), i));
        }
    }
    var d: f32;
    if (depth_u.a.z > 0.5) {
        d = (depth_u.a.y - z) / depth_u.a.x;
    } else {
        d = depth_u.a.y / max(z + depth_u.a.x, 1e-9);
    }
    if (z <= 0.0) {
        d = depth_u.a.w;
    }
    return vec4<f32>(min(d, depth_u.a.w), 0.0, 0.0, 1.0);
}
