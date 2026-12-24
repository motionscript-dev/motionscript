// What a shadow map holds in squares of 2, 4, 8… texels, a level each: how near to the light and how far from it. Both in one
// depth, 12 bits each, rounded outwards. From the second level on a square tells of what is around it too, up to 2 texels less
// than its own width away: one read then holds as far as that whichever way.

@group(0) @binding(0) var src: texture_depth_2d;
@group(0) @binding(1) var src_sampler: sampler;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    return vec4<f32>(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0);
}

// The four around where they meet.
fn four(at: vec2<f32>) -> vec4<f32> {
    return textureGather(src, src_sampler, at / vec2<f32>(textureDimensions(src)));
}

fn both(near: vec4<f32>, far: vec4<f32>) -> f32 {
    let n = min(min(near.x, near.y), min(near.z, near.w));
    let f = max(max(far.x, far.y), max(far.z, far.w));
    return (n * 4096.0 + f) / 16777216.0;
}

// From the map itself.
@fragment
fn fs_first(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
    let z = four(floor(pos.xy) * 2.0 + 1.0) * 4095.0;
    return both(floor(z), ceil(z));
}

@fragment
fn fs_next(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
    let at = floor(pos.xy) * 2.0;
    let a = four(at) * 4096.0;
    let b = four(at + vec2<f32>(2.0, 0.0)) * 4096.0;
    let c = four(at + vec2<f32>(0.0, 2.0)) * 4096.0;
    let d = four(at + 2.0) * 4096.0;
    return both(floor(min(min(a, b), min(c, d))), max(max(fract(a), fract(b)), max(fract(c), fract(d))) * 4096.0);
}
