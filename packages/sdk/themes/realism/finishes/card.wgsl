// Heavy matt card under a studio light: a slow fall-off across it, a fine tooth, and a lit edge where it was cut.
fn finish(f: Finish) -> vec4f {
    let tooth = (fx_hash(vec3f(floor(f.page / 1.5), 5.0)) + fx_hash(vec3f(floor(f.page / 4.0), 13.0)) - 1.0) * 0.022 * f.strength;
    let fall = mix(0.9, 1.05, smoothstep(-0.1, 1.1, f.light));
    var c = f.color * mix(1.0, fall, f.strength);
    c = mix(c, f.paper, (1.0 - smoothstep(0.6, 2.2, f.edge)) * smoothstep(0.35, 1.0, f.light) * 0.22 * f.strength);
    return vec4f(c + tooth, 1.0);
}
