// ─── Lights (lights_pars_begin) ─────────────────────────────────────────────

struct Incident {
    // towards the light
    direction: vec3<f32>,
    color: vec3<f32>,
};

// A light other than an even one or a sky's at `p`, before shadows: a soft box's is all of its light there, from where most of it
// comes.
fn incident_light(light: LightU, p: vec3<f32>) -> Incident {
    let kind = u32(light.info.x);
    if (kind == 2u || kind == 6u) {
        return Incident(light.position.xyz, light.color.rgb);
    }
    if (AREA && kind == 5u) {
        let from_panel = panel_light(light, p);
        return Incident(from_panel.xyz, light.color.rgb * (PI * from_panel.w));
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

// Light thins out with the square of the distance; `nearest`, squared, is as near as it gets brighter to.
fn distance_attenuation(d: f32, cutoff: f32, nearest: f32) -> f32 {
    var falloff = 1.0 / max(d * d, nearest);
    if (cutoff > 0.0) {
        let r = d / cutoff;
        falloff = falloff * pow2(saturate(1.0 - r * r * r * r));
    }
    return falloff;
}

// How much of the environment's light on a white surface at `p` the studio's panels no longer send there.
fn studio_shade(p: vec3<f32>, n: vec3<f32>, pixel: vec2<f32>, hard: bool, on: bool) -> vec3<f32> {
    var gone = vec3<f32>(0.0);
    let first = u32(frame.tone.w);
    for (var i = first; i < first + u32(frame.places.w); i = i + 1u) {
        let light = frame.lights[i];
        let facing = saturate(dot(n, light.position.xyz));
        let slot = i32(light.info.y);
        if (SHADOWS && on && slot >= 0) {
            gone = gone + light.color.rgb * (facing * (1.0 - pixel_shadow(slot, p, n, pixel, hard, facing > 0.0)));
        }
    }
    return gone;
}

fn luminance(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// What is left of the light on level ground at `p`, as a share of all there would be.
fn ground_light(p: vec3<f32>, n: vec3<f32>, pixel: vec2<f32>) -> f32 {
    var all = luminance(frame.ambient.rgb) * RECIPROCAL_PI + luminance(env_diffuse(n));
    var here = all - luminance(studio_shade(p, n, pixel, false, true));
    here = max(here, all * 0.1);
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        let light = frame.lights[i];
        let kind = u32(light.info.x);
        var own = 0.0;
        var seen = 1.0;
        if (kind == 1u) {
            own = luminance(mix(light.ground.rgb, light.color.rgb, 0.5 * dot(n, light.position.xyz) + 0.5)) * RECIPROCAL_PI;
        } else {
            let incident = incident_light(light, p);
            own = luminance(incident.color) * saturate(dot(n, incident.direction)) * RECIPROCAL_PI;
            let slot = i32(light.info.y);
            if (SHADOWS && slot >= 0) {
                seen = pixel_shadow(slot, p, n, pixel, kind == 5u, own > 0.0);
            }
        }
        all = all + own;
        here = here + own * seen;
    }
    return saturate(here / max(all, 1e-6));
}
