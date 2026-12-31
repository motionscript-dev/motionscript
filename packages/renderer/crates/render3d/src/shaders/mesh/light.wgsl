// ─── Lights (lights_pars_begin) ─────────────────────────────────────────────

struct Incident {
    // towards the light
    direction: vec3<f32>,
    color: vec3<f32>,
};

// A light other than an even one or a sky's at `p`, before shadows: a soft box's is all of its light there, from where most of it
// comes.
fn incident_light(light: LightU, p: vec3<f32>) -> Incident {
    if (SHINES) {
        let plain = plain_light(light, p);
        if (light.info.z > 0.0) {
            return author_light(light, p, plain);
        }
        return plain;
    }
    return plain_light(light, p);
}

fn plain_light(light: LightU, p: vec3<f32>) -> Incident {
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

// How much of each map's light gets to the fragment, by its slot. `find_shadows` asks the maps for all of them from one place: a
// GPU's compiler puts the whole filter in wherever it is called, which takes it longer than all the rest.
var<private> seen_by: vec4<f32>;
// The colour of what is left there, where an author says what a shadow looks like.
var<private> shade_r: vec4<f32>;
var<private> shade_g: vec4<f32>;
var<private> shade_b: vec4<f32>;

// A light's slot in it, or below 0. One whose maps would have nothing on them still has relief by pixels in its way.
fn slot_of(light: LightU) -> i32 {
    let slot = i32(light.info.y);
    if (SUNK) {
        return select(slot, -2 - slot, slot < -1);
    }
    return slot;
}

// `seen` of a light, by who says what its shadow looks like.
fn shaded(light: LightU, p: vec3<f32>, frag: vec2<f32>, seen: f32) -> f32 {
    let slot = slot_of(light);
    var left = vec3<f32>(seen);
    if (light.info.w > 0.0) {
        left = max(author_shadow(light, p, frag, seen), vec3<f32>(0.0));
    }
    let most = max(left.r, max(left.g, left.b));
    var hue = vec3<f32>(1.0);
    if (most > 0.0) {
        hue = left / most;
    }
    shade_r = at_slot(shade_r, slot, hue.r);
    shade_g = at_slot(shade_g, slot, hue.g);
    shade_b = at_slot(shade_b, slot, hue.b);
    return most;
}

fn shade_hue(slot: i32) -> vec3<f32> {
    return vec3<f32>(shade_r[slot], shade_g[slot], shade_b[slot]);
}

// `all` with `one` at `slot`. Not `all[slot] = one`: Direct3D's older compiler refuses that in a loop.
fn at_slot(all: vec4<f32>, slot: i32, one: f32) -> vec4<f32> {
    return select(all, vec4<f32>(one), vec4<i32>(slot) == vec4<i32>(0, 1, 2, 3));
}

// How much of the environment's light on a white surface the studio's panels no longer send there; all of theirs, where an author
// answers for each.
fn studio_shade(n: vec3<f32>, on: bool) -> vec3<f32> {
    var gone = vec3<f32>(0.0);
    let first = u32(frame.tone.w);
    for (var i = first; i < first + u32(frame.places.w); i = i + 1u) {
        let light = frame.lights[i];
        let slot = slot_of(light);
        if (RESPONDS) {
            gone = gone + light.color.rgb * saturate(dot(n, light.position.xyz));
        } else if (SHADOWS && on && slot >= 0) {
            gone = gone + light.color.rgb * (saturate(dot(n, light.position.xyz)) * (1.0 - seen_by[slot]));
        }
    }
    return gone;
}

fn luminance(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

struct MattLight {
    direct: vec3<f32>,
    around: vec3<f32>,
    // how bright it all is without a shadow
    open: f32,
};

// What a white matt surface at `p` sends back: of the lights, and of what comes from all around it. For light that comes back
// off it, so with as little of each shadow as tells what is in it.
fn matt_light(p: vec3<f32>, n: vec3<f32>, shadows_on: bool) -> MattLight {
    let env = env_diffuse(n);
    var direct = vec3<f32>(0.0);
    var around = frame.ambient.rgb * RECIPROCAL_PI + env;
    var open = luminance(around);
    var gone = vec3<f32>(0.0);
    let count = u32(frame.tone.w);
    let own = count + u32(max(frame.places.w, 0.0));
    var near = 0u;
    if (MANY) {
        near = lamps_near(p);
    }
    for (var i = 0u; i < own + u32(MANY) * NO_LIGHT; i = i + 1u) {
        if (MANY && i >= own) {
            i = next_lamp(near, i);
            if (i == NO_LIGHT) {
                break;
            }
        }
        let light = light_by(i, p);
        if (for_others(i, light.position.w)) {
            continue;
        }
        if (i < count && light.info.x == 1.0) {
            let own = mix(light.ground.rgb, light.color.rgb, 0.5 * dot(n, light.position.xyz) + 0.5) * RECIPROCAL_PI;
            around = around + own;
            open = open + luminance(own);
            continue;
        }
        // Past the lights, a studio's panels, which are in the environment.
        var incident = Incident(light.position.xyz, light.color.rgb * PI);
        if (i < count || (MANY && i >= MAX_LIGHTS)) {
            incident = incident_light(light, p);
        }
        let own = incident.color * (saturate(dot(n, incident.direction)) * RECIPROCAL_PI);
        var lit = 1.0;
        let slot = i32(light.info.y);
        if (SHADOWS && shadows_on && slot >= 0 && any(own > vec3<f32>(0.0))) {
            lit = rough_shadow(slot, p, n);
        }
        if (i < count || (MANY && i >= MAX_LIGHTS)) {
            direct = direct + own * lit;
            open = open + luminance(own);
        } else {
            gone = gone + own * (1.0 - lit);
        }
    }
    return MattLight(direct, max(around - gone, around * 0.1), open);
}

// What is left of the light on level ground at `p`, as a share of all there would be.
fn ground_light(p: vec3<f32>, n: vec3<f32>, indirect: Indirect) -> f32 {
    var all = luminance(frame.ambient.rgb) * RECIPROCAL_PI + luminance(env_diffuse(n));
    var here = all - luminance(studio_shade(n, true));
    here = max(here, all * 0.1);
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        let light = frame.lights[i];
        if (light.info.x == 1.0 && !for_others(i, light.position.w)) {
            let own = luminance(mix(light.ground.rgb, light.color.rgb, 0.5 * dot(n, light.position.xyz) + 0.5)) * RECIPROCAL_PI;
            all = all + own;
            here = here + own;
        }
    }
    here = here * indirect.visibility + luminance(indirect.bounce);
    let count = u32(frame.tone.w);
    var near = 0u;
    if (MANY) {
        near = lamps_near(p);
    }
    for (var i = 0u; i < count + u32(MANY) * NO_LIGHT; i = i + 1u) {
        if (MANY && i >= count) {
            i = next_lamp(near, i);
            if (i == NO_LIGHT) {
                break;
            }
        }
        let light = light_by(i, p);
        let kind = u32(light.info.x);
        if (kind == 1u || for_others(i, light.position.w)) {
            continue;
        }
        let incident = incident_light(light, p);
        let own = luminance(incident.color) * saturate(dot(n, incident.direction)) * RECIPROCAL_PI;
        var seen = 1.0;
        if (SHADOWS && light.info.y >= 0.0) {
            seen = seen_by[i32(light.info.y)];
        }
        all = all + own;
        here = here + own * seen;
    }
    return saturate(here / max(all, 1e-6));
}
