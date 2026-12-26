// Satin stitch: shiny threads laid side by side, with a corded border.
/** Two sizes a texture can be drawn at on a solid, whole doublings apart, and how far it is from one to the other. A flat shape has one. */
fn span(f: Finish, wide: f32) -> vec3f {
    let w = max(f.px * wide * f.size, 1e-6);
    if (f.solid < 0.5) { return vec3f(w, w, 0.0); }
    let l = log2(w); let k = floor(l);
    return vec3f(exp2(k), exp2(k + 1.0), smoothstep(0.3, 0.7, l - k));
}
/** The two coordinates across the face this is on, y down. */
fn face(f: Finish) -> vec2f {
    if (f.solid < 0.5) { return f.at.xy; }
    let n = abs(f.normal);
    if (n.y > 0.8) { return f.at.xz; }
    if (n.x > n.z) { return vec2f(f.at.z, -f.at.y); }
    return vec2f(f.at.x, -f.at.y);
}
fn look(f: Finish, unit: f32) -> vec4f {
    let q = face(f) / unit;
    let t = q.y - q.x * 0.22;
    let k = floor(t);
    let thread = pow(abs(sin(3.14159 * t)), 0.7);
    let own = fx_hash(vec3f(k, 7.0, 3.0));
    let along = fract(q.x / 30.0 + own * 7.0);
    let end = 1.0 - smoothstep(0.0, 0.05, min(along, 1.0 - along));
    let shine = mix(smoothstep(0.25, 0.8, f.light) * (1.0 - smoothstep(0.8, 1.15, f.light)), exp(-pow((f.light - 0.72) / 0.2, 2.0)), f.solid);
    let lit = mix(1.0, mix(0.62, 1.05, smoothstep(0.02, 0.75, f.light)), f.solid);
    var c = f.color * (0.74 + 0.26 * thread) * (0.93 + 0.07 * own) * (1.0 - 0.1 * end);
    c = mix(c, f.paper, shine * thread * 0.3 * f.strength);
    let round_ = sin(3.14159 * clamp(f.edge / 13.0, 0.0, 1.0));
    let twist = 0.5 + 0.5 * sin((q.x + q.y) * 1.5);
    let border = f.color * (0.62 + 0.3 * round_ + 0.14 * twist * round_);
    c = mix(c, border, (1.0 - smoothstep(12.0, 13.5, f.edge)) * (1.0 - f.solid));
    return vec4f(c * lit, 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 5.0);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
