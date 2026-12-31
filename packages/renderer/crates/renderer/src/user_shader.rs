//! User shaders: fills, effects and brushes an author writes in WGSL against the
//! contract in DESIGN.md §6.3. The author's code is appended to a header and
//! to the renderer's own shader (`prim.wgsl` for a fill, that and the ribbon's
//! for a brush, the effect header for an effect) with every renderer name prefixed `ms_`, so the author's names
//! can't collide with ours. naga validates the assembled module and reflects
//! `struct Params` (the uniforms `u`); diagnostics point into the author's code.

use crate::user_shader3d::{self as three, ArrayLayout, Binding, Input};
use naga::{AddressSpace, ScalarKind, TypeInner};

pub const KIND_FILL: u32 = 0;
pub const KIND_EFFECT: u32 = 1;
/// After the 3D kinds (user_shader3d.rs).
pub const KIND_BRUSH: u32 = 11;

/// Opens the source of a brush the renderer ships (`brushes/`): `builtin:<name>`.
pub const BUILTIN: &str = "builtin:";

/// Largest `Params` struct, in bytes: one uniform slot of the frame's arena.
pub const MAX_PARAMS: u32 = 512;

/// Loop iterations one invocation (one pixel) may run, summed over every loop
/// in the author's code; past it every loop breaks. A shader that never ends
/// would hang the GPU until the driver resets the device, taking every
/// surface on the page with it.
pub const LOOP_BUDGET: u32 = 16_384;

/// The budget's counter. Private, so per invocation and shared by every loop
/// and function: nested loops and loops in helpers called from loops add up
/// rather than multiply.
const LOOP_COUNTER: &str = "var<private> ms_loop_spent: u32 = 0u;\n";

/// A private variable is non-uniform to WGSL's analysis, so the guard's
/// `break` would make every derivative after a loop an error. naga has
/// already checked the author's own code, unguarded.
const GUARDED_DIRECTIVE: &str = "diagnostic(off, derivative_uniformity);\n";

const LIB: &str = ms_render3d::bare!(include_str!("shaders/lib.wgsl"));
const PRIM: &str = ms_render3d::bare!(include_str!("shaders/prim.wgsl"));

/// What the author's code can use in a fill (prepended, documented in
/// DESIGN.md §6.3 and the site's shader docs).
const FILL_HEADER: &str = "struct FillIn {
    uv: vec2f,
    local: vec2f,
    size: vec2f,
    time: f32,
    scale: f32,
}
@group(2) @binding(0) var<uniform> u: Params;
fn sample_texture(uv: vec2f) -> vec4f {
    return textureSampleLevel(ms_image_tex, ms_image_samp, uv, 0.0);
}
";

/// The fill's bridge: replaces prim.wgsl's `user_paint` stub. Straight colour
/// out, in the working space, as every paint.
const FILL_BRIDGE: &str = "fn ms_user_paint(pt: ms_Paint, p: vec2f, dx: vec2f, dy: vec2f) -> vec4f {
    var fi: FillIn;
    fi.local = p - pt.geom.xy;
    fi.size = pt.geom.zw;
    fi.uv = fi.local / max(pt.geom.zw, vec2f(1e-6));
    fi.time = pt.color.x;
    fi.scale = inverseSqrt(max(abs(dx.x * dy.y - dx.y * dy.x), 1e-12));
    let c = fill(fi);
    return ms_working(vec4f(select(vec3f(0.0), c.rgb / c.a, c.a > 0.0), c.a));
}
";

/// What the author's code can use in a brush. Its textures are bound as a fill's.
const BRUSH_HEADER: &str = "struct BrushIn {
    along: f32,
    across: f32,
    distance: f32,
    length: f32,
    width: f32,
    pressure: f32,
    tilt: f32,
    local: vec2f,
    paint: vec4f,
    time: f32,
    scale: f32,
    seed: f32,
}
@group(2) @binding(0) var<uniform> u: Params;
fn sample_texture(uv: vec2f) -> vec4f {
    return textureSampleLevel(ms_image_tex, ms_image_samp, uv, 0.0);
}
";

const EFFECT_HEADER: &str = "struct EffectIn {
    uv: vec2f,
    px: vec2f,
    local: vec2f,
    size: vec2f,
    time: f32,
    scale: f32,
    node: vec2f,
    node_size: vec2f,
}
@group(1) @binding(0) var<uniform> u: Params;
fn sample_src(uv: vec2f) -> vec4f {
    return ms_src(ms_box_origin() + uv * ms_box_size());
}
fn sample_src_px(px: vec2f) -> vec4f {
    return ms_src(px);
}
";

/// The effect's bridge: the built-in header's `effect(p)` entry, calling the
/// author's `effect(in)`. `ms_param(0)` is the blend mode + 1 a foreground
/// effect composites onto its input with (0 = the output replaces it).
const EFFECT_BRIDGE: &str = "const ms_TILE_CLAMP: bool = true;
const ms_FILTER_NEAREST: bool = false;
fn ms_effect(p: vec2f) -> vec4f {
    var fx: EffectIn;
    let s = max(ms_u.scale, 1e-6);
    fx.px = p;
    fx.size = ms_box_size() / s;
    fx.local = (p - ms_box_origin()) / s;
    fx.uv = (p - ms_box_origin()) / max(ms_box_size(), vec2f(1e-6));
    fx.time = ms_u.time;
    fx.scale = ms_u.scale;
    let q = vec3f(p, 1.0);
    fx.node = vec2f(dot(ms_u.node[0].xyz, q), dot(ms_u.node[1].xyz, q));
    fx.node_size = vec2f(ms_u.node[0].w, ms_u.node[1].w);
    let o = effect(fx);
    let mode = ms_param(0u);
    if (mode > 0.5) {
        return ms_blend_mode(u32(mode - 0.5), o, ms_src(p));
    }
    return o;
}
";

/// One problem in the author's code. `line`/`column` are 1-based in the
/// author's source; 0 when the problem lies outside it.
#[derive(Clone, Debug, PartialEq)]
pub struct Diagnostic {
    pub line: u32,
    pub column: u32,
    pub length: u32,
    pub message: String,
}

