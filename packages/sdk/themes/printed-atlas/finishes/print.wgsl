// Dots of ink in the shade, one clean light on the lit side.
fn finish(f: Finish) -> vec4f {
    let dark = smoothstep(0.36, -0.42, f.light);
    let inked = mix(f.color, f.ink, 0.58);
    var c = mix(f.color, inked, dots(f, 7.0, dark) * f.strength);
    c = mix(c, mix(f.color, vec3f(1.0), 0.3), smoothstep(0.86, 0.89, f.light) * f.solid * 0.8);
    return vec4f(c, 1.0);
}
