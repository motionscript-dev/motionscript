// What `mesh/folds.wgsl` says at each vertex of a mesh, for the triangles that are small beside how far it looks: between
// their corners it hardly changes, so a pixel there needn't ask again.

struct FeltU {
    vertices: u32,
    // the word of `folds` where the longest side around each vertex begins
    sides: u32,
    // how far to look for edges, and for creases, 0 for not
    reach: vec2<f32>,
    // from the mesh's units to those of `folds`
    unit: vec3<f32>,
};
@group(0) @binding(0) var<uniform> u: FeltU;
@group(0) @binding(1) var<storage, read> folds: array<vec4<u32>>;
// position, normal, uv
@group(0) @binding(2) var<storage, read> base: array<f32>;
// after one that says that there are any, for each vertex: how sharply it folds out and how much that is a corner, how far off that is
// or -1 for a pixel to look itself; then the same of creases
@group(0) @binding(3) var<storage, read_write> out: array<vec4<u32>>;

// A triangle is small up to this share of the reach, and where the mesh folds sharply up to this.
const SMALL: f32 = 1.0;
const BY_SHARP: f32 = 0.2;

fn pow2(x: f32) -> f32 { return x * x; }

fn felt(which: u32, i: u32, p: vec3<f32>, n: vec3<f32>, side: f32, way: f32) -> vec2<u32> {
    let r = u.reach[which];
    if (r <= 0.0 || folds[which].z == 0u || side > SMALL * r) {
        return vec2<u32>(0u, bitcast<u32>(-1.0));
    }
    let f = near_folds(which, p, n, r, way);
    if (side > r * mix(SMALL, BY_SHARP, smoothstep(0.2, 0.6, f.x))) {
        return vec2<u32>(0u, bitcast<u32>(-1.0));
    }
    return vec2<u32>(pack2x16float(vec2<f32>(min(f.x, 1.0), f.z)), bitcast<u32>(f.y));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u.vertices) {
        return;
    }
    if (i == 0u) {
        out[0] = vec4<u32>(1u, 0u, 0u, 0u);
    }
    let at = i * 8u;
    let p = vec3<f32>(base[at], base[at + 1u], base[at + 2u]) * u.unit;
    let n = normalize(vec3<f32>(base[at + 3u], base[at + 4u] + 1e-10, base[at + 5u]));
    let word = u.sides + i;
    let side = bitcast<f32>(folds[word / 4u][word % 4u]);
    out[i + 1u] = vec4<u32>(felt(0u, i, p, n, side, 1.0), felt(1u, i, p, n, side, -1.0));
}
