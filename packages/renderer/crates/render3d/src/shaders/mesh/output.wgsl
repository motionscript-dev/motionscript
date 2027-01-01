// ─── Output ─────────────────────────────────────────────────────────────────

// The fog between this fragment and the eye, 0 where its material takes none.
var<private> fog_here: f32 = 0.0;
// In a mirror pass that fades (`frame.reflections.w`), how much of this fragment is kept, by its height off the mirror.
var<private> mirror_keep: f32 = 1.0;

fn fog_at(depth: f32) -> f32 {
    if (!has(F_FOG) || frame.fog.w < 0.5) {
        return 0.0;
    }
    if (frame.fog.w > 1.5) {
        let d = frame.fog_params.z;
        return 1.0 - exp(-d * d * depth * depth);
    }
    return smoothstep(frame.fog_params.x, frame.fog_params.y, depth);
}

struct Shaded {
    // linear, premultiplied
    @location(0) color: vec4<f32>,
    // What the tone curve leaves alone: how much of the colour is fog, and how much was a display colour already.
    @location(1) marks: vec4<f32>,
};

// What a script passes on for the passes over the picture: the lighting's, which runs last, or the surface's.
var<private> handed_on: vec4<f32> = vec4<f32>(0.0);

struct Handed {
    @location(0) color: vec4<f32>,
    @location(1) marks: vec4<f32>,
    @location(2) data: vec4<f32>,
};

// A surface's light as its pixel: fogged and premultiplied. `through` is how much of the background the light itself
// already stands in for: below 1 for glass with nothing behind it.
fn finish(light: vec3<f32>, alpha: f32, through: f32) -> Shaded {
    // A colour extrapolated past a sliver's edge can be negative, and one such pixel would spread through mips and bloom.
    let rgb = clamp(light, vec3<f32>(0.0), vec3<f32>(60000.0)) * (1.0 - fog_here) + frame.fog.rgb * (fog_here * through);
    if (has(F_STRAIGHT)) {
        return Shaded(vec4<f32>(saturate(rgb), alpha * mirror_keep), vec4<f32>(0.0));
    }
    let k = alpha * mirror_keep;
    let own = select(1.0 - fog_here, 0.0, has(F_TONE_MAPPED));
    return Shaded(vec4<f32>(rgb * k, through * k), vec4<f32>(fog_here * through * k, own * k, 0.0, through * k));
}

// A value that is a display colour as it stands (a normal, a depth).
fn finish_raw(value: vec3<f32>, alpha: f32) -> Shaded {
    return Shaded(vec4<f32>(srgb_eotf(saturate(value)) * alpha, alpha), vec4<f32>(0.0, alpha, 0.0, alpha));
}
