// An image repeated along the contour, fitted to a whole number of repeats.

struct Params {
    tint: f32,
    // Between tiles, in tile lengths; negative overlaps them.
    gap: f32,
    // A tile's length at the stroke's weight, px.
    tile: f32,
}

fn brush(in: BrushIn) -> vec4f {
    let pitch = in.length / max(round(in.length / max(u.tile * (1.0 + u.gap), 1e-3)), 1.0);
    let tile = pitch / (1.0 + u.gap);
    let gx = vec2f(dpdx(in.distance) / tile, dpdx(in.across) * 0.5);
    let gy = vec2f(dpdy(in.distance) / tile, dpdy(in.across) * 0.5);
    let half = 0.5 / vec2f(textureDimensions(ms_image_tex, 0));
    let y = clamp(in.across * 0.5 + 0.5, half.y, 1.0 - half.y);
    let last = i32(round(in.length / pitch)) - 1;
    let here = min(i32(floor(in.distance / pitch)), last);
    let behind = i32(min(ceil(tile / pitch) - 1.0, 8.0));
    var out = vec4f(0.0);
    for (var n = behind; n >= 0; n--) {
        let k = here - n;
        // An overlap past a closed contour's start is the last tile's.
        if (k < 0 && !ms_rib.closed) {
            continue;
        }
        let x = (in.distance - f32(k) * pitch) / tile;
        if (x < 0.0 || x > 1.0) {
            continue;
        }
        let c = textureSampleGrad(ms_image_tex, ms_image_samp, vec2f(clamp(x, half.x, 1.0 - half.x), y), gx, gy);
        out = c + out * (1.0 - c.a);
    }
    return select(out, in.paint * out.a, u.tint > 0.5);
}
