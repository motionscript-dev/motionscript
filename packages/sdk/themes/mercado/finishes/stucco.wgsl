// Lime-washed plaster: a painted wall in strong sun.
fn finish(f: Finish) -> vec4f {
    let broad = grain(f, 210.0) - 0.5;
    let fine = grain(f, 7.0) - 0.5;
    let deep = f.color * mix(vec3f(0.72, 0.56, 0.66), f.ink, 0.12);
    let shade = mix(smoothstep(0.35, -0.5, f.light) * 0.4, 1.0 - smoothstep(0.02, 0.5, f.light), f.solid);
    var c = mix(f.color, deep, shade * mix(1.0, 0.86, f.solid));
    c = c * (1.0 + (broad * 0.15 + fine * 0.1) * f.strength);
    return vec4f(mix(c, f.paper, max(broad, 0.0) * 0.12 * f.strength), 1.0);
}
