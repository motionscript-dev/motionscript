// ─── Lights (lights_pars_begin) ─────────────────────────────────────────────

struct Incident {
    // towards the light
    direction: vec3<f32>,
    color: vec3<f32>,
};

// A sun's, point light's or spot's light at `p`, before shadows.
fn incident_light(light: LightU, p: vec3<f32>) -> Incident {
    let kind = u32(light.info.x);
    if (kind == 2u) {
        return Incident(light.position.xyz, light.color.rgb);
    }
    let to = light.position.xyz - p;
    let d = length(to);
    var out = Incident(to / max(d, 1e-5), light.color.rgb);
    if (kind == 4u) {
        out.color = out.color * smoothstep(light.params.z, light.params.w, dot(out.direction, light.direction.xyz));
    }
    out.color = out.color * distance_attenuation(d, light.params.x, light.params.y);
    return out;
}

fn distance_attenuation(d: f32, cutoff: f32, decay: f32) -> f32 {
    var falloff = 1.0 / max(pow(d, decay), 0.01);
    if (cutoff > 0.0) {
        let r = d / cutoff;
        falloff = falloff * pow2(saturate(1.0 - r * r * r * r));
    }
    return falloff;
}
