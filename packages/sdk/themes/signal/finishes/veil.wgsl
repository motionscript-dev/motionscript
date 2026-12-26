// A deep ground with slow clouds of color in it, and enough film grain that no gradient shows a step.
fn finish(f: Finish) -> vec4f {
    let q = f.at.xy / (820.0 * f.size);
    let a = smoothstep(0.22, 0.85, blotches(vec3f(q + 3.0, 1.0), 2));
    let b = smoothstep(0.25, 0.88, blotches(vec3f(q * 0.9 + 11.0, 7.0), 2));
    var c = mix(f.color, f.ink, a * 0.34 * f.strength);
    c = mix(c, f.paper, b * 0.1 * f.strength);
    return vec4f(c + (fx_hash(vec3f(floor(f.at.xy), 2.0)) - 0.5) * 0.022, 1.0);
}
