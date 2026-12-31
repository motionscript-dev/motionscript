// scatter — each pixel (node-local) hashes to
// a jitter in ±1 and reads the source that far away.
// offset: the largest displacement per axis.

const TILE_CLAMP: bool = false;
const FILTER_NEAREST: bool = false;

// As `noise_hash` in shaders/prim.wgsl: integers, as a card's sin() is only so precise.
fn mixed(x: u32, y: u32, salt: u32) -> f32 {
    var v = ((x * 1664525u + 1013904223u) ^ (y * 1664525u * 1664525u + 1013904223u)) + salt;
    v ^= v >> 17u;
    v = v * 0x9e3779b9u;
    v ^= v >> 13u;
    v = v * 0x6c62272eu;
    v ^= v >> 16u;
    return f32(v >> 8u) / 16777216.0;
}

fn hash(p: vec2f, salt: u32) -> f32 {
    let q = bitcast<vec2u>(vec2i(p));
    return mixed(q.x, q.y, salt);
}

fn effect(p: vec2f) -> vec4f {
    let cell = floor(p - box_origin());
    let jitter = vec2f(hash(cell, 0u), hash(cell, 0x85ebca6bu)) * 2.0 - 1.0;
    return src(p + jitter * param_offset() * u.scale);
}
