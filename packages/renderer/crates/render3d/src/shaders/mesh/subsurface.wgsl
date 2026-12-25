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
// One over the radius it is curved by.
var<private> body_bend: f32;
// How thick the body is here, below 0 where it is past all light.
var<private> body_depth: f32;
// The normal without the relief that light blurs inside.
var<private> body_n: vec3<f32>;

// A sheet whose sides share a normal, which says nothing of the side seen (`within::TWICE`), and the way that side faces.
var<private> body_twice: bool;
var<private> body_face: vec3<f32>;

// Thicker than any light gets through.
const SOLID: f32 = 1e6;
// How many spots of a map a pixel asks what is before it. All ask the same: shared between pixels, they show as a grid.
const SPOTS: f32 = 6.0;

// The way the triangle faces, to the eye: a copy's far off as before it was made wider, which turns it to the eye.
fn own_face(in: VsOut) -> vec3<f32> {
    let p = in.world_pos - normalize(transpose(frame.proj * frame.view)[0].xyz) * in.place.z;
    return -normalize(cross(dpdx(p), dpdy(p)));
}

// `face`: the way the triangle faces, to the eye.
fn enter_body(curved: vec2<f32>, n: vec3<f32>, face: vec3<f32>) {
    body_twice = curved.y > -0.75 && curved.y < -0.25;
    body_face = face;
    body_reach = draw.within.xyz;
    body_bend = abs(curved.x);
    // The colours part less at the edge of the shade than through the depth: light that turns back early is of all of them.
    let bend = body_bend * sqrt(body_reach * max3(body_reach));
    body_wrap = bend / (1.0 + bend);
    // An open mesh seen from both sides is a sheet; from one, the face of something solid.
    body_depth = select(curved.y, 0.0, body_twice || (has(F_DOUBLE_SIDED) && curved.y > -1.5 && curved.y < 0.0));
    body_n = n;
    let thick = max(body_depth, 0.0) / body_reach;
    let through = select((1.0 - (1.0 + thick) * exp(-thick)) / max(thick * thick, vec3<f32>(1e-6)), 0.5 - thick / 3.0, thick < vec3<f32>(0.02));
    body_front = 1.0 - select(through, vec3<f32>(0.0), body_depth < 0.0);
}

// How far the side seen is turned to a light from `l`.
fn turned_to(l: vec3<f32>) -> f32 {
    let x = dot(body_n, l);
    let face = dot(body_face, l);
    // Its normal is how a field of them is lit, its face how much light gets into this one.
    let most = max(abs(x), abs(face));
    return select(x, select(-most, most, face > 0.0), body_twice);
}

// What the face turned to the light by `x` sends back of it: a matt face's `max(x, 0)` blurred over `wrap` on either side. All
// around a ball it adds up to the same for any `wrap`.
fn wrapped(x: f32, wrap: vec3<f32>) -> vec3<f32> {
    let w = max(wrap, vec3<f32>(1e-4));
    let rise = clamp(x + w, vec3<f32>(0.0), 2.0 * w);
    return (rise * rise / (4.0 * w) + max(x - w, vec3<f32>(0.0))) / (1.0 + w * w / 3.0);
}

