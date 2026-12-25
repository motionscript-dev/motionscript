// @maps
// ─── Light inside a body ────────────────────────────────────────────────────
// Light that gets in spreads some way and comes out elsewhere. The part that turns back reaches past the edge of the shade
// (`wrap`, by how round the body is over that way), and the part that goes through comes out of the far side, less of it the
// thicker the body is. The two shares are what a ball as thick would send each way, so together they are never more than came in.

// Of red, green and blue: how far light goes, how far past the edge of the shade it reaches (0-1), and the share that comes back out
// of the side it went in by.
var<private> body_reach: vec3<f32>;
var<private> body_wrap: vec3<f32>;
var<private> body_front: vec3<f32>;
// How thick the body is here, below 0 where it is past all light.
var<private> body_depth: f32;
// The normal without the relief that light blurs inside.
var<private> body_n: vec3<f32>;

// Thicker than any light gets through.
const SOLID: f32 = 1e6;

fn enter_body(curved: vec2<f32>, n: vec3<f32>) {
    body_reach = draw.within.xyz;
    let bend = abs(curved.x) * body_reach;
    body_wrap = bend / (1.0 + bend);
    // An open mesh seen from both sides is a sheet; from one, the face of something solid.
    body_depth = select(curved.y, 0.0, has(F_DOUBLE_SIDED) && curved.y > -1.5 && curved.y < 0.0);
    body_n = n;
    let thick = max(body_depth, 0.0) / body_reach;
    let through = select((1.0 - (1.0 + thick) * exp(-thick)) / max(thick * thick, vec3<f32>(1e-6)), 0.5 - thick / 3.0, thick < vec3<f32>(0.02));
    body_front = 1.0 - select(through, vec3<f32>(0.0), body_depth < 0.0);
}

// What the face turned to the light by `x` sends back of it. All around a ball it adds up to the same for any `wrap`.
fn wrapped(x: f32, wrap: vec3<f32>) -> vec3<f32> {
    return max(x + wrap, vec3<f32>(0.0)) / ((1.0 + wrap) * (1.0 + wrap));
}

// What is left of the light of a map after the way through whatever is between it and `p`, `least` at the shortest. `aside`: which
// spot of the disk light spreads over (0-1 from its middle), for light comes in all around there.
fn left_inside(slot: i32, p: vec3<f32>, least: f32, aside: vec2<f32>) -> vec3<f32> {
    let info = frame.shadows[slot].info;
    let size = f32(textureDimensions(shadow_tex).x);
    var layer = i32(info.y);
    var c: vec4<f32>;
    if (info.x > 1.5) {
        layer = layer + cube_face(p - frame.shadows[slot].at.xyz);
        c = frame.shadow_layers[layer].matrix * vec4<f32>(p, 1.0);
    } else {
        let last = layer + i32(info.z) - 1;
        c = frame.shadow_layers[layer].matrix * vec4<f32>(p, 1.0);
        while (layer < last && from_middle(c, size) > frame.shadow_layers[layer].blend.x) {
            layer = layer + 1;
            c = frame.shadow_layers[layer].matrix * vec4<f32>(p, 1.0);
        }
    }
    if (from_middle(c, size) > 0.5 * size) {
        return exp(-least / body_reach);
    }
    let texel = frame.shadow_layers[layer].reach.w;
    let deep = texel / frame.shadow_layers[layer].blend.w;
    let far = length(frame.shadows[slot].at.xyz - p);
    let spread = clamp(0.4 * max(body_reach.x, max(body_reach.y, body_reach.z)) / (texel * c.w), 1.5, 24.0);
    // No face goes down steeper than this over the disk: what is lower is past an edge.
    let most = 2.0 * spread * texel * c.w;
    var way = 0.0;
    // And the spot across from it: what a slope takes from one it gives the other.
    for (var side = -1.0; side < 2.0; side = side + 2.0) {
        let at = clamp(c.xy / c.w + side * spread * aside, vec2<f32>(0.0), vec2<f32>(size - 1.0));
        let before = (c.z / c.w - textureLoad(shadow_tex, vec2<i32>(at), layer, 0)) * deep;
        // Depth goes with the distance to a sun, and with one over it to a lamp.
        way = way + 0.5 * max(select(before, far * (1.0 - 1.0 / max(1.0 + before * c.w, 1e-3)), info.x > 0.5), -most);
    }
    return exp(-max(way, least) / body_reach);
}

