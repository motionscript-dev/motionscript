// ─── Environment ────────────────────────────────────────────────────────────

// Where a direction lies on the sky's equirectangular map.
fn sky_uv(d: vec3<f32>) -> vec2<f32> {
    return vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * RECIPROCAL_PI);
}

const ENV_LEVELS: f32 = 6.0;
const ENV_CURVE: f32 = 1.4;

// The level of the map blurred for a roughness.
fn env_level(roughness: f32) -> f32 {
    return pow(saturate(roughness), 1.0 / ENV_CURVE) * (ENV_LEVELS - 1.0);
}

fn env_dir(dir: vec3<f32>) -> vec3<f32> {
    return frame.env_turn[0].xyz * dir.x + frame.env_turn[1].xyz * dir.y + frame.env_turn[2].xyz * dir.z;
}

// The environment's radiance from a direction, blurred as a surface of this roughness mirrors it.
fn env_radiance(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    if (frame.env.w < 0.5) {
        return vec3<f32>(0.0);
    }
    return textureSampleLevel(sky_tex, sky_sampler, sky_uv(normalize(env_dir(dir))), env_level(roughness)).rgb * frame.env.rgb;
}

// What a white matt surface facing `n` sends back of the environment: its irradiance over pi.
fn env_diffuse(n: vec3<f32>) -> vec3<f32> {
    if (frame.env.w < 0.5) {
        return vec3<f32>(0.0);
    }
    let d = env_dir(n);
    let c = frame.env_light[0].rgb
        + frame.env_light[1].rgb * d.y + frame.env_light[2].rgb * d.z + frame.env_light[3].rgb * d.x
        + frame.env_light[4].rgb * (d.x * d.y) + frame.env_light[5].rgb * (d.y * d.z)
        + frame.env_light[6].rgb * (3.0 * d.z * d.z - 1.0) + frame.env_light[7].rgb * (d.x * d.z)
        + frame.env_light[8].rgb * (d.x * d.x - d.y * d.y);
    // Nine colours go below zero opposite a strong light. Rounded off, for a plain clamp draws an edge there.
    let least = 0.05 * frame.env_light[0].rgb;
    return 0.5 * (c + sqrt(c * c + least * least)) * frame.env.rgb;
}

// The world direction through a pixel.
fn background_dir(frag: vec2<f32>) -> vec3<f32> {
    let ndc = vec2<f32>(frag.x * frame.viewport.z * 2.0 - 1.0, 1.0 - frag.y * frame.viewport.w * 2.0);
    let v = vec3<f32>((ndc.x + frame.proj[2][0]) / frame.proj[0][0], (ndc.y + frame.proj[2][1]) / frame.proj[1][1], -1.0);
    let d = select(v, vec3<f32>(0.0, 0.0, -1.0), frame.camera.w > 0.5);
    return normalize((frame.unview * vec4<f32>(d, 0.0)).xyz);
}