// Of the light of a map: what is left at `p` after the way through what is in the map, and how much of it nothing but the body itself
// is before, whose own way in is `own` by its shape. Where a round body turns from the light its depth falls off within a texel by
// more than light gets through, so there a texel is only believed as far as the shape can't explain it. `spots`: how
// many to ask.
fn left_on_map(light: LightU, p: vec3<f32>, own: f32, apart: bool, spots: f32) -> vec4<f32> {
    let slot = i32(light.info.y);
    let info = frame.shadows[slot].info;
    // A soft box's map may be drawn into a smaller level, which can't be gathered from.
    let base = select(0, i32(frame.shadow_layers[i32(info.y)].blend.y), light.info.x == 5.0);
    let size = f32(textureDimensions(shadow_tex).x >> u32(base));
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
        return vec4<f32>(exp(-own / body_reach), 1.0);
    }
    let texel = frame.shadow_layers[layer].reach.w;
    let deep = texel / frame.shadow_layers[layer].blend.w;
    let far = length(frame.shadows[slot].at.xyz - p);
    let spread = clamp(0.4 * max3(body_reach) / (texel * c.w), 1.0, 8.0);
    let wide = texel * c.w * (1.0 + spread);
    // How far the shape alone can put a texel off, a round one most; no more than light gets through, or nothing near would shade it.
    let doubt = 0.5 * wide + min(sqrt(2.0 * wide / max(body_bend, 1e-6)), 0.5 * max3(body_reach));
    // A map without the body in it tells only of others.
    let least = select(0.0, own, apart);
    let known = select(own, 0.0, apart);
    let per = 1.0 / vec4<f32>(body_reach, dot(body_reach, vec3<f32>(1.0 / 3.0)));
    var left = vec4<f32>(0.0);
    // Spots all over a disk about as wide as light spreads, by turns of the golden angle.
    var turn = vec2<f32>(1.0, 0.0);
    for (var spot = 0.0; spot < spots; spot = spot + 1.0) {
        let aside = turn * (spread * sqrt((spot + 0.5) / spots));
        turn = vec2<f32>(-0.73737 * turn.x - 0.67549 * turn.y, 0.67549 * turn.x - 0.73737 * turn.y);
        let at = clamp(c.xy / c.w + aside, vec2<f32>(0.5), vec2<f32>(size - 1.5)) - 0.5;
        let corner = floor(at);
        let part = at - corner;
        var there: vec4<f32>;
        if (base == 0) {
            there = textureGather(shadow_tex, depth_sampler, (corner + 1.0) / size, layer);
        } else {
            let first = vec2<i32>(corner);
            there = vec4<f32>(
                textureLoad(shadow_tex, first + vec2<i32>(0, 1), layer, base), textureLoad(shadow_tex, first + vec2<i32>(1, 1), layer, base),
                textureLoad(shadow_tex, first + vec2<i32>(1, 0), layer, base), textureLoad(shadow_tex, first, layer, base),
            );
        }
        var before = (c.z / c.w - there) * deep;
        // Depth goes with the distance to a sun, and with one over it to a lamp.
        if (info.x > 0.5) {
            before = far * (1.0 - 1.0 / max(1.0 + before * c.w, vec4<f32>(1e-3)));
        }
        let share = vec4<f32>((1.0 - part.x) * part.y, part.x * part.y, part.x * (1.0 - part.y), (1.0 - part.x) * (1.0 - part.y));
        // Past the body's outline light gets in at its edge, which is half as far as through it.
        let ways = max(clamp(vec4<f32>(known), before - doubt, max(before, min(-before, vec4<f32>(0.5 * known))) + doubt), vec4<f32>(least));
        let over = dot(max(before - doubt - known, vec4<f32>(0.0)), share);
        left = left + exp(-vec4<f32>(vec3<f32>(dot(ways, share)), over) * per);
    }
    return left / spots;
}

// What a white body sends back of a light that shines `color` on what faces it, from `l`: `seen` of it comes straight, and `left` through
// what is before it (`left_of`). `mapped`: a shadow map said so.
fn body_light(l: vec3<f32>, color: vec3<f32>, seen: f32, left: vec4<f32>, mapped: bool) -> vec3<f32> {
    let x = turned_to(l);
    // Where light spreads past the edge of the shade the body's own shadow is no shade, but another thing's is. There `seen` is
    // no use: a face edge-on to the light has pixels that count as lit.
    let come = select(seen, mix(left.a, seen, smoothstep(0.0, edge_of_shade(), x)), mapped);
    return color * (body_front * wrapped(x, body_wrap) * come + 0.5 * faces_away(x) * left.rgb * draw.through.rgb);
}

// How much a face turned to the light by `x` gets from behind, without a corner where the shade begins.
fn faces_away(x: f32) -> f32 {
    let away = max(-x, 0.0);
    return 1.03 * away * away / (away + 0.03);
}

// How far on the lit side the shadow map isn't asked alone.
fn edge_of_shade() -> f32 {
    return 0.1 + 0.5 * max3(body_wrap);
}

// How far it is through a ball as thick.
fn own_way(l: vec3<f32>) -> f32 {
    return max(-dot(body_n, l), 0.0) * select(body_depth, SOLID, body_depth < 0.0);
}

// What is left of light `i` at `p` after the way in from `l`, and how much of it nothing but the body itself is before.
fn left_of(i: u32, p: vec3<f32>, l: vec3<f32>, mapped: bool, spots: f32) -> vec4<f32> {
    // A lamp inside, or as good as inside, shines from where it is.
    var own = own_way(l);
    if (!mapped) {
        return vec4<f32>(exp(-own / body_reach), 1.0);
    }
    let let_out = (draw.feat.x & (G_LETS_OUT << i)) != 0u;
    if (let_out) {
        own = max(length(frame.lights[i].position.xyz - p) - draw.through.w, 0.0);
    }
    let apart = let_out || feat(G_CASTS_NONE);
    return left_on_map(frame.lights[i], p, own, apart, spots);
}

