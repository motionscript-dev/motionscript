// A model's vertices moved by its morph targets, then its joints, into a buffer the draws read.

struct DeformU {
    vertices: u32,
    // joints in the pose, 0 for no skin
    joints: u32,
    // morph targets, and where their deltas (position, normal) begin in `source`
    targets: u32,
    deltas: u32,
    // 1 with how the uvs lie, to turn
    laid: u32,
    pad0: u32,
    pad1: u32,
    pad2: u32,
};
@group(0) @binding(0) var<uniform> u: DeformU;
// position, normal, uv
@group(0) @binding(1) var<storage, read> base: array<f32>;
// two words of joints and four weights a vertex, then the targets' deltas
@group(0) @binding(2) var<storage, read> source: array<u32>;
// three rows a joint, then a weight a target
@group(0) @binding(3) var<storage, read> pose: array<f32>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;
// six words a vertex (`charts::Lay`): the tangent is in the last two
@group(0) @binding(5) var<storage, read> lay: array<u32>;
@group(0) @binding(6) var<storage, read_write> lay_out: array<u32>;

fn row(i: u32) -> vec4<f32> {
    return vec4<f32>(pose[i], pose[i + 1u], pose[i + 2u], pose[i + 3u]);
}

fn delta(at: u32) -> vec3<f32> {
    return vec3<f32>(bitcast<f32>(source[at]), bitcast<f32>(source[at + 1u]), bitcast<f32>(source[at + 2u]));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let v = id.x;
    if (v >= u.vertices) {
        return;
    }
    let at = v * 8u;
    var p = vec3<f32>(base[at], base[at + 1u], base[at + 2u]);
    var n = vec3<f32>(base[at + 3u], base[at + 4u], base[at + 5u]);
    var t = vec4<f32>(0.0);
    if (u.laid > 0u) {
        t = vec4<f32>(unpack2x16snorm(lay[v * 6u + 4u]), unpack2x16snorm(lay[v * 6u + 5u]));
    }
    for (var k = 0u; k < u.targets; k = k + 1u) {
        let w = pose[u.joints * 12u + k];
        if (w != 0.0) {
            let d = u.deltas + (k * u.vertices + v) * 6u;
            p = p + w * delta(d);
            n = n + w * delta(d + 3u);
        }
    }
    if (u.joints > 0u) {
        var r0 = vec4<f32>(0.0);
        var r1 = vec4<f32>(0.0);
        var r2 = vec4<f32>(0.0);
        let s = v * 6u;
        for (var k = 0u; k < 4u; k = k + 1u) {
            let w = bitcast<f32>(source[s + 2u + k]);
            let j = min((source[s + k / 2u] >> (16u * (k % 2u))) & 0xffffu, u.joints - 1u) * 12u;
            r0 = r0 + w * row(j);
            r1 = r1 + w * row(j + 4u);
            r2 = r2 + w * row(j + 8u);
        }
        let q = vec4<f32>(p, 1.0);
        p = vec3<f32>(dot(r0, q), dot(r1, q), dot(r2, q));
        n = vec3<f32>(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n));
        t = vec4<f32>(dot(r0.xyz, t.xyz), dot(r1.xyz, t.xyz), dot(r2.xyz, t.xyz), t.w);
    }
    let length_n = length(n);
    if (length_n > 0.0) {
        n = n / length_n;
    }
    out[at] = p.x;
    out[at + 1u] = p.y;
    out[at + 2u] = p.z;
    out[at + 3u] = n.x;
    out[at + 4u] = n.y;
    out[at + 5u] = n.z;
    out[at + 6u] = base[at + 6u];
    out[at + 7u] = base[at + 7u];
    if (u.laid > 0u) {
        let l = v * 6u;
        for (var k = 0u; k < 4u; k = k + 1u) {
            lay_out[l + k] = lay[l + k];
        }
        t = vec4<f32>(t.xyz / max(length(t.xyz), 1e-20), t.w);
        lay_out[l + 4u] = pack2x16snorm(t.xy);
        lay_out[l + 5u] = pack2x16snorm(t.zw);
    }
}
