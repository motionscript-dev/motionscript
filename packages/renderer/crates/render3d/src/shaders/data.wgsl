// What scripts pass on, from its samples to one value a pixel: what `scene_data` reads.

@group(0) @binding(0) var samples: texture_multisampled_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

@fragment
fn fs_mean(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let p = vec2<i32>(pos.xy);
    return (textureLoad(samples, p, 0) + textureLoad(samples, p, 1) + textureLoad(samples, p, 2) + textureLoad(samples, p, 3)) * 0.25;
}

@fragment
fn fs_first(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(samples, vec2<i32>(pos.xy), 0);
}
