// Terrazzo: stone chips in a smooth ground. Strength is how many chips there are, from none to packed; size is how big.
/** Two sizes a texture can be drawn at on a solid, whole doublings apart, and how far it is from one to the other. A flat shape has one. */
fn span(f: Finish, wide: f32) -> vec3f {
    let w = max(f.px * wide * f.size, 1e-6);
    if (f.solid < 0.5) { return vec3f(w, w, 0.0); }
    let l = log2(w); let k = floor(l);
    return vec3f(exp2(k), exp2(k + 1.0), smoothstep(0.3, 0.7, l - k));
}
struct Cell { edge: f32, id: f32, near: f32 }
/** The nearest of a scatter of cells: how far its border is, which it is, how far its middle is. */
fn cell_at(p: vec3f, n: vec3f, solid: f32) -> Cell {
    let i = floor(p);
    var d1 = 99.0; var d2 = 99.0;
    var a = vec3f(0.0); var b = vec3f(0.0); var id = 0.0;
    for (var x = -1; x <= 1; x++) { for (var y = -1; y <= 1; y++) { for (var z = -1; z <= 1; z++) { if (solid < 0.5 && z != 0) { continue; }
        let c = i + vec3f(f32(x), f32(y), f32(z)) + 300.0;
        var s = c - 300.0 + 0.12 + 0.76 * vec3f(fx_hash(c), fx_hash(c + 17.3), fx_hash(c + 41.7));
        if (solid < 0.5) { s.z = p.z; }
        let d = distance(p, s);
        if (d < d1) { d2 = d1; b = a; d1 = d; a = s; id = fx_hash(c + 77.1); } else if (d < d2) { d2 = d; b = s; }
    } } }
    let m = normalize(b - a);
    let along = select(1.0, sqrt(max(1.0 - pow(dot(m, normalize(n)), 2.0), 0.0)), solid > 0.5);
    return Cell(dot(0.5 * (a + b) - p, m) / max(along, 0.2), id, d1);
}
fn look(f: Finish, unit: f32) -> vec4f {
    let p = f.at / unit;
    let warp = vec3f(lumps(p * 2.0 + 9.0), lumps(p * 2.0 + 31.0), 0.0) * 0.16;
    let big = cell_at(p + warp, f.normal, f.solid);
    let many = clamp(f.strength, 0.0, 1.0);
    let pick = fract(big.id * 7.31);
    var chip = f.paper;
    if (pick < 0.2) { chip = f.ink; } else if (pick < 0.62) { chip = mix(f.color, f.paper, 0.5); }
    let s = f.soft * f.px / unit + 0.008;
    let inset = mix(0.27, 0.14, many);
    let on = smoothstep(inset - s, inset + s, big.edge) * step(big.id, 0.12 + 0.8 * many);
    let deep = f.color * vec3f(0.72, 0.56, 0.66);
    let shade = (1.0 - smoothstep(-0.05, 0.42, f.light)) * f.solid;
    return vec4f(mix(mix(f.color, chip, on), deep, shade * 0.72), 1.0);
}
fn finish(f: Finish) -> vec4f {
    let s = span(f, 62.0);
    if (s.z <= 0.0) { return look(f, s.x); }
    if (s.z >= 1.0) { return look(f, s.y); }
    return mix(look(f, s.x), look(f, s.y), s.z);
}