// What a white body sends back of a light that shines `color` on what faces it, from `l`: `seen` of it comes straight, and `left` through
// what is before it (`left_of`). `mapped`: a shadow map said so.
fn body_light(l: vec3<f32>, color: vec3<f32>, seen: f32, left: vec3<f32>, mapped: bool) -> vec3<f32> {
    let x = dot(body_n, l);
    // A map doesn't know a face it sees from the side from its shadow, but knows how little is before it.
    let straight = select(seen, seen * smoothstep(0.0, 0.2, x), mapped);
    // What stands over a face that looks at the light shades it, thin or not.
    let come = max(vec3<f32>(straight), left * saturate(1.0 - 2.0 * x));
    return color * (body_front * wrapped(x, body_wrap) * come + 0.5 * max(-x, 0.0) * left * draw.through.rgb);
}

// What is left of light `i` at `p` after the way in from `l`.
fn left_of(i: u32, p: vec3<f32>, l: vec3<f32>, mapped: bool, aside: vec2<f32>) -> vec3<f32> {
    // Through a ball as thick; a lamp inside, or as good as inside, shines from where it is.
    var least = max(-dot(body_n, l), 0.0) * select(body_depth, SOLID, body_depth < 0.0);
    if (!mapped) {
        return exp(-least / body_reach);
    }
    if ((draw.feat.x & (G_LETS_OUT << i)) != 0u) {
        least = max(length(frame.lights[i].position.xyz - p) - draw.through.w, 0.0);
    } else if (!feat(G_CASTS_NONE)) {
        least = 0.0;
    }
    return left_inside(i32(frame.lights[i].info.y), p, least, aside);
}

// The same over the whole disk, for where all four pixels drawn together come by: each looks at a quarter of it.
fn pixel_left(i: u32, p: vec3<f32>, l: vec3<f32>, mapped: bool, wanted: bool, frag: vec2<f32>) -> vec3<f32> {
    var left = vec3<f32>(1.0);
    // `body_light` asks no more of a face that looks well at the light.
    if (wanted && dot(body_n, l) < 0.5) {
        let which = vec2<u32>(frag) & vec2<u32>(1u);
        // The two far out at right angles, and so the two near.
        let quarter = f32(which.x ^ (3u * which.y));
        let phi = (interleaved_gradient_noise(floor(frag * 0.5)) + 0.125 * quarter) * 2.0 * PI;
        left = left_of(i, p, l, mapped, vec2<f32>(cos(phi), sin(phi)) * select(0.45, 0.85, which.x == which.y));
    }
    if (!mapped) {
        return left;
    }
    return pooled(vec4<f32>(left, 0.0), 0.5 - vec2<f32>(vec2<i32>(frag) & vec2<i32>(1))).rgb;
}

// How much of each map's light comes straight, by its slot: the lights' own loops leave it here.
var<private> seen_by: vec4<f32>;

struct Inside {
    direct: vec3<f32>,
    around: vec3<f32>,
};

// What a white body sends back beyond what a white matt surface facing `n` does, of the lights, and of the even and the sky's light.
fn inside(n: vec3<f32>, p: vec3<f32>, frag: vec2<f32>, shadows_on: bool) -> Inside {
    let even = body_front + (1.0 - body_front) * draw.through.rgb;
    var out = Inside(vec3<f32>(0.0), frame.ambient.rgb * (even - 1.0));
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        let light = frame.lights[i];
        if (light.info.x == 1.0) {
            out.around = out.around + body_sky(light.position.xyz, light.color.rgb, light.ground.rgb) - mix(light.ground.rgb, light.color.rgb, 0.5 * dot(n, light.position.xyz) + 0.5);
            continue;
        }
        let incident = incident_light(light, p);
        let mapped = SHADOWS && shadows_on && light.info.y >= 0.0;
        var seen = 1.0;
        if (mapped) {
            seen = seen_by[u32(light.info.y)];
        }
        let left = pixel_left(i, p, incident.direction, mapped, any(incident.color > vec3<f32>(0.0)), frag);
        out.direct = out.direct + body_light(incident.direction, incident.color, seen, left, mapped) - incident.color * (saturate(dot(n, incident.direction)) * seen);
    }
    return out;
}

// What of a sky's light from above a white body sends back, against `ground`'s from below.
fn body_sky(up: vec3<f32>, sky: vec3<f32>, ground: vec3<f32>) -> vec3<f32> {
    let x = 0.5 * dot(body_n, up);
    let front = mix(ground, sky, 0.5 + x * (1.0 - 0.5 * body_wrap));
    return body_front * front + (1.0 - body_front) * draw.through.rgb * mix(ground, sky, 0.5 - x);
}

