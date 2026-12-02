// An image laid once over the whole contour and bent along it.

struct Params {
    reverse: f32,
    // 1: the stroke's paint through the image's alpha.
    tint: f32,
}

fn brush(in: BrushIn) -> vec4f {
    let x = select(in.along, 1.0 - in.along, u.reverse > 0.5);
    let uv = vec2f(x, in.across * 0.5 + 0.5);
    // Derivatives of the px behind uv, which run on smoothly past the ends.
    let gx = vec2f(dpdx(in.distance) / max(in.length, 1e-6), dpdx(in.across) * 0.5);
    let gy = vec2f(dpdy(in.distance) / max(in.length, 1e-6), dpdy(in.across) * 0.5);
    let half = 0.5 / vec2f(textureDimensions(ms_image_tex, 0));
    let c = textureSampleGrad(ms_image_tex, ms_image_samp, clamp(uv, half, 1.0 - half), gx, gy);
    return select(c, in.paint * c.a, u.tint > 0.5);
}
