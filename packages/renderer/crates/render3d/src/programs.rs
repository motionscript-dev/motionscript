//! User programs on the GPU: what a compiled shader binds ([`Program3D`]), and the buffers and grids a GPU program
//! keeps, with the passes that fill them ([`GpuPrograms`]). A simulation's state at a step is the replay of every step
//! from its start, so it depends only on what the scene says; checkpoints bound how much of that a seek repeats.

use crate::parts::{self, joined, Part};
use crate::kept;
use crate::recipe::Module;
use crate::pace::is_card;
use crate::tree::{Box3, Node, Tree};
use crate::trimmed::{trimmed_later, Modules};
use crate::scene::{GpuProgramDesc, Over, PassDesc, PassInput, ResourceDesc, ResourceRef, ShaderUse};
use std::cell::RefCell;
use foldhash::HashMap;
use std::hash::{Hash, Hasher};
use std::rc::Rc;
use std::sync::Arc;

/// What a program asks of the frame.
pub const USES_COLOR: u32 = 1;
pub const USES_DEPTH: u32 = 2;
pub const USES_MIRROR: u32 = 4;
pub const USES_TIME: u32 = 8;
pub const HAS_VERTEX: u32 = 16;
pub const IS_LIT: u32 = 32;
/// It may leave out some of what it covers.
pub const DISCARDS: u32 = 64;
/// Steps of a material's light it answers for: what the surface sends back of one light, of the light from all around, and of all of it.
pub const RESPONDS: u32 = 128;
pub const BOUNCES: u32 = 256;
pub const RELIGHTS: u32 = 512;
/// What a light gives, and what is left of it in its shadow.
pub const SHINES: u32 = 1024;
pub const SHADES: u32 = 2048;
/// It asks about the scene's lights itself.
pub const READS_LIGHTS: u32 = 4096;
/// Where a layer of a material lies.
pub const MASKS: u32 = 8192;
/// Of each pixel: which way it faces, whose it is and which of its materials shows; and how far it moved.
pub const USES_TOLD: u32 = 16384;
pub const USES_MOTION: u32 = 32768;
/// It sends rays of its own through the scene.
pub const TRACES: u32 = 65536;
/// It passes values on to the passes over the picture; and one of those reads them.
pub const SENDS_DATA: u32 = 131072;
pub const READS_DATA: u32 = 262144;
/// Where a program that does binds what they go through; where rays shade what they met it is with the frame's (mesh/hit.wgsl).
pub const RAYS_AT: u32 = 31;

pub const KIND_SURFACE: u32 = 2;
pub const KIND_SKY: u32 = 3;
pub const KIND_POST: u32 = 4;
pub const KIND_TEXEL: u32 = 5;
pub const KIND_ELEMENT: u32 = 6;
pub const KIND_KERNEL: u32 = 7;
pub const KIND_DRAW: u32 = 8;
pub const KIND_VOLUME: u32 = 9;
pub const KIND_AIR: u32 = 10;
// 11 is a brush.
pub const KIND_LIGHTING: u32 = 12;
pub const KIND_LIGHT: u32 = 13;
pub const KIND_MASK: u32 = 14;
pub const KIND_TONE: u32 = 15;
/// A pass that is no shader: the scene drawn into a grid (`Gpu.scene`).
pub const KIND_SCENE: u32 = 16;

pub const FORMATS: [&str; 4] = ["rgba16float", "r32float", "rgba32float", "rgba8unorm"];

pub fn format_index(name: &str) -> Option<usize> {
    FORMATS.iter().position(|f| *f == name)
}

pub fn texture_format(index: u32) -> wgpu::TextureFormat {
    match index {
        1 => wgpu::TextureFormat::R32Float,
        2 => wgpu::TextureFormat::Rgba32Float,
        3 => wgpu::TextureFormat::Rgba8Unorm,
        _ => wgpu::TextureFormat::Rgba16Float,
    }
}

fn texel_bytes(index: u32) -> u64 {
    [8, 4, 16, 4][index.min(3) as usize]
}

/// What the assembled module binds beside its `Params` (0) and engine block or clock (1).
#[derive(Clone, Debug, PartialEq)]
pub struct Binding {
    pub binding: u32,
    pub kind: BindingKind,
    /// The input it belongs to, by place among the declared ones.
    pub input: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BindingKind {
    Texture { three_d: bool, filterable: bool },
    Sampler { filtering: bool },
    /// Read-only storage.
    Buffer,
    /// Read-write storage (kernels).
    State,
    /// The copy of a state buffer from before this pass.
    Previous,
    /// A write-only storage texture (kernels).
    Store { three_d: bool, format: u32 },
}

/// A storage array's elements: their stride, and their struct's members as (name, offset, components).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct ArrayLayout {
    pub name: String,
    pub stride: u32,
    pub members: Vec<(String, u32, u32)>,
}

/// A compiled shader, as `ms-renderer` hands it over.
#[derive(Clone, Debug, Default)]
pub struct ProgramSource {
    pub kind: u32,
    pub wgsl: String,
    pub bindings: Vec<Binding>,
    /// The declared inputs' names, in order.
    pub inputs: Vec<String>,
    pub params_size: u32,
    pub uses: u32,
    pub compute: Option<String>,
    pub workgroup: [u32; 3],
    pub vertex: Option<String>,
    pub fragment: Option<String>,
    pub arrays: Vec<ArrayLayout>,
}

impl ProgramSource {
    /// What is bound as its uniforms: its `Params`, or for a script that has a clock of its own beside it, that and them as many
    /// times over as it has uses at once (`Uses`).
    pub(crate) fn given(&self) -> u64 {
        match uses_at_once(self.kind) {
            0 => self.params_size.max(16) as u64,
            n => n as u64 * self.each(),
        }
    }

    /// Whether its module reads what the renderer's own materials bind (`hooks::Fragment`).
    pub(crate) fn has_maps(&self) -> bool {
        !matches!(self.kind, KIND_SURFACE | KIND_VOLUME) || self.uses & IS_LIT != 0
    }

    fn each(&self) -> u64 {
        16 + self.params_size.max(16).next_multiple_of(16) as u64
    }

    fn array(&self, name: &str) -> Option<&ArrayLayout> {
        self.arrays.iter().find(|a| a.name == name)
    }
}

/// How many of its uses a script of this `kind` answers for in one draw, each with values and a clock of its own; 0 for one that is
/// drawn with, whose clock is the draw's.
pub fn uses_at_once(kind: u32) -> u32 {
    match kind {
        KIND_LIGHTING => 1,
        KIND_LIGHT => 16,
        KIND_MASK => 8,
        _ => 0,
    }
}

/// Scripts that answer for many things of a scene: each once, with the values of all that have it.
#[derive(Default)]
pub(crate) struct Uses(pub Vec<(ShaderUse, Rc<Program3D>)>);

impl Uses {
    /// Which script `shader` is, and where in it its values are.
    pub fn add(&mut self, shader: &ShaderUse, program: &Rc<Program3D>) -> (usize, usize) {
        let each = program.source.each() as usize / 4;
        let mut words = shader.params.clone();
        words.resize(each, 0);
        let most = uses_at_once(program.source.kind) as usize * each;
        for (i, (there, _)) in self.0.iter_mut().enumerate() {
            if there.program != shader.program || there.textures != shader.textures || there.buffers != shader.buffers {
                continue;
            }
            if let Some(at) = there.params.chunks(each).position(|given| given == words) {
                return (i, at);
            }
            if there.params.len() < most {
                there.params.extend(words);
                return (i, there.params.len() / each - 1);
            }
        }
        self.0.push((ShaderUse { params: words, ..shader.clone() }, program.clone()));
        (self.0.len() - 1, 0)
    }
}

/// A pipeline, or why there is none.
pub(crate) type Made = Result<wgpu::RenderPipeline, String>;

/// A shader on one device: its module, the layout of its inputs, and the pipelines made from it.
pub struct Program3D {
    pub source: ProgramSource,
    modules: Modules,
    /// `Params` and the engine block, then the inputs.
    pub layout: wgpu::BindGroupLayout,
    compute: RefCell<Option<Rc<wgpu::ComputePipeline>>>,
    /// Render pipelines by the renderer's own key (its `u64`).
    pipelines: RefCell<HashMap<u64, Made>>,
    /// What scripts past its first bind, in the order it was made with them.
    pub(crate) parts: Vec<Part>,
    /// It with other scripts, by which; they are kept with it, so that none of another takes the place of one that is gone.
    with: RefCell<Vec<(Vec<Rc<Program3D>>, Rc<Program3D>)>>,
}

