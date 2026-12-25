// Cut lines that follow the form and swell in the shade; the light is bare paper.
fn finish(f: Finish) -> vec4f {
    let gap = 5.6;
    let shade = clamp(0.62 - f.light * 0.72, 0.0, 1.0);
    let wide = gap * (0.04 + 0.78 * pow(shade, 1.25)) * f.strength;
    let one = lines(f, upward(f), gap, wide);
    // A second cut crosses the first only in the deepest shade.
    let two = lines(f, (f.at.x + f.at.z) * 0.7071 + upward(f) * 0.5, gap * 1.15, gap * 0.3) * smoothstep(0.82, 0.95, shade);
    let edge = (1.0 - smoothstep(1.2 - f.soft, 1.2 + f.soft, f.edge)) * f.solid;
    return vec4f(mix(f.paper, f.color, max(max(one, two), edge)), 1.0);
}
