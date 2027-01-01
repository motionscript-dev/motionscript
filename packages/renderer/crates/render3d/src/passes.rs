//! The passes around a scene: the depth shaders read, the effects, the end of the frame, and sorting.

use crate::hooks::PRESENT_WGSL;
use crate::programs::Program3D;
use crate::recipe::{Module, Recipe};
use crate::record::Recorder;
use crate::renderer::HDR_FORMAT;
use crate::scratch::Scratch;
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::sync::Arc;

const FS: wgpu::ShaderStages = wgpu::ShaderStages::FRAGMENT;

/// What a fullscreen pass binds, in order.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Slot {
    Uniform,
    Sampler,
    /// Read through a sampler.
    Picture,
    /// Read by the texel: a format that needn't filter.
    Texels,
    /// A multisampled target.
    Samples,
    Depth,
}

/// A bind group layout of `slots`, at their places; `None` leaves a binding out.
pub fn layout(device: &wgpu::Device, label: &str, slots: &[Option<Slot>]) -> wgpu::BindGroupLayout {
    let texture = |sample_type, multisampled| wgpu::BindingType::Texture { sample_type, view_dimension: wgpu::TextureViewDimension::D2, multisampled };
    let float = |filterable| wgpu::TextureSampleType::Float { filterable };
    let entries: Vec<_> = slots
        .iter()
        .enumerate()
        .filter_map(|(i, slot)| {
            let ty = match (*slot)? {
                Slot::Uniform => wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                Slot::Sampler => wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                Slot::Picture => texture(float(true), false),
                Slot::Texels => texture(float(false), false),
                Slot::Samples => texture(float(false), true),
                Slot::Depth => texture(wgpu::TextureSampleType::Depth, true),
            };
            Some(wgpu::BindGroupLayoutEntry { binding: i as u32, visibility: FS, ty, count: None })
        })
        .collect();
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some(label), entries: &entries })
}

/// A pipeline that draws `entry` over the whole of a target.
pub fn fullscreen(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, module: &wgpu::ShaderModule, entry: &str, formats: &[wgpu::TextureFormat], blend: Option<wgpu::BlendState>, constants: &[(&'static str, f64)]) -> wgpu::RenderPipeline {
    over_all(device, &[Some(layout)], Module::made("r3d-environment", module), ["vs", entry], formats, blend, constants).make(device)
}

pub(crate) fn over_all(device: &wgpu::Device, layouts: &[Option<&wgpu::BindGroupLayout>], module: Arc<Module>, entries: [&str; 2], formats: &[wgpu::TextureFormat], blend: Option<wgpu::BlendState>, constants: &[(&'static str, f64)]) -> Recipe {
    let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(entries[1]), bind_group_layouts: layouts, immediate_size: 0 });
    let mut recipe = Recipe::over_all("r3d-over", layout, module, entries, formats, blend);
    recipe.fragment.iter_mut().for_each(|f| f.constants = constants.to_vec());
    recipe
}

pub fn module(device: &wgpu::Device, label: &str, source: &str) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(source.into()) })
}

/// Draws `pipeline` over `target` with `bindings`.
pub fn cover(device: &wgpu::Device, enc: &mut Recorder, label: &str, target: &wgpu::TextureView, keep: bool, layout: &wgpu::BindGroupLayout, pipeline: &wgpu::RenderPipeline, bindings: &[(u32, wgpu::BindingResource)]) {
    cover_all(device, enc, label, &[target], keep, layout, pipeline, bindings, None, None);
}

/// [`cover`], over several targets at once, or a part of them (x, y, width, height); `own`: what an author's script is given,
/// with where in it.
#[allow(clippy::too_many_arguments)]
pub fn cover_all(device: &wgpu::Device, enc: &mut Recorder, label: &str, targets: &[&wgpu::TextureView], keep: bool, layout: &wgpu::BindGroupLayout, pipeline: &wgpu::RenderPipeline, bindings: &[(u32, wgpu::BindingResource)], area: Option<[u32; 4]>, own: Option<&(wgpu::BindGroup, [u32; 2])>) {
    let entries: Vec<_> = bindings.iter().map(|(binding, resource)| wgpu::BindGroupEntry { binding: *binding, resource: resource.clone() }).collect();
    let group = device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout, entries: &entries });
    let mut pass = enc.over_all(label, targets, keep);
    pass.set_pipeline(pipeline);
    pass.set_bind_group(0, &group, &[]);
    if let Some((given, at)) = own {
        pass.set_bind_group(1, given, at);
    }
    if let Some([x, y, w, h]) = area {
        pass.set_scissor_rect(x, y, w, h);
    }
    pass.draw(0..3, 0..1);
}

