// ─── Through glass ──────────────────────────────────────────────────────────
// One ray through each pixel of the nearest glass, followed as light goes: bent where it enters, sent back inside where it can't leave,
// bent again where it does, and so on through whatever else is glass, to the solid thing behind it all.

// What the glass at a pixel is made of, by its own scripts: its ior; how thick a pane is, 0 for one that bends nothing; how often its
// tint is taken for each metre in it, or of such a pane in all; the tint.
@group(0) @binding(9) var glass_tex: texture_2d<f32>;
// How much of each colour is left of the light at a pixel, and how far it went before the last glass it left.
@group(0) @binding(10) var<storage, read_write> tints: array<vec2<u32>>;
@group(0) @binding(11) var<storage, read> tinted: array<vec2<u32>>;
@group(0) @binding(12) var sky_tex: texture_2d<f32>;
@group(0) @binding(13) var sky_sampler: sampler;

// How many surfaces of glass light is followed through or off, and how many things it can be inside of at once.
const SURFACES: u32 = 16u;
const DEEPEST: u32 = 4u;

// What a ray is looking for.
const WHOSE: u32 = 0u;
const GLASS: u32 = 1u;
const SOLID: u32 = 2u;

fn packed_tint(c: vec3<f32>) -> u32 {
    let v = vec3<u32>(sqrt(saturate(c)) * vec3<f32>(2047.0, 2047.0, 1023.0) + 0.5);
    return v.x | (v.y << 11u) | (v.z << 22u);
}

fn unpacked_tint(word: u32) -> vec3<f32> {
    let v = vec3<f32>(vec3<u32>(word, word >> 11u, word >> 22u) & vec3<u32>(2047u, 2047u, 1023u)) / vec3<f32>(2047.0, 2047.0, 1023.0);
    return v * v;
}

struct Medium {
    ior: f32,
    // how often the tint is taken for each metre
    dense: f32,
    tint: vec3<f32>,
};

fn medium_of(pixel: vec4<f32>) -> Medium {
    let word = u32(pixel.w);
    let v = vec3<f32>(vec3<u32>(word, word >> 8u, word >> 16u) & vec3<u32>(255u)) / 255.0;
    return Medium(pixel.x, pixel.z, v * v);
}

fn medium_in(copy: u32) -> Medium {
    if (copy == RAY_NOTHING) {
        return Medium(1.0, 0.0, vec3<f32>(1.0));
    }
    let word = ray_glass(copy);
    let v = unpack4x8unorm(bitcast<u32>(word.z)).rgb;
    return Medium(word.x, word.y, v * v);
}

fn left_after(m: Medium, times: f32) -> vec3<f32> {
    return pow(max(m.tint, vec3<f32>(1e-5)), vec3<f32>(times));
}

// `way`, on the side of a face it is meant to be on: a normal that is rounder than the face it is on may send it to the other.
fn on_side(way: vec3<f32>, side: vec3<f32>) -> vec3<f32> {
    let under = 0.01 - dot(way, side);
    return select(way, normalize(way + side * under), under > 0.0);
}

// How far off a place may be by the digits it is worked out in.
fn lost_at(p: vec3<f32>) -> f32 {
    return max(abs(p.x), max(abs(p.y), abs(p.z))) * 4e-6 + 1e-7;
}

fn past(p: vec3<f32>, side: vec3<f32>) -> vec3<f32> {
    return p + side * lost_at(p);
}

