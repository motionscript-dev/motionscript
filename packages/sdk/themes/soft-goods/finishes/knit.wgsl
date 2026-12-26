// Stocking stitch: rows of small V's in soft yarn.
/** Two sizes a texture can be drawn at on a solid, whole doublings apart, and how far it is from one to the other. A flat shape has one. */
fn span(f: Finish, wide: f32) -> vec3f {
    let w = max(f.px * wide * f.size, 1e-6);
    if (f.solid < 0.5) { return vec3f(w, w, 0.0); }
    let l = log2(w); let k = floor(l);
    return vec3f(exp2(k), exp2(k + 1.0), smoothstep(0.3, 0.7, l - k));
}
fn look(f: Finish, unit: f32) -> vec4f {
    let n = abs(f.normal);
    var p = vec2f(f.at.x, f.at.y);
    if (f.solid > 0.5) {
        p = vec2f(f.at.x, -f.at.y);
        if (n.y > 0.8) { p = f.at.xz; } else if (n.x > n.z) { p = vec2f(f.at.z, -f.at.y); }
    }
    let q = p / unit;
    let a = abs(fract(q.x) - 0.5) * 2.0;
    let v = q.y / 0.84375 + a * 0.62;
    let row = fract(v);
    let yarn = pow(max(sin(3.14159 * row), 0.0), 0.55) * pow(max(sin(3.14159 * clamp(a, 0.02, 0.98)), 0.0), 0.4);
    let stitch = fx_hash(vec3f(floor(q.x), floor(v), 5.0));
    let ply = 0.5 + 0.5 * sin((row * 1.1 + a * 1.6) * 16.0);
    let lit = mix(1.08, mix(0.5, 1.06, smoothstep(0.02, 0.8, f.light)), f.solid);
    let depth = mix(1.0, 0.46 + 0.6 * yarn + 0.07 * ply * yarn, min(f.strength, 1.0));
    let c = mix(f.color * vec3f(0.55, 0.47, 0.56), f.color, clamp(depth, 0.0, 1.0)) * lit * (0.95 + 0.1 * stitch);
    return vec4f(mix(c, f.paper, 0.05 * yarn), 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 16.0);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
