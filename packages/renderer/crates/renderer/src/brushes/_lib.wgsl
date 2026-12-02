// What the built-in brushes share. Every random value is made from the seed
// and a place on the whole contour, so drawing less of it moves nothing.

fn mix32(a: u32) -> u32 {
    var v = a;
    v ^= v >> 16u;
    v *= 0x7feb352du;
    v ^= v >> 15u;
    v *= 0x846ca68bu;
    v ^= v >> 16u;
    return v;
}

// 0–1 for item `i`, `salt` telling its values apart.
fn rand(i: i32, salt: u32, seed: f32) -> f32 {
    return f32(mix32(u32(i) * 0x9e3779b9u + mix32(salt * 0x85ebca6bu + u32(i32(seed * 16.0)))) >> 8u) / 16777216.0;
}

// Smooth noise along a line, -1 to 1.
fn wander(x: f32, salt: u32, seed: f32) -> f32 {
    let i = floor(x);
    let f = x - i;
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(rand(i32(i), salt, seed), rand(i32(i) + 1, salt, seed), w) * 2.0 - 1.0;
}

// The paper's height, 0–1 about evenly spread, over px; `foot` is a device px
// in the same px: ridges finer than it average out.
fn paper(p: vec2f, foot: f32) -> f32 {
    var sum = 0.0;
    sum += 0.35 * (noise(p * 0.97) - 0.5) * clamp(1.6 - foot, 0.0, 1.0);
    sum += 0.75 * (noise(p * 0.5 + 17.3) - 0.5) * clamp(1.6 - foot * 0.5, 0.0, 1.0);
    sum += 0.6 * (noise(p * 0.25 + 53.7) - 0.5) * clamp(1.6 - foot * 0.25, 0.0, 1.0);
    return clamp(0.5 + sum * 1.25, 0.0, 1.0);
}

// Woven threads over and under each other.
fn canvas(p: vec2f, foot: f32) -> f32 {
    let q = p / 5.0 * 3.14159265;
    let weft = abs(sin(q.x)) * (0.5 + 0.5 * sin(q.y) * sign(sin(q.x)));
    let warp = abs(sin(q.y)) * (0.5 - 0.5 * sin(q.x) * sign(sin(q.y)));
    let cloth = clamp(max(weft, warp) * 0.95 + 0.18 * (noise(p * 0.8) - 0.5), 0.0, 1.0);
    return mix(0.5, 1.0 - cloth, clamp(1.6 - foot * 0.3, 0.0, 1.0));
}