@compute @workgroup_size(8, 8)
fn bend(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) l: vec3<u32>) {
    let id = pixel_in(group, l);
    let size = vec2<u32>(u.size.xy);
    if (any(id.xy >= size)) {
        return;
    }
    let i = id.y * size.x + id.x;
    let at = i * 2u;
    let facing = textureLoad(facing_tex, id.xy, 0);
    if (!sends(facing)) {
        hits[at] = vec4<u32>(0u, 0u, RAY_NOTHING, RAY_NOTHING);
        hits[at + 1u] = vec4<u32>(0u);
        return;
    }
    let pixel = vec2<i32>(id.xy);
    let glass = textureLoad(glass_tex, id.xy, 0);
    let first = medium_of(glass);
    let sent = sent_from(pixel, facing);
    let middle = seen_through(vec2<f32>(pixel) + 0.5);
    let p = place_of(vec2<f32>(pixel) + 0.5, facing.x);
    let near = width_at(facing.x) * 2.0 + max(abs(p.x), max(abs(p.y), abs(p.z))) * 2e-5;
    var way = refract(sent.seen, sent.n, 1.0 / max(first.ior, 1.0));
    // Through a pane it goes on the way it came, a little aside.
    let across = way * glass.y;
    var start = sent.there + sent.seen * near + (across - sent.seen * dot(across, sent.seen));
    var left = left_after(first, select(1.0, max(glass.y, 0.0), glass.y > 0.0) * first.dense);
    let heads = bitcast<vec4<u32>>(ray_world[0]);
    var own = RAY_NOTHING;
    var media: array<u32, 4>;
    var deep = 0u;
    var gone = 0.0;
    var surfaces = 0u;
    var next = Met(FAR, 0u, RAY_NOTHING);
    var solid = next;
    var looks_for = WHOSE;
    if (glass.y <= 0.0) {
        way = sent.seen;
        looks_for = GLASS;
    }
    ray_sees_both = true;
    for (var k = 0u; k < 2u * SURFACES + 2u; k = k + 1u) {
        var ray = Ray(start, way);
        var most = FAR;
        if (looks_for == WHOSE) {
            ray = Ray(p - middle.way * near, middle.way);
            most = near * 2.0;
        } else if (looks_for == SOLID && next.copy != RAY_NOTHING) {
            // Glass that stands on a thing is one with it there: whose face came first would be chance.
            most = next.t + lost_at(start + way * next.t) * 8.0;
        }
        var met = Met(most, 0u, RAY_NOTHING);
        if (looks_for == SOLID || heads.z != RAY_NOTHING) {
            met = meet_in(select(heads.z, heads.x, looks_for == SOLID), ray.start, ray.way, most, RAY_NOTHING);
        }
        let bends = met.copy != RAY_NOTHING && (ray_drawn(met.copy).z & RAY_BENDS) != 0u;
        if (looks_for == WHOSE) {
            looks_for = GLASS;
            if (bends) {
                own = met.copy;
                media[0] = own;
                deep = 1u;
                let face = surface_at(met.copy, met.triangle, p, middle.way).face;
                way = on_side(way, -face);
                start = past(sent.there, -face);
                left = vec3<f32>(1.0);
            } else {
                way = sent.seen;
            }
            continue;
        }
        if (looks_for == GLASS) {
            next = met;
            // What bends nothing is seen past where all this ends (`past_first`).
            if (!bends || surfaces == SURFACES) {
                next = Met(FAR, 0u, RAY_NOTHING);
            }
            looks_for = SOLID;
            continue;
        }
        var here = medium_in(RAY_NOTHING);
        var it = RAY_NOTHING;
        if (deep > 0u) {
            it = media[deep - 1u];
            here = medium_in(it);
            if (it == own) {
                here = first;
            }
        }
        if (met.copy != RAY_NOTHING || next.copy == RAY_NOTHING) {
            solid = met;
            if (deep > 0u && solid.copy != RAY_NOTHING && surfaces < SURFACES) {
                left = left * left_after(here, solid.t * here.dense);
            }
            break;
        }
        met = next;
        looks_for = GLASS;
        surfaces = surfaces + 1u;
        gone = gone + met.t;
        if (deep > 0u) {
            left = left * left_after(here, met.t * here.dense);
        }
        let q = start + way * met.t;
        var s = surface_at(met.copy, met.triangle, q, way);
        if ((ray_drawn(met.copy).z & RAY_FLAT) != 0u) {
            s.round = s.face;
        }
        var other = RAY_NOTHING;
        var known = false;
        for (var j = 0u; j < deep; j = j + 1u) {
            known = known || media[j] == met.copy;
        }
        if (!s.behind) {
            other = met.copy;
        } else if (deep > 1u) {
            other = media[deep - 2u];
        }
        // Where two lie in one another only the inner one's surfaces bend light.
        if (select(known || deep == DEEPEST, it != met.copy, s.behind)) {
            if (s.behind && known) {
                var to = 0u;
                for (var j = 0u; j < deep; j = j + 1u) {
                    if (media[j] != met.copy) {
                        media[to] = media[j];
                        to = to + 1u;
                    }
                }
                deep = to;
            }
            start = past(q, -s.face);
            continue;
        }
        var there = medium_in(other);
        if (other == own) {
            there = first;
        }
        let bent = refract(way, s.round, here.ior / there.ior);
        if (all(bent == vec3<f32>(0.0))) {
            way = on_side(reflect(way, s.round), s.face);
            start = past(q, s.face);
            continue;
        }
        way = on_side(bent, -s.face);
        start = past(q, -s.face);
        if (s.behind) {
            deep = deep - 1u;
        } else {
            media[deep] = met.copy;
            deep = deep + 1u;
            let c = unpack4x8unorm(bitcast<u32>(ray_glass(met.copy).w)).rgb;
            left = left * c * c;
        }
    }
    hits[at] = vec4<u32>(bitcast<u32>(solid.t), solid.triangle, solid.copy, RAY_NOTHING);
    if (solid.copy == RAY_NOTHING) {
        hits[at].y = 1u;
    } else {
        hits[at].w = ray_drawn(solid.copy).x;
    }
    hits[at + 1u] = vec4<u32>(bitcast<vec3<u32>>(start), packed_way(way));
    tints[i] = vec2<u32>(packed_tint(left), bitcast<u32>(gone));
}

