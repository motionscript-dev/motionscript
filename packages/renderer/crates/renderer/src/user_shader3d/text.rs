//! The WGSL an author's shader is put together with, piece by piece.

use super::*;

/// Joined the contract after 1.0, so each gives way to an author's function of its name.
pub(super) const SPACES: [(&str, &str); 4] = [
    ("to_camera", "// The direction from a world point to the camera, the same everywhere for an orthographic one.
fn to_camera(world: vec3f) -> vec3f {
    if (ms_seen_along()) {
        return ms_frame.camera_dir.xyz;
    }
    return normalize(ms_seen_from() - world);
}
"),
    ("to_world", "// A point of the mesh's space in the world. An instance's own transform is not in it.
fn to_world(local: vec3f) -> vec3f {
    return (ms_engine.model * vec4f(local, 1.0)).xyz;
}
"),
    ("to_local", "fn to_local(world: vec3f) -> vec3f {
    return (ms_engine.inv_model * vec4f(world, 1.0)).xyz;
}
"),
    ("bump_normal", "// The normal where a height (in the scene's units) stands out of the surface.
fn bump_normal(in: SurfaceIn, height: f32) -> vec3f {
    return ms_bent(in.normal, dpdxFine(in.world), dpdyFine(in.world), dpdxFine(height), dpdyFine(height));
}
"),
];

/// What a script's rays meet, given to one that calls `trace` alone: the mesh module has all it is made of.
pub(super) const TRACE: &str = "struct Traced {
    hit: bool,
    distance: f32,
    position: vec3f,
    // as it is shaded, to the side the ray came from
    normal: vec3f,
    // met from outside
    front: bool,
    color: vec3f,
    emission: vec3f,
}

fn trace(origin: vec3f, dir: vec3f) -> Traced {
    let way = normalize(dir);
    var out = Traced(false, 1e9, origin + way * 1e9, -way, true, vec3f(0.0), vec3f(0.0));
    if (ms_ray_blind || !(dot(dir, dir) > 0.0)) {
        return out;
    }
    let off = max(abs(origin.x), max(abs(origin.y), abs(origin.z))) * 4e-6 + 1e-6;
    // One that runs along the surface it starts on is a hair above it: below, it would meet what the thing ends in.
    let here = distance(origin, ms_ray_place) < ms_ray_pixel;
    let inward = dot(way, ms_ray_side) < -1e-4;
    let start = origin + select(vec3f(0.0), ms_ray_side * select(off, -off, inward), here);
    var gone = 0.0;
    ms_ray_sees_both = true;
    for (var i = 0u; i < 16u; i++) {
        let met = ms_meet(start + way * gone, way, 1e9);
        if (met.copy == ms_RAY_NOTHING) {
            break;
        }
        gone += met.t;
        let p = start + way * gone;
        let s = ms_surface_at(met.copy, met.triangle, p, way);
        // The surface it starts on, and a side that isn't drawn, it goes through.
        let hidden = ms_unseen_of(ms_ray_drawn(met.copy).z) * select(1.0, -1.0, s.rear) > 0.0;
        // At an edge of a triangle a pixel is asked beside it, where the next one may be in the way from the wrong side.
        let beside = here && gone < ms_ray_pixel * 2.0 && s.rear != inward;
        if (!hidden && !beside && gone * abs(dot(way, s.face)) > off * 2.0) {
            let look = ms_ray_look(met.copy, met.triangle, p);
            out = Traced(true, gone, p, s.round, !s.rear, look[0], look[1]);
            break;
        }
        gone += off;
    }
    ms_ray_sees_both = false;
    return out;
}
";

/// What a surface answers with, and what the functions of all of them share.
pub(super) const NEAREST: &str = "struct Nearest {
    hit: bool,
    distance: f32,
    position: vec3f,
    // away from the front of it, as it is shaded
    normal: vec3f,
    // asked from the side it faces
    front: bool,
}
fn ms_unpacked(word: u32) -> vec3f {
    let e = unpack2x16snorm(word);
    let n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
    return normalize(vec3f(n.xy - select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)) * max(-n.z, 0.0), n.z));
}
// Where on a triangle, `a` from here, is nearest to here: the shares of its second and third corner (Ericson, 5.1.5).
fn ms_nearest_of(a: vec3f, ab: vec3f, ac: vec3f) -> vec2f {
    let d1 = -dot(ab, a);
    let d2 = -dot(ac, a);
    if (d1 <= 0.0 && d2 <= 0.0) { return vec2f(0.0); }
    let d3 = d1 - dot(ab, ab);
    let d4 = d2 - dot(ac, ab);
    if (d3 >= 0.0 && d4 <= d3) { return vec2f(1.0, 0.0); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) { return vec2f(d1 / max(d1 - d3, 1e-37), 0.0); }
    let d5 = d1 - dot(ab, ac);
    let d6 = d2 - dot(ac, ac);
    if (d6 >= 0.0 && d5 <= d6) { return vec2f(0.0, 1.0); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) { return vec2f(0.0, d2 / max(d2 - d6, 1e-37)); }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
        let w = (d4 - d3) / max((d4 - d3) + (d5 - d6), 1e-37);
        return vec2f(1.0 - w, w);
    }
    return vec2f(vb, vc) / (va + vb + vc);
}
";

