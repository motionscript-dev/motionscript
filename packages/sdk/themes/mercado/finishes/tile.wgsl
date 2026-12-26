// Painted tile: one flower to a tile, a ring where four meet.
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
    let q = fract(face(f) / unit) - 0.5;
    let s = 1.2 * f.px / unit;
    let r = length(q);
    let a = atan2(q.y, q.x);
    let corner = length(abs(q) - 0.5);
    var c = f.paper;
    c = mix(c, f.color, 1.0 - smoothstep(-s, s, corner - 0.17));
    c = mix(c, f.ink, 1.0 - smoothstep(-s, s, abs(corner - 0.25) - 0.022));
    let petals = 0.13 + 0.17 * pow(abs(cos(a * 2.0)), 1.6);
    c = mix(c, f.ink, 1.0 - smoothstep(-s, s, r - petals));
    let inner = 0.07 + 0.13 * pow(abs(cos(a * 2.0)), 2.2);
    c = mix(c, f.color, 1.0 - smoothstep(-s, s, r - inner));
    c = mix(c, f.paper, 1.0 - smoothstep(-s, s, r - 0.05));
    let grout = 0.5 - max(abs(q.x), abs(q.y));
    c = mix(c, mix(f.paper, f.ink, 0.22), 1.0 - smoothstep(0.008 - s, 0.008 + s, grout));
    let shade = (1.0 - smoothstep(-0.05, 0.42, f.light)) * f.solid;
    return vec4f(c * mix(1.0, 0.62, shade), 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 108.0);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
