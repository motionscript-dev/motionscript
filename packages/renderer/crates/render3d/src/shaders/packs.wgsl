// One picture from up to four: red, green and blue each from its own, and alpha from the last one's green.

@group(0) @binding(0) var red: texture_2d<f32>;
@group(0) @binding(1) var green: texture_2d<f32>;
@group(0) @binding(2) var blue: texture_2d<f32>;
@group(0) @binding(3) var alpha: texture_2d<f32>;
@group(0) @binding(4) var red_sampler: sampler;
@group(0) @binding(5) var green_sampler: sampler;
@group(0) @binding(6) var blue_sampler: sampler;
@group(0) @binding(7) var alpha_sampler: sampler;

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    // which of them, by bit, run the other way down
    @location(1) @interpolate(flat) turned: u32,
};

@vertex
fn vs_pack(@builtin(vertex_index) i: u32, @builtin(instance_index) turned: u32) -> Out {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var o: Out;
    o.pos = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    o.uv = uv;
    o.turned = turned;
    return o;
}

fn at(o: Out, source: u32) -> vec2<f32> {
    return select(o.uv, vec2<f32>(o.uv.x, 1.0 - o.uv.y), (o.turned & (1u << source)) != 0u);
}

@fragment
fn fs_pack(o: Out) -> @location(0) vec4<f32> {
    return vec4<f32>(
        textureSampleLevel(red, red_sampler, at(o, 0u), 0.0).r,
        textureSampleLevel(green, green_sampler, at(o, 1u), 0.0).g,
        textureSampleLevel(blue, blue_sampler, at(o, 2u), 0.0).b,
        textureSampleLevel(alpha, alpha_sampler, at(o, 3u), 0.0).g,
    );
}
