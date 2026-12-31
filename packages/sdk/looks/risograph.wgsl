// A print in two inks: one in dots for the shade and for what is cool, the other for what is warm, laid a little off each other on paper.
//
// Lighting.shader(RISOGRAPH, { uniforms: { paper: [0.96, 0.94, 0.88], shade: [0.16, 0.24, 0.6], overlay: [1, 0.36, 0.33], dots: 7, grain: 0.35 } })

struct Params {
    paper: vec3f,
    // the ink of the shade
    shade: vec3f,
    // the ink of what is warm
    overlay: vec3f,
    // px between two dots
    dots: f32,
    // how much paper shows through, 0 to 1
    grain: f32,
}

fn screen_of(pixel: vec2f, angle: f32) -> f32 {
    let p = rotate(pixel, angle) * 6.2831853 / u.dots;
    return 0.5 + 0.25 * (cos(p.x) + cos(p.y));
}

fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
    var light = around;
    for (var i = 0u; i < light_count(); i++) {
        let l = light_here(i);
        light += l.color * l.shadow * max(dot(s.normal, l.direction), 0.0);
    }
    let luma = vec3f(0.2126, 0.7152, 0.0722);
    let tone = 1.0 - sqrt(saturate(dot(light, luma)));

    // A warm thing is printed in the flat ink, a cool one in the ink of the shade, and what is white in neither.
    let high = max(s.color.r, max(s.color.g, s.color.b));
    let colourful = (high - min(s.color.r, min(s.color.g, s.color.b))) / max(high, 1e-3);
    let warm = smoothstep(-0.2, 0.3, s.color.r - s.color.b);
    let dots = screen_of(in.pixel, 0.52);
    let shade = smoothstep(dots - 0.08, dots + 0.08, max(tone * 1.6 - 0.22, colourful * (1.0 - warm) * (0.45 + tone)));
    // Off by two pixels, as the second time through the press is.
    let others = screen_of(in.pixel + 2.0, 1.31);
    let second = smoothstep(others - 0.08, others + 0.08, colourful * warm * 1.4 - 0.1);

    let worn = 1.0 - u.grain * smoothstep(0.45, 0.85, fbm(in.pixel * 0.35));
    let one = mix(vec3f(1.0), to_linear(u.shade), shade * worn);
    let two = mix(vec3f(1.0), to_linear(u.overlay), second * (1.0 - u.grain * smoothstep(0.5, 0.9, fbm(in.pixel * 0.3 + 40.0))));
    return to_linear(u.paper) * one * two;
}
