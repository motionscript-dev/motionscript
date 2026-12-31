// Pen and ink: the darker a place is, the more strokes cross on it. They lie on the thing and move with it, and stay as far apart on
// the screen however near it is.
//
// Lighting.shader(HATCHING, { uniforms: { paper: [0.97, 0.95, 0.9], ink: [0.1, 0.1, 0.14], gap: 7, wobble: 0.6 } })

struct Params {
    paper: vec3f,
    ink: vec3f,
    // px between two strokes
    gap: f32,
    // how unsteady the hand is, 0 to 1
    wobble: f32,
}

// Strokes where a stack of planes cuts the thing, `dark` (0 to 1) of the way to touching. A drawn pixel is `px` of the picture's
// wide: less than 1 where it is drawn larger, as for an export.
fn strokes(p: vec3f, across: vec3f, dark: f32, px: f32) -> f32 {
    let along = dot(p, across);
    let drawn = max(fwidth(along), 1e-5);
    let pixel = drawn / px;
    // A gap doubles where the thing is twice as far, so that strokes keep their places on it.
    let gap = exp2(ceil(log2(pixel * u.gap)));
    let shaken = along / gap + (noise3(p / gap * 0.12) - 0.5) * u.wobble;
    let off = abs(fract(shaken) - 0.5) * 2.0;
    let edge = 1.5 * drawn / gap;
    let wide = dark * 0.75;
    return (1.0 - smoothstep(wide - edge, wide + edge, off)) * smoothstep(0.0, 0.12, dark);
}

fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
    var light = around;
    for (var i = 0u; i < light_count(); i++) {
        let l = light_here(i);
        light += l.color * l.shadow * max(dot(s.normal, l.direction), 0.0);
    }
    // A dark thing is hatched more in the same light.
    let luma = vec3f(0.2126, 0.7152, 0.0722);
    let tone = 1.0 - sqrt(saturate(dot(light, luma) * mix(1.0, dot(s.color, luma), 0.75)));

    let px = fwidth(in.pixel.x);
    let first = strokes(in.local, normalize(vec3f(1.0, 1.0, 0.35)), saturate((tone - 0.02) * 1.25), px);
    let second = strokes(in.local, normalize(vec3f(1.0, -1.0, 0.45)), saturate((tone - 0.28) * 1.5), px);
    let third = strokes(in.local, normalize(vec3f(0.15, 1.0, -0.8)), saturate((tone - 0.52) * 1.8), px);
    // An outline where the thing turns away; what is flat has none, however far it runs.
    let round = smoothstep(0.002, 0.006, length(fwidth(in.normal)) / px);
    let rim = (1.0 - smoothstep(0.18, 0.28, abs(dot(in.normal, in.view)))) * round;
    let inked = 1.0 - (1.0 - first) * (1.0 - second) * (1.0 - third) * (1.0 - rim);
    return mix(to_linear(u.paper), to_linear(u.ink), inked);
}