/// The programs a device's scenes draw with, by the id the host gave them.
pub type Programs3D = HashMap<u32, Rc<Program3D>>;

/// A module of the materials'. Natively wgpu counts the turns of every loop, lest one never ends: over a third of what FXC takes to
/// compile a surface in the light of a soft box.
/// Naga's own complaint where `wgsl` isn't sound: a compute pass' text is otherwise only read when its pipeline is made.
#[cfg(test)]
pub(crate) fn validated(wgsl: &str) {
    let module = wgpu::naga::front::wgsl::parse_str(wgsl).unwrap_or_else(|e| panic!("{}", e.emit_to_string(wgsl)));
    let mut validator = wgpu::naga::valid::Validator::new(wgpu::naga::valid::ValidationFlags::all(), wgpu::naga::valid::Capabilities::empty());
    validator.validate(&module).unwrap_or_else(|e| panic!("{}", e.emit_to_string(wgsl)));
}

/// A module of the materials'. Natively wgpu counts the turns of every loop, lest one never ends: over a third of what FXC takes to
/// compile a surface in the light of a soft box.
pub(crate) fn module_of(device: &wgpu::Device, label: &str, wgsl: std::borrow::Cow<'_, str>) -> wgpu::ShaderModule {
    let checks = wgpu::ShaderRuntimeChecks { force_loop_bounding: false, ..wgpu::ShaderRuntimeChecks::checked() };
    // SAFETY: every loop ends. The renderer's own do, and an author's are on a budget (`guard_loops` in `user_shader.rs`).
    unsafe { device.create_shader_module_trusted(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(wgsl) }, checks) }
}

impl Program3D {
    pub fn new(device: &wgpu::Device, source: ProgramSource) -> Program3D {
        Program3D::of(device, source, Vec::new())
    }

    /// It with `rest` in it, too (`parts.rs`).
    pub(crate) fn with(self: &Rc<Program3D>, device: &wgpu::Device, rest: Vec<Rc<Program3D>>) -> Rc<Program3D> {
        if rest.is_empty() {
            return self.clone();
        }
        let same = |others: &[Rc<Program3D>]| others.len() == rest.len() && others.iter().zip(&rest).all(|(a, b)| Rc::ptr_eq(a, b));
        if let Some((_, made)) = self.with.borrow().iter().find(|(others, _)| same(others)) {
            return made.clone();
        }
        let (source, parts) = joined(&self.source, &rest.iter().map(|r| &r.source).collect::<Vec<_>>());
        let made = Rc::new(Program3D::of(device, source, parts));
        self.with.borrow_mut().push((rest, made.clone()));
        made
    }

    fn of(device: &wgpu::Device, mut source: ProgramSource, parts: Vec<Part>) -> Program3D {
        let traces = source.uses & TRACES != 0;
        if traces {
            source.wgsl = source.wgsl.replacen("@group(0) @binding(12) var<storage, read> ms_ray_world:", &format!("@group(3) @binding({RAYS_AT}) var<storage, read> ms_ray_world:"), 1);
        }
        let compute = matches!(source.kind, KIND_TEXEL | KIND_ELEMENT | KIND_KERNEL);
        let visibility = if compute { wgpu::ShaderStages::COMPUTE } else { wgpu::ShaderStages::VERTEX_FRAGMENT };
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry { binding, visibility, ty, count: None };
        let uniform = |binding| {
            entry(binding, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: true, min_binding_size: None })
        };
        let storage = |binding, read_only| {
            entry(binding, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None })
        };
        let mut entries = vec![uniform(0), uniform(1)];
        match source.kind {
            KIND_TEXEL => entries.push(entry(
                2,
                wgpu::BindingType::StorageTexture {
                    access: wgpu::StorageTextureAccess::WriteOnly,
                    format: wgpu::TextureFormat::Rgba16Float,
                    view_dimension: wgpu::TextureViewDimension::D2,
                },
            )),
            KIND_ELEMENT => entries.push(storage(2, false)),
            // Instances in sorted order (`g3.particles`).
            KIND_SURFACE | KIND_VOLUME | KIND_POST | KIND_AIR | KIND_LIGHTING | KIND_LIGHT | KIND_MASK => entries.push(storage(30, true)),
            _ => {}
        }
        if traces {
            entries.push(wgpu::BindGroupLayoutEntry { visibility: wgpu::ShaderStages::FRAGMENT, ..storage(RAYS_AT, true) });
        }
        for part in &parts {
            entries.push(entry(part.params, wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }));
        }
        for b in source.bindings.iter().chain(parts.iter().flat_map(|p| &p.bindings)) {
            entries.push(match b.kind {
                BindingKind::Texture { three_d, filterable } => entry(
                    b.binding,
                    wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable },
                        view_dimension: if three_d { wgpu::TextureViewDimension::D3 } else { wgpu::TextureViewDimension::D2 },
                        multisampled: false,
                    },
                ),
                BindingKind::Sampler { filtering } => entry(
                    b.binding,
                    wgpu::BindingType::Sampler(if filtering { wgpu::SamplerBindingType::Filtering } else { wgpu::SamplerBindingType::NonFiltering }),
                ),
                BindingKind::Buffer | BindingKind::Previous => storage(b.binding, true),
                BindingKind::State => storage(b.binding, false),
                BindingKind::Store { three_d, format } => entry(
                    b.binding,
                    wgpu::BindingType::StorageTexture {
                        access: wgpu::StorageTextureAccess::WriteOnly,
                        format: texture_format(format),
                        view_dimension: if three_d { wgpu::TextureViewDimension::D3 } else { wgpu::TextureViewDimension::D2 },
                    },
                ),
            });
        }
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("user-3d"), entries: &entries });
        let made = Program3D { source, modules: Default::default(), layout, compute: RefCell::new(None), pipelines: Default::default(), parts, with: Default::default() };
        // Whole, so that what the GPU says of any of it is heard here. A page has asked for that itself (`user-shaders.ts`).
        if !cfg!(target_arch = "wasm32") {
            made.module(&[], &[]);
        }
        made
    }

    /// What `entries` take of its module with its switches as `told` has them; all of it where there are none.
    pub(crate) fn module(&self, told: &[(&str, bool)], entries: &[&str]) -> Arc<Module> {
        self.modules.get(told, entries, || {
            let wgsl = self.source.wgsl.clone();
            let answered = parts::told(self.source.uses).map(|(name, on)| (format!("ms_{name}"), on));
            let told: Vec<(&str, bool)> = told.iter().copied().chain(answered.iter().map(|(name, on)| (name.as_str(), *on))).collect();
            let left = trimmed_later(&told, entries, move || wgsl);
            Module::of("user-3d", move || {
                let wgsl = left();
                // Naga works a stage's overrides out itself natively, and loses what a call is given when a constant behind a `let` is
                // part of it (`InvalidCall … NotInScope`).
                if !cfg!(target_arch = "wasm32") && !wgsl.contains("@id(") { without_overrides(&wgsl) } else { wgsl }
            })
        })
    }

    /// Whether a stage has room for its textures beside `others`.
    pub(crate) fn fits(&self, device: &wgpu::Device, others: u32) -> Result<(), String> {
        let all = self.source.bindings.iter().chain(self.parts.iter().flat_map(|p| &p.bindings));
        let own = all.filter(|b| matches!(b.kind, BindingKind::Texture { .. })).count() as u32;
        let most = device.limits().max_sampled_textures_per_shader_stage;
        if own + others <= most {
            return Ok(());
        }
        Err(format!("the shaders of a material read {own} textures, and beside its own pictures and the frame's there is room for {} here: read fewer, or put some together in one", most.saturating_sub(others)))
    }

    /// The same of its buffers, `hit`: where rays shade what they met.
    pub(crate) fn has_room(&self, device: &wgpu::Device, hit: bool) -> Result<(), String> {
        let all = self.source.bindings.iter().chain(self.parts.iter().flat_map(|p| &p.bindings));
        let own = all.filter(|b| b.kind == BindingKind::Buffer).count() as u32;
        // The draw's three and the order of its copies; the world and the hits.
        let ours = 4 + if hit { 2 } else { 0 } + self.uses(TRACES) as u32;
        let room = device.limits().max_storage_buffers_per_shader_stage.saturating_sub(ours);
        if own <= room {
            return Ok(());
        }
        let left = if hit { ", so rays that show or light what they meet don't know it" } else { "" };
        Err(format!("the shaders of a material read {own} buffers, and beside the renderer's own there is room for {room} here{left}: read fewer, or put some together in one"))
    }

    /// The pipeline kept under `key`, made on first use.
    fn pipeline(&self, device: &wgpu::Device, key: u64, make: impl FnOnce() -> wgpu::RenderPipeline) -> Made {
        self.kept(key).unwrap_or_else(|| {
            let made = crate::recipe::checked(device, make).map_err(|why| self.refusal(&why));
            self.keep(key, made.clone());
            made
        })
    }

    pub(crate) fn kept(&self, key: u64) -> Option<Made> {
        self.pipelines.borrow().get(&key).cloned()
    }

    pub(crate) fn keep(&self, key: u64, made: Made) {
        self.pipelines.borrow_mut().insert(key, made);
    }

    pub(crate) fn refusal(&self, why: &str) -> String {
        let kind = match self.source.kind {
            KIND_SKY => "sky",
            KIND_POST => "post",
            KIND_DRAW => "draw",
            KIND_VOLUME => "volume",
            KIND_AIR => "air",
            KIND_LIGHTING => "lighting",
            KIND_LIGHT => "light",
            KIND_MASK => "mask",
            KIND_TONE => "tone",
            _ => "surface",
        };
        let why = why.split_whitespace().collect::<Vec<_>>().join(" ");
        format!("a {kind} shader passes every check and yet the GPU refuses it, so what it draws is left out: take parts of it away to find the one it can't make. It says: {why}")
    }

    /// How many pipelines scenes are drawn with.
    pub fn compiled(&self) -> usize {
        self.pipelines.borrow().len()
    }

    /// Whether numbers are all it is given: what it binds is the same in every frame.
    pub(crate) fn is_bare(&self) -> bool {
        self.source.bindings.is_empty() && self.parts.is_empty() && !self.uses(TRACES)
    }

    pub fn uses(&self, bit: u32) -> bool {
        self.source.uses & bit != 0
    }

    fn compute_pipeline(&self, device: &wgpu::Device) -> Rc<wgpu::ComputePipeline> {
        let module = self.module(&[], &[]);
        self.compute
            .borrow_mut()
            .get_or_insert_with(|| {
                let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                    label: Some("user-compute"),
                    bind_group_layouts: &[Some(&self.layout)],
                    immediate_size: 0,
                });
                Rc::new(kept::works(device, module.told(), wgpu::ComputePipelineDescriptor {
                    label: Some("user-compute"),
                    layout: Some(&layout),
                    module: module.get(device),
                    entry_point: Some(self.source.compute.as_deref().unwrap_or("ms_main")),
                    compilation_options: Default::default(),
                    cache: None,
                }))
            })
            .clone()
    }

    /// Makes what can be made before a frame needs it, so a program the GPU refuses fails here.
    pub fn build(&self, device: &wgpu::Device) {
        if matches!(self.source.kind, KIND_TEXEL | KIND_ELEMENT | KIND_KERNEL) {
            self.compute_pipeline(device);
        }
    }
}

