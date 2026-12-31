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
// The tint of what comes through a sheet, and the last of it in something thick, where the colours part by the way they go; and what
// that is of a light behind it.
var<private> body_tint: vec3<f32>;
var<private> body_through: vec3<f32>;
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
    return -normalize(cross(world_dx(p), world_dy(p)));
}

// `face`: the way the triangle faces, to the eye. `color`: what a matt surface of it sends back.
fn enter_body(curved: vec2<f32>, n: vec3<f32>, face: vec3<f32>, color: vec3<f32>) {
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
    let deep = saturate(max(body_depth, 0.0) / max3(body_reach));
    body_tint = mix(made.body.rgb, vec3<f32>(1.0), deep);
    // What sends less light back lets more of it on, for as far as its light goes (`scripts/light-in-a-body.mjs`): 2.4 times what it
    // keeps. Against the colour that goes farthest, which is as bright as it says.
    let keeps = 1.0 - min(color, vec3<f32>(0.99));
    let farthest = step(vec3<f32>(max3(body_reach) * 0.999), body_reach);
    body_through = mix(made.body.rgb, clamp(keeps * (dot(farthest, vec3<f32>(1.0)) / dot(farthest, keeps)), vec3<f32>(0.5), vec3<f32>(2.0)), deep);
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

// The light of a map that comes to `p` from the body's far side, of red, green and blue: it gets in where the body is what is nearest
// to the light, and none does where another thing is. `own` is the way in by the body's shape. Where a round body turns from the light
// its depth falls off within a texel by more than light gets through, so there a texel is only believed as far as the shape can't
// explain it. `apart`: the body isn't in the map, and all that is before `p` is another thing. `spots`: how many to ask.
fn left_on_map(light: LightU, p: vec3<f32>, own: f32, apart: bool, spots: f32) -> vec3<f32> {
    let slot = i32(light.info.y);
    let info = frame.shadows[slot].info;
    // A soft box's map may be drawn into a smaller level.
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
        return exp(-own / body_reach);
    }
    let texel = frame.shadow_layers[layer].reach.w;
    let deep = texel / frame.shadow_layers[layer].blend.w;
    let far = length(frame.shadows[slot].at.xyz - p);
    let spread = clamp(0.4 * max3(body_reach) / (texel * c.w), 1.0, 64.0);
    // Between the texels it reads a spot blurs as far as to the next one, or each that meets another thing makes a step.
    let apart_by = max(floor(spread * 0.4), 1.0);
    let wide = texel * c.w * (1.0 + spread);
    // How far the shape alone can put a texel off, a round one most; no more than light gets through, or nothing near would shade it.
    let doubt = 0.5 * wide + min(sqrt(2.0 * wide / max(body_bend, 1e-6)), 0.5 * max3(body_reach));
    // The maps with only what light gets into (`draw_shadow_maps`) come after all others.
    let bodies = layer + i32(textureNumLayers(shadow_tex)) / 2;
    var left = vec3<f32>(0.0);
    // Spots all over a disk about as wide as light spreads, by turns of the golden angle.
    var turn = vec2<f32>(1.0, 0.0);
    for (var spot = 0.0; spot < spots; spot = spot + 1.0) {
        let out = (spot + 0.5) / spots;
        let aside = turn * (spread * sqrt(out));
        let counts = 2.0 * (1.0 - out);
        turn = vec2<f32>(-0.73737 * turn.x - 0.67549 * turn.y, 0.67549 * turn.x - 0.73737 * turn.y);
        let at = (c.xy / c.w + aside - 0.5) / apart_by;
        let corner = floor(at);
        let part = at - corner;
        let share = vec4<f32>((1.0 - part.x) * (1.0 - part.y), part.x * (1.0 - part.y), (1.0 - part.x) * part.y, part.x * part.y);
        let first = nearest_around(corner, apart_by, size, layer, base);
        let before = way_before(c, first, deep, far, info.x > 0.5);
        if (apart) {
            left = left + counts * exp(-own / body_reach) * dot(share, select(vec4<f32>(1.0), vec4<f32>(0.0), before > vec4<f32>(wide)));
            continue;
        }
        let enters = nearest_around(corner, apart_by, size, bodies, base);
        let through = way_before(c, enters, deep, far, info.x > 0.5);
        // Past the body's outline light gets in at its edge, which is half as far as through it.
        if (spot == 0.0 && min(own, min4(through) - doubt) > 6.0 * max3(body_reach)) {
            // Next to nothing comes that far.
            return vec3<f32>(0.0);
        }
        let ways = clamp(vec4<f32>(own), through - doubt, max(through, min(-through, vec4<f32>(0.5 * own))) + doubt);
        let lit = select(vec4<f32>(1.0), vec4<f32>(0.0), (first < enters) & (before > vec4<f32>(0.0)));
        left = left + counts * exp(-dot(max(ways, vec4<f32>(0.0)), share) / body_reach) * dot(lit, share);
    }
    return left / spots;
}

