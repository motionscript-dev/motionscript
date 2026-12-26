// Smooth, bright plastic: clean color, a soft bounce from below, one small window of light.
fn finish(f: Finish) -> vec4f {
    if (f.solid < 0.5) {
        let t = smoothstep(-0.1, 1.1, f.light);
        var c = mix(f.color, mix(f.color, f.paper, 0.24), t);
        c = mix(c, f.paper, (1.0 - smoothstep(1.0, 2.6, f.edge)) * t * 0.45);
        return vec4f(c, 1.0);
    }
    let lit = smoothstep(0.0, 0.9, f.light);
    let deep = f.color * f.color * 0.55 + f.color * 0.28;
    var c = mix(deep, f.color, lit);
    c = mix(c, mix(f.color, f.paper, 0.45), smoothstep(0.45, 1.0, f.light) * 0.5);
    c = mix(c, f.paper, smoothstep(0.955, 0.985, f.light) * 0.8 * (1.0 - f.plane));
    c = mix(c, mix(f.color, f.paper, 0.6), pow(1.0 - f.facing, 2.4) * 0.6 * (1.0 - f.plane));
    c = mix(c, mix(f.color, f.paper, 0.6), (1.0 - smoothstep(1.4, 3.2, f.edge)) * f.plane * 0.6);
    return vec4f(c, 1.0);
}