/// `wgsl` with each override the constant it says itself. One that has to be told is on, for the look at a source before it is drawn with.
fn without_overrides(wgsl: &str) -> String {
    let mut parts = wgsl.split("override ");
    let mut out = parts.next().unwrap_or("").to_string();
    for part in parts {
        out.push_str(if out.ends_with(|c: char| c.is_alphanumeric() || c == '_') { "override " } else { "const " });
        match part.split_once(';') {
            Some((name, rest)) if name.ends_with(": bool") => out.push_str(&format!("{name} = true;{rest}")),
            _ => out.push_str(part),
        }
    }
    out
}

/// Sampler for a sampler key (wrap, filters, anisotropy), as the renderer's maps use.
pub type SamplerOf<'a> = &'a dyn Fn(u8) -> wgpu::Sampler;

/// A resource as a pass or a material binds it.
pub enum Bound {
    Buffer(wgpu::Buffer),
    Texture(wgpu::TextureView),
}

struct Grid {
    size: [u32; 3],
    three_d: bool,
    format: u32,
    levels: u32,
    textures: [wgpu::Texture; 2],
    /// The one that reads; the other is written by passes that do both.
    current: usize,
}

enum Resource {
    Buffer { buffer: wgpu::Buffer, previous: Option<wgpu::Buffer>, count: u32, stride: u32 },
    Grid(Grid),
}

struct Checkpoint {
    step: u32,
    buffers: Vec<wgpu::Buffer>,
    textures: Vec<wgpu::Texture>,
    bytes: u64,
}

struct State {
    desc: GpuProgramDesc,
    resources: Vec<Resource>,
    checkpoints: Vec<Checkpoint>,
    /// Steps taken, `None` before the first.
    done: Option<u32>,
    used: u64,
    /// Filled at least once (a program with no time needs no more).
    fresh: bool,
}

const ALIGN: u64 = 256;
/// Steps in one submission: a long catch-up must not outlast the driver's watchdog.
const STEPS_PER_SUBMIT: u32 = 16;
/// Dispatches in one submission, past which it is split.
const PASSES_PER_SUBMIT: u32 = 256;
/// Kernel runs that ask about surfaces in one submission, on a card of its own and on a GPU in a processor, which takes a second for
/// 2^17 where they are far off. One that is kept for seconds is taken away by the system.
const ASKED_PER_SUBMIT: [u64; 2] = [1 << 19, 1 << 16];
/// What one simulation's checkpoints may hold.
const CHECKPOINT_BUDGET: u64 = 256 << 20;
/// Invocations one dispatch may run: a kernel over more is refused, not left to hang the GPU.
pub const MAX_INVOCATIONS: u64 = 1 << 28;

/// A surface kernels ask about: one buffer of a head, a tree and its triangles (`asked_surface.part.txt`).
struct Asked {
    buffer: wgpu::Buffer,
    tree: Rc<Tree>,
    /// Of the triangles the tree is over.
    named: u64,
    used: u64,
}

/// The same for the same triangles in the same places.
pub(crate) fn corners_key(corners: impl Iterator<Item = [f32; 3]>) -> u64 {
    let mut h = std::hash::DefaultHasher::new();
    for c in corners {
        // -0 is 0.
        c.map(|v| (v + 0.0).to_bits()).hash(&mut h);
    }
    h.finish()
}

impl Asked {
    /// `words`: four for each corner, its place and its normal. `None` where the GPU can't take as many.
    fn new(device: &wgpu::Device, queue: &wgpu::Queue, words: &[u32]) -> Option<Asked> {
        let corners: Vec<[u32; 4]> = words.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
        let place = |c: &[u32; 4]| [0, 1, 2].map(|k| f32::from_bits(c[k]));
        let mut far = 0.0f32;
        let boxes: Vec<Box3> = corners
            .chunks_exact(3)
            .map(|t| {
                let [a, b, c] = [0, 1, 2].map(|k| glam::Vec3::from(place(&t[k])));
                let (lo, hi) = (a.min(b).min(c), a.max(b).max(c));
                far = far.max(lo.abs().max(hi.abs()).max_element());
                (lo, hi)
            })
            .collect();
        let limits = device.limits();
        let takes = (limits.max_storage_buffer_binding_size as u64).min(limits.max_buffer_size);
        if (1 + boxes.len() as u64 * 3) * 16 > takes {
            return None;
        }
        let tree = Tree::build(&boxes, 4);
        let first = 1 + tree.nodes.len() as u32 * 4;
        let mut all: Vec<[u32; 4]> = Vec::with_capacity(first as usize + corners.len());
        all.push([if boxes.is_empty() { 0 } else { tree.nodes.len() as u32 }, first, far.to_bits(), 0]);
        all.extend_from_slice(bytemuck::cast_slice::<Node, [u32; 4]>(&tree.nodes));
        for i in &tree.order {
            all.extend_from_slice(&corners[*i as usize * 3..*i as usize * 3 + 3]);
        }
        let size = all.len() as u64 * 16;
        if size > takes {
            return None;
        }
        let buffer = create_buffer(device, "user-surface", size, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
        queue.write_buffer(&buffer, 0, bytemuck::cast_slice(&all));
        Some(Asked { buffer, named: corners_key(corners.iter().map(place)), tree: Rc::new(tree), used: 0 })
    }
}

/// The GPU programs of one scene.
#[derive(Default)]
pub struct GpuPrograms {
    surfaces: HashMap<u32, Asked>,
    /// Those too large for this GPU, by how many triangles they have.
    refused: HashMap<u32, usize>,
    /// What is bound for a surface that isn't there.
    no_surface: Option<wgpu::Buffer>,
    states: HashMap<u32, State>,
    frame: u64,
    /// What went wrong this frame, for the host.
    pub issues: Vec<String>,
}

fn create_buffer(device: &wgpu::Device, label: &str, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size: size.max(4).div_ceil(4) * 4, usage, mapped_at_creation: false })
}