// What a pixel's ray met behind the glass, as the glass leaves it; alpha: how much of the page it hides.
@fragment
fn fs_over_bent(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let i = u32(at.y) * u32(u.size.x) + u32(at.x);
    let hit = found[i * 2u];
    if (!sends(textureLoad(facing_tex, vec2<i32>(at.xy), 0)) || (hit.w == RAY_NOTHING && hit.y == 0u)) {
        discard;
    }
    let left = unpacked_tint(tinted[i].x);
    var seen = textureLoad(raw_tex, vec2<i32>(at.xy), 0);
    if (hit.w == RAY_NOTHING) {
        seen = vec4<f32>(0.0);
        if (u.env.w >= 0.0) {
            let way = unpacked_way(found[i * 2u + 1u].w);
            let d = normalize(u.env_turn[0].xyz * way.x + u.env_turn[1].xyz * way.y + u.env_turn[2].xyz * way.z);
            let uv = vec2<f32>(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.3183098861837907);
            seen = vec4<f32>(textureSampleLevel(sky_tex, sky_sampler, uv, u.env.w).rgb * u.env.rgb, 1.0);
        }
    }
    let over = textureLoad(width_tex, vec2<i32>(at.xy), 0);
    seen = seen * (1.0 - over.a) + over;
    // As in mesh/shade.wgsl.
    let under = (1.0 - seen.a) * u.under.a * saturate((1.0 - min(left.r, min(left.g, left.b))) * 16.0);
    seen = seen + vec4<f32>(u.under.rgb * under, under);
    return vec4<f32>(seen.rgb * left, 1.0 - (1.0 - seen.a) * (left.r + left.g + left.b) / 3.0);
}

// As `fs_width`: what is bent is spread less than what is mirrored, and from where it first goes in.
@fragment
fn fs_width_bent(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let pixel = vec2<i32>(at.xy);
    let gone = bitcast<f32>(tinted[u32(pixel.y) * u32(u.size.x) + u32(pixel.x)].y);
    // At the edges of glass behind this one neighbours part ways, which spreads nothing less.
    return width_of(pixel, saturate(textureLoad(glass_tex, pixel, 0).x - 1.0), gone, 2.0);
}