/// What the end of a frame reads: its samples, or the one picture its effects left; and what in them is a display
/// colour already.
pub struct Present<'a> {
    pub samples: &'a wgpu::TextureView,
    pub marks: Option<&'a wgpu::TextureView>,
    pub picture: Option<&'a wgpu::TextureView>,
    /// How much of the picture is of what moves, where that goes apart.
    pub moving: Option<&'a wgpu::TextureView>,
    /// `PresentU`: the tone curve, its exposure and whether light hangs in the air, the fog's colour, what is painted under the picture.
    pub uniforms: [[f32; 4]; 3],
    /// All that was drawn into, where that is known: the rest is empty.
    pub area: Option<[u32; 4]>,
}

/// A pass over the whole picture, by the entry it draws and what it draws into.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Over {
    /// A multisampled depth as distances.
    Depth,
    /// Of `data.wgsl`: what scripts pass on, a pixel's mean or its first sample.
    Data(&'static str),
    /// Of `passes.wgsl`: bloom.
    Bloom(&'static str),
    /// Of `post.wgsl`: what reads distances or ids.
    Post(&'static str, wgpu::TextureFormat),
    /// Of `outline.wgsl`: where a drawing has its lines.
    Lines,
    /// Of the same: one kind of those.
    Line(wgpu::TextureFormat),
    /// Of `motion.wgsl`: motion blur.
    Motion(&'static str),
    /// The same of a picture that is only there in places: what is reflected.
    Slid(&'static str),
    /// Of `present.part.txt`: the end of a frame.
    End(&'static str, wgpu::TextureFormat),
}

pub const BLOOM: [Over; 4] = [Over::Bloom("fs_bloom_bright"), Over::Bloom("fs_bloom_down"), Over::Bloom("fs_bloom_up"), Over::Bloom("fs_bloom_add")];
pub const LENS_BLUR: [Over; 3] = [Over::Depth, Over::Post("fs_dof", HDR_FORMAT), Over::Post("fs_dof_fill", HDR_FORMAT)];
pub const MOTION: [Over; 7] = [Over::Depth, Over::Motion("fs_moved"), Over::Motion("fs_tiles"), Over::Motion("fs_near"), Over::Motion("fs_next"), Over::Motion("fs_edges"), Over::Motion("fs_smear")];
/// What reflections take beside those, where what they show moves.
pub const SLID: [Over; 2] = [Over::Slid("fs_edges"), Over::Slid("fs_smear")];
pub const DATA: [Over; 2] = [Over::Data("fs_mean"), Over::Data("fs_first")];
pub const AIR: Over = Over::Post("fs_air", HDR_FORMAT);
pub const RESOLVE: Over = Over::End("fs_resolve", HDR_FORMAT);

/// What a frame puts on a canvas: its samples, or of the one picture its effects left all, what stands still, or what moves.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Shows {
    Samples,
    Picture,
    Rest,
    Ghosts,
}

/// What puts a frame on its canvas, with `marks` or without.
pub fn end(shows: Shows, marks: bool, format: wgpu::TextureFormat) -> Over {
    let entry = match (shows, marks) {
        (Shows::Samples, false) => "fs_samples",
        (Shows::Samples, true) => "fs_samples_marked",
        (Shows::Picture, false) => "fs_picture",
        (Shows::Picture, true) => "fs_picture_marked",
        (Shows::Rest, false) => "fs_picture_rest",
        (Shows::Rest, true) => "fs_picture_rest_marked",
        (Shows::Ghosts, false) => "fs_picture_ghosts",
        (Shows::Ghosts, true) => "fs_picture_ghosts_marked",
    };
    Over::End(entry, format)
}

/// Every one there is where frames end up in `canvas`, always in the same order.
pub fn all(canvas: wgpu::TextureFormat) -> Vec<Over> {
    let ends = |shows: [Shows; 2]| shows.into_iter().flat_map(move |s| [false, true].map(|marks| end(s, marks, canvas)));
    let over = ["fs_outline", "fs_mark", "fs_around"].map(|entry| Over::Post(entry, canvas));
    BLOOM.into_iter().chain(LENS_BLUR).chain([RESOLVE]).chain(ends([Shows::Samples, Shows::Picture])).chain(over).chain(MOTION.into_iter().skip(1)).chain(ends([Shows::Rest, Shows::Ghosts])).chain(SLID).chain([AIR]).chain(DATA).chain([Over::Lines, Over::Line(canvas)]).collect()
}

/// Whether `entry` of `post.wgsl` is drawn over what is there.
pub fn onto(entry: &str) -> bool {
    matches!(entry, "fs_outline" | "fs_mark" | "fs_around" | "fs_air")
}

pub struct Passes {
    device: wgpu::Device,
    pub linear: wgpu::Sampler,
    layouts: RefCell<HashMap<Vec<Option<Slot>>, wgpu::BindGroupLayout>>,
    depth: OnceCell<wgpu::ShaderModule>,
    data: OnceCell<wgpu::ShaderModule>,
    lines: OnceCell<wgpu::ShaderModule>,
    bloom: OnceCell<wgpu::ShaderModule>,
    post: OnceCell<wgpu::ShaderModule>,
    motion: OnceCell<wgpu::ShaderModule>,
    end: OnceCell<wgpu::ShaderModule>,
    sort: OnceCell<Sorter>,
}

pub struct Sorter {
    layout: wgpu::BindGroupLayout,
    keys: wgpu::ComputePipeline,
    swap: wgpu::ComputePipeline,
}

impl Passes {
    pub fn new(device: &wgpu::Device) -> Passes {
        let linear = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("r3d-passes"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        Passes {
            device: device.clone(),
            linear,
            layouts: Default::default(),
            depth: OnceCell::new(),
            data: OnceCell::new(),
            lines: OnceCell::new(),
            bloom: OnceCell::new(),
            post: OnceCell::new(),
            motion: OnceCell::new(),
            end: OnceCell::new(),
            sort: OnceCell::new(),
        }
    }

    /// What `over` binds.
    pub fn layout(&self, over: Over) -> wgpu::BindGroupLayout {
        let slots = match over {
            Over::Depth => vec![Some(Slot::Uniform), Some(Slot::Depth)],
            Over::Data(_) => vec![Some(Slot::Samples)],
            Over::Lines => vec![None, Some(Slot::Texels), Some(Slot::Texels), Some(Slot::Texels)],
            Over::Line(_) => vec![Some(Slot::Uniform), None, None, None, Some(Slot::Texels)],
            Over::Bloom(_) => vec![Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Picture)],
            Over::Post(entry, _) => vec![Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Texels), (entry == "fs_air").then_some(Slot::Depth)],
            Over::Motion(_) | Over::Slid(_) => vec![Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Texels), Some(Slot::Texels), Some(Slot::Texels), Some(Slot::Texels)],
            Over::End(entry, _) => {
                let picture = entry.starts_with("fs_picture");
                let apart = entry.contains("_rest") || entry.contains("_ghosts");
                vec![Some(Slot::Uniform), (!picture).then_some(Slot::Samples), entry.ends_with("_marked").then_some(Slot::Samples), picture.then_some(Slot::Texels), apart.then_some(Slot::Texels)]
            }
        };
        self.layouts.borrow_mut().entry(slots).or_insert_with_key(|slots| layout(&self.device, "r3d-over", slots)).clone()
    }

    pub(crate) fn make(&self, over: Over) -> Recipe {
        let label = match over {
            Over::Depth => "r3d-depth",
            Over::Data(_) => "r3d-data",
            Over::Lines | Over::Line(_) => "r3d-lines",
            Over::Bloom(_) => "r3d-passes",
            Over::Post(..) => "r3d-post",
            Over::Motion(_) | Over::Slid(_) => "r3d-motion",
            Over::End(..) => "r3d-present",
        };
        let source = |wgsl: &str| module(&self.device, label, wgsl);
        let (module, entry, format, blend) = match over {
            Over::Depth => (self.depth.get_or_init(|| source(bare!(include_str!("shaders/depth.wgsl")))), "fs", wgpu::TextureFormat::R32Float, None),
            Over::Data(entry) => (self.data.get_or_init(|| source(bare!(include_str!("shaders/data.wgsl")))), entry, HDR_FORMAT, None),
            Over::Lines => (self.lines.get_or_init(|| source(bare!(include_str!("shaders/outline.wgsl")))), "fs_lines", wgpu::TextureFormat::R8Unorm, None),
            Over::Line(format) => (self.lines.get_or_init(|| source(bare!(include_str!("shaders/outline.wgsl")))), "fs_line", format, Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING)),
            Over::Bloom(entry) => (self.bloom.get_or_init(|| source(bare!(include_str!("shaders/passes.wgsl")))), entry, HDR_FORMAT, None),
            // A line and a mark go onto the picture, the rest in its place.
            Over::Post(entry, format) => (self.post.get_or_init(|| source(bare!(include_str!("shaders/post.wgsl")))), entry, format, onto(entry).then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING)),
            Over::Motion(entry) | Over::Slid(entry) => (self.motion.get_or_init(|| source(bare!(include_str!("shaders/motion.wgsl")))), entry, HDR_FORMAT, None),
            Over::End(entry, format) => (self.end.get_or_init(|| source(PRESENT_WGSL)), entry, format, None),
        };
        // A smear also says how much of it is of what moves.
        let targets = if entry == "fs_smear" { 2 } else { 1 };
        let constants: &[_] = if let Over::Slid(_) = over { &[("PLACES", 1.0)] } else { &[] };
        over_all(&self.device, &[Some(&self.layout(over))], Module::made(label, module), ["vs", entry], &vec![format; targets], blend, constants)
    }

    /// An end of a frame by an author's tone curve.
    pub(crate) fn make_toned(&self, over: Over, tone: &Program3D) -> Recipe {
        let Over::End(entry, format) = over else { unreachable!() };
        let entry = format!("ms_{entry}");
        let module = tone.module(&[], &["ms_vs", &entry]);
        over_all(&self.device, &[Some(&self.layout(over)), Some(&tone.layout)], module, ["ms_vs", &entry], &[format], None, &[])
    }

    fn sorter(&self) -> &Sorter {
        self.sort.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-sort"), source: wgpu::ShaderSource::Wgsl(bare!(include_str!("shaders/sort.wgsl")).into()) });
            let storage = |binding, read_only| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            };
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-sort"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::COMPUTE,
                        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: true, min_binding_size: None },
                        count: None,
                    },
                    storage(1, true),
                    storage(2, false),
                ],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-sort"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let make = |entry| {
                crate::kept::works(&self.device, (), wgpu::ComputePipelineDescriptor { label: Some(entry), layout: Some(&pl), module: &module, entry_point: Some(entry), compilation_options: Default::default(), cache: None })
            };
            Sorter { layout, keys: make("keys"), swap: make("swap") }
        })
    }

    /// Orders `count` elements of `elements` back to front into `order` (pairs; the index is second).
    #[allow(clippy::too_many_arguments)]
    pub fn sort(&self, scratch: &Scratch, enc: &mut Recorder, elements: &wgpu::Buffer, order: &wgpu::Buffer, count: u32, stride: u32, position: u32, plane: [f32; 4]) {
        let s = self.sorter();
        let n = count.max(2).next_power_of_two();
        let mut steps: Vec<[u32; 2]> = vec![[0, 0]];
        let mut block = 2;
        while block <= n {
            let mut half = block / 2;
            while half > 0 {
                steps.push([block, half]);
                half /= 2;
            }
            block *= 2;
        }
        let mut data = vec![0u8; steps.len() * 256];
        for (i, [block, half]) in steps.iter().enumerate() {
            let words: [u32; 12] = [plane[0].to_bits(), plane[1].to_bits(), plane[2].to_bits(), plane[3].to_bits(), count, n, stride / 4, position / 4, *block, *half, 0, 0];
            data[i * 256..i * 256 + 48].copy_from_slice(bytemuck::cast_slice(&words));
        }
        let u = scratch.push(&data);
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-sort"),
            layout: &s.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &u.buffer, offset: u.offset as u64, size: wgpu::BufferSize::new(48) }) },
                wgpu::BindGroupEntry { binding: 1, resource: elements.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: order.as_entire_binding() },
            ],
        });
        for (i, _) in steps.iter().enumerate() {
            let mut cp = enc.compute("r3d-sort");
            cp.set_pipeline(if i == 0 { &s.keys } else { &s.swap });
            cp.set_bind_group(0, &group, &[(i * 256) as u32]);
            cp.dispatch_workgroups(if i == 0 { n.div_ceil(256) } else { (n / 2).div_ceil(256) }, 1, 1);
        }
    }
}
