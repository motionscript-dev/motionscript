// Nothing is filled: ruled lines carry the shade, a second set crosses them where it is deepest, and a fine line closes the edge.
fn finish(f: Finish) -> vec4f {
    let gap = 9.0;
    let one = lines(f, (f.at.x + f.at.y + f.at.z) * 0.7071, gap, 1.35) * smoothstep(0.34, 0.3, f.light);
    let two = lines(f, (f.at.x - f.at.y + f.at.z) * 0.7071, gap, 1.35) * smoothstep(-0.18, -0.22, f.light);
    let edge = (1.0 - smoothstep(1.4 - f.soft, 1.4 + f.soft, f.edge)) * f.solid;
    return vec4f(mix(f.paper, f.color, max(max(one, two) * 0.85 * f.strength, edge)), 1.0);
}