/// A GPU program's clock.
pub(super) const CLOCK: &str = "struct ms_Clock { time: f32, dt: f32, index: u32, seed: f32, over: vec3u }\n@group(0) @binding(1) var<uniform> clock: ms_Clock;\n";

pub(super) const INSTANCES: &str = "fn ms_user_instance_of(ii: u32) -> u32 {
    let i = ii - ms_engine.first_instance;
    if (ms_engine.size.w > 0.5) {
        return ms_order[i].y;
    }
    return i;
}
";

/// What a lighting is asked, one step at a time (`mesh/author.wgsl`).
pub(super) const LIGHTING_BRIDGE: &str = "var<private> ms_own_in: SurfaceIn;
var<private> ms_own_surface: Surface;
fn ms_own_here(in: ms_VsOut, face: vec3f, n: vec3f, diffuse: vec4f, roughness: f32, metalness: f32, emission: vec3f, front: bool) {
    ms_take(0u);
    ms_own_in = ms_surface_in(in, face, front);
    ms_own_surface = Surface(diffuse.rgb, diffuse.a, n, roughness, metalness, emission, ms_handed_on);
}
";

/// What a lighting passes on for the post passes, in place of what the surface did.
pub(super) const HANDS: [(&str, &str); 1] = [("set_data", "fn set_data(data: vec4f) {
    ms_handed_on = data;
}
")];

/// By the function a lighting has for it: what it is, how an author writes it, and what asks it.
pub(super) const LIGHTING_STEPS: [(&str, u32, &str, &str); 3] = [
    ("respond", RESPONDS, "(in: SurfaceIn, s: Surface, l: Light) -> vec3f", "fn ms_own_respond(light: ms_Incident, seen: f32) -> vec3f {
    return respond(ms_own_in, ms_own_surface, Light(light.direction, light.color * 0.31830988, seen));
}
"),
    ("bounce", BOUNCES, "(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f", "fn ms_own_bounce(light: vec3f) -> vec3f {
    return bounce(ms_own_in, ms_own_surface, light);
}
"),
    ("lighting", RELIGHTS, "(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f", "fn ms_own_lighting(around: vec3f) -> vec3f {
    return lighting(ms_own_in, ms_own_surface, around);
}
"),
];

/// The scene's lights one by one, for a `fn lighting`: their shadows are worked out before it.
pub(super) const LIGHTS_HERE: [(&str, &str); 2] = [("light_count", "fn light_count() -> u32 {
    let own = ms_light_count() + u32(max(ms_frame.places.w, 0.0));
    if (ms_MANY) {
        return own + ms_lamp_count(ms_lamps_near(ms_own_in.world));
    }
    return own;
}
"), ("light_here", "fn light_here(i: u32) -> Light {
    var at = i;
    if (ms_MANY) {
        let own = ms_light_count() + u32(max(ms_frame.places.w, 0.0));
        if (i >= own) {
            at = ms_nth_lamp(ms_lamps_near(ms_own_in.world), i - own);
            if (at == ms_NO_LIGHT) {
                return Light(vec3f(0.0, 1.0, 0.0), vec3f(0.0), 1.0);
            }
        }
    }
    let light = ms_light_by(at, ms_own_in.world);
    if (light.info.x == 1.0 || ms_passes_by(at, light.position.w)) {
        return Light(vec3f(0.0, 1.0, 0.0), vec3f(0.0), 1.0);
    }
    let incident = ms_incident_light(light, ms_own_in.world);
    let slot = ms_slot_of(light);
    var seen = 1.0;
    if (ms_SHADOWS && ms_frame.tone.z > 0.5 && ms_has(ms_F_RECEIVE_SHADOW) && slot >= 0) {
        seen = ms_seen_by[slot];
    }
    return Light(incident.direction, incident.color * select(0.31830988, 1.0, light.info.x == 6.0), seen);
}
")];

/// Where a light's script is asked about.
pub(super) const LIGHT_BRIDGE: &str = "struct LightIn {
    // the point it lights
    world: vec3f,
    // from there towards the light
    direction: vec3f,
    // how far off that is, 0 for a parallel light
    distance: f32,
    // the point as the light sees it: x right, y up, z along where it is aimed
    local: vec3f,
    // what a spot like it gives there
    color: vec3f,
    time: f32,
}
struct ShadowIn {
    // how much of the light nothing is in the way of, 0 to 1
    lit: f32,
    world: vec3f,
    direction: vec3f,
    distance: f32,
    local: vec3f,
    screen: vec2f,
    pixel: vec2f,
    time: f32,
}
fn new_light(in: LightIn) -> Light {
    return Light(in.direction, in.color, 1.0);
}
fn ms_light_in(lamp: ms_LightU, p: vec3f, color: vec3f) -> LightIn {
    var to = lamp.position.xyz;
    var off = 0.0;
    var from_it = p;
    if (lamp.info.x != 2.0) {
        to = lamp.position.xyz - p;
        off = length(to);
        to = to / max(off, 1e-5);
        from_it = p - lamp.position.xyz;
    }
    var up = lamp.ground.xyz;
    var right = cross(up, lamp.direction.xyz);
    if (lamp.info.x == 5.0) {
        up = normalize(up);
        right = normalize(lamp.direction.xyz);
    }
    return LightIn(p, to, off, vec3f(dot(from_it, right), dot(from_it, up), dot(from_it, cross(up, right))), color, ms_time);
}
";

/// By the function a light has for it.
pub(super) const LIGHT_STEPS: [(&str, u32, &str, &str); 2] = [
    ("light", SHINES, "(in: LightIn) -> Light", "fn ms_own_light(lamp: ms_LightU, p: vec3f, ours: ms_Incident) -> ms_Incident {
    ms_take(u32(lamp.color.w));
    let share = max(lamp.direction.w, 1e-6);
    let own = light(ms_light_in(lamp, p, ours.color * (0.31830988 / share)));
    return ms_Incident(own.direction, max(own.color, vec3f(0.0)) * (own.shadow * share * 3.14159265));
}
"),
    ("shadow", SHADES, "(in: ShadowIn) -> vec3f", "fn ms_own_shadow(lamp: ms_LightU, p: vec3f, frag: vec2f, seen: f32) -> vec3f {
    ms_take(u32(lamp.ground.w));
    let at = ms_light_in(lamp, p, vec3f(0.0));
    return shadow(ShadowIn(seen, p, at.direction, at.distance, at.local, frag * ms_frame.viewport.zw, frag * ms_frame.pixel.zw, ms_time));
}
"),
];

/// Where a layer's script is asked about: here, or a pixel off to a side.
pub(super) const MASK_BRIDGE: &str = "fn ms_own_mask(kinds: vec4f, in: ms_VsOut, n: vec3f, front: bool, by: ms_Shift) -> f32 {
    ms_take(u32(kinds.w));
    var here = ms_surface_in(in, n, front);
    here.world += by.world;
    here.local += by.local / ms_draw.unit.xyz;
    here.uv += by.uv;
    here.normal = normalize(here.normal + by.normal);
    return saturate(mask(here));
}
";