// `env_diffuse` of a white body.
fn body_around() -> vec3<f32> {
    if (frame.env.w < 0.5) {
        return vec3<f32>(0.0);
    }
    let d = env_dir(body_n);
    let even = frame.env_light[0].rgb;
    let one = frame.env_light[1].rgb * d.y + frame.env_light[2].rgb * d.z + frame.env_light[3].rgb * d.x;
    let two = frame.env_light[4].rgb * (d.x * d.y) + frame.env_light[5].rgb * (d.y * d.z) + frame.env_light[6].rgb * (3.0 * d.z * d.z - 1.0)
        + frame.env_light[7].rgb * (d.x * d.z) + frame.env_light[8].rgb * (d.x * d.x - d.y * d.y);
    let least = 0.05 * even;
    let front = even + one * (1.0 - 0.5 * body_wrap) + two * (1.0 - body_wrap) * (1.0 - body_wrap);
    let back = even - one + two;
    return 0.5 * (body_front * (front + sqrt(front * front + least * least)) + (1.0 - body_front) * draw.through.rgb * (back + sqrt(back * back + least * least))) * frame.env.rgb;
}

// `n` with as much of its relief as is wider than light goes inside.
fn soft_normal(n: vec3<f32>, in: VsOut) -> vec3<f32> {
    let reach = dot(draw.within.xyz, vec3<f32>(1.0 / 3.0));
    if (has(F_NORMAL_MAP)) {
        let k = draw.map0.w;
        let strength = vec3<f32>(k, k, 1.0);
        let p = in.world_pos;
        if (has(F_PROJECTED)) {
            let ux = flipped(S_NORMAL, spot.x);
            let uy = flipped(S_NORMAL, spot.y);
            let uz = flipped(S_NORMAL, spot.z);
            return normalize(tilted(n, p, ux, blurred_tilt(ux, p, reach) * strength) * spot.w.x + tilted(n, p, uy, blurred_tilt(uy, p, reach) * strength) * spot.w.y
                + tilted(n, p, uz, blurred_tilt(uz, p, reach) * strength) * spot.w.z);
        }
        let uv = flipped(S_NORMAL, spot.uv);
        return tilted(n, p, uv, blurred_tilt(uv, p, reach) * strength);
    }
    let bump = draw.noise[2].x * reach * 3.0;
    let g = pattern(2u, in.local_pos).yzw * (draw.map0.w * NOISE_BUMP / (1.0 + bump * bump));
    return bumped(n, in.world_pos, dot(g, dpdx(in.local_pos)), dot(g, dpdy(in.local_pos)));
}

// The normal map at `uv` where a texel is as wide as `reach`, or as the pixel.
fn blurred_tilt(uv: vec2<f32>, p: vec3<f32>, reach: f32) -> vec3<f32> {
    let size = vec2<f32>(textureDimensions(normal_tex));
    let a = dpdx(uv) * size;
    let b = dpdy(uv) * size;
    let texels = max(abs(a.x * b.y - a.y * b.x), 1e-12);
    let area = max(length(cross(dpdx(p), dpdy(p))), 1e-20);
    let level = 0.5 * log2(max(texels, max(texels / area * reach * reach, 1.0)));
    return textureSampleLevel(normal_tex, normal_sampler, uv, level).xyz * 2.0 - 1.0;
}

// `light.direct` of a matt surface as a body: what comes through it too.
fn body_matt(direct: vec3<f32>, p: vec3<f32>, shadows_on: bool) -> vec3<f32> {
    var through = vec3<f32>(0.0);
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        if (frame.lights[i].info.x > 1.0) {
            let incident = incident_light(frame.lights[i], p);
            let mapped = SHADOWS && shadows_on && frame.lights[i].info.y >= 0.0;
            let behind = 0.5 * max(-dot(body_n, incident.direction), 0.0);
            if (behind > 0.0 && any(incident.color > vec3<f32>(0.0))) {
                through = through + incident.color * behind * left_of(i, p, incident.direction, mapped, vec2<f32>(0.0)) * draw.through.rgb;
            }
        }
    }
    return direct * mix(vec3<f32>(1.0), body_front, draw.within.w) + through * (draw.within.w * RECIPROCAL_PI);
}
// @end
