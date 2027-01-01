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
mod run;

pub(crate) use run::With;
pub use run::{Bound, MAX_INVOCATIONS, GpuPrograms};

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_become_constants() {
        let told = without_overrides("override A: bool = false;\noverride B: bool;\noverride size: f32 = 2.0;\nfn no_override (x: f32) {}");
        assert_eq!(told, "const A: bool = false;\nconst B: bool = true;\nconst size: f32 = 2.0;\nfn no_override (x: f32) {}");
    }
}