pub(super) const SURFACE_BRIDGE: &str = "fn ms_user_vertex(raw: ms_VsIn, ii: u32, vi: u32) -> ms_VsIn {
    var v = raw;
    ms_normal_matrix = ms_normals_of(raw);
    let o = MS_VERTEX(VertexIn(raw.position, raw.normal, raw.uv, raw.color.rgb, ms_engine.time, ms_user_instance_of(ii), vi));
    v.position = o.position;
    v.normal = o.normal;
    v.uv = o.uv;
    v.color = vec4f(o.color, raw.color.a);
    return v;
}
fn ms_soft(in: SurfaceIn) -> f32 {
    if (ms_engine.soft <= 0.0) {
        return 1.0;
    }
    return saturate((scene_depth(in.screen) - in.depth) / ms_engine.soft);
}
";

/// A volume's own types, the march through its box, and what stops it.
pub(super) const MEDIUM_TYPES: &str = "struct VolumeIn {
    world: vec3f,
    local: vec3f,
    uvw: vec3f,
    time: f32,
}
struct Medium {
    density: f32,
    albedo: vec3f,
    emission: vec3f,
    // -1 scatters back, 0 evenly, 1 forward
    anisotropy: f32,
}
fn new_medium(in: VolumeIn) -> Medium {
    return Medium(0.0, vec3f(1.0), vec3f(0.0), 0.0);
}
fn ms_phase(cos_theta: f32, g: f32) -> f32 {
    let k = clamp(g, -0.95, 0.95);
    let d = 1.0 + k * k - 2.0 * k * cos_theta;
    return (1.0 - k * k) / (d * sqrt(d));
}
fn ms_scatter(world: vec3f, toward: vec3f, g: f32) -> vec3f {
    var sum = ms_around();
    var near = 0u;
    if (ms_MANY) {
        near = ms_lamps_near(world);
    }
    for (var i = 0u; i < ms_light_count() + u32(ms_MANY) * ms_NO_LIGHT; i++) {
        if (ms_MANY && i >= ms_light_count()) {
            i = ms_next_lamp(near, i);
            if (i == ms_NO_LIGHT) {
                break;
            }
        }
        let light = ms_light_by(i, world);
        if (ms_passes_by(i, light.position.w)) {
            continue;
        }
        if (u32(light.info.x) == 1u) {
            sum += mix(light.ground.rgb, light.color.rgb, 0.5) * 0.31830988;
            continue;
        }
        let l = ms_light(light, world, vec3f(0.0), vec2f(0.0), true);
        sum += l.color * l.shadow * ms_phase(dot(-l.direction, toward), g);
    }
    return sum;
}
";

