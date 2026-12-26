// A wallpaper of slow folds, three colors melting into each other.
fn finish(f: Finish) -> vec4f {
    let q = f.at.xy / (1500.0 * f.size);
    let bend = q.y + 0.32 * sin(q.x * 2.6 + 0.6) + 0.14 * sin(q.x * 5.1 + q.y * 3.0);
    let a = 0.5 + 0.5 * sin(bend * 5.2);
    let b = 0.5 + 0.5 * sin((q.x * 0.9 - bend * 0.8) * 4.4 + 1.8);
    var c = mix(f.color, f.ink, smoothstep(0.1, 0.95, a));
    c = mix(c, f.paper, smoothstep(0.25, 1.0, b) * 0.75);
    return vec4f(c + (fx_hash(vec3f(floor(f.at.xy), 2.0)) - 0.5) * 0.012, 1.0);
}