// How much of each map's light comes straight, by its slot: the lights' own loops leave it here.
var<private> seen_by: vec4<f32>;

struct Inside {
    direct: vec3<f32>,
    around: vec3<f32>,
};

// What a white body sends back beyond what a white matt surface facing `n` does, of the lights, and of the even and the sky's light.
fn inside(n: vec3<f32>, p: vec3<f32>, shadows_on: bool) -> Inside {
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
        // `body_light` asks nothing of a face that looks well at the light.
        var left = vec4<f32>(0.0, 0.0, 0.0, 1.0);
        if (any(incident.color > vec3<f32>(0.0)) && (!mapped || turned_to(incident.direction) < edge_of_shade())) {
            left = left_of(i, p, incident.direction, mapped, SPOTS);
        }
        out.direct = out.direct + body_light(incident.direction, incident.color, seen, left, mapped) - incident.color * (saturate(dot(n, incident.direction)) * seen);
    }
    return out;
}

// What of a sky's light from above a white body sends back, against `ground`'s from below.
fn body_sky(up: vec3<f32>, sky: vec3<f32>, ground: vec3<f32>) -> vec3<f32> {
    let x = 0.5 * dot(body_n, up);
    let front = mix(ground, sky, 0.5 + x / (1.0 + body_wrap * body_wrap / 3.0));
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
    // `wrapped` by its harmonics.
    let square = body_wrap * body_wrap;
    let front = even + (one + two * (1.0 - square * (2.0 / 3.0 - 0.2 * square))) / (1.0 + square / 3.0);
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
            return normalize(tilted(n, p, ux, blurred_tilt(ux, 0u, p, reach) * strength) * spot.w.x + tilted(n, p, uy, blurred_tilt(uy, 1u, p, reach) * strength) * spot.w.y
                + tilted(n, p, uz, blurred_tilt(uz, 2u, p, reach) * strength) * spot.w.z);
        }
        let uv = flipped(S_NORMAL, spot.uv);
        return tilted(n, p, uv, blurred_tilt(uv, 0u, p, reach) * strength);
    }
    let bump = draw.noise[2].x * reach * 3.0;
    let g = pattern(2u, in.local_pos).yzw * (draw.map0.w * NOISE_BUMP / (1.0 + bump * bump));
    return bumped(n, in.world_pos, dot(g, dpdx(in.local_pos)), dot(g, dpdy(in.local_pos)));
}

// The normal map at `uv` where a texel is as wide as `reach`, or as the pixel.
fn blurred_tilt(uv: vec2<f32>, side: u32, p: vec3<f32>, reach: f32) -> vec3<f32> {
    let size = vec2<f32>(textureDimensions(normal_tex));
    let a = dpdx(uv) * size;
    let b = dpdy(uv) * size;
    let texels = max(abs(a.x * b.y - a.y * b.x), 1e-12);
    let area = max(length(cross(dpdx(p), dpdy(p))), 1e-20);
    let level = 0.5 * log2(max(texels, max(texels / area * reach * reach, 1.0)));
    if (BROKEN) {
        let moves = moved(S_NORMAL, side);
        return mix(textureSampleLevel(normal_tex, normal_sampler, uv + moves.xy, level), textureSampleLevel(normal_tex, normal_sampler, uv + moves.zw, level), spot.mixed[side]).xyz * 2.0 - 1.0;
    }
    return textureSampleLevel(normal_tex, normal_sampler, uv, level).xyz * 2.0 - 1.0;
}

// `light.direct` of a matt surface as a body: what comes through it too.
fn body_matt(direct: vec3<f32>, p: vec3<f32>, shadows_on: bool) -> vec3<f32> {
    var through = vec3<f32>(0.0);
    for (var i = 0u; i < u32(frame.tone.w); i = i + 1u) {
        if (frame.lights[i].info.x > 1.0) {
            let incident = incident_light(frame.lights[i], p);
            let mapped = SHADOWS && shadows_on && frame.lights[i].info.y >= 0.0;
            let behind = 0.5 * faces_away(turned_to(incident.direction));
            if (behind > 0.0 && any(incident.color > vec3<f32>(0.0))) {
                through = through + incident.color * behind * left_of(i, p, incident.direction, mapped, 1.0).rgb * draw.through.rgb;
            }
        }
    }
    return direct * mix(vec3<f32>(1.0), body_front, draw.within.w) + through * (draw.within.w * RECIPROCAL_PI);
}
// @end
