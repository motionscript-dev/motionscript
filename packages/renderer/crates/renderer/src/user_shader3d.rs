//! 3D user shaders: surfaces, volumes, skies, post passes, generated textures and buffers, and GPU programs. The
//! author's code goes after an API header and, for a surface, the mesh module with its hooks (`ms_render3d::hooks`), every
//! renderer name prefixed `ms_` as in 2D (`user_shader.rs`). Inputs are declared by name in a packed source: the
//! author never writes a binding, and this file writes them.

use crate::user_shader::{declared_names, declares, mentions, prefixed, reads, tokens};
use ms_render3d::hooks::{self, Fragment};
use ms_render3d::parts::{OWN, handed};
use ms_render3d::trimmed::switched_off;
use std::sync::OnceLock;
pub use ms_render3d::programs::*;

const API: &str = ms_render3d::bare!(include_str!("shaders/surface_api.part.txt"));
const LIB: &str = ms_render3d::bare!(include_str!("shaders/lib.wgsl"));

/// Joined the contract after 1.0, so each gives way to an author's function of its name.
const SPACES: [(&str, &str); 4] = [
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
const TRACE: &str = "struct Traced {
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

/// Whether `source` calls `name`, and it isn't its own: a word that is only spelled so costs a scene nothing.
fn calls(source: &str, name: &str) -> bool {
    let called = |at: usize| source[at + name.len()..].trim_start().starts_with('(');
    tokens(source).iter().any(|t| t.1 == name && called(t.0)) && !declared_names(source).iter().any(|o| o == name)
}

/// Those of `functions` that `source` calls, but for its own.
fn called(functions: &[(&str, &str)], source: &str) -> String {
    let own = declared_names(source);
    functions.iter().filter(|(n, _)| mentions(source, n) && !own.iter().any(|o| o == n)).map(|(_, body)| *body).collect()
}

/// One declared input, in binding order.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    /// `sample_<name>(uv)`.
    Texture { name: String, three_d: bool, filterable: bool },
    /// The array `<name>`.
    Buffer { name: String, ty: String },
    /// A kernel's texture, readable and writable.
    Grid { name: String, three_d: bool, format: String },
    /// A kernel's buffer, readable and writable.
    State { name: String, ty: String },
    /// `nearest_<name>(p, reach)` and `trace_<name>(origin, dir)`.
    Surface { name: String },
}

impl Input {
    pub fn name(&self) -> &str {
        match self {
            Input::Texture { name, .. } | Input::Buffer { name, .. } | Input::Grid { name, .. } | Input::State { name, .. } | Input::Surface { name } => name,
        }
    }
}

/// A packed source: `\u{1}` items `\u{2}` source, items split by `\u{1e}` and their fields by `\u{1f}` (`web/src/r3d/programs.ts`
/// writes it). A source without one has no inputs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Packed {
    pub inputs: Vec<Input>,
    pub types: String,
    pub workgroups: Option<[u32; 3]>,
}

pub fn unpack(packed: &str) -> Result<(Packed, &str), String> {
    let Some(rest) = packed.strip_prefix('\u{1}') else { return Ok((Packed::default(), packed)) };
    let (head, source) = rest.split_once('\u{2}').ok_or("a packed source with no end to its inputs")?;
    let mut out = Packed::default();
    for item in head.split('\u{1e}').filter(|i| !i.is_empty()) {
        let f: Vec<&str> = item.split('\u{1f}').collect();
        let at = |i: usize| f.get(i).copied().unwrap_or("");
        let name = at(1).to_string();
        match at(0) {
            "tex" => out.inputs.push(Input::Texture { name, three_d: at(2) == "3d", filterable: at(3) != "0" }),
            "buf" => out.inputs.push(Input::Buffer { name, ty: at(2).to_string() }),
            "grid" => out.inputs.push(Input::Grid { name, three_d: at(2) == "3d", format: at(3).to_string() }),
            "state" => out.inputs.push(Input::State { name, ty: at(2).to_string() }),
            "surface" => out.inputs.push(Input::Surface { name }),
            "types" => out.types = at(1).to_string(),
            other => return Err(format!("unknown shader input \"{other}\"")),
        }
    }
    Ok((out, source))
}

/// What a surface answers with, and what the functions of all of them share.
const NEAREST: &str = "struct Nearest {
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
const ASKED: &str = include_str!("shaders/asked_surface.part.txt");

/// The functions of the surface `n` that `source` calls: the `nth` of a program's.
fn asked(n: &str, nth: usize, source: &str) -> String {
    let text = ASKED.replace("\r\n", "\n");
    let mut parts = text.split("//! ");
    let shared = parts.next().unwrap_or("").to_string();
    let wanted = parts.filter_map(|p| p.split_once('\n')).filter(|(what, _)| mentions(source, &format!("{what}_{n}"))).map(|(_, body)| body);
    (shared + &wanted.collect::<String>()).replace('$', n).replace('#', &(nth * 3).to_string())
}

fn is_asked(n: &str, source: &str) -> bool {
    ["nearest_", "trace_"].iter().any(|f| mentions(source, &format!("{f}{n}")))
}

/// The library blocks `source` calls and doesn't declare, with what they build on.
pub fn library(source: &str) -> String {
    let own = declared_names(source);
    let mut blocks: Vec<(&str, Vec<&str>, &str)> = Vec::new();
    for part in LIB.split("//! ").skip(1) {
        let (head, body) = part.split_once('\n').unwrap_or((part, ""));
        let mut words = head.split_whitespace();
        let name = words.next().unwrap_or("");
        blocks.push((name, words.collect(), body));
    }
    let mut want: Vec<&str> = blocks.iter().map(|b| b.0).filter(|n| mentions(source, n) && !own.iter().any(|o| o == n)).collect();
    // What a wanted block builds on comes along, but only its private functions: the public alias would shadow the author's.
    let mut private: Vec<&str> = Vec::new();
    let mut stack: Vec<&str> = want.clone();
    while let Some(n) = stack.pop() {
        if let Some(b) = blocks.iter().find(|b| b.0 == n) {
            for d in &b.1 {
                if !want.contains(d) && !private.contains(d) {
                    private.push(d);
                }
                stack.push(d);
            }
        }
    }
    want.sort();
    let mut out = String::new();
    for (name, _, body) in &blocks {
        if want.contains(name) {
            out.push_str(body);
        } else if private.contains(name) {
            for f in body.split("\nfn ").map(|f| if f.starts_with("fn ") { f.to_string() } else { format!("fn {f}") }) {
                if f.starts_with("fn ms_lib_") {
                    out.push_str(&f);
                    out.push('\n');
                }
            }
        }
    }
    out
}