/// One member of `struct Params`, laid out as WGSL's uniform rules place it.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub name: String,
    /// Byte offset in the struct.
    pub offset: u32,
    /// 0 f32, 1 i32, 2 u32.
    pub scalar: u32,
    /// Components per element (1–4).
    pub components: u32,
    /// Elements (array length × matrix columns), each `stride` bytes apart.
    pub elements: u32,
    pub stride: u32,
    /// The WGSL type as written back (`vec3<f32>`, `array<vec4<f32>, 4>`).
    pub ty: String,
}

#[derive(Debug)]
pub struct Compiled {
    /// The whole module to hand the GPU.
    pub wgsl: String,
    pub fields: Vec<Field>,
    /// Size of `Params` in bytes.
    pub size: u32,
    /// 3D shaders: what the module binds beside its own block, its declared inputs, what it uses of the frame, and
    /// what its arrays and entry point are.
    pub bindings: Vec<Binding>,
    pub inputs: Vec<Input>,
    pub uses: u32,
    pub entry: Option<Entry>,
    pub arrays: Vec<ArrayLayout>,
    /// Optional GPU features it turns on (`enable f16;`), by WebGPU name: a device without one can't draw it.
    pub requires: Vec<&'static str>,
}

impl Compiled {
    /// A 3D shader, as `ms-render3d` takes it.
    pub fn program(&self, kind: u32) -> ms_render3d::ProgramSource {
        let entry = self.entry.clone().unwrap_or_default();
        ms_render3d::ProgramSource {
            kind,
            wgsl: self.wgsl.clone(),
            bindings: self.bindings.clone(),
            inputs: self.inputs.iter().map(|i| i.name().to_string()).collect(),
            params_size: self.size.div_ceil(16) * 16,
            uses: self.uses,
            compute: entry.compute,
            workgroup: entry.workgroup,
            vertex: entry.vertex,
            fragment: entry.fragment,
            arrays: self.arrays.clone(),
        }
    }
}

/// A kernel's or raw pass's entry points, as the author named them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Entry {
    pub compute: Option<String>,
    pub workgroup: [u32; 3],
    pub vertex: Option<String>,
    pub fragment: Option<String>,
}

/// The directives that open `source`, and `source` with them blanked (its lines and columns kept).
fn directives(source: &str) -> (String, String) {
    let b = source.as_bytes();
    let mut i = 0;
    let mut head = String::new();
    let mut body = source.to_string();
    while i < b.len() {
        if let Some(end) = comment_end(b, i) {
            i = end;
        } else if b[i].is_ascii_whitespace() {
            i += 1;
        } else if ["enable", "requires", "diagnostic"].iter().any(|d| source[i..].starts_with(d)) {
            let Some(end) = source[i..].find(';').map(|e| i + e + 1) else { break };
            let text = &source[i..end];
            head.push_str(&text.replace('\n', " "));
            head.push('\n');
            let blank: String = text.chars().map(|c| if c == '\n' { '\n' } else { ' ' }).collect();
            body.replace_range(i..end, &blank);
            i = end;
        } else {
            break;
        }
    }
    (head, body)
}

/// The GPU features `enable` directives ask for.
fn required_features(head: &str) -> Vec<&'static str> {
    let mut out = Vec::new();
    for (word, feature) in [("f16", "shader-f16"), ("subgroups", "subgroups")] {
        if tokens(head).iter().any(|t| t.1 == word) {
            out.push(feature);
        }
    }
    out
}

fn capabilities(requires: &[&'static str]) -> naga::valid::Capabilities {
    let mut caps = naga::valid::Capabilities::default();
    for r in requires {
        caps |= match *r {
            "shader-f16" => naga::valid::Capabilities::SHADER_FLOAT16,
            _ => naga::valid::Capabilities::SUBGROUP | naga::valid::Capabilities::SUBGROUP_BARRIER,
        };
    }
    caps
}

/// Validates the author's `source` for `kind` and assembles its module.
pub fn compile(kind: u32, packed: &str) -> Result<Compiled, Vec<Diagnostic>> {
    let (inputs, source) = three::unpack(packed).map_err(|e| vec![outside(e)])?;
    // `enable` and the like must open the module, so they are taken out to its top (their place left blank).
    let (head, body) = directives(source);
    let requires = required_features(&head);
    let body = match body.strip_prefix(BUILTIN) {
        Some(name) if kind == KIND_BRUSH => crate::brushes::source(name).ok_or_else(|| vec![outside(format!("no built-in brush \"{name}\""))])?,
        _ => body,
    };
    let source = body.as_str();
    if source.len() > 64_000 {
        return Err(vec![outside(format!("the source is {} characters, over the 64000 limit", source.len()))]);
    }
    let mut assembly = match kind {
        KIND_FILL | KIND_EFFECT | KIND_BRUSH => {
            let (entry, input) = match kind {
                KIND_FILL => ("fill", "FillIn"),
                KIND_BRUSH => ("brush", "BrushIn"),
                _ => ("effect", "EffectIn"),
            };
            if !declares(source, "fn", entry) {
                return Err(vec![outside(format!("no `fn {entry}(in: {input}) -> vec4f`: a {entry} shader defines it"))]);
            }
            let mut prefix = assemble_prefix(kind);
            if kind != KIND_EFFECT {
                prefix.push_str(&fill_textures(&inputs.inputs));
            }
            three::Assembly { prefix, bindings: Vec::new(), inputs: Vec::new(), uses: 0 }
        }
        _ => three::assemble(kind, &inputs, source).map_err(|e| vec![outside(e)])?,
    };
    // After the 2D headers too: a fill calls `noise` as a surface does.
    assembly.prefix.push_str(&three::library(source));
    if !declares(source, "struct", "Params") {
        assembly.prefix.push_str("struct Params { ms_unused: f32 }\n");
    }
    if !head.is_empty() {
        assembly.prefix.insert_str(0, &head);
    }
    assembly.prefix.push_str(LOOP_COUNTER);
    assembly.prefix.push_str(AUTHORS);
    let prefix = &assembly.prefix;
    let whole = format!("{prefix}{source}\n");
    let wgsl = checkable(&whole);
    let user_at = wgsl.find(AUTHORS).map_or(0, |at| at + AUTHORS.len());
    let module = naga::front::wgsl::parse_str(&wgsl).map_err(|e| {
        let mut out: Vec<Diagnostic> = e.labels().map(|(span, label)| at(&wgsl, user_at, span, message_with(e.message(), label))).collect();
        if out.is_empty() {
            out.push(outside(e.message().to_string()));
        }
        // The first label is the error itself; keep one diagnostic per place.
        out.dedup_by(|a, b| a.line == b.line && a.column == b.column);
        out
    })?;
    let mut validator = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), capabilities(&requires));
    let info = validator.validate(&module).map_err(|e| {
        let message = wrong_call(&module, e.as_inner()).unwrap_or_else(|| chain(e.as_inner()));
        let mut out: Vec<Diagnostic> = e.spans().map(|(span, label)| at(&wgsl, user_at, *span, message_with(&message, label))).collect();
        // The innermost span in the author's code is the one to show first, and they come from the function inwards.
        out.reverse();
        out.sort_by_key(|d| d.line == 0);
        if out.is_empty() {
            out.push(outside(message));
        }
        out.truncate(1);
        out
    })?;
    let world = module.global_variables.iter().find(|(_, v)| assembly.uses & ms_render3d::programs::TRACES != 0 && v.name.as_deref() == Some("ms_ray_world"));
    if world.is_some_and(|(h, _)| module.entry_points.iter().enumerate().any(|(i, e)| e.stage == naga::ShaderStage::Vertex && !info.get_entry_point(i)[h].is_empty())) {
        return Err(vec![outside("`trace` is not known yet where a vertex is moved: what rays go through is made of the moved ones. Call it where the surface is shaded".into())]);
    }
    let unbindable = author_bindings(&module, &wgsl, user_at);
    if !unbindable.is_empty() {
        return Err(unbindable);
    }
    let (fields, size) = reflect(&module).map_err(|m| vec![outside(m)])?;
    let entry = if matches!(kind, three::KIND_KERNEL | three::KIND_DRAW) { Some(entries(&module, kind).map_err(|m| vec![outside(m)])?) } else { None };
    let entry_args = kernel_id(&module);
    let arrays = array_layouts(&module);
    let done = |wgsl: String| Compiled { wgsl, fields, size, bindings: assembly.bindings.clone(), inputs: assembly.inputs.clone(), uses: assembly.uses, entry, arrays, requires: requires.clone() };
    let bounded = match &entry_args {
        Some((name, arg)) if kind == three::KIND_KERNEL => bound_kernel(source, name, arg),
        _ => source.to_string(),
    };
    let guarded = guard_loops(&bounded);
    if guarded == source {
        return Ok(done(whole));
    }
    let wgsl = format!("{GUARDED_DIRECTIVE}{prefix}{guarded}\n");
    let checked = naga::front::wgsl::parse_str(&checkable(&wgsl)).map_err(|e| e.message().to_string()).and_then(|m| {
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), capabilities(&requires))
            .validate(&m)
            .map(|_| ())
            .map_err(|e| chain(e.as_inner()))
    });
    checked.map_err(|m| vec![outside(format!("the renderer's loop guard broke this shader (a renderer bug): {m}"))])?;
    Ok(done(wgsl))
}

