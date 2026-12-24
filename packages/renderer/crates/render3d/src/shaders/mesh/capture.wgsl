// ─── The frame's own pictures ──────────────────────────────────────────────

fn w0(a: f32) -> f32 { return (1.0 / 6.0) * (a * (a * (-a + 3.0) - 3.0) + 1.0); }
fn w1(a: f32) -> f32 { return (1.0 / 6.0) * (a * a * (3.0 * a - 6.0) + 4.0); }
fn w2(a: f32) -> f32 { return (1.0 / 6.0) * (a * (a * (-3.0 * a + 3.0) + 3.0) + 1.0); }
fn w3(a: f32) -> f32 { return (1.0 / 6.0) * (a * a * a); }
fn g0(a: f32) -> f32 { return w0(a) + w1(a); }
fn g1(a: f32) -> f32 { return w2(a) + w3(a); }
fn h0(a: f32) -> f32 { return -1.0 + w1(a) / (w0(a) + w1(a)); }
fn h1(a: f32) -> f32 { return 1.0 + w3(a) / (w2(a) + w3(a)); }

fn bicubic(layer: i32, uv0: vec2<f32>, size: vec2<f32>, lod: f32) -> vec4<f32> {
    let texel = 1.0 / size;
    let uv = uv0 * size + 0.5;
    let iuv = floor(uv);
    let fuv = fract(uv);
    let g0x = g0(fuv.x);
    let g1x = g1(fuv.x);
    let h0x = h0(fuv.x);
    let h1x = h1(fuv.x);
    let h0y = h0(fuv.y);
    let h1y = h1(fuv.y);
    let p0 = (vec2<f32>(iuv.x + h0x, iuv.y + h0y) - 0.5) * texel;
    let p1 = (vec2<f32>(iuv.x + h1x, iuv.y + h0y) - 0.5) * texel;
    let p2 = (vec2<f32>(iuv.x + h0x, iuv.y + h1y) - 0.5) * texel;
    let p3 = (vec2<f32>(iuv.x + h1x, iuv.y + h1y) - 0.5) * texel;
    return g0(fuv.y) * (g0x * textureSampleLevel(layers, mip_sampler, p0, layer, lod) + g1x * textureSampleLevel(layers, mip_sampler, p1, layer, lod))
        + g1(fuv.y) * (g0x * textureSampleLevel(layers, mip_sampler, p2, layer, lod) + g1x * textureSampleLevel(layers, mip_sampler, p3, layer, lod));
}

// A layer as it is stored: nothing where this frame has none.
fn layer_at(layer: f32, uv: vec2<f32>, level: f32) -> vec4<f32> {
    if (layer < 0.0) {
        return vec4<f32>(0.0);
    }
    return textureSampleLevel(layers, mip_sampler, uv, i32(layer), level);
}

// A layer at a fractional level, smoothed between texels.
fn layer_bicubic(layer: f32, uv: vec2<f32>, lod: f32) -> vec4<f32> {
    let at = i32(layer);
    let levels = i32(textureNumLevels(layers)) - 1;
    let lf = min(i32(floor(lod)), levels);
    let lc = min(i32(ceil(lod)), levels);
    let f_size = vec2<f32>(textureDimensions(layers, lf));
    let c_size = vec2<f32>(textureDimensions(layers, lc));
    let fs = bicubic(at, uv, f_size, f32(lf));
    let cs = bicubic(at, uv, c_size, f32(lc));
    return mix(fs, cs, fract(lod));
}

// The opaque scene behind a surface, premultiplied, without the fog that surface adds itself: fogged with it again, a
// clear one leaves the scene as it was.
fn behind(c: vec4<f32>) -> vec4<f32> {
    let f = min(fog_here, 0.999);
    return vec4<f32>((c.rgb - frame.fog.rgb * f * c.a) / (1.0 - f), c.a);
}