/// The declarations of `inputs` in `group`, bindings from `first`, with the functions that read them.
pub fn declare(inputs: &[Input], group: u32, first: u32, source: &str) -> Result<(String, Vec<Binding>), String> {
    let mut out = String::new();
    let mut bindings = Vec::new();
    let mut next = first;
    let mut bind = |kind: BindingKind, input: usize, next: &mut u32| {
        let b = *next;
        *next += 1;
        bindings.push(Binding { binding: b, kind, input: input as u32 });
        b
    };
    let mut surfaces = 0;
    for (i, input) in inputs.iter().enumerate() {
        let n = input.name();
        match input {
            Input::Surface { .. } => {
                if is_asked(n, source) {
                    let b = bind(BindingKind::Buffer, i, &mut next);
                    if !out.contains(NEAREST) {
                        out.push_str(NEAREST);
                    }
                    out.push_str(&format!("@group({group}) @binding({b}) var<storage, read> ms_f_{n}: array<vec4u>;\n"));
                    out.push_str(&asked(n, surfaces, source));
                }
                surfaces += 1;
            }
            Input::Texture { three_d, filterable, .. } => {
                let dim = if *three_d { "3d" } else { "2d" };
                let uv = if *three_d { "vec3f" } else { "vec2f" };
                let id = if *three_d { "vec3u" } else { "vec2u" };
                if !["sample_", "load_", "size_"].iter().any(|f| mentions(source, &format!("{f}{n}"))) && !mentions(source, &format!("sample_{n}_level")) {
                    continue;
                }
                let b = bind(BindingKind::Texture { three_d: *three_d, filterable: *filterable }, i, &mut next);
                let sb = bind(BindingKind::Sampler { filtering: *filterable }, i, &mut next);
                out.push_str(&format!(
                    "@group({group}) @binding({b}) var ms_t_{n}: texture_{dim}<f32>;\n@group({group}) @binding({sb}) var ms_s_{n}: sampler;\n\
                     fn sample_{n}(uv: {uv}) -> vec4f {{ return textureSampleLevel(ms_t_{n}, ms_s_{n}, uv, 0.0); }}\n\
                     fn sample_{n}_level(uv: {uv}, level: f32) -> vec4f {{ return textureSampleLevel(ms_t_{n}, ms_s_{n}, uv, level); }}\n\
                     fn load_{n}(at: {id}) -> vec4f {{ return textureLoad(ms_t_{n}, at, 0); }}\n\
                     fn size_{n}() -> {id} {{ return textureDimensions(ms_t_{n}); }}\n"
                ));
            }
            Input::Buffer { ty, .. } => {
                if !mentions(source, n) {
                    continue;
                }
                let b = bind(BindingKind::Buffer, i, &mut next);
                out.push_str(&format!("@group({group}) @binding({b}) var<storage, read> {n}: array<{ty}>;\n"));
            }
            Input::Grid { three_d, format, .. } => {
                let index = format_index(format).ok_or_else(|| format!("{n}: a grid's format is one of {}", FORMATS.join(", ")))? as u32;
                let dim = if *three_d { "3d" } else { "2d" };
                let uv = if *three_d { "vec3f" } else { "vec2f" };
                let id = if *three_d { "vec3u" } else { "vec2u" };
                let reads = ["sample", "load", "size"].iter().any(|f| mentions(source, &format!("{f}_{n}")));
                let writes = mentions(source, &format!("store_{n}"));
                // 32-bit formats aren't filterable everywhere: sampled with nearest.
                let filterable = !format.ends_with("32float");
                if reads {
                    let b = bind(BindingKind::Texture { three_d: *three_d, filterable }, i, &mut next);
                    let sb = bind(BindingKind::Sampler { filtering: filterable }, i, &mut next);
                    out.push_str(&format!(
                        "@group({group}) @binding({b}) var ms_t_{n}: texture_{dim}<f32>;\n@group({group}) @binding({sb}) var ms_s_{n}: sampler;\n\
                         fn sample_{n}(uv: {uv}) -> vec4f {{ return textureSampleLevel(ms_t_{n}, ms_s_{n}, uv, 0.0); }}\n\
                         fn load_{n}(at: {id}) -> vec4f {{ return textureLoad(ms_t_{n}, at, 0); }}\n\
                         fn size_{n}() -> {id} {{ return textureDimensions(ms_t_{n}); }}\n"
                    ));
                }
                if writes {
                    let b = bind(BindingKind::Store { three_d: *three_d, format: index }, i, &mut next);
                    out.push_str(&format!(
                        "@group({group}) @binding({b}) var ms_w_{n}: texture_storage_{dim}<{format}, write>;\n\
                         fn store_{n}(at: {id}, value: vec4f) {{ textureStore(ms_w_{n}, at, value); }}\n"
                    ));
                }
            }
            Input::State { ty, .. } => {
                if mentions(source, n) {
                    let b = bind(BindingKind::State, i, &mut next);
                    out.push_str(&format!("@group({group}) @binding({b}) var<storage, read_write> {n}: array<{ty}>;\n"));
                }
                let prev = format!("prev_{n}");
                if mentions(source, &prev) {
                    let b = bind(BindingKind::Previous, i, &mut next);
                    out.push_str(&format!("@group({group}) @binding({b}) var<storage, read> {prev}: array<{ty}>;\n"));
                }
            }
        }
    }
    Ok((out, bindings))
}

/// The API header of a shader that draws in a scene.
pub fn surface_api() -> &'static str {
    API
}

/// A GPU program's clock.
const CLOCK: &str = "struct ms_Clock { time: f32, dt: f32, index: u32, seed: f32, over: vec3u }\n@group(0) @binding(1) var<uniform> clock: ms_Clock;\n";

/// It, and where each of a program's surfaces is (`SurfaceUse::places`).
fn clock(packed: &Packed) -> String {
    match packed.inputs.iter().filter(|i| matches!(i, Input::Surface { .. })).count() {
        0 => CLOCK.into(),
        n => CLOCK.replacen("over: vec3u }", &format!("over: vec3u, places: array<vec4f, {}> }}", n * 3), 1),
    }
}

const INSTANCES: &str = "fn ms_user_instance_of(ii: u32) -> u32 {
    let i = ii - ms_engine.first_instance;
    if (ms_engine.size.w > 0.5) {
        return ms_order[i].y;
    }
    return i;
}
";

/// Where a fragment is, for a `source` that asks for no more than it names: what a vertex hands on for nothing takes a place from
/// what the material needs.
fn surface_in(source: &str, time: &str) -> String {
    let matrix = if mentions(source, "world_normal") { "    ms_normal_matrix = mat3x3f(in.user_n0, in.user_n1, in.user_n2);\n" } else { "" };
    let local = if mentions(source, "local") { "in.user_local" } else { "vec3f(0.0)" };
    let side = if calls(source, "trace") {
        "    ms_ray_place = in.world_pos;\n    ms_ray_side = select(n, -n, dot(n, view) < 0.0);\n    \
         ms_ray_pixel = 2.0 * ms_frame.viewport.w / ms_frame.proj[1][1] * select(in.depth_and_off.x, 1.0, ms_seen_along()) / max(abs(dot(n, view)), 0.05);\n"
    } else {
        ""
    };
    let instance = if mentions(source, "instance") { "in.user_instance" } else { "0u" };
    format!(
        "fn ms_surface_in(in: ms_VsOut, n: vec3f, front: bool) -> SurfaceIn {{\n{matrix}    \
         let view = select(normalize(ms_seen_from() - in.world_pos), ms_frame.camera_dir.xyz, ms_seen_along());\n{side}    \
         return SurfaceIn(in.world_pos, {local}, n, view, in.uv, in.color, in.clip.xy * ms_frame.viewport.zw, in.clip.xy * ms_frame.pixel.zw, in.depth_and_off.x, {time}, {instance}, front);\n}}\n"
    )
}

