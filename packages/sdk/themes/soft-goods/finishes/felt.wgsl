// Pressed wool: a flat, matte ground of short crossing fibres.
fn strand(q: vec2f, turn: f32, seed: f32) -> f32 {
    let r = turned(q, turn) + 4.0 * vec2f(lumps(vec3f(q / 19.0, seed)), lumps(vec3f(q / 17.0, seed + 5.0)));
    return lumps(vec3f(r.x / 17.0, r.y / 1.7, seed)) - 0.5;
}
fn finish(f: Finish) -> vec4f {
    let q = (f.at.xy + vec2f(f.at.z)) / max(f.px * f.size, 1e-6);
    let hair = strand(q, 0.35, 1.0) + strand(q, 1.5, 11.0) + strand(q, 2.6, 23.0);
    let lit = mix(1.0, mix(0.62, 1.04, smoothstep(0.02, 0.75, f.light)), f.solid);
    return vec4f(f.color * lit * (1.0 + hair * 0.085 * f.strength), 1.0);
}
