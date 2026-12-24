// Ink wiped by hand so it fades towards the light, over the grain of the block it was printed from.
fn finish(f: Finish) -> vec4f {
    let q = f.page / f.size;
    let warp = lumps(vec3f(q.x / 260.0, q.y / 70.0, 3.0)) * 26.0;
    let fibre = blotches(vec3f(q.x / 210.0, (q.y + warp) / 3.4, 7.0), 3);
    let fade = smoothstep(-0.15, 1.0, f.light);
    var c = mix(mix(f.color, f.ink, 0.16), f.color, smoothstep(-0.7, -0.1, f.light));
    c = mix(c, f.paper, fade * 0.62);
    // The block's high fibres print, the low ones miss.
    c = mix(c, f.paper, smoothstep(0.6, 0.86, fibre) * 0.42 * f.strength);
    let edge = (1.0 - smoothstep(1.3 - f.soft, 1.3 + f.soft, f.edge)) * f.solid;
    return vec4f(mix(c, f.ink, edge), 1.0);
}
