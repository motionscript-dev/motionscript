// A sky sprayed from one color to another.
fn finish(f: Finish) -> vec4f {
    let speck = fx_hash(floor(f.at / max(f.px * 1.8, 1e-6)) + 40.0);
    let t = smoothstep(0.95, -0.1, f.light);
    return vec4f(mix(f.color, f.ink, clamp(t + (speck - 0.5) * 0.5 * f.strength * t, 0.0, 1.0)), 1.0);
}
