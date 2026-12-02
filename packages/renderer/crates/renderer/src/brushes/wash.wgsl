// A translucent wash: several thin coats, each with its own wandering edge,
// darker where each dried, uneven where the water pooled, with pigment caught
// in the paper.

struct Params {
    edge: f32,
    pooling: f32,
    // Px the edge strays at the stroke's full width.
    bleed: f32,
    grain: f32,
}

const COATS: i32 = 5;

fn brush(in: BrushIn) -> vec4f {
    let foot = 1.0 / max(in.scale, 1e-4);
    let weight = max(ms_rib.weight, 1.0);
    let side = select(1u, 0u, ms_rib.off > 0.0);
    // A thin stretch strays less than a full one.
    let room = clamp(ms_rib.half / (weight * 0.5), 0.0, 1.0);
    let stray = u.bleed * sqrt(room);
    let wobble = noise(in.local / (weight * 0.16) + in.seed * 7.1) - 0.5;
    var wet = 0.0;
    var rim = 0.0;
    for (var k = 0; k < COATS; k++) {
        let salt = 40u + u32(k) * 8u;
        let s = in.seed + f32(k) * 3.0;
        let along = wander(in.distance / (weight * 0.62), salt + side, s) * 0.72 + wander(in.distance / (weight * 0.19), salt + 2u + side, s) * 0.28;
        let inset = ms_rib.half + stray * (along + 0.35 * wobble) - abs(ms_rib.off) - stray * 0.12 * f32(k);
        // The ends stray across the stroke as the edges do along it.
        let tip = wander(ms_rib.off / (weight * 0.3), salt + 4u, s);
        let end = min(-ms_rib.past, ms_rib.leg) + stray * (0.6 * tip + 0.35 * wobble) + stray * 0.2;
        let within = min(inset, end);
        let cover = clamp(within / max(foot, weight * 0.012) + 0.5, 0.0, 1.0);
        wet += cover / f32(COATS);
        rim += cover * (exp(-max(within, 0.0) / max(weight * 0.022, foot * 1.2)) + 0.3 * exp(-max(within, 0.0) / (weight * 0.12))) / f32(COATS);
    }
    if (wet <= 0.0) {
        return vec4f(0.0);
    }
    let pools = fbm(in.local / (weight * 0.42) + in.seed * 3.7) - 0.5;
    let fine = noise(in.local / (weight * 0.11) + in.seed * 1.9 + 40.0) - 0.5;
    let pigment = paper(in.local * 1.15, foot * 1.15) - 0.5;
    let body = 0.4 + u.pooling * (0.62 * pools + 0.14 * fine) + u.grain * 0.34 * pigment;
    let alpha = wet * max(body, 0.05) + rim * u.edge * (0.72 + 0.6 * pools * u.pooling) * (1.0 + u.grain * 0.5 * pigment);
    return in.paint * clamp(alpha, 0.0, 0.96);
}