/// The entry points an author's kernel or raw pass defines.
fn entries(module: &naga::Module, kind: u32) -> Result<Entry, String> {
    let of = |stage: naga::ShaderStage| -> Vec<&naga::EntryPoint> { module.entry_points.iter().filter(|e| e.stage == stage).collect() };
    let one = |stage: naga::ShaderStage, what: &str| match of(stage).as_slice() {
        [e] => Ok(e.name.clone()),
        [] => Err(format!("no {what} entry point")),
        _ => Err(format!("more than one {what} entry point")),
    };
    if kind == three::KIND_KERNEL {
        let name = one(naga::ShaderStage::Compute, "`@compute`")?;
        let workgroup = of(naga::ShaderStage::Compute)[0].workgroup_size;
        return Ok(Entry { compute: Some(name), workgroup, ..Default::default() });
    }
    Ok(Entry { vertex: Some(one(naga::ShaderStage::Vertex, "`@vertex`")?), fragment: Some(one(naga::ShaderStage::Fragment, "`@fragment`")?), ..Default::default() })
}

/// A kernel's entry point and the name it gives `global_invocation_id`.
fn kernel_id(module: &naga::Module) -> Option<(String, String)> {
    let e = module.entry_points.iter().find(|e| e.stage == naga::ShaderStage::Compute)?;
    let id = e.function.arguments.iter().find(|a| a.binding == Some(naga::Binding::BuiltIn(naga::BuiltIn::GlobalInvocationId)))?;
    Some((e.name.clone(), id.name.clone()?))
}

/// `source` with the kernel `name` returning at once past the end of what it runs over: a dispatch is whole
/// workgroups, and WGSL puts an index past an array's end on its last element, where the extras would race. Written
/// on the function's own line. A kernel with a barrier, which all of a workgroup must reach, is left as it is.
fn bound_kernel(source: &str, name: &str, id: &str) -> String {
    let toks = tokens(source);
    if toks.iter().any(|t| matches!(t.1, "workgroupBarrier" | "storageBarrier" | "textureBarrier" | "workgroupUniformLoad")) {
        return source.to_string();
    }
    let at = toks.windows(2).find(|w| w[0].1 == "fn" && w[1].1 == name).map(|w| w[1].0 + name.len());
    let Some(open) = at.and_then(|a| body_open(source, a)) else { return source.to_string() };
    format!("{} if any({id} >= clock.over) {{ return; }}{}", &source[..=open], &source[open + 1..])
}

/// The storage arrays of `module`, as laid out.
fn array_layouts(module: &naga::Module) -> Vec<ArrayLayout> {
    let mut out = Vec::new();
    for (_, v) in module.global_variables.iter() {
        if !matches!(v.space, AddressSpace::Storage { .. }) {
            continue;
        }
        let TypeInner::Array { base, stride, .. } = module.types[v.ty].inner else { continue };
        let members = match &module.types[base].inner {
            TypeInner::Struct { members, .. } => members
                .iter()
                .filter_map(|m| {
                    let components = match module.types[m.ty].inner {
                        TypeInner::Scalar(_) => 1,
                        TypeInner::Vector { size, .. } => size as u32,
                        _ => return None,
                    };
                    Some((m.name.clone()?, m.offset, components))
                })
                .collect(),
            _ => Vec::new(),
        };
        out.push(ArrayLayout { name: v.name.clone().unwrap_or_default(), stride, members });
    }
    out
}