fn extent(g: &Grid) -> wgpu::Extent3d {
    wgpu::Extent3d { width: g.size[0], height: g.size[1], depth_or_array_layers: g.size[2] }
}

impl Grid {
    fn view(&self, which: usize, level: Option<u32>) -> wgpu::TextureView {
        self.textures[which].create_view(&wgpu::TextureViewDescriptor {
            base_mip_level: level.unwrap_or(0),
            mip_level_count: level.map(|_| 1),
            ..Default::default()
        })
    }
}

impl GpuPrograms {
    /// The resource a ref names, as it stands.
    pub fn bound(&self, at: ResourceRef) -> Option<Bound> {
        match self.states.get(&at.program)?.resources.get(at.resource as usize)? {
            Resource::Buffer { buffer, .. } => Some(Bound::Buffer(buffer.clone())),
            Resource::Grid(g) => Some(Bound::Texture(g.view(g.current, None))),
        }
    }

    pub fn buffer(&self, at: ResourceRef) -> Option<(wgpu::Buffer, u32, u32)> {
        match self.states.get(&at.program)?.resources.get(at.resource as usize)? {
            Resource::Buffer { buffer, count, stride, .. } => Some((buffer.clone(), *count, *stride)),
            Resource::Grid(_) => None,
        }
    }

    /// Where a buffer's elements keep `member`, from the shader that declared it.
    pub fn member(&self, programs: &Programs3D, at: ResourceRef, member: &str) -> Option<(u32, u32)> {
        let state = self.states.get(&at.program)?;
        for pass in state.desc.passes.iter().chain(&state.desc.init) {
            let Some(p) = programs.get(&pass.program) else { continue };
            for (i, input) in pass.inputs.iter().enumerate() {
                if *input == PassInput::Own(at.resource) {
                    let name = p.source.inputs.get(i).map(String::as_str).unwrap_or("");
                    let found = p.source.array(name).and_then(|a| a.members.iter().find(|m| m.0 == member));
                    if let Some(m) = found {
                        return Some((m.1, m.2));
                    }
                }
            }
            if pass.kind == KIND_ELEMENT && pass.over == Over::Resource(at.resource) {
                if let Some(m) = p.source.array("ms_out").and_then(|a| a.members.iter().find(|m| m.0 == member)) {
                    return Some((m.1, m.2));
                }
            }
        }
        None
    }

    /// Before a frame's programs run.
    pub(crate) fn begin(&mut self) {
        self.frame += 1;
        self.issues.clear();
    }

    /// Has the surfaces a frame brings, before any program runs.
    pub(crate) fn take_surfaces(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, scene: &crate::scene::Scene) {
        for (id, words) in &scene.surfaces {
            match Asked::new(device, queue, words) {
                Some(asked) => {
                    self.surfaces.insert(*id, asked);
                }
                None => {
                    self.refused.insert(*id, words.len() / 12);
                }
            }
        }
        let mut uses: Vec<u32> = scene.programs.iter().flat_map(|p| &p.surfaces).filter_map(|u| u.id).collect();
        uses.sort_unstable();
        uses.dedup();
        self.refused.retain(|id, _| uses.binary_search(id).is_ok());
        for id in uses {
            if let Some(n) = self.refused.get(&id) {
                let most = device.limits().max_storage_buffer_binding_size >> 20;
                self.issues.push(format!("a surface of {n} triangles is more than this GPU lets a program read ({most} MB), so what asks about it finds nothing: give the program a simpler geometry as the surface"));
            }
            if let Some(asked) = self.surfaces.get_mut(&id) {
                asked.used = self.frame;
            }
        }
        if self.no_surface.is_none() && scene.programs.iter().any(|p| !p.surfaces.is_empty()) {
            self.no_surface = Some(create_buffer(device, "user-no-surface", 32, wgpu::BufferUsages::STORAGE));
        }
    }

    /// The tree over the same triangles as `corners` gives, if a program asks about them.
    pub(crate) fn tree_over(&self, corners: impl Iterator<Item = [f32; 3]>) -> Option<Rc<Tree>> {
        if self.surfaces.is_empty() {
            return None;
        }
        let named = corners_key(corners);
        self.surfaces.values().find(|s| s.named == named).map(|s| s.tree.clone())
    }

    /// Has a program's state there for `desc`; says whether it can run.
    pub(crate) fn ensure(&mut self, with: &With, desc: &GpuProgramDesc) -> bool {
        // Every shader of it must be ready, or none of it runs: a half-run program would show a state that never was.
        if desc.init.iter().chain(&desc.passes).any(|p| p.kind != KIND_SCENE && !with.programs.contains_key(&p.program)) {
            if let Some(s) = self.states.get_mut(&desc.slot) {
                s.used = self.frame;
            }
            return false;
        }
        let keep = self.states.get(&desc.slot).is_some_and(|s| s.desc.resources.len() == desc.resources.len() && same_structure(&s.desc, desc));
        if !keep {
            if let Some(old) = self.states.remove(&desc.slot) {
                old.destroy();
            }
            match State::new(with.device, with.queue, with.programs, desc) {
                Ok(s) => {
                    self.states.insert(desc.slot, s);
                }
                Err(e) => {
                    self.issues.push(e);
                    return false;
                }
            }
        }
        self.states.get_mut(&desc.slot).unwrap().used = self.frame;
        true
    }

    /// Brings a program that is there ([`ensure`](Self::ensure)) to what `desc` asks, or runs only some of its `passes`. Submits its
    /// own work.
    pub(crate) fn run(&mut self, with: &With, desc: &GpuProgramDesc, passes: Option<&[PassDesc]>) {
        let Some(mut state) = self.states.remove(&desc.slot) else { return };
        let ctx = Run { with, others: self };
        let result = match passes {
            None => state.advance(&ctx, desc),
            Some(passes) => {
                let mut recorder = Recorder::new(&ctx);
                let done = state.record(&ctx, &mut recorder, passes, desc, 0);
                recorder.submit();
                state.desc = desc.clone();
                done
            }
        };
        if let Err(e) = result {
            self.issues.push(e);
        }
        self.states.insert(desc.slot, state);
    }

    /// The grid a pass of the program in `slot` draws the scene into, and how large it is.
    pub(crate) fn drawn_into(&self, slot: u32, pass: &PassDesc) -> Option<(wgpu::TextureView, (u32, u32))> {
        let Over::Resource(i) = pass.over else { return None };
        match self.states.get(&slot)?.resources.get(i as usize)? {
            Resource::Grid(g) if !g.three_d => Some((g.view(g.current, Some(0)), (g.size[0], g.size[1]))),
            _ => None,
        }
    }

    /// Drops what the frame's programs no longer have.
    pub(crate) fn end(&mut self) {
        let frame = self.frame;
        let gone: Vec<u32> = self.states.iter().filter(|(_, s)| s.used != frame).map(|(k, _)| *k).collect();
        for k in gone {
            self.states.remove(&k).unwrap().destroy();
        }
        self.surfaces.retain(|_, s| {
            let kept = s.used == frame;
            if !kept {
                s.buffer.destroy();
            }
            kept
        });
    }

    pub fn destroy(&mut self) {
        for (_, s) in self.states.drain() {
            s.destroy();
        }
        self.surfaces.drain().for_each(|(_, s)| s.buffer.destroy());
    }
}

