// A slice of a stack's pictures (renderer/covers.rs), from up to three.

@group(0) @binding(0) var first: texture_2d<f32>;
@group(0) @binding(1) var first_sampler: sampler;
@group(0) @binding(2) var second: texture_2d<f32>;
@group(0) @binding(3) var second_sampler: sampler;
@group(0) @binding(4) var third: texture_2d<f32>;
@group(0) @binding(5) var third_sampler: sampler;

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    // which of them, by bit, run down; 8 there is a roughness, 16 a normal
    @location(1) @interpolate(flat) turned: u32,
};

@vertex
fn vs_cover(@builtin(vertex_index) i: u32, @builtin(instance_index) turned: u32) -> Out {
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

// A colour, and in alpha what isn't cut out of it.
@fragment
fn fs_color(o: Out) -> @location(0) vec4<f32> {
    let color = textureSample(first, first_sampler, at(o, 0u));
    return vec4<f32>(color.rgb, color.a * textureSample(second, second_sampler, at(o, 1u)).g);
}

// A normal's x and y; a roughness, wider by the bumps a texel is too large for (`mesh/pattern.wgsl`), or without one how much
// there is of those; a metalness.
@fragment
fn fs_data(o: Out) -> @location(0) vec4<f32> {
    let normal = textureSample(first, first_sampler, at(o, 0u));
    let unseen = select(0.0, normal.a, (o.turned & 16u) != 0u);
    let rough = textureSample(second, second_sampler, at(o, 1u)).g;
    let wider = sqrt(sqrt(min(rough * rough * rough * rough + unseen * unseen, 1.0)));
    return vec4<f32>(
        normal.rg,
        select(unseen, wider, (o.turned & 8u) != 0u),
        textureSample(third, third_sampler, at(o, 2u)).b,
    );
}
