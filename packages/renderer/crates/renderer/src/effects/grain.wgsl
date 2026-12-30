// grain — signed hash noise per grain
// cell, cells counted from the node's top-left.
// The seed advances by floor(time · 1000), as the engine's.

const TILE_CLAMP: bool = false;
const FILTER_NEAREST: bool = true;

// pcg3d (Jarzynski & Olano, "Hash Functions for GPU Rendering", 2020), one value in 0..1 per channel.
// Integers, not a sin() hash: that shows stripes where a GPU's sin() is imprecise.
fn hash(cell: vec2f, seed: f32) -> vec3f {
    // The seed's bits, not its integer part, so a tweened seed changes the grain every frame.
    var v = vec3u(bitcast<vec2u>(vec2i(cell)), bitcast<u32>(seed)) * 1664525u + 1013904223u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3u(16u);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    // The top 24 bits, which an f32 holds exactly.
    return vec3f(v >> vec3u(8u)) / 16777216.0;
}

fn effect(p: vec2f) -> vec4f {
    let c = src(p);
    if (c.a <= 0.0) { return c; }
    let cell = floor((p - box_origin()) / max(param_size() * u.scale, 1.0));
    let seed = param_seed() + select(0.0, floor(u.time * 1000.0), param_animated() > 0.5);
    let n = hash(cell, seed) - 0.5;
    let noise = select(n.xxx, n, param_colored() > 0.5);
    let base = c.rgb / c.a;
    let grained = clamp(base + noise * param_amount(), vec3f(0.0), vec3f(1.0));
    return vec4f(grained * c.a, c.a);
}