pub(super) const VOLUME_BRIDGE: &str = "fn ms_user_shade(in: ms_VsOut, n: vec3f, diffuse: vec4f, front: bool) -> vec4f {
    let s = ms_surface_in(in, n, front);
    var ro = (ms_engine.inv_model * vec4f(ms_frame.camera.xyz, 1.0)).xyz;
    if (ms_frame.camera.w > 0.5) {
        ro = (ms_engine.inv_model * vec4f(in.world_pos + ms_frame.camera_dir.xyz * s.depth, 1.0)).xyz;
    }
    let to = in.user_local - ro;
    let reach = max(length(to), 1e-5);
    let rd = to / reach;
    let half_size = ms_engine.size.xyz * 0.5;
    let inv = 1.0 / select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
    let a = (-half_size - ro) * inv;
    let b = (half_size - ro) * inv;
    let near = max(max(max(min(a.x, b.x), min(a.y, b.y)), min(a.z, b.z)), 0.0);
    var far = min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z));
    // View depth runs evenly along the ray, so the scene's depth says where it ends.
    let per_depth = reach / max(s.depth, 1e-5);
    far = min(far, scene_depth(s.screen) * per_depth);
    if (far <= near) {
        discard;
    }
    let steps = clamp(ms_engine.steps, 1u, 512u);
    let dt = (far - near) / f32(steps);
    let world_step = length((ms_engine.model * vec4f(rd, 0.0)).xyz) * dt;
    let toward = normalize((ms_engine.model * vec4f(rd, 0.0)).xyz);
    let jitter = ms_interleaved_gradient_noise(in.clip.xy);
    var seen = vec3f(0.0);
    var through = 1.0;
    for (var i = 0u; i < steps; i++) {
        let local = ro + rd * (near + (f32(i) + jitter) * dt);
        let world = (ms_engine.model * vec4f(local, 1.0)).xyz;
        let m = medium(VolumeIn(world, local, local / ms_engine.size.xyz + 0.5, ms_engine.time));
        let taken = 1.0 - exp(-max(m.density, 0.0) * world_step);
        if (taken > 0.0) {
            seen += through * taken * (m.albedo * ms_scatter(world, toward, m.anisotropy) + m.emission);
            through *= 1.0 - taken;
            if (through < 0.005) {
                break;
            }
        }
    }
    let alpha = 1.0 - through;
    return vec4f(seen / max(alpha, 1e-4), alpha);
}
";