/// The author's own `@group`/`@binding` globals and value-less `override`s. Nothing binds them: the pipeline layout
/// is the renderer's, so a pipeline using one fails to create.
fn author_bindings(module: &naga::Module, wgsl: &str, user_at: usize) -> Vec<Diagnostic> {
    let theirs = |span: naga::Span| span.to_range().is_some_and(|r| r.start >= user_at);
    let globals = module.global_variables.iter().filter(|(_, v)| v.binding.is_some()).map(|(h, v)| {
        let name = v.name.clone().unwrap_or_default();
        (module.global_variables.get_span(h), format!("`{name}` declares a binding: the renderer binds a shader's inputs, so use `struct Params` and its own inputs instead"))
    });
    let overrides = module.overrides.iter().filter(|(_, o)| o.init.is_none()).map(|(h, o)| {
        let name = o.name.clone().unwrap_or_default();
        (module.overrides.get_span(h), format!("`override {name}` has no value: nothing sets one, so give it a default or use `struct Params`"))
    });
    globals.chain(overrides).filter(|(span, _)| theirs(*span)).map(|(span, message)| at(wgsl, user_at, span, message)).collect()
}

/// `source` with every `loop`, `for` and `while` body opening on a check of
/// the invocation's [`LOOP_BUDGET`]. Inserted on the loop's own line, so
/// the browser's line numbers still point into the author's code.
fn guard_loops(source: &str) -> String {
    let guard = format!(" if ms_loop_spent >= {LOOP_BUDGET}u {{ break; }} ms_loop_spent += 1u;");
    let mut at: Vec<usize> = tokens(source)
        .into_iter()
        .filter(|t| matches!(t.1, "loop" | "for" | "while"))
        .filter_map(|(pos, word)| body_open(source, pos + word.len()))
        .collect();
    at.dedup();
    let mut out = String::with_capacity(source.len() + at.len() * guard.len());
    let mut last = 0;
    for open in at {
        out.push_str(&source[last..=open]);
        out.push_str(&guard);
        last = open + 1;
    }
    out.push_str(&source[last..]);
    out
}

/// The first `{` at or after `from`, comments skipped. A loop's header (a
/// `for`'s parentheses, a `while` condition) holds no braces: WGSL has no
/// brace-delimited expressions.
fn body_open(src: &str, from: usize) -> Option<usize> {
    let b = src.as_bytes();
    let mut i = from;
    while i < b.len() {
        if let Some(end) = comment_end(b, i) {
            i = end;
        } else if b[i] == b'{' {
            return Some(i);
        } else {
            i += 1;
        }
    }
    None
}

/// Where the comment starting at `i` ends, if one starts there.
fn comment_end(b: &[u8], i: usize) -> Option<usize> {
    if b[i] != b'/' {
        return None;
    }
    match b.get(i + 1) {
        Some(b'/') => {
            let mut j = i;
            while j < b.len() && b[j] != b'\n' {
                j += 1;
            }
            Some(j)
        }
        Some(b'*') => {
            // Block comments nest in WGSL.
            let (mut j, mut depth) = (i, 0);
            while j < b.len() {
                if b[j] == b'/' && b.get(j + 1) == Some(&b'*') {
                    depth += 1;
                    j += 2;
                } else if b[j] == b'*' && b.get(j + 1) == Some(&b'/') {
                    depth -= 1;
                    j += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    j += 1;
                }
            }
            Some(j)
        }
        _ => None,
    }
}

/// A fill's or brush's textures by name: the first is the one `sample_texture` reads.
fn fill_textures(inputs: &[Input]) -> String {
    let mut out = String::new();
    for (i, input) in inputs.iter().take(4).enumerate() {
        let n = input.name();
        if i == 0 {
            if n != "texture" {
                out.push_str(&format!("fn sample_{n}(uv: vec2f) -> vec4f {{ return sample_texture(uv); }}\n"));
            }
        } else {
            out.push_str(&format!(
                "@group(3) @binding({}) var ms_more_{i}: texture_2d<f32>;\nfn sample_{n}(uv: vec2f) -> vec4f {{ return textureSampleLevel(ms_more_{i}, ms_image_samp, uv, 0.0); }}\n",
                i - 1
            ));
        }
    }
    out
}

/// A 2D shader's header and renderer code, before the author's.
fn assemble_prefix(kind: u32) -> String {
    let mut out = String::new();
    if kind == KIND_FILL {
        out.push_str(FILL_HEADER);
        out.push_str(&with_bridge(&prefixed(PRIM, &[]), "fn ms_user_paint(", FILL_BRIDGE));
    } else if kind == KIND_BRUSH {
        out.push_str(BRUSH_HEADER);
        out.push_str(&prefixed(&format!("{PRIM}\n{}", ms_render3d::bare!(include_str!("shaders/ribbon.part.txt"))), &[]));
    } else {
        out.push_str(EFFECT_HEADER);
        out.push_str(&prefixed(crate::effects::HEADER, &["effect", "TILE_CLAMP", "FILTER_NEAREST"]));
        out.push_str(EFFECT_BRIDGE);
    }
    out
}

/// Whether `source` (comments aside) declares `keyword name`.
pub(crate) fn declares(source: &str, keyword: &str, name: &str) -> bool {
    let toks = tokens(source);
    toks.windows(2).any(|w| w[0].1 == keyword && w[1].1 == name)
}

/// Whether `source` (comments aside) uses the identifier `name`.
pub(crate) fn mentions(source: &str, name: &str) -> bool {
    tokens(source).iter().any(|t| t.1 == name)
}

/// Whether `source` reads the field `name` of anything but its own uniforms.
pub(crate) fn reads(source: &str, name: &str) -> bool {
    let toks = tokens(source);
    toks.windows(2).any(|t| t[1].1 == name && t[0].1 != "u" && source[t[0].0 + t[0].1.len()..t[1].0].trim() == ".")
}

