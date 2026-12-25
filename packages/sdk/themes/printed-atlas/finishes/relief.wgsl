// Cut card: three flat tones by how a face stands to the light, and nothing between them.
fn finish(f: Finish) -> vec4f {
    let shade = mix(f.color, f.ink, 0.34);
    let bright = mix(f.color, vec3f(1.0), 0.24);
    var c = mix(shade, f.color, smoothstep(0.1, 0.13, f.light));
    c = mix(c, bright, smoothstep(0.74, 0.77, f.light));
    return vec4f(mix(f.color, c, f.strength), 1.0);
}
