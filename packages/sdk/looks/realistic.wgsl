// The renderer's real light, one lamp at a time: matt light and a GGX highlight. What comes from all around stays the renderer's own.
// To begin from when a look is real light with something changed. The renderer's own knows more: the shape of a soft box,
// brushed metal, films and light under the skin.
//
// Lighting.shader(REALISTIC)

fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f {
    let facing = max(dot(s.normal, l.direction), 0.0);
    if (facing <= 0.0) {
        return vec3f(0.0);
    }
    let half = normalize(l.direction + in.view);
    let toward = max(dot(s.normal, in.view), 1e-3);
    let across = max(dot(s.normal, half), 0.0);
    let alpha = pow(max(s.roughness, 0.0525), 2.0);
    let a2 = alpha * alpha;

    // How many of the surface's grains mirror the lamp, how many of them are seen, and how well they mirror.
    let d = across * across * (a2 - 1.0) + 1.0;
    let grains = a2 / (d * d);
    let seen = 0.5 / (facing * sqrt(toward * toward * (1.0 - a2) + a2) + toward * sqrt(facing * facing * (1.0 - a2) + a2));
    let mirror = mix(vec3f(0.04), s.color, s.metalness);
    let shine = mirror + (1.0 - mirror) * pow(1.0 - max(dot(in.view, half), 0.0), 5.0);

    let matt = s.color * (1.0 - s.metalness);
    return (matt + shine * grains * seen) * l.color * l.shadow * facing;
}
