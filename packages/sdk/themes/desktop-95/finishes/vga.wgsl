// An early desktop: a raised edge on anything flat, and solids shaded in a few steps of a small palette.
fn b2(p: vec2f) -> f32 { let a = floor(p); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
fn finish(f: Finish) -> vec4f {
    let slope = vec2f(dpdx(f.edge), dpdy(f.edge));
    let one = max(abs(dpdx(f.at.x)), 1e-6);
    if (f.solid < 0.5) {
        let w = 4.0 * f.size;
        // The last pixel of a disc has no slope to go by; there the light's own side tells.
        let lit = select(slope.x + slope.y > 0.0, f.light > 0.5, f.edge < 2.5 * one && length(slope) < 0.92 * one);
        let s = 0.5 * one;
        let outer = select(f.ink, f.paper, lit);
        let inner = select(mix(f.color, f.ink, 0.42), mix(f.color, f.paper, 0.45), lit);
        return vec4f(mix(outer, mix(inner, f.color, smoothstep(2.0 * w - s, 2.0 * w + s, f.edge)), smoothstep(w - s, w + s, f.edge)), 1.0);
    }
    let p = floor(f.page / (3.0 * f.size));
    let b = b2(p * 0.5) * 0.25 + b2(p);
    let v = floor(clamp(0.24 + 0.9 * max(f.light, 0.0), 0.0, 1.0) * 5.0 + b) / 5.0;
    let shine = floor(smoothstep(0.86, 1.0, f.light) * 3.0 + b) / 3.0;
    return vec4f(mix(f.color * min(v, 1.0), f.paper, min(shine, 1.0) * 0.9), 1.0);
}
