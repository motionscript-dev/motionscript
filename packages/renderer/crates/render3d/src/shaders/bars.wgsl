// A line in metres, where it would be thinner than a pixel, as wide as one: thinner, it would fall between the samples and break up.

struct BarsU {
    to_view: mat4x4<f32>,
    // half a pixel at depth 1 (anywhere, without perspective), and half the line's width in its own units
    pixel: f32,
    radius: f32,
    // 1 without perspective
    ortho: f32,
    vertices: u32,
};
@group(0) @binding(0) var<uniform> u: BarsU;
// the middle of the line at each vertex
@group(0) @binding(1) var<storage, read> middles: array<vec4<f32>>;
// position, normal, uv
@group(0) @binding(2) var<storage, read> own: array<f32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
    let v = id.x + id.y * groups.x * 64u;
    if (v >= u.vertices) {
        return;
    }
    let o = v * 8u;
    let middle = middles[v].xyz;
    let off = vec3<f32>(own[o], own[o + 1u], own[o + 2u]) - middle;
    let depth = select(-(u.to_view * vec4<f32>(middle, 1.0)).z, 1.0, u.ortho > 0.5);
    let far = length(off);
    // How wide it is in the world this way, which a scale may stretch.
    let half = length((u.to_view * vec4<f32>(off, 0.0)).xyz) / max(far, 1e-30) * u.radius;
    let at = middle + off * select(1.0, max(1.0, u.pixel * depth / max(half, 1e-30)), far > 0.0 && half > 0.0);
    out[o] = at.x;
    out[o + 1u] = at.y;
    out[o + 2u] = at.z;
    for (var k = 3u; k < 8u; k++) {
        out[o + k] = own[o + k];
    }
}
