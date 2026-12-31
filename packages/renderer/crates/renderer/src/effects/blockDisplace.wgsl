// blockDisplace — glitch bands.

const TILE_CLAMP: bool = false;
const FILTER_NEAREST: bool = true;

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

fn hash(band: f32, salt: u32) -> f32 {
    return mixed(bitcast<u32>(i32(band)), bitcast<u32>(param_seed()), salt);
}

fn effect(p: vec2f) -> vec4f {
    // The engine centres the bands on the node (geom.centerX/Y), not the box centre offset.
    let d = p - box_center();
    let axis = param_axis();
    let across = select(d.x, d.y, axis.x >= axis.y);
    let band = floor(across / max(param_size() * u.scale, 1.0));
    let moves = step(1.0 - clamp(param_density(), 0.0, 1.0), hash(band, 0u));
    let shift = (hash(band, 0x85ebca6bu) * 2.0 - 1.0) * param_amount() * u.scale * moves;
    return src(p - axis * shift);
}
