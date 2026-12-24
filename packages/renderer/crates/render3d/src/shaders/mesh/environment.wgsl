// ─── Environment ────────────────────────────────────────────────────────────

// Where a direction lies on the sky's equirectangular map.
fn sky_uv(d: vec3<f32>) -> vec2<f32> {
    return vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * RECIPROCAL_PI);
}

// The environment's radiance from a direction: the constant room, or the sky's map, blurred by roughness
// (its levels are prefiltered for it).
fn env_radiance(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    if (frame.env.w < 1.5) {
        return frame.env.rgb;
    }
    let level = saturate(roughness) * (frame.fog_params.w - 1.0);
    let d = normalize(frame.env_turn[0].xyz * dir.x + frame.env_turn[1].xyz * dir.y + frame.env_turn[2].xyz * dir.z);
    return textureSampleLevel(sky_tex, sky_sampler, sky_uv(d), level).rgb * frame.env.rgb;
}

// The world direction through a pixel.
fn background_dir(frag: vec2<f32>) -> vec3<f32> {
    let ndc = vec2<f32>(frag.x * frame.viewport.z * 2.0 - 1.0, 1.0 - frag.y * frame.viewport.w * 2.0);
    let v = vec3<f32>((ndc.x + frame.proj[2][0]) / frame.proj[0][0], (ndc.y + frame.proj[2][1]) / frame.proj[1][1], -1.0);
    let d = select(v, vec3<f32>(0.0, 0.0, -1.0), frame.camera.w > 0.5);
    return normalize((frame.unview * vec4<f32>(d, 0.0)).xyz);
}
