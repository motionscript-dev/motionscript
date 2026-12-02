// Particles back to front: a key per particle from its position, then a bitonic sort of (key, index) pairs.

struct SortU {
    // the camera's forward axis in the particles' space, and its offset
    plane: vec4<f32>,
    // count, power of two above it, stride and position offset (words)
    size: vec4<u32>,
    // the block and distance of this pass
    step: vec4<u32>,
};
@group(0) @binding(0) var<uniform> sort_u: SortU;
@group(0) @binding(1) var<storage, read> elements: array<u32>;
@group(0) @binding(2) var<storage, read_write> order: array<vec2<u32>>;

@compute @workgroup_size(256)
fn keys(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= sort_u.size.y) {
        return;
    }
    if (i >= sort_u.size.x) {
        // Past the end: sorts last, never drawn.
        order[i] = vec2<u32>(0xffffffffu, i);
        return;
    }
    let at = i * sort_u.size.z + sort_u.size.w;
    let p = vec3<f32>(bitcast<f32>(elements[at]), bitcast<f32>(elements[at + 1u]), bitcast<f32>(elements[at + 2u]));
    let depth = dot(p, sort_u.plane.xyz) + sort_u.plane.w;
    // Farther first: the float's order as an unsigned one, reversed.
    let bits = bitcast<u32>(depth);
    let ordered = select(bits ^ 0x80000000u, ~bits, (bits & 0x80000000u) != 0u);
    order[i] = vec2<u32>(min(~ordered, 0xfffffffeu), i);
}

@compute @workgroup_size(256)
fn swap(@builtin(global_invocation_id) id: vec3<u32>) {
    let half_distance = sort_u.step.y;
    let i = id.x;
    let low = (i / half_distance) * half_distance * 2u + (i % half_distance);
    if (low >= sort_u.size.y) {
        return;
    }
    let block = sort_u.step.x;
    var high = low + half_distance;
    if (half_distance * 2u == block) {
        // The first pass of a block compares mirrored pairs.
        high = (low / block) * block + block - 1u - (low % block);
    }
    if (high >= sort_u.size.y) {
        return;
    }
    let a = order[low];
    let b = order[high];
    if (a.x > b.x || (a.x == b.x && a.y > b.y)) {
        order[low] = b;
        order[high] = a;
    }
}