/// Whether two descriptions keep the same resources and passes: everything but time, parameters and the target step.
fn same_structure(a: &GpuProgramDesc, b: &GpuProgramDesc) -> bool {
    let passes = |x: &[PassDesc], y: &[PassDesc]| {
        x.len() == y.len()
            && x.iter().zip(y).all(|(p, q)| p.kind == q.kind && p.program == q.program && p.over == q.over && p.repeat == q.repeat && p.inputs == q.inputs && p.draw == q.draw && p.scene.is_some() == q.scene.is_some())
    };
    // A program that only depends on its time is worked out anew where a surface is another; what was simulated has to go.
    let surfaces = a.surfaces.len() == b.surfaces.len() && (a.step <= 0.0 || a.surfaces.iter().zip(&b.surfaces).all(|(x, y)| x.id == y.id));
    surfaces && a.resources == b.resources && a.textures == b.textures && a.buffers == b.buffers && a.step == b.step && a.checkpoint == b.checkpoint && a.seed == b.seed && passes(&a.init, &b.init) && passes(&a.passes, &b.passes)
}

/// What programs run with of the renderer's.
pub(crate) struct With<'a> {
    pub(crate) device: &'a wgpu::Device,
    pub(crate) queue: &'a wgpu::Queue,
    pub(crate) programs: &'a Programs3D,
    pub(crate) maps: &'a dyn Fn(u32) -> Option<wgpu::TextureView>,
    pub(crate) sampler: SamplerOf<'a>,
    pub(crate) white: &'a wgpu::TextureView,
    pub(crate) mips: &'a dyn Fn(&wgpu::Texture, &mut wgpu::CommandEncoder),
}

struct Run<'a> {
    with: &'a With<'a>,
    others: &'a GpuPrograms,
}

impl<'a> std::ops::Deref for Run<'a> {
    type Target = With<'a>;

    fn deref(&self) -> &With<'a> {
        self.with
    }
}