pub(super) const FULLSCREEN: &str = "struct ms_FullOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex
fn ms_vs_full(@builtin(vertex_index) i: u32) -> ms_FullOut {
    let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return ms_FullOut(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
";

pub(super) const TONE_BRIDGE: &str = "struct ToneIn {
    // linear light with the stage's exposure in it, as bright as it comes
    color: vec3f,
    uv: vec2f,
    pixel: vec2f,
    time: f32,
}
// What a stage that says no curve has.
fn new_tone(in: ToneIn) -> vec3f {
    return ms_neutral(in.color, 1.0);
}
// `px`: how wide a drawn pixel is in the picture's.
struct ms_ToneEngine { size: vec2f, time: f32, px: f32 }
@group(1) @binding(1) var<uniform> ms_tone_engine: ms_ToneEngine;
fn ms_user_tone(c: vec3f) -> vec3f {
    return saturate(tone(ToneIn(c * ms_frame.tone.y, ms_tone_at.xy / ms_tone_engine.size, ms_tone_at.xy * ms_tone_engine.px, ms_tone_engine.time)));
}
";

pub(super) const SKY_BRIDGE: &str = "@fragment
fn ms_fs_sky(in: ms_FullOut) -> @location(0) vec4f {
    let phi = (in.uv.x - 0.5) * 6.2831853;
    let theta = in.uv.y * 3.14159265;
    let d = vec3f(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
    return vec4f(clamp(sky(d), vec3f(0.0), vec3f(60000.0)), 1.0);
}
";

pub(super) const POST_API: &str = "fn ms_asked(uv: vec2f, layer: i32) -> vec4f {
    let size = vec2f(textureDimensions(ms_wide_tex));
    return textureLoad(ms_wide_tex, min(vec2i(clamp(uv, vec2f(0.0), vec2f(1.0)) * size), vec2i(size) - 1), layer, 0);
}

fn ms_number(n: f32) -> u32 {
    return select((bitcast<u32>(n) >> 13u) + 1u - ms_KINDS_FROM, 0u, n == 0.0);
}

// Which way what is there faces, in the world; nothing where there is nothing.
fn scene_normal(uv: vec2f) -> vec3f {
    let a = ms_asked(uv, 0);
    if (a.z == 0.0) {
        return vec3f(0.0);
    }
    let z = 1.0 - abs(a.x) - abs(a.y);
    let back = max(-z, 0.0);
    return normalize(vec3f(a.x - select(-back, back, a.x >= 0.0), a.y - select(-back, back, a.y >= 0.0), z));
}

// A number for each object and one for each material, from 1; 0 where there is nothing.
fn scene_object(uv: vec2f) -> u32 {
    return ms_number(ms_asked(uv, 0).z);
}

fn scene_material(uv: vec2f) -> u32 {
    return ms_number(ms_asked(uv, 0).w);
}

// How much of the main light reaches what is there, 0 to 1: what faces away from it is in its own shadow.
fn scene_shadow(uv: vec2f) -> f32 {
    let i = ms_main();
    let n = scene_normal(uv);
    let far = scene_depth(uv);
    if (i < 0 || dot(n, n) == 0.0 || far >= 1e5) {
        return 1.0;
    }
    // What `face_light` works out where the triangle is at hand.
    ms_lit_normal = n;
    ms_lit_face = n;
    ms_lit_pixel = select(far, 1.0, ms_frame.camera.w > 0.5) / (ms_frame.proj[1][1] * ms_frame.viewport.y);
    let l = ms_light(ms_frame.lights[u32(i)], ms_placed(uv, far), n, uv * ms_frame.viewport.xy, false);
    return l.shadow * smoothstep(0.0, 0.1, dot(n, l.direction));
}

// Where in the scene what is there is; 1e5 away where there is nothing.
fn scene_world(uv: vec2f) -> vec3f {
    // Through the sample its distance is of, or a slope seen from the side would be missed by some of a pixel.
    let size = ms_frame.viewport.xy;
    return ms_placed((floor(clamp(uv * size, vec2f(0.0), size - 1.0)) + vec2f(0.375, 0.125)) / size, scene_depth(uv));
}

// What its surface or its lighting passed on: the mean of a pixel's samples; 0 where nothing did.
fn scene_data(uv: vec2f) -> vec4f {
    let layer = i32(ms_frame.glass.z) - 1;
    if (layer < 0) {
        return vec4f(0.0);
    }
    return ms_asked(uv, layer);
}

// How far what is there moved since the frame before, in uv.
fn scene_motion(uv: vec2f) -> vec2f {
    return ms_asked(uv, i32(textureNumLayers(ms_wide_tex)) - 1).xy * ms_frame.viewport.zw;
}
";

/// What is there in the world, from how far it is.
pub(super) const PLACED: &str = "fn ms_placed(uv: vec2f, far: f32) -> vec3f {
    let at = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let ortho = ms_frame.camera.w > 0.5;
    let off = select(vec2f(ms_frame.proj[2][0], ms_frame.proj[2][1]) * far, -vec2f(ms_frame.proj[3][0], ms_frame.proj[3][1]), ortho);
    let seen = (at * select(far, 1.0, ortho) + off) / vec2f(ms_frame.proj[0][0], ms_frame.proj[1][1]);
    return (ms_frame.unview * vec4f(seen, -far, 1.0)).xyz;
}
";

