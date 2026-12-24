// The side of a stick rubbed over a board: the tooth of the board shows through, more of it in the shade.
fn finish(f: Finish) -> vec4f {
    let tooth = grain(f, 5.0);
    let along = (f.at.x + f.at.y * 1.15 + f.at.z) * 0.66 / max(f.px, 1e-9);
    let rub = 0.5 + 0.5 * sin(along / (5.5 * f.size) + (grain(f, 90.0) - 0.5) * 7.0);
    let pressed = mix(0.34, 0.92, smoothstep(-0.55, 0.75, f.light));
    let laid = smoothstep(0.0, 0.34, pressed + (rub - 0.5) * 0.3 - tooth * 0.92);
    let edge = (1.0 - smoothstep(1.5, 4.5, f.edge + (tooth - 0.5) * 3.0)) * 0.9;
    return vec4f(mix(f.paper, f.color, max(laid * 0.86 * min(f.strength, 1.0), edge)), 1.0);
}