/// The names `source` declares at module scope.
pub(crate) fn declared_names(source: &str) -> Vec<String> {
    let toks = tokens(source);
    let mut depth = 0i32;
    let mut at = 0;
    let mut out = Vec::new();
    for (k, &(pos, word)) in toks.iter().enumerate() {
        depth += source[at..pos].bytes().map(|b| (b == b'{') as i32 - (b == b'}') as i32).sum::<i32>();
        at = pos;
        if depth == 0 && matches!(word, "fn" | "struct" | "const" | "var" | "alias" | "override") {
            let name = toks[k + 1..].iter().map(|t| t.1).find(|w| !matches!(*w, "uniform" | "storage" | "read" | "read_write" | "private" | "workgroup"));
            out.extend(name.map(str::to_string));
        }
    }
    out
}

/// The identifier tokens of WGSL `src` (comments skipped), with byte offsets.
pub(crate) fn tokens(src: &str) -> Vec<(usize, &str)> {
    let b = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if let Some(end) = comment_end(b, i) {
            i = end;
        } else if c.is_ascii_digit() {
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] == b'.') {
                i += 1;
            }
        } else if c.is_ascii_alphabetic() || c == b'_' {
            let s = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
                i += 1;
            }
            out.push((s, &src[s..i]));
        } else {
            i += 1;
        }
    }
    out
}

/// `src` with every module-scope name it declares (plus `extra`) renamed
/// `ms_<name>`, wherever it appears.
pub(crate) fn prefixed(src: &str, extra: &[&str]) -> String {
    let toks = tokens(src);
    let mut names: Vec<&str> = extra.to_vec();
    for (k, &(at, word)) in toks.iter().enumerate() {
        // Module scope: at the start of a line, or after attributes only.
        let lead = src[..at].rsplit('\n').next().unwrap_or("");
        let top = lead.is_empty() || lead.starts_with('@');
        if !top || !matches!(word, "fn" | "struct" | "const" | "var" | "alias" | "override") {
            continue;
        }
        // `var<uniform> name`: skip the address space.
        let name = toks[k + 1..].iter().map(|t| t.1).find(|w| !matches!(*w, "uniform" | "storage" | "read" | "read_write" | "private" | "workgroup"));
        if let Some(n) = name {
            names.push(n);
        }
    }
    let mut out = String::with_capacity(src.len() + names.len() * 16);
    let mut last = 0;
    for (at, word) in toks {
        if names.contains(&word) {
            out.push_str(&src[last..at]);
            out.push_str("ms_");
            out.push_str(word);
            last = at + word.len();
        }
    }
    out.push_str(&src[last..]);
    out
}

/// `src` with the function starting at `head` replaced by `body`.
fn with_bridge(src: &str, head: &str, body: &str) -> String {
    let Some(start) = src.find(head) else { return src.to_string() };
    let open = start + src[start..].find('{').unwrap();
    let mut depth = 0;
    let mut end = open;
    for (i, c) in src[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    end = open + i + 1;
                    break;
                }
            }
            _ => {}
        }
    }
    format!("{}{}{}", &src[..start], body, &src[end..])
}

fn outside(message: String) -> Diagnostic {
    Diagnostic { line: 0, column: 0, length: 0, message }
}

fn message_with(message: &str, label: &str) -> String {
    if label.is_empty() || label == message { message.to_string() } else { format!("{message}: {label}") }
}

/// A span in the assembled module as a place in the author's code.
fn at(wgsl: &str, user_at: usize, span: naga::Span, message: String) -> Diagnostic {
    let Some(r) = span.to_range() else { return outside(message) };
    if r.start < user_at {
        // A renderer name the author redefined, or the header's use of `Params`.
        return outside(message);
    }
    // Past the end (an unclosed brace) is reported on the last line.
    let before = &wgsl[user_at..r.start.min(wgsl.len().saturating_sub(1)).max(user_at)];
    let line = before.matches('\n').count() as u32 + 1;
    let col = before.rsplit('\n').next().map(|s| s.chars().count()).unwrap_or(0) as u32 + 1;
    Diagnostic { line, column: col, length: (r.end - r.start) as u32, message }
}

/// What is wrong with what a function is called with, by its name.
fn wrong_call(module: &naga::Module, e: &naga::valid::ValidationError) -> Option<String> {
    use naga::valid::{CallError, FunctionError, ValidationError};
    let ValidationError::Function { source: FunctionError::InvalidCall { function, error }, .. } = e else { return None };
    let name = module.functions[*function].name.as_deref()?;
    match error {
        CallError::ArgumentType { index, required, .. } => {
            let ty = type_name(module, *required);
            let three = format!("{name}3");
            let other = if LIB.contains(&format!("fn {three}(p: vec3f)")) { format!(", and `{three}` a vec3<f32>") } else { String::new() };
            Some(format!("argument {} of this call of `{name}` has another type than the {ty} it takes{other}", index + 1))
        }
        CallError::ArgumentCount { required, seen } => Some(format!("`{name}` takes {required} arguments, and this call gives it {seen}")),
        _ => None,
    }
}

/// An error and its causes, outermost first.
fn chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        let m = c.to_string();
        if !s.contains(&m) {
            s.push_str(": ");
            s.push_str(&m);
        }
        cur = c.source();
    }
    s
}

/// `struct Params`, as the uniform `u` lays it out.
fn reflect(module: &naga::Module) -> Result<(Vec<Field>, u32), String> {
    let gctx = module.to_ctx();
    let Some((_, var)) = module.global_variables.iter().find(|(_, v)| v.name.as_deref() == Some("u") && matches!(v.space, AddressSpace::Uniform | AddressSpace::Private)) else {
        return Ok((Vec::new(), 0));
    };
    let ty = &module.types[var.ty];
    let size = ty.inner.size(gctx);
    if size > MAX_PARAMS {
        return Err(format!("struct Params is {size} bytes; the limit is {MAX_PARAMS}"));
    }
    let TypeInner::Struct { members, .. } = &ty.inner else { return Ok((Vec::new(), size)) };
    let mut fields = Vec::new();
    for m in members {
        let Some(name) = m.name.clone() else { continue };
        if name == "ms_unused" {
            continue;
        }
        let inner = &module.types[m.ty].inner;
        let (elem, elements, stride) = match inner {
            TypeInner::Array { base, size: naga::ArraySize::Constant(n), stride } => (&module.types[*base].inner, n.get(), *stride),
            _ => (inner, 1, 0),
        };
        let (scalar, components, cols, col_stride) = match elem {
            TypeInner::Scalar(s) => (s.kind, 1, 1, 0),
            TypeInner::Vector { size, scalar } => (scalar.kind, *size as u32, 1, 0),
            TypeInner::Matrix { columns, rows, scalar } => {
                let r = *rows as u32;
                (scalar.kind, r, *columns as u32, if r == 2 { 8 } else { 16 })
            }
            _ => return Err(format!("Params.{name}: only scalars, vectors, matrices and arrays of them can be uniforms here")),
        };
        let scalar = match scalar {
            ScalarKind::Float => 0,
            ScalarKind::Sint => 1,
            ScalarKind::Uint => 2,
            _ => return Err(format!("Params.{name}: use f32, i32 or u32")),
        };
        let (elements, stride) = if cols > 1 {
            if elements > 1 {
                return Err(format!("Params.{name}: arrays of matrices aren't supported"));
            }
            (cols, col_stride)
        } else {
            (elements, stride)
        };
        fields.push(Field { name, offset: m.offset, scalar, components, elements, stride, ty: type_name(module, m.ty) });
    }
    Ok((fields, size))
}

