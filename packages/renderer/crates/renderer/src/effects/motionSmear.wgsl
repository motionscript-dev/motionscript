// motionSmear: the average of what passes each pixel while the layer moves on from `start` by `step`, `taps` times.
// Matrices are of the frame's own units, a point (x, y, 1) to its place; averaged as light, as an exposure is.

const TILE_CLAMP: bool = false;
const FILTER_NEAREST: bool = false;

fn to_light(c: vec3f) -> vec3f {
    return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn to_screen(c: vec3f) -> vec3f {
    return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

fn effect(p: vec2f) -> vec4f {
    let step = mat3x3f(param_step(0u), param_step(1u), param_step(2u));
    let start = mat3x3f(param_start(0u), param_start(1u), param_start(2u));
    let taps = u32(param_taps());
    // Rows, so a point is multiplied from the left.
    var at = vec3f(p / u.scale, 1.0) * start;
    var sum = vec4f(0.0);
    for (var i = 0u; i < taps; i++) {
        if (at.z > 1e-6) {
            let c = src(at.xy / at.z * u.scale);
            sum += vec4f(to_light(max(unpremul(c), vec3f(0.0))) * c.a, c.a);
        }
        at = at * step;
    }
    sum /= f32(taps);
    return premul(to_screen(unpremul(sum)), sum.a);
}
