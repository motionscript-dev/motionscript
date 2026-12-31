// Two flat bands: the lit side and the dark one, which is not black.
//
// Lighting.shader(TOON, { uniforms: { edge: 0.4, dark: 0.7 } })

struct Params {
    // where the bands meet: 0 at the light's horizon, 1 only what faces it
    edge: f32,
    // how much of the light the dark band has
    dark: f32,
}

fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f {
    let facing = dot(s.normal, l.direction);
    // As wide as a pixel, for a clean edge.
    let soft = fwidth(facing) * 0.5;
    let band = mix(u.dark, 1.0, smoothstep(u.edge - soft, u.edge + soft + 1e-4, facing));
    return s.color * l.color * l.shadow * band;
}

fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
    return s.color * around;
}