fn type_name(module: &naga::Module, ty: naga::Handle<naga::Type>) -> String {
    let scalar = |s: &naga::Scalar| match s.kind {
        ScalarKind::Sint => "i32",
        ScalarKind::Uint => "u32",
        ScalarKind::Bool => "bool",
        _ => "f32",
    };
    match &module.types[ty].inner {
        TypeInner::Scalar(s) => scalar(s).to_string(),
        TypeInner::Vector { size, scalar: s } => format!("vec{}<{}>", *size as u32, scalar(s)),
        TypeInner::Matrix { columns, rows, scalar: s } => format!("mat{}x{}<{}>", *columns as u32, *rows as u32, scalar(s)),
        TypeInner::Array { base, size: naga::ArraySize::Constant(n), .. } => format!("array<{}, {}>", type_name(module, *base), n),
        _ => "?".to_string(),
    }
}

/// What of a module is before the author's code (`user-shaders.ts` looks for it too).
const AUTHORS: &str = "// ── the author's code ──\n";

/// What takes an author's code to run it.
const RUN: [&str; 10] = ["ms_vs_main", "ms_fs_main", "ms_vs_full", "ms_fs_post", "ms_own_here", "ms_own_respond", "ms_own_bounce", "ms_own_lighting", "ms_own_light", "ms_own_shadow"];

/// `wgsl` as far as naga or a browser has to read it to say what is wrong with the author's code. A surface's is a module of 160 KB, which
/// takes either 30 ms, and its pipelines have their own. A browser refuses the whole one, too: with its switches open, a toon edge's
/// `fwidth` hangs on which light it is.
fn checkable(wgsl: &str) -> std::borrow::Cow<'_, str> {
    if !wgsl.contains("fn ms_fs_main(") {
        return wgsl.into();
    }
    let off = three::mesh_switched_off(wgsl);
    ms_render3d::trimmed::checkable(off.as_deref().unwrap_or(wgsl), AUTHORS, &RUN).into()
}

