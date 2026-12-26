// One ink, on or off: an ordered pattern of square pixels stands in for every grey.
fn b2(p: vec2f) -> f32 { let a = floor(p); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
fn b4(p: vec2f) -> f32 { return b2(p * 0.5) * 0.25 + b2(p); }
fn finish(f: Finish) -> vec4f {
    let p = floor(f.page / (5.0 * f.size));
    let level = b4(p * 0.5) * 0.25 + b2(p) + 0.008;
    let tone = mix(smoothstep(1.05, -0.35, f.light), clamp(0.56 - f.light * 0.62, 0.0, 1.0), f.solid);
    let on = step(level, mix(1.0, tone, min(f.strength, 1.0)));
    let edge = step(f.edge, 3.0) * f.solid;
    return vec4f(mix(f.paper, f.color, max(on, edge)), 1.0);
}