impl State {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue, programs: &Programs3D, desc: &GpuProgramDesc) -> Result<State, String> {
        let mut resources = Vec::with_capacity(desc.resources.len());
        let limits = device.limits();
        for (i, r) in desc.resources.iter().enumerate() {
            resources.push(match r {
                ResourceDesc::Buffer { count, init } => {
                    let stride = stride_of(programs, desc, i as u32).ok_or_else(|| format!("a GPU buffer ({i}) is used by no pass, so its elements have no size"))?;
                    let size = *count as u64 * stride as u64;
                    if size > limits.max_storage_buffer_binding_size as u64 || size > limits.max_buffer_size {
                        return Err(format!("a GPU buffer of {count} elements is {} MB; this GPU takes {} MB", size >> 20, (limits.max_storage_buffer_binding_size as u64) >> 20));
                    }
                    let usage = wgpu::BufferUsages::STORAGE
                        | wgpu::BufferUsages::COPY_SRC
                        | wgpu::BufferUsages::COPY_DST
                        | wgpu::BufferUsages::VERTEX
                        | wgpu::BufferUsages::INDEX
                        | wgpu::BufferUsages::INDIRECT;
                    let buffer = create_buffer(device, "user-buffer", size, usage);
                    if !init.is_empty() {
                        let n = (init.len() * 4).min(size as usize);
                        queue.write_buffer(&buffer, 0, &bytemuck::cast_slice::<u32, u8>(init)[..n / 4 * 4]);
                    }
                    let previous = desc.passes.iter().chain(&desc.init).any(|p| reads_previous(programs, p, i as u32));
                    Resource::Buffer { buffer, previous: previous.then(|| create_buffer(device, "user-previous", size, usage)), count: *count, stride }
                }
                ResourceDesc::Grid { size, three_d, format } => {
                    let texel = desc.passes.iter().chain(&desc.init).any(|p| p.kind == KIND_TEXEL && p.over == Over::Resource(i as u32));
                    let max = if *three_d { limits.max_texture_dimension_3d } else { limits.max_texture_dimension_2d };
                    if size.iter().any(|s| *s == 0 || *s > max) {
                        return Err(format!("a grid of {}x{}x{} is out of this GPU's range (1 to {max})", size[0], size[1], size[2]));
                    }
                    let levels = if texel && !three_d { 32 - size[0].max(size[1]).leading_zeros() } else { 1 };
                    let drawn = desc.passes.iter().chain(&desc.init).any(|p| p.scene.is_some() && p.over == Over::Resource(i as u32) || p.draw.as_ref().is_some_and(|d| d.targets.contains(&(i as u32))));
                    let make = |label| {
                        device.create_texture(&wgpu::TextureDescriptor {
                            label: Some(label),
                            size: wgpu::Extent3d { width: size[0], height: size[1], depth_or_array_layers: size[2] },
                            mip_level_count: levels,
                            sample_count: 1,
                            dimension: if *three_d { wgpu::TextureDimension::D3 } else { wgpu::TextureDimension::D2 },
                            format: texture_format(*format),
                            usage: wgpu::TextureUsages::TEXTURE_BINDING
                                | wgpu::TextureUsages::STORAGE_BINDING
                                | wgpu::TextureUsages::COPY_SRC
                                | wgpu::TextureUsages::COPY_DST
                                | if levels > 1 || drawn { wgpu::TextureUsages::RENDER_ATTACHMENT } else { wgpu::TextureUsages::empty() },
                            view_formats: &[],
                        })
                    };
                    Resource::Grid(Grid { size: *size, three_d: *three_d, format: *format, levels, textures: [make("user-grid-a"), make("user-grid-b")], current: 0 })
                }
            });
        }
        Ok(State { desc: desc.clone(), resources, checkpoints: Vec::new(), done: None, used: 0, fresh: false })
    }

    fn destroy(self) {
        for r in &self.resources {
            match r {
                Resource::Buffer { buffer, previous, .. } => {
                    buffer.destroy();
                    if let Some(p) = previous {
                        p.destroy();
                    }
                }
                Resource::Grid(g) => g.textures.iter().for_each(wgpu::Texture::destroy),
            }
        }
        for c in &self.checkpoints {
            c.destroy();
        }
    }

    fn advance(&mut self, run: &Run, desc: &GpuProgramDesc) -> Result<(), String> {
        if desc.step <= 0.0 {
            let timed = desc.passes.iter().any(|p| run.programs.get(&p.program).is_some_and(|q| q.uses(USES_TIME)));
            let same = self.fresh
                && (!timed || self.desc.time == desc.time)
                && self.desc.passes.iter().zip(&desc.passes).all(|(a, b)| a.params == b.params)
                && self.desc.surfaces == desc.surfaces
                && desc.textures.is_empty()
                && desc.buffers.is_empty();
            if !same {
                let mut recorder = Recorder::new(run);
                if !self.fresh {
                    self.record(run, &mut recorder, &desc.init, desc, 0)?;
                }
                self.record(run, &mut recorder, &desc.passes, desc, 0)?;
                recorder.submit();
                self.fresh = true;
            }
            self.desc = desc.clone();
            return Ok(());
        }

        // The parameters every step had: what was stepped under different ones is gone from there on.
        let history = |d: &GpuProgramDesc, k: u32| -> (Vec<Vec<u32>>, Vec<[u32; 12]>) { (d.passes.iter().map(|p| row(&p.params, k).clone()).collect(), d.surfaces.iter().map(|s| s.place(k)).collect()) };
        if let Some(done) = self.done {
            let varies = desc.passes.iter().chain(&self.desc.passes).any(|p| p.params.len() > 1) || desc.surfaces.iter().chain(&self.desc.surfaces).any(|s| s.places.len() > 1);
            let from = if varies { (0..done).find(|k| history(&self.desc, *k) != history(desc, *k)) } else { (history(&self.desc, 0) != history(desc, 0)).then_some(0) };
            if let Some(k) = from {
                self.checkpoints.retain(|c| {
                    if c.step <= k {
                        return true;
                    }
                    c.destroy();
                    false
                });
                if done > k {
                    self.done = None;
                }
            }
        }
        let mut recorder = Recorder::new(run);
        if self.done.is_none_or(|d| d > desc.target) {
            match self.checkpoints.iter().filter(|c| c.step <= desc.target).max_by_key(|c| c.step) {
                Some(c) => {
                    self.restore_from(c.step, &mut recorder);
                    self.done = Some(self.checkpoints.iter().filter(|c| c.step <= desc.target).map(|c| c.step).max().unwrap());
                }
                None => {
                    self.clear(run, &mut recorder);
                    self.record(run, &mut recorder, &desc.init, desc, 0)?;
                    self.done = Some(0);
                    self.save(run, &mut recorder, 0);
                }
            }
        }
        let mut done = self.done.unwrap();
        let mut steps = 0;
        while done < desc.target {
            self.record(run, &mut recorder, &desc.passes, desc, done)?;
            done += 1;
            steps += 1;
            if desc.checkpoint > 0 && done % desc.checkpoint == 0 && !self.checkpoints.iter().any(|c| c.step == done) {
                self.save(run, &mut recorder, done);
            }
            if steps % STEPS_PER_SUBMIT == 0 || recorder.passes > PASSES_PER_SUBMIT {
                recorder.submit_and_restart();
            }
        }
        recorder.submit();
        self.done = Some(done);
        self.desc = desc.clone();
        self.fresh = true;
        Ok(())
    }

    /// Every resource back to nothing (a buffer's `init` aside), so a replay starts where the first run did.
    fn clear(&mut self, run: &Run, rec: &mut Recorder) {
        for (r, d) in self.resources.iter_mut().zip(&self.desc.resources) {
            match (r, d) {
                (Resource::Buffer { buffer, .. }, ResourceDesc::Buffer { init, .. }) => {
                    rec.enc().clear_buffer(buffer, 0, None);
                    if !init.is_empty() {
                        let bytes: &[u8] = bytemuck::cast_slice(init);
                        let n = bytes.len().min(buffer.size() as usize);
                        let staged = create_buffer(run.device, "user-init", n as u64, wgpu::BufferUsages::COPY_SRC | wgpu::BufferUsages::COPY_DST);
                        run.queue.write_buffer(&staged, 0, &bytes[..n]);
                        rec.enc().copy_buffer_to_buffer(&staged, 0, buffer, 0, Some(n as u64));
                    }
                }
                (Resource::Grid(g), _) => {
                    g.current = 0;
                    // A cleared texture has no copy of its own to clear from: zeroed rows do it.
                    let row = (g.size[0] as u64 * texel_bytes(g.format)).div_ceil(ALIGN) * ALIGN;
                    let zero = create_buffer(run.device, "user-zero", row * g.size[1] as u64 * g.size[2] as u64, wgpu::BufferUsages::COPY_SRC | wgpu::BufferUsages::COPY_DST);
                    for t in &g.textures {
                        rec.enc().copy_buffer_to_texture(
                            wgpu::TexelCopyBufferInfo {
                                buffer: &zero,
                                layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row as u32), rows_per_image: Some(g.size[1]) },
                            },
                            t.as_image_copy(),
                            extent(g),
                        );
                    }
                    rec.keep(zero);
                }
                _ => {}
            }
        }
    }

    fn save(&mut self, run: &Run, rec: &mut Recorder, step: u32) {
        let mut c = Checkpoint { step, buffers: Vec::new(), textures: Vec::new(), bytes: 0 };
        for r in &self.resources {
            match r {
                Resource::Buffer { buffer, .. } => {
                    let copy = create_buffer(run.device, "user-checkpoint", buffer.size(), wgpu::BufferUsages::COPY_SRC | wgpu::BufferUsages::COPY_DST);
                    rec.enc().copy_buffer_to_buffer(buffer, 0, &copy, 0, None);
                    c.bytes += buffer.size();
                    c.buffers.push(copy);
                }
                Resource::Grid(g) => {
                    let copy = run.device.create_texture(&wgpu::TextureDescriptor {
                        label: Some("user-checkpoint"),
                        size: extent(g),
                        mip_level_count: 1,
                        sample_count: 1,
                        dimension: if g.three_d { wgpu::TextureDimension::D3 } else { wgpu::TextureDimension::D2 },
                        format: texture_format(g.format),
                        usage: wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST,
                        view_formats: &[],
                    });
                    rec.enc().copy_texture_to_texture(g.textures[g.current].as_image_copy(), copy.as_image_copy(), extent(g));
                    c.bytes += g.size.iter().map(|s| *s as u64).product::<u64>() * texel_bytes(g.format);
                    c.textures.push(copy);
                }
            }
        }
        self.checkpoints.push(c);
        // Over budget: drop every other one but the first, so what stays is spread over the run.
        while self.checkpoints.len() > 2 && self.checkpoints.iter().map(|c| c.bytes).sum::<u64>() > CHECKPOINT_BUDGET {
            let mut i = 0;
            self.checkpoints.retain(|c| {
                let keep = i % 2 == 0;
                i += 1;
                if !keep {
                    c.retire();
                }
                keep
            });
        }
    }

    fn restore_from(&mut self, step: u32, rec: &mut Recorder) {
        let Some(c) = self.checkpoints.iter().find(|c| c.step == step) else { return };
        let (mut b, mut t) = (0, 0);
        for r in &mut self.resources {
            match r {
                Resource::Buffer { buffer, .. } => {
                    rec.enc().copy_buffer_to_buffer(&c.buffers[b], 0, buffer, 0, None);
                    b += 1;
                }
                Resource::Grid(g) => {
                    g.current = 0;
                    rec.enc().copy_texture_to_texture(c.textures[t].as_image_copy(), g.textures[0].as_image_copy(), extent(g));
                    t += 1;
                }
            }
        }
    }

    /// Records `passes` for step `k`.
    fn record(&mut self, run: &Run, rec: &mut Recorder, passes: &[PassDesc], desc: &GpuProgramDesc, k: u32) -> Result<(), String> {
        for pass in passes {
            let program = run.programs.get(&pass.program).ok_or("a program's shader is not ready")?.clone();
            let asks = program.source.bindings.iter().any(|b| matches!(pass.inputs.get(b.input as usize), Some(PassInput::Surface(_))));
            let asked = if asks { self.dispatch_size(pass, &program.source)?.iter().chain(&program.source.workgroup).map(|n| (*n).max(1) as u64).product() } else { 0 };
            for _ in 0..pass.repeat.max(1) {
                if asks {
                    rec.ask(asked);
                }
                self.record_pass(run, rec, pass, &program, desc, k)?;
            }
        }
        Ok(())
    }

    fn record_pass(&mut self, run: &Run, rec: &mut Recorder, pass: &PassDesc, program: &Rc<Program3D>, desc: &GpuProgramDesc, k: u32) -> Result<(), String> {
        let src = &program.source;
        rec.room();
        // Copies of state from before this pass.
        for b in &src.bindings {
            if b.kind == BindingKind::Previous
                && let Some(PassInput::Own(i)) = pass.inputs.get(b.input as usize)
                && let Some(Resource::Buffer { buffer, previous: Some(prev), .. }) = self.resources.get(*i as usize)
            {
                rec.enc().copy_buffer_to_buffer(buffer, 0, prev, 0, None);
            }
        }
        let time = if desc.step > 0.0 { k as f32 * desc.step } else { desc.time };
        let params = rec.uniform(bytemuck::cast_slice(row(&pass.params, k)), src.params_size.max(16) as u64);
        // Where the kernel's own resource ends: what a dispatch of whole workgroups runs past.
        let over = match pass.over {
            Over::Resource(i) => match self.resources.get(i as usize) {
                Some(Resource::Buffer { count, .. }) if src.workgroup[1] * src.workgroup[2] <= 1 => [*count, u32::MAX, u32::MAX],
                Some(Resource::Grid(g)) => g.size,
                _ => [u32::MAX; 3],
            },
            Over::Groups(_) => [u32::MAX; 3],
        };
        let mut clock = vec![time.to_bits(), desc.step.to_bits(), k, desc.seed.to_bits(), over[0], over[1], over[2], 0];
        clock.extend(desc.surfaces.iter().flat_map(|s| s.place(k)));
        let clock_size = clock.len() as u64 * 4;
        let clock = rec.uniform(bytemuck::cast_slice(&clock), clock_size);

        let mut swaps: Vec<usize> = Vec::new();
        let mut groups: Vec<Bound> = Vec::new();
        // Views and buffers first: the entries borrow them.
        let mut slots: Vec<(u32, Slot)> = Vec::new();
        for b in &src.bindings {
            let input = pass.inputs.get(b.input as usize).copied();
            let slot = match (b.kind, input) {
                (BindingKind::Sampler { filtering }, Some(PassInput::Texture(i))) => {
                    let key = match desc.textures.get(i as usize) {
                        Some(crate::scene::TextureUse::Map(m)) => crate::renderer::sampler_key(m),
                        Some(crate::scene::TextureUse::Gpu { sampler, .. }) => *sampler,
                        _ => 0,
                    };
                    Slot::Sampler((run.sampler)(if filtering { key } else { key | 48 }))
                }
                (BindingKind::Sampler { filtering }, _) => Slot::Sampler((run.sampler)(if filtering { 0 } else { 48 })),
                (BindingKind::Texture { .. }, Some(PassInput::Texture(i))) => {
                    let view = match desc.textures.get(i as usize) {
                        Some(crate::scene::TextureUse::Map(m)) => (run.maps)(m.texture),
                        Some(crate::scene::TextureUse::Gpu { at, .. }) => match run.others.bound(*at) {
                            Some(Bound::Texture(v)) => Some(v),
                            _ => None,
                        },
                        _ => None,
                    };
                    groups.push(Bound::Texture(view.unwrap_or_else(|| run.white.clone())));
                    Slot::Held(groups.len() - 1)
                }
                (BindingKind::Buffer, Some(PassInput::Buffer(i))) => {
                    let buffer = desc.buffers.get(i as usize).copied().flatten().and_then(|at| run.others.buffer(at)).ok_or("a program reads a buffer that isn't there")?;
                    groups.push(Bound::Buffer(buffer.0));
                    Slot::Held(groups.len() - 1)
                }
                (BindingKind::Buffer, Some(PassInput::Surface(i))) => {
                    let there = desc.surfaces.get(i as usize).and_then(|s| s.id).and_then(|id| run.others.surfaces.get(&id)).map(|s| &s.buffer);
                    let buffer = there.or(run.others.no_surface.as_ref()).ok_or("a program asks about a surface that isn't there")?;
                    groups.push(Bound::Buffer(buffer.clone()));
                    Slot::Held(groups.len() - 1)
                }
                (kind, Some(PassInput::Own(i))) => {
                    let r = self.resources.get(i as usize).ok_or("a pass names a resource that isn't there")?;
                    match (kind, r) {
                        (BindingKind::State | BindingKind::Buffer, Resource::Buffer { buffer, .. }) => {
                            groups.push(Bound::Buffer(buffer.clone()));
                            Slot::Held(groups.len() - 1)
                        }
                        (BindingKind::Previous, Resource::Buffer { previous: Some(p), .. }) => {
                            groups.push(Bound::Buffer(p.clone()));
                            Slot::Held(groups.len() - 1)
                        }
                        (BindingKind::Texture { .. }, Resource::Grid(g)) => {
                            groups.push(Bound::Texture(g.view(g.current, None)));
                            Slot::Held(groups.len() - 1)
                        }
                        (BindingKind::Store { .. }, Resource::Grid(g)) => {
                            // Read and written in one pass: written into the other, which then reads.
                            let reads = src.bindings.iter().any(|o| o.input == b.input && matches!(o.kind, BindingKind::Texture { .. }));
                            let which = if reads {
                                swaps.push(i as usize);
                                1 - g.current
                            } else {
                                g.current
                            };
                            groups.push(Bound::Texture(g.view(which, Some(0))));
                            Slot::Held(groups.len() - 1)
                        }
                        _ => return Err("a pass binds a resource as something it isn't".into()),
                    }
                }
                _ => return Err("a pass leaves an input of its shader unbound".into()),
            };
            slots.push((b.binding, slot));
        }
        // A generated texture or buffer's own output.
        if let (KIND_TEXEL | KIND_ELEMENT, Over::Resource(i)) = (pass.kind, pass.over) {
            match self.resources.get(i as usize) {
                Some(Resource::Grid(g)) if pass.kind == KIND_TEXEL => groups.push(Bound::Texture(g.view(g.current, Some(0)))),
                Some(Resource::Buffer { buffer, .. }) if pass.kind == KIND_ELEMENT => groups.push(Bound::Buffer(buffer.clone())),
                _ => return Err("a generated resource of the wrong kind".into()),
            }
            slots.push((2, Slot::Held(groups.len() - 1)));
        }
        let ring = rec.ring();
        let uniform = |size: u64| wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &ring, offset: 0, size: wgpu::BufferSize::new(size) });
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: uniform(src.params_size.max(16) as u64) },
            wgpu::BindGroupEntry { binding: 1, resource: uniform(clock_size) },
        ];
        for (binding, slot) in &slots {
            entries.push(wgpu::BindGroupEntry {
                binding: *binding,
                resource: match slot {
                    Slot::Sampler(s) => wgpu::BindingResource::Sampler(s),
                    Slot::Held(i) => match &groups[*i] {
                        Bound::Buffer(b) => b.as_entire_binding(),
                        Bound::Texture(v) => wgpu::BindingResource::TextureView(v),
                    },
                },
            });
        }
        entries.sort_by_key(|e| e.binding);
        let group = run.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("user-pass"), layout: &program.layout, entries: &entries });

        if pass.kind == KIND_DRAW {
            self.record_draw(run, rec, pass, program, &group, &[params, clock])?;
        } else {
            let groups = self.dispatch_size(pass, src)?;
            let pipeline = program.compute_pipeline(run.device);
            let mut cp = rec.enc().begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("user-compute"), timestamp_writes: None });
            cp.set_pipeline(&pipeline);
            cp.set_bind_group(0, &group, &[params, clock]);
            cp.dispatch_workgroups(groups[0], groups[1], groups[2]);
        }
        rec.passes += 1;
        for i in swaps {
            if let Some(Resource::Grid(g)) = self.resources.get_mut(i) {
                g.current = 1 - g.current;
            }
        }
        if let (KIND_TEXEL, Over::Resource(i)) = (pass.kind, pass.over)
            && let Some(Resource::Grid(g)) = self.resources.get(i as usize)
            && g.levels > 1
        {
            (run.mips)(&g.textures[g.current], rec.enc());
        }
        Ok(())
    }

    fn dispatch_size(&self, pass: &PassDesc, src: &ProgramSource) -> Result<[u32; 3], String> {
        let wg = match pass.kind {
            KIND_TEXEL => [8, 8, 1],
            KIND_ELEMENT => [64, 1, 1],
            _ => src.workgroup,
        };
        let groups = match pass.over {
            Over::Groups(g) => g,
            Over::Resource(i) => match self.resources.get(i as usize) {
                Some(Resource::Buffer { count, .. }) => {
                    let per = (wg[0] * wg[1] * wg[2]).max(1);
                    [count.div_ceil(per).max(1), 1, 1]
                }
                Some(Resource::Grid(g)) => [g.size[0].div_ceil(wg[0].max(1)), g.size[1].div_ceil(wg[1].max(1)), g.size[2].div_ceil(wg[2].max(1))],
                None => return Err("a kernel runs over a resource that isn't there".into()),
            },
        };
        let invocations = groups.iter().zip(&wg).map(|(g, w)| *g as u64 * (*w).max(1) as u64).product::<u64>();
        if invocations > MAX_INVOCATIONS {
            return Err(format!("a kernel would run {invocations} times in one pass; the limit is {MAX_INVOCATIONS}"));
        }
        if groups.iter().any(|g| *g > 65_535) {
            return Err("a kernel would need more than 65535 workgroups along one axis: give it a larger @workgroup_size".into());
        }
        Ok(groups)
    }

    fn record_draw(&mut self, run: &Run, rec: &mut Recorder, pass: &PassDesc, program: &Rc<Program3D>, group: &wgpu::BindGroup, offsets: &[u32]) -> Result<(), String> {
        let d = pass.draw.as_ref().ok_or("a raw draw without its targets")?;
        let grids: Vec<&Grid> = d
            .targets
            .iter()
            .filter_map(|i| match self.resources.get(*i as usize) {
                Some(Resource::Grid(g)) if !g.three_d => Some(g),
                _ => None,
            })
            .collect();
        if grids.is_empty() || grids.len() != d.targets.len() {
            return Err("a raw draw needs 2D grids to draw into".into());
        }
        let formats: Vec<wgpu::TextureFormat> = grids.iter().map(|g| texture_format(g.format)).collect();
        let key = (d.blend as u64) | ((d.depth as u64) << 4) | ((d.topology as u64) << 8) | formats.iter().enumerate().map(|(i, _)| (grids[i].format as u64 + 1) << (16 + i * 4)).sum::<u64>();
        let pipeline = program.pipeline(run.device, key, || {
            let module = program.module(&[], &[]);
            let layout = run.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("user-draw"), bind_group_layouts: &[Some(&program.layout)], immediate_size: 0 });
            use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as Op};
            let c = |s, dst| C { src_factor: s, dst_factor: dst, operation: Op::Add };
            let blend = match d.blend {
                1 => Some(wgpu::BlendState { color: c(F::SrcAlpha, F::OneMinusSrcAlpha), alpha: c(F::One, F::OneMinusSrcAlpha) }),
                2 => Some(wgpu::BlendState { color: c(F::SrcAlpha, F::One), alpha: c(F::One, F::One) }),
                3 => Some(wgpu::BlendState { color: c(F::Zero, F::Src), alpha: c(F::Zero, F::SrcAlpha) }),
                4 => Some(wgpu::BlendState { color: c(F::Zero, F::OneMinusSrc), alpha: c(F::Zero, F::One) }),
                _ => None,
            };
            let targets: Vec<_> = formats.iter().map(|f| Some(wgpu::ColorTargetState { format: *f, blend, write_mask: wgpu::ColorWrites::ALL })).collect();
            kept::draws(run.device, module.told(), wgpu::RenderPipelineDescriptor {
                label: Some("user-draw"),
                layout: Some(&layout),
                vertex: wgpu::VertexState { module: module.get(run.device), entry_point: program.source.vertex.as_deref(), compilation_options: Default::default(), buffers: &[] },
                primitive: wgpu::PrimitiveState {
                    topology: match d.topology {
                        1 => wgpu::PrimitiveTopology::PointList,
                        2 => wgpu::PrimitiveTopology::LineList,
                        3 => wgpu::PrimitiveTopology::TriangleStrip,
                        4 => wgpu::PrimitiveTopology::LineStrip,
                        _ => wgpu::PrimitiveTopology::TriangleList,
                    },
                    ..Default::default()
                },
                depth_stencil: d.depth.then(|| wgpu::DepthStencilState {
                    format: wgpu::TextureFormat::Depth32Float,
                    depth_write_enabled: Some(true),
                    depth_compare: Some(wgpu::CompareFunction::LessEqual),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState { module: module.get(run.device), entry_point: program.source.fragment.as_deref(), compilation_options: Default::default(), targets: &targets }),
                multiview_mask: None,
                cache: None,
            })
        })?;
        let depth = d.depth.then(|| {
            run.device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("user-depth"),
                    size: extent(grids[0]),
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Depth32Float,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        });
        let views: Vec<wgpu::TextureView> = grids.iter().map(|g| g.view(g.current, Some(0))).collect();
        let indirect = match d.indirect.and_then(|i| self.resources.get(i as usize)) {
            Some(Resource::Buffer { buffer, .. }) => Some(buffer.clone()),
            _ => None,
        };
        let mut rp = rec.enc().begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("user-draw"),
            color_attachments: &views
                .iter()
                .map(|v| {
                    Some(wgpu::RenderPassColorAttachment {
                        view: v,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: if d.clear { wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT) } else { wgpu::LoadOp::Load }, store: wgpu::StoreOp::Store },
                    })
                })
                .collect::<Vec<_>>(),
            depth_stencil_attachment: depth.as_ref().map(|view| wgpu::RenderPassDepthStencilAttachment {
                view,
                depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Discard }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        rp.set_pipeline(&pipeline);
        rp.set_bind_group(0, group, offsets);
        match indirect {
            Some(b) => rp.draw_indirect(&b, 0),
            None => rp.draw(0..d.count, 0..d.instances.max(1)),
        }
        Ok(())
    }
}

