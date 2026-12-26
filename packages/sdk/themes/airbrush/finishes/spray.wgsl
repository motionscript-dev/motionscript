// Paint blown on in a fine mist: each colour deepens into its own shade, with specks where the two meet.
/** Two sizes a texture can be drawn at on a solid, whole doublings apart, and how far it is from one to the other. A flat shape has one. */
fn span(f: Finish, wide: f32) -> vec3f {
    let w = max(f.px * wide * f.size, 1e-6);
    if (f.solid < 0.5) { return vec3f(w, w, 0.0); }
    let l = log2(w); let k = floor(l);
    return vec3f(exp2(k), exp2(k + 1.0), smoothstep(0.3, 0.7, l - k));
}
fn look(f: Finish, unit: f32) -> vec4f {
    // A flat face takes one even coat, so fewer specks show on it.
    let speck = mix(fx_hash(floor(f.at / unit) + 90.0), 0.5, 0.6 * f.plane * f.solid);
    // A solid is in full shade by the time the lamp leaves it, so its own shadow has no edge.
    let t = 1.0 - smoothstep(mix(-0.35, 0.03, f.solid), mix(0.75, 0.9, f.solid), f.light);
    let s = clamp(t + (speck - 0.5) * 2.0 * t * (1.0 - t), 0.0, 1.0);
    let deep = mix(f.color * f.color * vec3f(0.92, 0.82, 0.95), f.ink, 0.16);
    var c = mix(f.color, deep, s * mix(0.62, 0.86, f.solid) * f.strength);
    c = mix(c, f.paper, smoothstep(0.55, 1.1, f.light + (speck - 0.5) * 0.4) * 0.62);
    let rim = pow(1.0 - f.facing, 2.4) * f.solid * t * t;
    return vec4f(mix(c, mix(f.color, f.paper, 0.35), rim * 0.55), 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 1.7);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
