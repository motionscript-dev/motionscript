// ─── Indirect light ─────────────────────────────────────────────────────────

struct Indirect {
    // light bounced off the scene nearby
    bounce: vec3<f32>,
    // how much of the environment the surface sees
    visibility: f32,
};

// What the indirect layer (indirect.wgsl) says of this pixel.
fn indirect_light(pixel: vec2<f32>) -> Indirect {
    if (frame.places.x < 0.0 || !has(F_INDIRECT)) {
        return Indirect(vec3<f32>(0.0), 1.0);
    }
    let c = textureLoad(layers, vec2<i32>(pixel), i32(frame.places.x), 0);
    return Indirect(c.rgb, c.a);
}

// What a surface reflects of its surroundings: the scene where `reflection` (premultiplied) found it, and the
// environment `env` in the rest, as far as nothing hides it (`visibility`). Every source of indirect specular light
// joins here, added up, so none can take away light another never gave.
fn specular_surroundings(env: vec3<f32>, reflection: vec4<f32>, visibility: f32) -> vec3<f32> {
    return reflection.rgb + env * ((1.0 - reflection.a) * visibility);
}

// computeSpecularOcclusion: how much of a reflection the same visibility leaves.
fn specular_visibility(dot_nv: f32, visibility: f32, roughness: f32) -> f32 {
    return saturate(pow(dot_nv + visibility, exp2(-16.0 * roughness - 1.0)) - 1.0 + visibility);
}