/// The values and the clock of a script that answers for a thing of the scene, or for many (`uses_at_once`).
fn given(kind: u32) -> String {
    format!(
        "struct ms_Given {{ time: f32, @align(16) values: Params }}
@group(3) @binding(0) var<uniform> ms_given: array<ms_Given, {}>;
var<private> u: Params;
var<private> ms_time: f32;
fn ms_take(i: u32) {{
    u = ms_given[i].values;
    ms_time = ms_given[i].time;
}}
",
        uses_at_once(kind)
    )
}

/// What a lighting is asked, one step at a time (`mesh/author.wgsl`).
const LIGHTING_BRIDGE: &str = "var<private> ms_own_in: SurfaceIn;
var<private> ms_own_surface: Surface;
fn ms_own_here(in: ms_VsOut, face: vec3f, n: vec3f, diffuse: vec4f, roughness: f32, metalness: f32, emission: vec3f, front: bool) {
    ms_take(0u);
    ms_own_in = ms_surface_in(in, face, front);
    ms_own_surface = Surface(diffuse.rgb, diffuse.a, n, roughness, metalness, emission, ms_handed_on);
}
";

/// What a lighting passes on for the post passes, in place of what the surface did.
const HANDS: [(&str, &str); 1] = [("set_data", "fn set_data(data: vec4f) {
    ms_handed_on = data;
}
")];

/// By the function a lighting has for it: what it is, how an author writes it, and what asks it.
const LIGHTING_STEPS: [(&str, u32, &str, &str); 3] = [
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
const LIGHTS_HERE: [(&str, &str); 2] = [("light_count", "fn light_count() -> u32 {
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
const LIGHT_BRIDGE: &str = "struct LightIn {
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
const LIGHT_STEPS: [(&str, u32, &str, &str); 2] = [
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
const MASK_BRIDGE: &str = "fn ms_own_mask(kinds: vec4f, in: ms_VsOut, n: vec3f, front: bool, by: ms_Shift) -> f32 {
    ms_take(u32(kinds.w));
    var here = ms_surface_in(in, n, front);
    here.world += by.world;
    here.local += by.local / ms_draw.unit.xyz;
    here.uv += by.uv;
    here.normal = normalize(here.normal + by.normal);
    return saturate(mask(here));
}
";

/// What a light's script or a mask's can't ask: that is worked out from it, or after it.
const BEFORE_LIGHT: [&str; 8] = ["main_light", "light_at", "shadow_at", "light_here", "scene_color", "scene_color_level", "scene_depth", "reflection"];

const SURFACE_BRIDGE: &str = "fn ms_user_vertex(raw: ms_VsIn, ii: u32, vi: u32) -> ms_VsIn {
    var v = raw;
    ms_normal_matrix = mat3x3f(raw.n0.xyz, raw.n1.xyz, raw.n2.xyz);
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
const MEDIUM_TYPES: &str = "struct VolumeIn {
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

const VOLUME_BRIDGE: &str = "fn ms_user_shade(in: ms_VsOut, n: vec3f, diffuse: vec4f, front: bool) -> vec4f {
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

const FULLSCREEN: &str = "struct ms_FullOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex
fn ms_vs_full(@builtin(vertex_index) i: u32) -> ms_FullOut {
    let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return ms_FullOut(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
";

const TONE_BRIDGE: &str = "struct ToneIn {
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

const SKY_BRIDGE: &str = "@fragment
fn ms_fs_sky(in: ms_FullOut) -> @location(0) vec4f {
    let phi = (in.uv.x - 0.5) * 6.2831853;
    let theta = in.uv.y * 3.14159265;
    let d = vec3f(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
    return vec4f(clamp(sky(d), vec3f(0.0), vec3f(60000.0)), 1.0);
}
";

/// What a post pass may ask about any pixel, by the function that says it, and its type; `PostIn` has it of its own, by the same name.
pub(crate) const POST_ASKS: [(&str, &str, &str); 7] =
    [("scene_normal", "normal", "vec3f"), ("scene_object", "object", "u32"), ("scene_material", "material", "u32"), ("scene_shadow", "shadow", "f32"), ("scene_motion", "motion", "vec2f"), ("scene_data", "data", "vec4f"), ("scene_world", "world", "vec3f")];

const POST_API: &str = "fn ms_asked(uv: vec2f, layer: i32) -> vec4f {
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
const PLACED: &str = "fn ms_placed(uv: vec2f, far: f32) -> vec3f {
    let at = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let ortho = ms_frame.camera.w > 0.5;
    let off = select(vec2f(ms_frame.proj[2][0], ms_frame.proj[2][1]) * far, -vec2f(ms_frame.proj[3][0], ms_frame.proj[3][1]), ortho);
    let seen = (at * select(far, 1.0, ortho) + off) / vec2f(ms_frame.proj[0][0], ms_frame.proj[1][1]);
    return (ms_frame.unview * vec4f(seen, -far, 1.0)).xyz;
}
";

/// A post pass's entry, and what it is asked with: what `source` doesn't read of it isn't worked out.
fn post_bridge(source: &str) -> String {
    let asked = POST_ASKS.iter().filter(|(_, field, _)| reads(source, field));
    let fields: String = asked.clone().map(|(_, field, ty)| format!("    {field}: {ty},\n")).collect();
    let given: String = asked.map(|(ask, ..)| format!(", {ask}(in.uv)")).collect();
    format!(
        "struct PostIn {{
    uv: vec2f,
    pixel: vec2f,
    size: vec2f,
    time: f32,
    // the pass before, linear and premultiplied
    color: vec4f,
{fields}}}
@fragment
fn ms_fs_post(in: ms_FullOut) -> @location(0) vec4f {{
    let size = ms_frame.viewport.xy;
    return clamp(post(PostIn(in.uv, in.pos.xy * ms_frame.pixel.zw, viewport(), ms_engine.time, ms_layer_at(ms_frame.places.z, in.uv, 0.0){given})), vec4f(0.0), vec4f(60000.0));
}}
"
    )
}

/// What is in the air before each pixel, premultiplied: `fs_air` in post.wgsl lays it over the picture.
const AIR_BRIDGE: &str = "// Which ninth of each step a pixel looks at: any three by three have all, and any three in a row are as far on together.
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

/// What `assemble` made: everything before the author's code, and what its module binds.
pub struct Assembly {
    pub prefix: String,
    pub bindings: Vec<Binding>,
    pub inputs: Vec<Input>,
    pub uses: u32,
}

/// The renderer's own text around an author's, which is a quarter of a megabyte to rename and the same for every program: made once.
static MESH: [OnceLock<String>; 3] = [const { OnceLock::new() }; 3];
static MESH_OFF: [OnceLock<String>; 3] = [const { OnceLock::new() }; 3];
static BARE: OnceLock<String> = OnceLock::new();
static TONED: OnceLock<String> = OnceLock::new();

fn once(kept: &'static OnceLock<String>, make: impl FnOnce() -> String) -> &'static str {
    kept.get_or_init(make)
}

fn mesh(fragment: Fragment) -> &'static str {
    once(&MESH[fragment as usize], || prefixed(&hooks::hooked(fragment), &hooks::HOOK_NAMES))
}

/// `wgsl` with the switches of the renderer's part off, where that is in it as it is.
pub fn mesh_switched_off(wgsl: &str) -> Option<String> {
    MESH.iter().zip(&MESH_OFF).find_map(|(mesh, off)| {
        let mesh = mesh.get()?;
        let (before, after) = wgsl.split_once(mesh.as_str())?;
        Some([before, once(off, || switched_off(mesh)), after].concat())
    })
}

/// The header of `kind` for `source`, with its inputs declared.
pub fn assemble(kind: u32, packed: &Packed, source: &str) -> Result<Assembly, String> {
    let has = |name: &str| declares(source, "fn", name);
    let need = |entry: &str, signature: &str, what: &str| if has(entry) { Ok(()) } else { Err(format!("no `fn {entry}{signature}`: {what} defines it")) };
    let mut uses = 0;
    let mut flag = |on: bool, bit: u32| {
        if on {
            uses |= bit
        }
    };
    flag(mentions(source, "scene_color") || mentions(source, "scene_color_level"), USES_COLOR);
    flag(mentions(source, "scene_depth") || matches!(kind, KIND_VOLUME | KIND_AIR), USES_DEPTH);
    flag(mentions(source, "reflection"), USES_MIRROR);
    let lights = ["main_light", "light_at", "shadow_at"].iter().any(|name| mentions(source, name));
    flag(lights || matches!(kind, KIND_VOLUME | KIND_AIR), READS_LIGHTS);
    flag(mentions(source, "time") || mentions(source, "clock"), USES_TIME);
    if kind == KIND_POST {
        let asks = |i: usize| mentions(source, POST_ASKS[i].0) || reads(source, POST_ASKS[i].1);
        let [told, shadow, motion] = [(0..3).any(asks), asks(3), asks(4)];
        flag(told || shadow, USES_TOLD);
        flag(motion, USES_MOTION);
        flag(shadow || motion || asks(6), USES_DEPTH);
        flag(shadow, READS_LIGHTS);
        flag(asks(5), READS_DATA);
    }
    let sets = calls(source, "set_data") && !has("set_data");
    if sets && kind != KIND_LIGHTING {
        return Err("`set_data` is a lighting's: a surface passes values on as the `data` of what it returns (`s.data = ...`)".into());
    }
    flag(sets || kind == KIND_SURFACE && has("surface") && reads(source, "data"), SENDS_DATA);
    flag(mentions(source, "discard") || kind == KIND_VOLUME, DISCARDS);
    let trace = if calls(source, "trace") { TRACE } else { "" };
    if !trace.is_empty() {
        if matches!(kind, KIND_SKY | KIND_TONE) {
            return Err("`trace` goes through the scene, which a sky and a tone curve know nothing of: call it in a material, a light, fog or a post pass".into());
        }
        flag(matches!(kind, KIND_SURFACE | KIND_VOLUME | KIND_LIGHTING | KIND_LIGHT | KIND_MASK | KIND_POST | KIND_AIR), TRACES);
    }

    let mut out = String::new();
    let types = &packed.types;
    let mut bindings = Vec::new();
    let mut inputs = |group: u32, first: u32, out: &mut String| -> Result<(), String> {
        let (text, b) = declare(&packed.inputs, group, first, source)?;
        out.push_str(&text);
        bindings = b;
        Ok(())
    };
    if !matches!(kind, KIND_TONE | KIND_SKY | KIND_TEXEL | KIND_ELEMENT | KIND_KERNEL | KIND_DRAW) {
        // Whether a light is for other objects only. The air and a pass over the picture are none.
        let others = if matches!(kind, KIND_POST | KIND_AIR) { "list > 0.5" } else { "ms_for_others(i, list)" };
        out.push_str(&format!("fn ms_passes_by(i: u32, list: f32) -> bool {{ return {others}; }}\n"));
    }
    match kind {
        KIND_SURFACE | KIND_VOLUME => {
            let fragment = if kind == KIND_VOLUME {
                need("medium", "(in: VolumeIn) -> Medium", "a volume")?;
                Fragment::Shade
            } else {
                match (has("surface"), has("shade")) {
                    (true, false) => Fragment::Surface,
                    (false, true) => Fragment::Shade,
                    (true, true) => return Err("both `fn surface` and `fn shade`: a material has one of them".into()),
                    // `fn vertex` alone: the standard material, moved.
                    (false, false) if has("vertex") => Fragment::Surface,
                    (false, false) => return Err("no `fn surface(in: SurfaceIn) -> Surface` or `fn shade(in: SurfaceIn) -> vec4f`: a material defines one".into()),
                }
            };
            flag(has("vertex"), HAS_VERTEX);
            let plain = kind == KIND_SURFACE && !has("surface") && !has("shade");
            flag(fragment == Fragment::Surface, IS_LIT);
            out.push_str(API);
            out.push_str(trace);
            out.push_str(&called(&SPACES, source));
            out.push_str("@group(3) @binding(0) var<uniform> u: Params;\n");
            inputs(3, 2, &mut out)?;
            out.push_str(mesh(fragment));
            out.push_str(INSTANCES);
            out.push_str(&surface_in(source, "ms_engine.time"));
            out.push_str(&SURFACE_BRIDGE.replace("MS_VERTEX", if has("vertex") { "vertex" } else { "new_vertex" }));
            match (kind, fragment) {
                (_, Fragment::Ours) => unreachable!(),
                (KIND_VOLUME, _) => {
                    out.push_str(MEDIUM_TYPES);
                    out.push_str(VOLUME_BRIDGE);
                }
                (_, Fragment::Surface) => out.push_str(
                    &"fn ms_user_surface(in: ms_VsOut, n: vec3f, diffuse: vec4f, front: bool) -> Surface {\n    let s = ms_surface_in(in, n, front);\n    var o = surface(s);\n    \
                     o.alpha *= ms_soft(s);\n    o.normal = normalize(o.normal);\n    return o;\n}\n"
                        .replace("surface(s)", if plain { "new_surface(s)" } else { "surface(s)" }),
                ),
                (_, Fragment::Shade) => out.push_str(
                    "fn ms_user_shade(in: ms_VsOut, n: vec3f, diffuse: vec4f, front: bool) -> vec4f {\n    let s = ms_surface_in(in, n, front);\n    let c = shade(s);\n    \
                     return vec4f(c.rgb, c.a * ms_soft(s));\n}\n",
                ),
            }
        }
        KIND_LIGHTING => {
            let steps: Vec<_> = LIGHTING_STEPS.iter().filter(|s| has(s.0)).collect();
            if steps.is_empty() {
                let [one, around, all] = LIGHTING_STEPS.map(|(name, _, signature, _)| format!("`fn {name}{signature}`"));
                return Err(format!("no {one}, {around} or {all}: a lighting defines what it does itself, of one light, of the light from all around, or of all of it"));
            }
            if steps.len() > 1 && has("lighting") {
                return Err("`fn lighting` is all of the light, so nothing asks `fn respond` or `fn bounce` beside it: keep it, or those".into());
            }
            steps.iter().for_each(|s| flag(true, s.1));
            let own = steps.iter().fold(0, |all, s| all | s.1);
            out.push_str(API);
            out.push_str(&handed(mesh(Fragment::Ours), &[(own, "")]));
            out.push_str(INSTANCES);
            out.push_str(OWN);
            out.push_str(trace);
            out.push_str(&called(&SPACES, source));
            out.push_str(&called(&HANDS, source));
            out.push_str(&given(kind));
            inputs(3, 2, &mut out)?;
            out.push_str(&surface_in(source, "ms_time"));
            out.push_str(LIGHTING_BRIDGE);
            steps.iter().for_each(|s| out.push_str(s.3));
            out.push_str(&called(&LIGHTS_HERE, source));
        }
        KIND_LIGHT => {
            let steps: Vec<_> = LIGHT_STEPS.iter().filter(|s| has(s.0)).collect();
            if steps.is_empty() {
                let [light, shadow] = LIGHT_STEPS.map(|(name, _, signature, _)| format!("`fn {name}{signature}`"));
                return Err(format!("no {light} or {shadow}: a light defines what gets to a point, what is left of it in the shadow, or both"));
            }
            if let Some(name) = BEFORE_LIGHT.iter().find(|n| mentions(source, n) && !has(n)) {
                return Err(format!("`{name}` is not known yet where a light is asked: what it gives goes into that. Write it from `in`, a uniform or a texture"));
            }
            steps.iter().for_each(|s| flag(true, s.1));
            let own = steps.iter().fold(0, |all, s| all | s.1);
            out.push_str(API);
            out.push_str(&handed(mesh(Fragment::Ours), &[(own, "")]));
            out.push_str(INSTANCES);
            out.push_str(OWN);
            out.push_str(trace);
            out.push_str(&given(kind));
            inputs(3, 2, &mut out)?;
            out.push_str(LIGHT_BRIDGE);
            steps.iter().for_each(|s| out.push_str(s.3));
        }
        KIND_MASK => {
            need("mask", "(in: SurfaceIn) -> f32", "a mask")?;
            if let Some(name) = BEFORE_LIGHT.iter().find(|n| mentions(source, n) && !has(n)) {
                return Err(format!("`{name}` is not known yet where a mask is asked: what is under the light comes first. Write it from `in`, a uniform or a texture"));
            }
            flag(true, MASKS);
            out.push_str(API);
            out.push_str(&handed(mesh(Fragment::Ours), &[(MASKS, "")]));
            out.push_str(INSTANCES);
            out.push_str(OWN);
            out.push_str(trace);
            out.push_str(&called(&SPACES, source));
            out.push_str(&given(kind));
            inputs(3, 2, &mut out)?;
            out.push_str(&surface_in(source, "ms_time"));
            out.push_str(MASK_BRIDGE);
        }
        KIND_POST | KIND_AIR => {
            if kind == KIND_POST {
                need("post", "(in: PostIn) -> vec4f", "a post pass")?;
            } else {
                need("medium", "(in: VolumeIn) -> Medium", "volumetric fog")?;
            }
            out.push_str(API);
            out.push_str(trace);
            out.push_str("@group(3) @binding(0) var<uniform> u: Params;\n");
            inputs(3, 2, &mut out)?;
            out.push_str(once(&BARE, || prefixed(&hooks::without_maps(), &[])));
            out.push_str(FULLSCREEN);
            if kind == KIND_POST {
                out.push_str(PLACED);
                out.push_str(POST_API);
                out.push_str(&post_bridge(source));
            } else {
                out.push_str(MEDIUM_TYPES);
                out.push_str(AIR_BRIDGE);
            }
        }
        KIND_TONE => {
            need("tone", "(in: ToneIn) -> vec3f", "a tone curve")?;
            out.push_str("@group(1) @binding(0) var<uniform> u: Params;\n");
            inputs(1, 2, &mut out)?;
            out.push_str(once(&TONED, || prefixed(&hooks::toned(), &["user_tone"])));
            out.push_str(TONE_BRIDGE);
        }
        KIND_SKY => {
            need("sky", "(dir: vec3f) -> vec3f", "a sky")?;
            out.push_str("struct ms_SkyEngine { time: f32, pad: vec3f }\n@group(0) @binding(0) var<uniform> u: Params;\n@group(0) @binding(1) var<uniform> ms_sky_engine: ms_SkyEngine;\nfn time() -> f32 { return ms_sky_engine.time; }\n");
            inputs(0, 2, &mut out)?;
            out.push_str(FULLSCREEN);
            out.push_str(SKY_BRIDGE);
        }
        KIND_TEXEL => {
            need("texel", "(in: TexelIn) -> vec4f", "a generated texture")?;
            out.push_str("@group(0) @binding(0) var<uniform> u: Params;\n");
            out.push_str(&clock(packed));
            out.push_str("@group(0) @binding(2) var ms_out: texture_storage_2d<rgba16float, write>;\n");
            inputs(0, 3, &mut out)?;
            out.push_str(
                "struct TexelIn { uv: vec2f, pixel: vec2u, size: vec2f, time: f32 }\n@compute @workgroup_size(8, 8)\nfn ms_main(@builtin(global_invocation_id) id: vec3u) {\n    \
                 let size = vec2f(textureDimensions(ms_out));\n    if (f32(id.x) < size.x && f32(id.y) < size.y) {\n        \
                 textureStore(ms_out, id.xy, texel(TexelIn((vec2f(id.xy) + 0.5) / size, id.xy, size, clock.time)));\n    }\n}\n",
            );
        }
        KIND_ELEMENT => {
            need("element", "(i: u32, time: f32) -> Element", "a computed buffer")?;
            if !declares(source, "struct", "Element") && !declares(types, "struct", "Element") {
                return Err("no `struct Element`: what one entry of the buffer holds".into());
            }
            out.push_str("@group(0) @binding(0) var<uniform> u: Params;\n");
            out.push_str(&clock(packed));
            out.push_str("@group(0) @binding(2) var<storage, read_write> ms_out: array<Element>;\n");
            inputs(0, 3, &mut out)?;
            out.push_str(
                "@compute @workgroup_size(64)\nfn ms_main(@builtin(global_invocation_id) id: vec3u) {\n    if (id.x < arrayLength(&ms_out)) {\n        ms_out[id.x] = element(id.x, clock.time);\n    }\n}\n",
            );
            flag(true, USES_TIME);
        }
        KIND_KERNEL => {
            out.push_str("@group(0) @binding(0) var<uniform> u: Params;\n");
            out.push_str(&clock(packed));
            inputs(0, 2, &mut out)?;
        }
        KIND_DRAW => {
            out.push_str("@group(0) @binding(0) var<uniform> u: Params;\n");
            out.push_str(&clock(packed));
            inputs(0, 2, &mut out)?;
        }
        _ => return Err(format!("unknown shader kind {kind}")),
    }
    out.push_str(types);
    out.push('\n');
    Ok(Assembly { prefix: out, bindings, inputs: packed.inputs.clone(), uses })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user_shader::compile;

    fn ok(kind: u32, src: &str) -> crate::user_shader::Compiled {
        compile(kind, src).unwrap_or_else(|e| panic!("{e:#?}\n{src}"))
    }

    #[test]
    fn a_lit_surface_compiles() {
        let c = ok(
            KIND_SURFACE,
            "struct Params { amount: f32 }
fn surface(in: SurfaceIn) -> Surface {
    var s = new_surface(in);
    let m = smoothstep(0.4, 0.6, fbm(in.world.xz * 2.0) * u.amount);
    s.color = mix(vec3f(0.5), vec3f(0.35, 0.12, 0.04), m);
    s.roughness = mix(0.2, 0.9, m);
    s.metalness = 1.0 - m;
    return s;
}",
        );
        assert_eq!(c.uses, IS_LIT);
        assert_eq!(c.fields.len(), 1);
    }

    /// The plan's ocean, as an author writes it.
    pub const OCEAN: &str = ms_render3d::bare!(include_str!("../tests/ocean.wgsl"));

    #[test]
    fn the_ocean_compiles_and_says_what_it_uses() {
        let c = ok(KIND_SURFACE, OCEAN);
        assert_eq!(c.uses, USES_COLOR | USES_DEPTH | USES_MIRROR | USES_TIME | HAS_VERTEX | READS_LIGHTS);
    }

    #[test]
    fn every_other_kind_compiles() {
        ok(KIND_SKY, "fn sky(dir: vec3f) -> vec3f { return vec3f(dir.y, noise(dir.xz), time()); }");
        assert_eq!(ok(KIND_TONE, "struct Params { ink: vec3f }\nfn tone(in: ToneIn) -> vec3f { return mix(u.ink, new_tone(in), step(noise(in.pixel + in.time), in.color.g)); }").uses, USES_TIME);
        ok(KIND_POST, "fn post(in: PostIn) -> vec4f { return vec4f(scene_color(in.uv) * scene_depth(in.uv), in.color.a); }");
        // What it asks about a pixel, of its own or of one beside it, by the field or the function.
        for (ask, field, ty) in POST_ASKS {
            let one = |of: &str| match ty { "u32" => format!("vec4f(f32({of}))"), "f32" => format!("vec4f({of})"), "vec2f" => format!("vec4f({of}, 0.0, 1.0)"), "vec4f" => of.into(), _ => format!("vec4f({of}, 1.0)") };
            for of in [format!("in.{field}"), format!("{ask}(in.uv + 0.01)")] {
                let uses = ok(KIND_POST, &format!("fn post(in: PostIn) -> vec4f {{ return {}; }}", one(&of))).uses;
                assert_eq!((uses & USES_TOLD != 0, uses & USES_MOTION != 0, uses & READS_LIGHTS != 0, uses & READS_DATA != 0), (!matches!(field, "motion" | "data" | "world"), field == "motion", field == "shadow", field == "data"), "{of}");
            }
        }
        let own = ok(KIND_POST, "struct Params { motion: f32 }\nfn post(in: PostIn) -> vec4f { let shadow = u.motion; return in.color * shadow; }").uses;
        assert_eq!(own & (USES_TOLD | USES_MOTION | USES_DEPTH), 0);
        ok(KIND_VOLUME, "fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = fbm3(in.world); return m; }");
        ok(KIND_AIR, "fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = exp(-in.world.y); m.albedo = light_at(in.world); return m; }");
        ok(KIND_TEXEL, "fn texel(in: TexelIn) -> vec4f { return vec4f(in.uv, voronoi(in.uv * 8.0).x, 1.0); }");
        let c = ok(KIND_ELEMENT, "struct Element { position: vec3f, life: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(curl(vec3f(f32(i))), time); }");
        assert_eq!((c.arrays[0].stride, c.arrays[0].members[1].clone()), (16, ("life".to_string(), 12, 1)));
    }

    #[test]
    fn a_lighting_answers_for_what_it_writes() {
        let one = "fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * l.shadow * step(0.0, dot(s.normal, l.direction)); }";
        let c = ok(KIND_LIGHTING, one);
        assert_eq!(c.uses, RESPONDS);
        assert_eq!((c.wgsl.matches("fn ms_author_respond(").count(), c.wgsl.matches("fn ms_author_bounce(").count()), (1, 1));
        let around = ok(KIND_LIGHTING, &format!("struct Params {{ dark: vec3f }}\n{one}\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {{ return mix(u.dark, s.color, noise(in.local.xy)) * around; }}"));
        assert_eq!((around.uses, around.fields.len()), (RESPONDS | BOUNCES, 1));
        let all = "fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = around; for (var i = 0u; i < light_count(); i++) { c += light_here(i).color; } return c * s.color; }";
        assert_eq!(ok(KIND_LIGHTING, all).uses, RELIGHTS);

        let wrong = |src: &str| compile(KIND_LIGHTING, src).unwrap_err().remove(0);
        assert!(wrong("fn shade() {}").message.contains("a lighting defines what it does itself"));
        assert!(wrong(&format!("{all}{one}")).message.contains("nothing asks"));
        assert!(wrong("fn respond(in: SurfaceIn, l: Light) -> vec3f { return l.color; }").message.contains("respond"));
        assert_eq!(wrong(&one.replace("s.color", "s.colour")).line, 1);
    }

    #[test]
    fn a_light_says_what_it_gives_and_what_its_shadow_is() {
        let gobo = "struct Params { bars: f32 }\nfn light(in: LightIn) -> Light { var l = new_light(in); l.color *= step(0.5, fract(in.local.x * u.bars + in.time)); return l; }";
        let c = ok(KIND_LIGHT, gobo);
        assert_eq!((c.uses, c.fields.len(), c.fields[0].offset, c.size), (SHINES | USES_TIME, 1, 0, 4));
        let ink = "fn shadow(in: ShadowIn) -> vec3f { return mix(vec3f(0.1, 0.0, 0.3), vec3f(1.0), in.lit * noise(in.pixel)); }";
        assert_eq!(ok(KIND_LIGHT, ink).uses, SHADES);

        let wrong = |src: &str| compile(KIND_LIGHT, src).unwrap_err().remove(0);
        assert!(wrong("fn shade() {}").message.contains("a light defines"));
        assert!(wrong("fn light(in: LightIn) -> Light { return Light(in.direction, light_at(in.world), 1.0); }").message.contains("not known yet"));
        assert_eq!(wrong(&gobo.replace("u.bars", "u.bar")).line, 2);

        // Two of them, in what they light, each asked by its number.
        let surface = ok(KIND_SURFACE, "fn light(p: vec3f) -> f32 { return p.x; }\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color *= light(in.world); return s; }");
        let (whole, parts) = ms_render3d::parts::joined(&surface.program(KIND_SURFACE), &[&c.program(KIND_LIGHT), &ok(KIND_LIGHT, ink).program(KIND_LIGHT)]);
        assert_eq!((parts[0].size, whole.uses & (SHINES | SHADES)), (16 * 32, SHINES | SHADES));
        assert!(whole.wgsl.contains("if (which == 1u) { return ms_1_ms_own_light(light, p, ours); }") && whole.wgsl.contains("if (which == 2u) { return ms_2_ms_own_shadow("));
        checked(&whole.wgsl);
    }

    #[test]
    fn only_a_script_that_calls_trace_sends_rays() {
        let up = "let r = trace(in.world, vec3f(0.0, 1.0, 0.0)); let far = r.distance * f32(r.hit);";
        for (kind, src) in [
            (KIND_SURFACE, format!("fn shade(in: SurfaceIn) -> vec4f {{ {up} return vec4f(far); }}")),
            (KIND_VOLUME, format!("fn medium(in: VolumeIn) -> Medium {{ {up} var m = new_medium(in); m.density = far; return m; }}")),
            (KIND_AIR, format!("fn medium(in: VolumeIn) -> Medium {{ {up} var m = new_medium(in); m.density = far; return m; }}")),
            (KIND_LIGHTING, format!("fn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {{ {up} return around * far; }}")),
            (KIND_LIGHT, format!("fn light(in: LightIn) -> Light {{ {up} var l = new_light(in); l.color *= far; return l; }}")),
            (KIND_MASK, format!("fn mask(in: SurfaceIn) -> f32 {{ {up} return far; }}")),
            (KIND_POST, "fn post(in: PostIn) -> vec4f { return vec4f(trace(camera_position(), vec3f(in.uv, 1.0)).normal, 1.0); }".to_string()),
        ] {
            let c = ok(kind, &src);
            assert!(c.uses & TRACES != 0 && c.wgsl.contains("fn trace("), "{kind}");
        }
        for own in ["fn trace(p: vec3f) -> f32 { return p.x; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(trace(in.world)); }", "fn shade(in: SurfaceIn) -> vec4f { let trace = in.world; return vec4f(trace, 1.0); } // trace(it)"] {
            let c = ok(KIND_SURFACE, own);
            assert!(c.uses & TRACES == 0 && !c.wgsl.contains("struct Traced"));
        }

        // One script's rays leave another's own function of that name alone.
        let surface = ok(KIND_SURFACE, "fn trace(p: vec3f) -> f32 { return p.x; }\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color *= trace(in.world); return s; }");
        let mask = ok(KIND_MASK, &format!("fn mask(in: SurfaceIn) -> f32 {{ {up} return far; }}"));
        let (whole, _) = ms_render3d::parts::joined(&surface.program(KIND_SURFACE), &[&mask.program(KIND_MASK)]);
        assert!(whole.uses & TRACES != 0 && whole.wgsl.contains("fn ms_1_trace("));
        checked(&whole.wgsl);

        let wrong = |kind: u32, src: &str| compile(kind, src).unwrap_err().remove(0).message;
        assert!(wrong(KIND_SKY, "fn sky(dir: vec3f) -> vec3f { return trace(dir, dir).color; }").contains("a sky"));
        let vertex = "fn far(p: vec3f) -> f32 { return trace(p, p).distance; }\nfn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.y += far(in.position); return v; }";
        assert!(wrong(KIND_SURFACE, vertex).contains("where a vertex is moved"));
    }

    #[test]
    fn a_mask_says_where_a_layer_lies() {
        let moss = "struct Params { reach: f32 }\nfn mask(in: SurfaceIn) -> f32 { return smoothstep(0.4, 0.6, noise(in.local.xz * u.reach) * in.normal.y); }";
        let c = ok(KIND_MASK, moss);
        assert_eq!((c.uses & MASKS, c.size), (MASKS, 4));

        let wrong = |src: &str| compile(KIND_MASK, src).unwrap_err().remove(0);
        assert!(wrong("fn cover() {}").message.contains("fn mask(in: SurfaceIn) -> f32"));
        assert!(wrong("fn mask(in: SurfaceIn) -> f32 { return main_light(in).shadow; }").message.contains("not known yet"));
        assert_eq!(wrong(&moss.replace("u.reach", "u.rich")).line, 2);

        let surface = ok(KIND_SURFACE, "fn mask(p: vec3f) -> f32 { return p.x; }\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color *= mask(in.world); return s; }");
        let (whole, parts) = ms_render3d::parts::joined(&surface.program(KIND_SURFACE), &[&c.program(KIND_MASK), &ok(KIND_MASK, "fn mask(in: SurfaceIn) -> f32 { return in.uv.x; }").program(KIND_MASK)]);
        assert_eq!((parts[0].size, whole.uses & MASKS), (8 * 32, MASKS));
        checked(&whole.wgsl);
    }

    fn checked(wgsl: &str) {
        let module = naga::front::wgsl::parse_str(wgsl).unwrap_or_else(|e| panic!("{}", e.emit_to_string(wgsl)));
        let mut validator = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all());
        validator.validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(wgsl)));
    }

    /// The same names in both, and textures of their own.
    #[test]
    fn a_lighting_goes_into_a_surface() {
        let surface = ok(KIND_SURFACE, "\u{1}tex\u{1f}grain\u{1f}2d\u{1f}1\u{2}struct Params { tint: vec3f }\nfn tint(c: vec3f) -> vec3f { return c * u.tint * noise(c.xy); }\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = tint(sample_grain(in.uv).rgb); return s; }");
        let lighting = ok(KIND_LIGHTING, "\u{1}tex\u{1f}grain\u{1f}2d\u{1f}1\u{2}struct Params { steps: f32 }\nfn tint(c: vec3f) -> f32 { return floor(c.x * u.steps) * noise(c.xy); }\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { for (var i = 0; i < 3; i++) {} return sample_grain(in.uv).rgb * tint(around); }");
        let (whole, parts) = ms_render3d::parts::joined(&surface.program(KIND_SURFACE), &[&lighting.program(KIND_LIGHTING)]);
        assert_eq!((parts[0].params, parts[0].bindings.iter().map(|b| b.binding).collect::<Vec<_>>()), (4, vec![5, 6]));
        assert_eq!(whole.uses & (IS_LIT | BOUNCES), IS_LIT | BOUNCES);
        checked(&whole.wgsl);
    }

    #[test]
    fn a_vertex_function_alone_moves_the_standard_material() {
        let c = ok(KIND_SURFACE, "fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.y += 1.0; return v; }");
        assert_eq!(c.uses, HAS_VERTEX | IS_LIT);
    }

    #[test]
    fn inputs_become_names() {
        let packed = "\u{1}tex\u{1f}foam\u{1f}2d\u{1f}1\u{1e}buf\u{1f}agents\u{1f}Agent\u{1e}types\u{1f}struct Agent { position: vec3f, size: f32 }\u{2}";
        let c = ok(
            KIND_SURFACE,
            &format!("{packed}fn vertex(in: VertexIn) -> Vertex {{ var v = new_vertex(in); v.position = billboard(in.position, agents[in.instance].position, agents[in.instance].size); return v; }}
fn shade(in: SurfaceIn) -> vec4f {{ return sample_foam(in.uv); }}"),
        );
        assert_eq!(c.bindings.iter().map(|b| b.binding).collect::<Vec<_>>(), vec![2, 3, 4]);
        let agents = c.arrays.iter().find(|a| a.name == "agents").unwrap();
        assert_eq!(agents.members.iter().map(|m| m.1).collect::<Vec<_>>(), vec![0, 12]);
    }

    #[test]
    fn a_kernel_reads_and_writes_its_resources_by_name() {
        let packed = "\u{1}grid\u{1f}vel\u{1f}3d\u{1f}rgba16float\u{1e}state\u{1f}heads\u{1f}atomic<u32>\u{1e}state\u{1f}cells\u{1f}f32\u{2}";
        let c = ok(
            KIND_KERNEL,
            &format!("{packed}@compute @workgroup_size(4, 4, 4)
fn advect(@builtin(global_invocation_id) id: vec3u) {{
    let here = vec3f(id) + 0.5;
    let back = here - load_vel(id).xyz * clock.dt;
    atomicAdd(&heads[id.x], 1u);
    cells[id.x] = prev_cells[id.x] + 1.0;
    store_vel(id, sample_vel(back / vec3f(size_vel())));
}}"),
        );
        let e = c.entry.unwrap();
        assert_eq!((e.compute.as_deref(), e.workgroup), (Some("advect"), [4, 4, 4]));
        assert_eq!(c.bindings.len(), 6);
    }

    #[test]
    fn a_kernel_asks_a_surface() {
        let src = |body: &str| format!("\u{1}state\u{1f}ball\u{1f}vec4f\u{1e}surface\u{1f}sea\u{1e}surface\u{1f}land\u{2}@compute @workgroup_size(1)\nfn go(@builtin(global_invocation_id) id: vec3u) {{ {body} }}");
        let c = ok(KIND_KERNEL, &src("let s = nearest_land(ball[id.x].xyz, 0.5); if (s.hit && !s.front) { ball[id.x] = vec4f(s.position + s.normal, s.distance); }"));
        assert!(c.wgsl.contains("places: array<vec4f, 6>"), "both have a place");
        assert!(c.wgsl.contains("clock.places[3u]") && !c.wgsl.contains("trace_land") && !c.wgsl.contains("ms_f_sea"), "only what is asked is there");
        let c = ok(KIND_KERNEL, &src("ball[id.x].w = trace_land(ball[id.x].xyz, vec3f(0.0, -1.0, 0.0)).distance + nearest_sea(vec3f(0.0), 1.0).distance;"));
        assert_eq!(c.wgsl.matches("struct Nearest").count(), 1);
        assert!(!ok(KIND_KERNEL, &src("ball[id.x].w = 1.0;")).wgsl.contains("Nearest"));
    }

    #[test]
    fn a_kernel_stops_where_its_resource_ends() {
        // A dispatch is whole workgroups, and an index past the end lands on the last element: without the stop, the
        // extra invocations race for it.
        let packed = "\u{1}state\u{1f}cells\u{1f}f32\u{2}";
        let c = ok(KIND_KERNEL, &format!("{packed}@compute @workgroup_size(64)\nfn seed(@builtin(global_invocation_id) at: vec3u) {{\n    cells[at.x] = 1.0;\n}}"));
        assert!(c.wgsl.contains("at: vec3u) { if any(at >= clock.over) { return; }\n    cells"), "{}", c.wgsl);
        // A barrier must be reached by all of a workgroup or none, so such a kernel checks for itself.
        let c = ok(KIND_KERNEL, &format!("{packed}@compute @workgroup_size(64) fn sum(@builtin(global_invocation_id) at: vec3u) {{ workgroupBarrier(); cells[min(at.x, 3u)] = 1.0; }}"));
        assert!(!c.wgsl.contains("clock.over) {"));
    }

    #[test]
    fn the_library_leaves_the_authors_names_alone() {
        let own = "fn noise(p: vec2f) -> f32 { return 0.25; }
fn shade(in: SurfaceIn) -> vec4f { return vec4f(noise(in.uv), fbm(in.uv), 0.0, 1.0); }";
        ok(KIND_SURFACE, own);
        ok(crate::user_shader::KIND_FILL, "fn hash(p: vec2f) -> f32 { return p.x; }\nfn fill(in: FillIn) -> vec4f { return vec4f(hash(in.uv), noise(in.uv), curl(vec3f(in.uv, 1.0)).x, 1.0); }");
        assert_eq!(library("fn fill(in: FillIn) -> vec4f { return vec4f(0.0); }"), "");
    }

    #[test]
    fn the_spaces_give_way_to_the_authors_own() {
        let shade = "fn shade(in: SurfaceIn) -> vec4f { return vec4f(to_local(to_world(in.local)) + to_camera(in.world), 1.0); }";
        ok(KIND_SURFACE, shade);
        ok(KIND_SURFACE, &format!("fn to_local(p: vec3f) -> vec3f {{ return p * 2.0; }}\n{shade}"));
        assert_eq!(called(&SPACES, "fn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0); }"), "");
    }

    #[test]
    fn a_missing_entry_says_which() {
        for (kind, word) in [(KIND_SURFACE, "fn surface"), (KIND_SKY, "fn sky"), (KIND_TONE, "fn tone"), (KIND_POST, "fn post"), (KIND_VOLUME, "fn medium"), (KIND_TEXEL, "fn texel"), (KIND_ELEMENT, "fn element"), (KIND_KERNEL, "@compute"), (KIND_DRAW, "@vertex")] {
            let d = compile(kind, "fn other() {}").unwrap_err();
            assert!(d[0].message.contains(word), "{d:?}");
        }
    }
}