// The depths of the four texels around a spot that are `by` from each other, from the lower left one to the right, then above.
fn nearest_around(corner: vec2<f32>, by: f32, size: f32, layer: i32, level: i32) -> vec4<f32> {
    let low = vec2<i32>(clamp(corner * by, vec2<f32>(0.0), vec2<f32>(size - 1.0)));
    let high = vec2<i32>(clamp((corner + 1.0) * by, vec2<f32>(0.0), vec2<f32>(size - 1.0)));
    return vec4<f32>(
        textureLoad(shadow_tex, low, layer, level), textureLoad(shadow_tex, vec2<i32>(high.x, low.y), layer, level),
        textureLoad(shadow_tex, vec2<i32>(low.x, high.y), layer, level), textureLoad(shadow_tex, high, layer, level),
    );
}

fn min4(v: vec4<f32>) -> f32 {
    return min(min(v.x, v.y), min(v.z, v.w));
}

// How far before `c`, a point on the map `far` from the light, the depths `there` are, in metres.
fn way_before(c: vec4<f32>, there: vec4<f32>, deep: f32, far: f32, lamp: bool) -> vec4<f32> {
    let before = (c.z / c.w - there) * deep;
    // Depth goes with the distance to a sun, and with one over it to a lamp.
    return select(before, far * (1.0 - 1.0 / max(1.0 + before * c.w, vec4<f32>(1e-3))), lamp);
}

// Where light reaches past the edge of the shade a point's own round shape stands before it, which is no shadow. There the map
// is asked from as far off the surface as clears that shape, for a face that much more turned to the light: what else is before it
// shades it as it does any other surface, on either side of the edge. How far off; 0 where the face itself looks at the light.
fn raise_face(n: vec3<f32>, face: vec3<f32>, pixel: f32, l: vec3<f32>) -> f32 {
    lit_normal = n;
    lit_face = face;
    lit_pixel = pixel;
    let x = dot(n, l);
    let wrap = max3(body_wrap);
    let low = 0.3 * wrap - x;
    raised = 0.0;
    if (body_twice || low <= 0.0 || x < -wrap) {
        return 0.0;
    }
    raised = smoothstep(0.0, 0.3 * wrap, low);
    lit_normal = normalize(n + l * (2.0 * low));
    // Bit by bit, or a line shows where this begins.
    lit_face = normalize(mix(face, lit_normal, raised));
    // Light that comes from the side has gone some way inside: another thing's shadow has no sharp edge there. No wider than
    // the round shape is flat, or a fold would lose its own.
    let blur = min(0.25 * max3(body_reach), 0.06 / max(body_bend, 1e-6)) * min(low / wrap, 1.0);
    lit_pixel = max(lit_pixel, blur);
    return 0.6 * low * low / max(body_bend, 1e-6) + 0.4 * blur;
}

// What a white body sends back of a light that shines `color` on what faces it, from `l`: `seen` of it comes straight, and `left` through
// it (`left_of`).
fn body_light(l: vec3<f32>, color: vec3<f32>, seen: f32, left: vec3<f32>) -> vec3<f32> {
    let x = turned_to(l);
    return color * (body_front * wrapped(x, body_wrap) * seen + 0.5 * faces_away(x) * come_through(left));
}

// The colour of what is `left`. No more of any than of the one that goes farthest, or wax would glow green: to send back that much red it
// has to let less of it through.
fn come_through(left: vec3<f32>) -> vec3<f32> {
    return min(left * body_through, vec3<f32>(max3(left)));
}

// How much a face turned to the light by `x` gets from behind, without a corner where the shade begins.
fn faces_away(x: f32) -> f32 {
    let away = max(-x, 0.0);
    return 1.03 * away * away / (away + 0.03);
}

// How far it is through a ball as thick.
fn own_way(l: vec3<f32>) -> f32 {
    return max(-dot(body_n, l), 0.0) * select(body_depth, SOLID, body_depth < 0.0);
}

// What is left of light `i` at `p` after the way in from `l`.
fn left_of(i: u32, p: vec3<f32>, l: vec3<f32>, mapped: bool, spots: f32) -> vec3<f32> {
    // A lamp inside, or as good as inside, shines from where it is.
    var own = own_way(l);
    if (!mapped) {
        return exp(-own / body_reach);
    }
    let let_out = (draw.feat.x & (G_LETS_OUT << i)) != 0u;
    if (let_out) {
        own = max(length(frame.lights[i].position.xyz - p) - draw.through.w, 0.0);
    }
    let apart = let_out || feat(G_CASTS_NONE);
    return left_on_map(frame.lights[i], p, own, apart, spots);
}