/// What is in the air before each pixel, premultiplied: `fs_air` in post.wgsl lays it over the picture.
pub(super) const AIR_BRIDGE: &str = "// Which ninth of each step a pixel looks at: any three by three have all, and any three in a row are as far on together.
const ms_NINTHS = array<f32, 9>(7.5, 0.5, 5.5, 2.5, 4.5, 6.5, 3.5, 8.5, 1.5);
fn ms_in_air(in: ms_FullOut, start: vec3f, toward: vec3f, far: f32) -> vec4f {
    let steps = clamp(ms_engine.steps, 1u, 512u);
    let at = vec2u(in.pos.xy) % 3u;
    let jitter = ms_NINTHS[at.y * 3u + at.x] / 9.0;
    var seen = vec3f(0.0);
    var through = 1.0;
    var from_t = 0.0;
    for (var i = 0u; i < steps; i++) {
        // Steps grow with distance: detail is near where it is looked from.
        let k = (f32(i) + 1.0) / f32(steps);
        let to_t = far * k * k;
        let t = mix(from_t, to_t, jitter);
        let world = start + toward * t;
        let m = medium(VolumeIn(world, world, vec3f(in.uv, k), ms_engine.time));
        let taken = 1.0 - exp(-max(m.density, 0.0) * (to_t - from_t));
        if (taken > 0.0) {
            seen += through * taken * (m.albedo * ms_scatter(world, toward, m.anisotropy) + m.emission);
            through *= 1.0 - taken;
        }
        from_t = to_t;
    }
    return vec4f(seen, 1.0 - through);
}
@fragment
fn ms_fs_post(in: ms_FullOut) -> @location(0) vec4f {
    let dir_view = vec3f((in.uv.x * 2.0 - 1.0 + ms_frame.proj[2][0]) / ms_frame.proj[0][0], (1.0 - in.uv.y * 2.0 + ms_frame.proj[2][1]) / ms_frame.proj[1][1], -1.0);
    let ray = (ms_frame.unview * vec4f(dir_view, 0.0)).xyz;
    return ms_in_air(in, ms_frame.camera.xyz, normalize(ray), min(scene_depth(in.uv) * length(ray), ms_engine.size.x));
}
// The same before what rays met: `fs_ways` in reflected.wgsl says where those start, which way and how far they go.
@fragment
fn ms_fs_hazed(in: ms_FullOut) -> @location(0) vec4f {
    let at = vec2i(in.pos.xy);
    let way = textureLoad(ms_layers, at, 1, 0);
    if (way.w <= 0.0) {
        return vec4f(0.0);
    }
    return ms_in_air(in, ms_frame.camera.xyz + textureLoad(ms_layers, at, 0, 0).xyz, way.xyz, way.w);
}
";
