// Soft clay, lit from behind: light creeps round to the dark side, which keeps its colour, and the outline glows.
//
// Lighting.shader(CLAY, { uniforms: { rim: [0.55, 0.75, 1], glow: 1.2, wrap: 0.5, warmth: 0.35 } })

struct Params {
    rim: vec3f,
    // how bright the outline is
    glow: f32,
    // how far light creeps round, 0 to 1
    wrap: f32,
    // how much redder the shade is than the light, 0 to 1
    warmth: f32,
}

fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f {
    let facing = dot(s.normal, l.direction);
    let lit = saturate((facing + u.wrap) / (1.0 + u.wrap));
    // Where light only creeps, a shadow has no edge to fall with.
    let seen = mix(1.0, l.shadow, smoothstep(-0.2, 0.4, facing));
    let creep = lit * lit * seen;
    let deep = mix(vec3f(1.0), vec3f(1.0, 0.55, 0.4), u.warmth * (1.0 - creep));
    return s.color * deep * creep * l.color;
}

fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
    let edge = pow(1.0 - saturate(dot(s.normal, in.view)), 3.0);
    // From above, as a lamp behind it would be.
    let above = 0.35 + 0.65 * saturate(s.normal.y * 0.5 + 0.5);
    return s.color * around + to_linear(u.rim) * u.glow * edge * above * around;
}
