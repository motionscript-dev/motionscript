// Polished dark glass: deep in the middle, one curved window of light, a thin bright rim and a faint warm return.
fn finish(f: Finish) -> vec4f {
    if (f.solid < 0.5) { return vec4f(mix(f.color, f.paper, smoothstep(-0.1, 1.1, f.light) * 0.12), 1.0); }
    var c = f.color * mix(0.35, 1.0, smoothstep(0.0, 1.0, f.light));
    c = mix(c, f.paper, smoothstep(0.60, 0.74, f.light) * (1.0 - smoothstep(0.74, 0.86, f.light) * 0.75) * 0.55);
    c = mix(c, f.ink, (1.0 - smoothstep(0.2, 0.5, f.light)) * smoothstep(0.0, 0.4, f.light) * 0.16);
    return vec4f(mix(c, f.paper, pow(1.0 - f.facing, 2.5) * 0.35 * (1.0 - f.plane)), 1.0);
}