enum Slot {
    Sampler(wgpu::Sampler),
    Held(usize),
}

impl Checkpoint {
    fn destroy(&self) {
        self.buffers.iter().for_each(wgpu::Buffer::destroy);
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }

    /// Dropped while a recorded copy may still name it: freed with its last handle, not destroyed.
    fn retire(&self) {}
}

fn row(rows: &[Vec<u32>], k: u32) -> &Vec<u32> {
    static EMPTY: Vec<u32> = Vec::new();
    rows.get(k as usize).or(rows.last()).unwrap_or(&EMPTY)
}

/// The size of a buffer's elements, from any pass that declares them.
fn stride_of(programs: &Programs3D, desc: &GpuProgramDesc, resource: u32) -> Option<u32> {
    desc.passes.iter().chain(&desc.init).find_map(|pass| {
        let p = programs.get(&pass.program)?;
        if pass.kind == KIND_ELEMENT && pass.over == Over::Resource(resource) {
            return p.source.array("ms_out").map(|a| a.stride);
        }
        pass.inputs.iter().enumerate().find_map(|(i, input)| {
            if *input != PassInput::Own(resource) {
                return None;
            }
            let name = p.source.inputs.get(i)?;
            p.source.array(name).or_else(|| p.source.array(&format!("prev_{name}"))).map(|a| a.stride)
        })
    })
}

