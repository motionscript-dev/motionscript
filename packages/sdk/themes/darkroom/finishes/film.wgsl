// A black and white photograph: one soft lamp, deep but open shadows, a thin light from behind, and film grain.
fn finish(f: Finish) -> vec4f {
    let g = (fx_hash(vec3f(floor(f.page / 1.5), 3.0)) + fx_hash(vec3f(floor(f.page / 3.0), 9.0)) - 1.0) * 0.045 * f.strength;
    if (f.solid < 0.5) {
        return vec4f(f.color * mix(0.94, 1.03, smoothstep(-0.1, 1.1, f.light)) + g * 0.7, 1.0);
    }
    let lit = smoothstep(0.0, 0.95, f.light);
    var c = f.color * mix(0.2, 1.0, pow(lit, 0.9));
    c = mix(c, f.paper, smoothstep(0.7, 1.0, f.light) * 0.2);
    c = mix(c, mix(f.color, f.paper, 0.35), pow(1.0 - f.facing, 3.6) * 0.5 * (1.0 - f.plane));
    c = mix(c, mix(f.color, f.paper, 0.3), (1.0 - smoothstep(1.2, 2.6, f.edge)) * f.plane * 0.45);
    return vec4f(c + g * (0.5 + 0.5 * lit), 1.0);
}
