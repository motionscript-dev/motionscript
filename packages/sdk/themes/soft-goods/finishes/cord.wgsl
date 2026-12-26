// Corduroy: soft ribs with a nap. Round a turned form the ribs run up it and meet at the top.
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
    let round_ = f.solid > 0.5 && f.plane < 0.5;
    var q = face(f) / unit;
    if (round_) { q = vec2f(atan2(f.at.z, f.at.x) / 6.28319 * 52.0, f.at.y / unit); }
    let x = fract(q.x) - 0.5;
    let rib = sqrt(max(1.0 - pow(abs(x) * 2.0, 3.0), 0.0));
    let nap = blotches(vec3f(q.x * 5.0, q.y * 1.1, 2.0), 3) - 0.5;
    let side = 0.5 - x;
    let lit = mix(1.0, mix(0.62, 1.06, smoothstep(0.02, 0.75, f.light)), f.solid);
    let c = mix(f.color * vec3f(0.5, 0.4, 0.5), f.color, rib) * (0.88 + 0.22 * side * rib) * (1.0 + nap * 0.16 * f.strength) * lit;
    return vec4f(c, 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 19.0);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