fn reads_previous(programs: &Programs3D, pass: &PassDesc, resource: u32) -> bool {
    let Some(p) = programs.get(&pass.program) else { return false };
    p.source.bindings.iter().any(|b| b.kind == BindingKind::Previous && pass.inputs.get(b.input as usize) == Some(&PassInput::Own(resource)))
}

/// Records compute work with its uniforms in one ring, submitted in pieces.
struct Recorder<'a> {
    device: &'a wgpu::Device,
    queue: &'a wgpu::Queue,
    encoder: Option<wgpu::CommandEncoder>,
    ring: wgpu::Buffer,
    data: Vec<u8>,
    passes: u32,
    /// Kernel runs in it that ask about surfaces.
    asked: u64,
    keep: Vec<wgpu::Buffer>,
}

/// Room for the uniforms of one submission's passes.
const RING: u64 = (PASSES_PER_SUBMIT as u64 + 512) * 4 * ALIGN;

impl<'a> Recorder<'a> {
    fn new(run: &Run<'a>) -> Recorder<'a> {
        Recorder {
            device: run.device,
            queue: run.queue,
            encoder: None,
            ring: create_buffer(run.device, "user-uniforms", RING, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST),
            data: Vec::new(),
            passes: 0,
            asked: 0,
            keep: Vec::new(),
        }
    }

    fn enc(&mut self) -> &mut wgpu::CommandEncoder {
        self.encoder.get_or_insert_with(|| self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("user-programs") }))
    }

    fn ring(&self) -> wgpu::Buffer {
        self.ring.clone()
    }

    fn keep(&mut self, b: wgpu::Buffer) {
        self.keep.push(b);
    }

    /// `bytes` (zero-padded to `size`) in the ring; its offset.
    fn uniform(&mut self, bytes: &[u8], size: u64) -> u32 {
        let at = self.data.len();
        self.data.extend_from_slice(&bytes[..bytes.len().min(size as usize)]);
        self.data.resize(at + (size.div_ceil(ALIGN) * ALIGN) as usize, 0);
        at as u32
    }

    /// Space for one pass's uniforms, which must share a submission with it.
    fn room(&mut self) {
        if self.data.len() as u64 + 8 * ALIGN > RING {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if !self.data.is_empty() {
            self.queue.write_buffer(&self.ring, 0, &self.data);
            self.data.clear();
        }
        if let Some(e) = self.encoder.take() {
            self.queue.submit([e.finish()]);
        }
        self.passes = 0;
        self.asked = 0;
        self.keep.clear();
    }

    /// Room for `runs` more kernel runs that ask.
    fn ask(&mut self, runs: u64) {
        if self.asked > 0 && self.asked + runs > ASKED_PER_SUBMIT[!is_card(self.device) as usize] {
            self.flush();
        }
        self.asked += runs;
    }

    fn submit_and_restart(&mut self) {
        self.flush();
    }

    fn submit(mut self) {
        self.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_become_constants() {
        let told = without_overrides("override A: bool = false;\noverride B: bool;\noverride size: f32 = 2.0;\nfn no_override (x: f32) {}");
        assert_eq!(told, "const A: bool = false;\nconst B: bool = true;\nconst size: f32 = 2.0;\nfn no_override (x: f32) {}");
    }
}
