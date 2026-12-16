// A material stack's pictures, drawn into one atlas (renderer/stack.rs): each tile is a picture's luminance times
// its alpha, and around it a gutter sampled with the picture's own wraps, so filtering and the mips below never
// read the next tile.

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var src_sampler: sampler;

// The gutter over the tile: 32 texels of 1024.
const BORDER: f32 = 0.03125;

struct Out {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

// A triangle over the viewport: c is 0 to 1 across it, 2 at the corners off it.
fn corner(i: u32) -> vec2<f32> {
    return vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
}

@vertex
fn vs_tile(@builtin(vertex_index) i: u32) -> Out {
    let c = corner(i);
    var o: Out;
    o.pos = vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
    o.uv = c * (1.0 + 2.0 * BORDER) - BORDER;
    return o;
}

@fragment
fn fs_tile(o: Out) -> @location(0) vec4<f32> {
    let t = textureSample(src, src_sampler, o.uv);
    return vec4<f32>(dot(t.rgb, vec3<f32>(0.2126, 0.7152, 0.0722)) * t.a, 0.0, 0.0, 1.0);
}

@vertex
fn vs_mip(@builtin(vertex_index) i: u32) -> Out {
    let c = corner(i);
    var o: Out;
    o.pos = vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0);
    o.uv = c;
    return o;
}

// The 2x2 box of the level above: a bilinear sample at the texel's centre (every level's size is even).
@fragment
fn fs_mip(o: Out) -> @location(0) vec4<f32> {
    return textureSampleLevel(src, src_sampler, o.uv, 0.0);
}
