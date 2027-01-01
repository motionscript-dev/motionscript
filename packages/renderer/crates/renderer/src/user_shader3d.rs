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

mod text;

use text::{SPACES, TRACE, NEAREST, CLOCK, INSTANCES, LIGHTING_BRIDGE, HANDS, LIGHTING_STEPS, LIGHTS_HERE, LIGHT_BRIDGE, LIGHT_STEPS, MASK_BRIDGE, SURFACE_BRIDGE, MEDIUM_TYPES, VOLUME_BRIDGE, FULLSCREEN, TONE_BRIDGE, SKY_BRIDGE, POST_API, PLACED, AIR_BRIDGE};

const API: &str = ms_render3d::bare!(include_str!("shaders/surface_api.part.txt"));
const LIB: &str = ms_render3d::bare!(include_str!("shaders/lib.wgsl"));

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

/// It, and where each of a program's surfaces is (`SurfaceUse::places`).
fn clock(packed: &Packed) -> String {
    match packed.inputs.iter().filter(|i| matches!(i, Input::Surface { .. })).count() {
        0 => CLOCK.into(),
        n => CLOCK.replacen("over: vec3u }", &format!("over: vec3u, places: array<vec4f, {}> }}", n * 3), 1),
    }
}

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

/// What a light's script or a mask's can't ask: that is worked out from it, or after it.
const BEFORE_LIGHT: [&str; 8] = ["main_light", "light_at", "shadow_at", "light_here", "scene_color", "scene_color_level", "scene_depth", "reflection"];

/// What a post pass may ask about any pixel, by the function that says it, and its type; `PostIn` has it of its own, by the same name.
pub(crate) const POST_ASKS: [(&str, &str, &str); 7] =
    [("scene_normal", "normal", "vec3f"), ("scene_object", "object", "u32"), ("scene_material", "material", "u32"), ("scene_shadow", "shadow", "f32"), ("scene_motion", "motion", "vec2f"), ("scene_data", "data", "vec4f"), ("scene_world", "world", "vec3f")];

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
