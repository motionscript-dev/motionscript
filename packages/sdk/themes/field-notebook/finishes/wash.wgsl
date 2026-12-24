// Watercolour on paper: it pools at the edge, dries in blotches, and a second glaze lies in the shade.
fn finish(f: Finish) -> vec4f {
    let w = grain(f, 120.0);
    let slow = lumps(f.at / max(f.px * 150.0, 1e-6) * mix(1.0, 0.0, f.solid) + f.at * 2.6 * f.solid + 40.0);
    let dry = f.edge - max(slow - 0.62, 0.0) * mix(26.0, 34.0, f.solid);
    let body = smoothstep(0.0, 2.5, dry);
    let pool = exp(-max(dry, 0.0) / 5.0);
    var c = glaze(f.paper, f.color, body * (0.46 + 0.7 * w + 0.35 * pool));
    let turn = 0.16 - f.light + ((slow - 0.5) * 0.3 + (w - 0.5) * 0.07) * (1.0 - f.plane * f.solid);
    let dark = smoothstep(0.0, 0.035, turn);
    let deep = mix(f.color, f.ink, 0.28);
    c = glaze(c, deep, dark * body * (0.42 + 0.5 * w + 0.35 * exp(-max(turn, 0.0) / 0.035)) * f.strength);
    // A few pen strokes where the shade is deepest.
    let room = smoothstep(0.34, 0.5, turn) * smoothstep(3.0, 12.0, f.edge) * f.solid;
    let pen = lines(f, upward(f) + f.at.x * 0.22 + (slow - 0.5) * 0.06, 13.0, 1.5 * room);
    return vec4f(mix(c, f.ink, pen * 0.75), 1.0);
}
