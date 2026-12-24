// The side of a stick rubbed over a board: broad strokes in the shade, a drawn edge, and the board's tooth through both.
fn finish(f: Finish) -> vec4f {
    let tooth = grain(f, 4.5);
    let along = f.at.x * 0.55 + f.at.y * 0.8 + f.at.z * 0.55;
    let strokes = lines(f, along + (grain(f, 70.0) - 0.5) * f.px * 9.0, 17.0, 11.0);
    let shade = mix(mix(0.62, 1.0, smoothstep(0.4, -0.4, f.light)), smoothstep(0.5, 0.2, f.light), f.solid);
    let edge = (1.0 - smoothstep(3.6, 5.4, f.edge + (tooth - 0.5) * 3.0)) * f.solid;
    let bite = smoothstep(0.74, 0.46, tooth);
    let laid = max(strokes * shade * 0.6 * min(f.strength, 1.0), edge) * bite + 0.05;
    return vec4f(mix(f.paper, f.color, laid), 1.0);
}