struct Inside {
    direct: vec3<f32>,
    around: vec3<f32>,
};

// What a white body sends back beyond what a white matt surface facing `n` does, of the lights, and of the even and the sky's light.
fn inside(n: vec3<f32>, p: vec3<f32>, shadows_on: bool) -> Inside {
    let even = body_front + (1.0 - body_front) * body_tint;
    var out = Inside(vec3<f32>(0.0), frame.ambient.rgb * (even - 1.0));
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
        if (for_others(i, light.position.w)) {
            continue;
        }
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
        var left = vec3<f32>(0.0);
        if (any(incident.color > vec3<f32>(0.0)) && turned_to(incident.direction) < 0.0) {
            left = left_of(i, p, incident.direction, mapped, SPOTS);
        }
        out.direct = out.direct + body_light(incident.direction, incident.color, seen, left) - incident.color * (saturate(dot(n, incident.direction)) * seen);
    }
    return out;
}

// What of a sky's light from above a white body sends back, against `ground`'s from below.
fn body_sky(up: vec3<f32>, sky: vec3<f32>, ground: vec3<f32>) -> vec3<f32> {
    let x = 0.5 * dot(body_n, up);
    let front = mix(ground, sky, 0.5 + x / (1.0 + body_wrap * body_wrap / 3.0));
    return body_front * front + (1.0 - body_front) * body_tint * mix(ground, sky, 0.5 - x);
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
    return 0.5 * (body_front * (front + sqrt(front * front + least * least)) + (1.0 - body_front) * body_tint * (back + sqrt(back * back + least * least))) * frame.env.rgb;
}

// `n` with as much of its relief as is wider than light goes inside.
fn soft_normal(n: vec3<f32>, in: VsOut) -> vec3<f32> {
    let reach = dot(draw.within.xyz, vec3<f32>(1.0 / 3.0));
    if (MAPPED && has(F_NORMAL_MAP)) {
        let k = draw.map0.w;
        let strength = vec3<f32>(k, k, 1.0);
        let p = in.world_pos;
        if (PROJECTED && has(F_PROJECTED)) {
            let ux = flipped(S_NORMAL, spot.x);
            let uy = flipped(S_NORMAL, spot.y);
            let uz = flipped(S_NORMAL, spot.z);
            return normalize(tilted(n, p, ux, 0u, blurred_tilt(ux, 0u, p, reach) * strength) * spot.w.x + tilted(n, p, uy, 1u, blurred_tilt(uy, 1u, p, reach) * strength) * spot.w.y
                + tilted(n, p, uz, 2u, blurred_tilt(uz, 2u, p, reach) * strength) * spot.w.z);
        }
        let uv = flipped(S_NORMAL, spot.uv);
        return tilted(n, p, uv, 0u, blurred_tilt(uv, 0u, p, reach) * strength);
    }
    if (!NOISY) {
        return n;
    }
    let high = rise(in);
    let bump = draw.noise[2].x * reach * 3.0 / high;
    let g = pattern(2u, in.local_pos).yzw * (draw.map0.w * NOISE_BUMP * high / (1.0 + bump * bump));
    return bumped(n, in.world_pos, dot(g, local_dx(in)), dot(g, local_dy(in)));
}

// The normal map at `uv` where a texel is as wide as `reach`, or as the pixel.
fn blurred_tilt(uv: vec2<f32>, side: u32, p: vec3<f32>, reach: f32) -> vec3<f32> {
    let size = vec2<f32>(textureDimensions(normal_tex));
    let a = laid_dx(uv, S_NORMAL, side) * size;
    let b = laid_dy(uv, S_NORMAL, side) * size;
    let texels = max(abs(a.x * b.y - a.y * b.x), 1e-12);
    let area = max(length(cross(world_dx(p), world_dy(p))), 1e-20);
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
        if (light.info.x > 1.0 && !for_others(i, light.position.w)) {
            let incident = incident_light(light, p);
            let mapped = SHADOWS && shadows_on && light.info.y >= 0.0;
            let behind = 0.5 * faces_away(turned_to(incident.direction));
            if (behind > 0.0 && any(incident.color > vec3<f32>(0.0))) {
                through = through + incident.color * behind * come_through(left_of(i, p, incident.direction, mapped, 1.0));
            }
        }
    }
    return direct * mix(vec3<f32>(1.0), body_front, made.body.w) + through * (made.body.w * RECIPROCAL_PI);
}
// @end
