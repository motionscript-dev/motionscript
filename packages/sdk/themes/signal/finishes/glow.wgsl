// Light held in a soft material: color all the way through, violet where it thins at the rim, no hard shine.
fn finish(f: Finish) -> vec4f {
    let violet = vec3f(0.72, 0.50, 1.0);
    let film = (fx_hash(vec3f(floor(f.page), 5.0)) - 0.5) * 0.028 * f.strength;
    if (f.solid < 0.5) {
        let t = smoothstep(-0.2, 1.1, f.light);
        var c = mix(mix(f.color, violet, 0.4) * 0.66, f.color, t);
        // Light gathers in from the edge, where the shape has one to tell.
        let gather = exp(-f.edge / 26.0);
        c = mix(c, mix(f.color, f.paper, 0.42), gather * (0.35 + 0.4 * t));
        return vec4f(c + film, clamp(0.7 + 0.22 * t + 0.3 * gather, 0.0, 1.0));
    }
    let lit = smoothstep(0.0, 1.0, f.light);
    let deep = mix(f.ink, mix(f.color, violet, 0.45), 0.5);
    var c = mix(deep, f.color, smoothstep(0.0, 0.8, lit));
    c = mix(c, mix(f.color, f.paper, 0.4), smoothstep(0.35, 1.0, lit) * 0.42);
    let rim = pow(1.0 - f.facing, 1.8) * (1.0 - f.plane);
    c = mix(c, mix(mix(f.color, violet, 0.5), f.paper, 0.32), max(rim * 0.72, (1.0 - smoothstep(1.4, 3.0, f.edge)) * f.plane * 0.5));
    return vec4f(c + film, 1.0);
}