/// A compile result as the JSON `validate_shader` returns.
pub fn report_json(r: Result<&Compiled, &Vec<Diagnostic>>) -> String {
    fn esc(s: &str) -> String {
        let mut o = String::with_capacity(s.len() + 2);
        o.push('"');
        for c in s.chars() {
            match c {
                '"' => o.push_str("\\\""),
                '\\' => o.push_str("\\\\"),
                c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
                c => o.push(c),
            }
        }
        o.push('"');
        o
    }
    match r {
        Ok(c) => {
            let fields: Vec<String> = c
                .fields
                .iter()
                .map(|f| {
                    format!(
                        "{{\"name\":{},\"offset\":{},\"scalar\":{},\"components\":{},\"elements\":{},\"stride\":{},\"type\":{}}}",
                        esc(&f.name), f.offset, f.scalar, f.components, f.elements, f.stride, esc(&f.ty)
                    )
                })
                .collect();
            format!("{{\"ok\":true,\"diagnostics\":[],\"fields\":[{}],\"size\":{},\"uses\":{},\"wgsl\":{}}}", fields.join(","), c.size, c.uses, esc(&checkable(&c.wgsl)))
        }
        Err(d) => {
            let ds: Vec<String> = d
                .iter()
                .map(|d| format!("{{\"line\":{},\"column\":{},\"length\":{},\"message\":{}}}", d.line, d.column, d.length, esc(&d.message)))
                .collect();
            format!("{{\"ok\":false,\"diagnostics\":[{}],\"fields\":[],\"size\":0}}", ds.join(","))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILL: &str = "struct Params { amount: f32, tint: vec3f, steps: i32, ramp: array<vec4f, 2> }
fn fill(in: FillIn) -> vec4f {
    let a = u.amount * in.uv.x;
    return vec4f(u.tint * a, a);
}
";

    #[test]
    fn what_a_browser_checks_of_a_surface_is_a_module_with_all_of_the_authors_code() {
        let source = "fn mine(p: vec3f) -> f32 {\n    return fbm(p.xz);\n}\nfn unused() -> f32 { return 1.0; }\nfn surface(in: SurfaceIn) -> Surface {\n    var s = new_surface(in);\n    s.color = vec3f(mine(in.world));\n    return s;\n}\nfn vertex(in: VertexIn) -> Vertex { return new_vertex(in); }";
        let whole = compile(three::KIND_SURFACE, source).unwrap().wgsl;
        let left = checkable(&whole);
        assert_eq!(left, ms_render3d::trimmed::checkable(&whole, AUTHORS, &RUN));
        assert!(left.len() * 3 < whole.len(), "{} of {}", left.len(), whole.len());
        assert_eq!(left.split_once(AUTHORS).unwrap().1, whole.split_once(AUTHORS).unwrap().1);
        let module = naga::front::wgsl::parse_str(&left).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&left)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).unwrap();
        // Told of where they are, in what is left too: a name that is taken, a type, and one in a function nothing calls.
        for (wrong, line) in [("fn new_surface(in: SurfaceIn) -> Surface { return Surface(); }", 11), ("fn other() -> f32 { return vec2f(1.0); }", 11), ("fn other() -> f32 {\n    return missing(1.0);\n}", 12)] {
            let said = compile(three::KIND_SURFACE, &format!("{source}\n{wrong}")).unwrap_err();
            assert_eq!(said[0].line, line, "{said:?}");
        }
        let flat = compile(KIND_FILL, "fn fill(in: FillIn) -> vec4f { return vec4f(1.0); }").unwrap().wgsl;
        assert_eq!(checkable(&flat), flat);
    }

    #[test]
    fn what_a_browser_checks_has_no_switch_left_open() {
        let sources = [
            (three::KIND_POST, "fn post(in: PostIn) -> vec4f { return in.color * in.shadow + vec4f(light_at(in.normal), 0.0); }"),
            (three::KIND_AIR, "fn medium(in: VolumeIn) -> Medium { return new_medium(in); }"),
            (three::KIND_VOLUME, "fn medium(in: VolumeIn) -> Medium { return new_medium(in); }"),
            (three::KIND_LIGHTING, "fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return s.color * light_here(0u).color; }"),
        ];
        for (kind, source) in sources {
            let whole = compile(kind, source).unwrap().wgsl;
            let left = checkable(&whole);
            assert!(left.contains(source) && left.len() < whole.len(), "{kind}");
            assert!(!left.contains("override ") && !left.contains("fwidth("), "{kind}: {:?}", left.lines().find(|l| l.contains("override ") || l.contains("fwidth(")));
        }
    }

    #[test]
    fn fill_compiles_and_reflects() {
        let c = compile(KIND_FILL, FILL).unwrap();
        let names: Vec<_> = c.fields.iter().map(|f| (f.name.as_str(), f.offset, f.components, f.elements, f.stride)).collect();
        assert_eq!(names, vec![("amount", 0, 1, 1, 0), ("tint", 16, 3, 1, 0), ("steps", 28, 1, 1, 0), ("ramp", 32, 4, 2, 16)]);
        assert_eq!(c.size, 64);
        assert_eq!(c.fields[2].scalar, 1);
    }

    #[test]
    fn effect_compiles_without_params() {
        let src = "fn effect(in: EffectIn) -> vec4f { return sample_src(in.uv + vec2f(0.01 * in.time, 0.0)); }";
        let c = compile(KIND_EFFECT, src).unwrap();
        assert!(c.fields.is_empty());
    }

    #[test]
    fn author_names_dont_collide_with_the_renderers() {
        // `cov`, `grow`, `value_noise` and `premul` are renderer functions.
        let src = "fn cov(x: f32) -> f32 { return x; }
fn value_noise(p: vec2f) -> f32 { return p.x; }
fn premul(c: vec4f) -> vec4f { return c; }
fn fill(in: FillIn) -> vec4f { return premul(vec4f(cov(value_noise(in.uv)))); }";
        compile(KIND_FILL, src).unwrap();
        let fx = "fn src(p: vec2f) -> vec4f { return vec4f(p, 0.0, 1.0); }
fn effect(in: EffectIn) -> vec4f { return src(in.uv) * sample_src_px(in.px); }";
        compile(KIND_EFFECT, fx).unwrap();
    }

    #[test]
    fn diagnostics_point_into_the_authors_code() {
        let src = "fn fill(in: FillIn) -> vec4f {\n    let a = 1.0;\n    return vec4f(a, b, 0.0, 1.0);\n}\n";
        let d = compile(KIND_FILL, src).unwrap_err();
        assert_eq!((d[0].line, d[0].column), (3, 21), "{d:?}");
        assert!(d[0].message.contains("no definition") || d[0].message.contains("b"), "{d:?}");
        let typed = "fn effect(in: EffectIn) -> vec4f {\n    let x: f32 = in.uv;\n    return vec4f(x);\n}\n";
        let d = compile(KIND_EFFECT, typed).unwrap_err();
        assert_eq!(d[0].line, 2, "{d:?}");
        let unclosed = compile(KIND_FILL, "fn fill(in: FillIn) -> vec4f {
    return vec4f(1.0);
").unwrap_err();
        assert_eq!(unclosed[0].line, 3, "{unclosed:?}");
        let missing = compile(KIND_FILL, "fn main() {}").unwrap_err();
        assert_eq!(missing[0].line, 0);
    }

    const GUARD_AT: &str = " if ms_loop_spent >= 16384u { break; } ms_loop_spent += 1u;";

    #[test]
    fn loops_open_on_the_budget_check() {
        let src = "fn fill(in: FillIn) -> vec4f {
    var a = 0.0;
    for (var i = 0; i < 4; i++) {
        var j = 0;
        while j < i {
            j++;
            if j == 2 { continue; }
            loop {
                a += 1.0;
                if a > 3.0 { break; }
                continuing { break if a > 9.0; }
            }
        }
    }
    return vec4f(a);
}
";
        let g = guard_loops(src);
        assert_eq!(g.matches(GUARD_AT).count(), 3, "{g}");
        assert!(g.contains(&format!("i++) {{{GUARD_AT}\n")), "{g}");
        assert!(g.contains(&format!("while j < i {{{GUARD_AT}\n")), "{g}");
        assert!(g.contains(&format!("loop {{{GUARD_AT}\n")), "{g}");
        assert!(g.contains("continuing { break if a > 9.0; }"), "{g}");
        assert_eq!(g.lines().count(), src.lines().count());
        let c = compile(KIND_FILL, src).unwrap();
        assert!(c.wgsl.starts_with(GUARDED_DIRECTIVE));
        assert_eq!(c.wgsl.matches(GUARD_AT).count(), 3);
    }

    #[test]
    fn loop_words_in_comments_are_not_guarded() {
        let src = "// for (;;) { forever }
/* while true { /* nested loop { */ } */
fn fill(in: FillIn) -> vec4f {
    var s = 0.0;
    for (var i = 0; i < 3; i++) /* { not here */ { s += 1.0; } // loop {
    return vec4f(s);
}
";
        let g = guard_loops(src);
        assert_eq!(g.matches(GUARD_AT).count(), 1, "{g}");
        assert!(g.contains(&format!("/* {{ not here */ {{{GUARD_AT} s += 1.0; }}")), "{g}");
        compile(KIND_FILL, src).unwrap();
    }

    #[test]
    fn a_shader_without_loops_is_unchanged() {
        let c = compile(KIND_FILL, FILL).unwrap();
        assert!(!c.wgsl.contains("diagnostic(off"));
        assert!(!c.wgsl.contains(GUARD_AT));
    }

    #[test]
    fn endless_loops_and_derivatives_after_them_validate() {
        let src = "fn effect(in: EffectIn) -> vec4f {
    var x = 0.0;
    loop { x += 1.0; }
    let d = dpdx(in.uv.x);
    while true { x -= 1.0; }
    return sample_src(in.uv) * (d + x);
}
";
        let c = compile(KIND_EFFECT, src).unwrap();
        assert_eq!(c.wgsl.matches(GUARD_AT).count(), 2);
    }

    #[test]
    fn diagnostics_keep_their_place_in_guarded_code() {
        let src = "fn fill(in: FillIn) -> vec4f {\n    for (var i = 0; i < 2; i++) { let q = nope; }\n    return vec4f(1.0);\n}\n";
        let d = compile(KIND_FILL, src).unwrap_err();
        assert_eq!((d[0].line, d[0].column), (2, 43), "{d:?}");
    }

    #[test]
    fn author_bindings_are_refused_where_they_stand() {
        for binding in ["@group(3) @binding(0) var<uniform> extra: vec4f;", "@group(2) @binding(9) var<storage, read> extra: array<vec4f>;"] {
            let d = compile(KIND_FILL, &format!("{binding}\nfn fill(in: FillIn) -> vec4f {{ return vec4f(1.0); }}")).unwrap_err();
            assert_eq!(d[0].line, 1, "{d:?}");
            assert!(d[0].message.contains("`extra` declares a binding"), "{d:?}");
        }
        let d = compile(KIND_EFFECT, "\noverride amount: f32;\nfn effect(in: EffectIn) -> vec4f { return vec4f(amount); }").unwrap_err();
        assert_eq!(d[0].line, 2, "{d:?}");
        // Ours stay usable, and so do values nothing has to bind.
        compile(KIND_FILL, "override amount: f32 = 0.5;\nvar<private> seen: f32;\nfn fill(in: FillIn) -> vec4f { seen = amount; return sample_texture(in.uv) * seen; }").unwrap();
    }

    #[test]
    fn directives_open_the_module_and_name_what_they_need() {
        let c = compile(KIND_FILL, "// half floats\nenable f16;\nfn fill(in: FillIn) -> vec4f { let h: f16 = 0.5h; return vec4f(f32(h)); }").unwrap();
        assert!(c.wgsl.starts_with("enable f16;"));
        assert_eq!(c.requires, vec!["shader-f16"]);
        // The line the author wrote it on still counts.
        let d = compile(KIND_FILL, "enable f16;\nfn fill(in: FillIn) -> vec4f { return nope; }").unwrap_err();
        assert_eq!(d[0].line, 2, "{d:?}");
        assert!(compile(KIND_FILL, FILL).unwrap().requires.is_empty());
        // Without the directive, the type is refused.
        assert!(compile(KIND_FILL, "fn fill(in: FillIn) -> vec4f { let h: f16 = 0.5h; return vec4f(f32(h)); }").is_err());
    }

    #[test]
    fn a_fill_reads_each_of_its_textures_by_name() {
        let packed = "\u{1}tex\u{1f}paper\u{1f}2d\u{1f}1\u{1e}tex\u{1f}ink\u{1f}2d\u{1f}1\u{2}fn fill(in: FillIn) -> vec4f { return sample_paper(in.uv) * sample_ink(in.uv) * sample_texture(in.uv); }";
        compile(KIND_FILL, packed).unwrap();
    }

    #[test]
    fn a_brush_compiles_with_its_params_textures_and_the_library() {
        let src = "struct Params { hairs: f32, dry: f32 }
fn cov(x: f32) -> f32 { return x; }
fn brush(in: BrushIn) -> vec4f {
    let hair = noise(vec2f(floor(in.across * u.hairs), in.seed)) * cov(in.pressure);
    return in.paint * step(hair, 1.0 - in.along * u.dry) * sample_paper(in.local / in.width).a;
}";
        let c = compile(KIND_BRUSH, &format!("\u{1}tex\u{1f}paper\u{1f}2d\u{1f}1\u{2}{src}")).unwrap();
        assert_eq!(c.fields.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), vec!["hairs", "dry"]);
        assert!(c.wgsl.contains("fn ms_vs_ribbon(") && c.wgsl.contains("fn ms_fs_ribbon("));
        let d = compile(KIND_BRUSH, "fn brush(in: BrushIn) -> vec4f {\n    return in.nope;\n}").unwrap_err();
        assert_eq!(d[0].line, 2, "{d:?}");
        assert!(compile(KIND_BRUSH, "fn fill(in: BrushIn) -> vec4f { return in.paint; }").unwrap_err()[0].message.contains("fn brush"));
        let d = compile(KIND_BRUSH, "@group(3) @binding(0) var<uniform> extra: vec4f;\nfn brush(in: BrushIn) -> vec4f { return extra; }").unwrap_err();
        assert!(d[0].message.contains("`extra` declares a binding"), "{d:?}");
        let guarded = compile(KIND_BRUSH, "fn brush(in: BrushIn) -> vec4f { var a = 0.0; loop { a += 1.0; } return in.paint * a; }").unwrap();
        assert!(guarded.wgsl.contains(GUARD_AT));
        assert!(compile(KIND_BRUSH, "builtin:nope").is_err());
        // Only a brush names one.
        assert!(compile(KIND_FILL, "builtin:stamp").is_err());
    }

    #[test]
    fn an_unknown_kind_is_refused() {
        assert!(compile(99, FILL).unwrap_err()[0].message.contains("unknown shader kind"));
    }

    #[test]
    fn a_call_with_the_wrong_type_is_named_where_it_stands() {
        let d = compile(KIND_FILL, "fn fill(in: FillIn) -> vec4f {\n    let p = vec3f(in.uv, 1.0);\n    return vec4f(fbm(p * 9.0));\n}").unwrap_err();
        assert_eq!(d[0].line, 3, "{d:?}");
        assert!(d[0].message.contains("`fbm` has another type than the vec2<f32> it takes, and `fbm3` a vec3<f32>"), "{d:?}");
    }

    #[test]
    fn params_layout_errors_are_reported() {
        let src = "struct Params { a: array<f32, 4> }\nfn fill(in: FillIn) -> vec4f { return vec4f(u.a[0]); }";
        let d = compile(KIND_FILL, src).unwrap_err();
        assert!(!d[0].message.is_empty());
    }
}
