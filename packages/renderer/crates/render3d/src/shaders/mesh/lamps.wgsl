// ─── More than sixteen lights ───────────────────────────────────────────────
// Lamps and spots without a shadow, past those in `frame.lights`: they lie in `stack` with a grid that says which of them reach a
// place (renderer/lamps.rs). A loop over the lights goes on with them by `next_lamp`, and has each by `light_by`.

// No lamp is left.
const NO_LIGHT: u32 = 65535u;

// Where `stack` says which lamps reach `p`, 0 where there are none in the scene.
fn lamps_near(p: vec3<f32>) -> u32 {
    let at = u32(frame.env_turn[1].w);
    if (at == 0u) {
        return 0u;
    }
    let low = stack[at - 1u];
    let size = stack[at];
    let cell = vec3<u32>(clamp((p - low.xyz) * low.w, vec3<f32>(0.0), size.xyz - 1.0));
    let count = u32(size.w);
    return at + 1u + 4u * count + (cell.x + u32(size.x) * (cell.y + u32(size.y) * cell.z)) * ((count + 79u) / 80u);
}

// The first light from `i` on that is one of those lamps, or NO_LIGHT. `near`: from `lamps_near`.
fn next_lamp(near: u32, i: u32) -> u32 {
    if (near == 0u) {
        return NO_LIGHT;
    }
    let first = max(i, MAX_LIGHTS) - MAX_LIGHTS;
    let words = 4u * ((u32(stack[u32(frame.env_turn[1].w)].w) + 79u) / 80u);
    var skip = first % 20u;
    for (var w = first / 20u; w < words; w = w + 1u) {
        let left = u32(stack[near + w / 4u][w % 4u]) >> skip;
        if (left != 0u) {
            return MAX_LIGHTS + w * 20u + skip + firstTrailingBit(left);
        }
        skip = 0u;
    }
    return NO_LIGHT;
}

// How many of them there are, and which is the `n`th, for a script that counts them.
fn lamp_count(near: u32) -> u32 {
    var count = 0u;
    if (near != 0u) {
        let vectors = (u32(stack[u32(frame.env_turn[1].w)].w) + 79u) / 80u;
        for (var k = 0u; k < vectors; k = k + 1u) {
            let ones = countOneBits(vec4<u32>(stack[near + k]));
            count = count + ones.x + ones.y + ones.z + ones.w;
        }
    }
    return count;
}

fn nth_lamp(near: u32, n: u32) -> u32 {
    var i = next_lamp(near, 0u);
    for (var k = 0u; k < n && i != NO_LIGHT; k = k + 1u) {
        i = next_lamp(near, i + 1u);
    }
    return i;
}

// The `position.w` of light `i`.
fn list_of(i: u32) -> f32 {
    if (MANY && i >= MAX_LIGHTS) {
        return stack[u32(frame.env_turn[1].w) + 1u + 4u * (i - MAX_LIGHTS)].w;
    }
    return frame.lights[i].position.w;
}

// Whether light `light` is for other objects than this one.
fn for_others(light: u32) -> bool {
    var bit = 8u + light;
    if (MANY) {
        // The eighth bit, for a light that is for all, is never set.
        bit = 7u + u32(list_of(light));
    }
    return ((draw.feat.w >> bit) & 1u) != 0u;
}

// Light `i` as it is at `p`: one without a `distance` fades out where it is next to nothing.
fn light_by(i: u32, p: vec3<f32>) -> LightU {
    if (MANY && i >= MAX_LIGHTS) {
        let at = u32(frame.env_turn[1].w) + 1u + 4u * (i - MAX_LIGHTS);
        let place = stack[at];
        let color = stack[at + 1u];
        let way = stack[at + 2u];
        let more = stack[at + 3u];
        var kept = 1.0;
        if (more.z > 0.0) {
            kept = 1.0 - smoothstep(0.8 * more.z, more.z, length(place.xyz - p));
        }
        return LightU(vec4<f32>(more.w, -1.0, 0.0, 0.0), vec4<f32>(color.rgb * kept, 0.0), vec4<f32>(0.0), place, vec4<f32>(way.xyz, 1.0), vec4<f32>(color.w, way.w, more.xy));
    }
    return frame.lights[i];
}
