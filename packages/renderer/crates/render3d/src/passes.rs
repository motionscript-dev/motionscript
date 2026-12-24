//! The passes around a scene: its sky's map, the depth shaders read, the effects, the end of the frame, and sorting.

use crate::hooks::PRESENT_WGSL;
use crate::record::Recorder;
use crate::renderer::HDR_FORMAT;
use crate::scratch::Scratch;
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;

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
pub fn fullscreen(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, module: &wgpu::ShaderModule, entry: &str, format: wgpu::TextureFormat, blend: Option<wgpu::BlendState>) -> wgpu::RenderPipeline {
    let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(entry), bind_group_layouts: &[Some(layout)], immediate_size: 0 });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(entry),
        layout: Some(&pl),
        vertex: wgpu::VertexState { module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some(entry),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState { format, blend, write_mask: wgpu::ColorWrites::ALL })],
        }),
        multiview_mask: None,
        cache: None,
    })
}

pub fn module(device: &wgpu::Device, label: &str, source: &str) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(source.into()) })
}

/// Draws `pipeline` over `target` with `bindings`.
pub fn cover(device: &wgpu::Device, enc: &mut Recorder, label: &str, target: &wgpu::TextureView, keep: bool, layout: &wgpu::BindGroupLayout, pipeline: &wgpu::RenderPipeline, bindings: &[(u32, wgpu::BindingResource)]) {
    cover_area(device, enc, label, target, keep, layout, pipeline, bindings, None);
}

/// [`cover`], over a part of the target (x, y, width, height).
#[allow(clippy::too_many_arguments)]
fn cover_area(device: &wgpu::Device, enc: &mut Recorder, label: &str, target: &wgpu::TextureView, keep: bool, layout: &wgpu::BindGroupLayout, pipeline: &wgpu::RenderPipeline, bindings: &[(u32, wgpu::BindingResource)], area: Option<[u32; 4]>) {
    let entries: Vec<_> = bindings.iter().map(|(binding, resource)| wgpu::BindGroupEntry { binding: *binding, resource: resource.clone() }).collect();
    let group = device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some(label), layout, entries: &entries });
    let mut pass = enc.over(label, target, keep);
    pass.set_pipeline(pipeline);
    pass.set_bind_group(0, &group, &[]);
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
    /// The tone curve and its exposure, then the fog's colour (`PresentU`).
    pub uniforms: [[f32; 4]; 2],
    /// All that was drawn into, where that is known: the rest is empty.
    pub area: Option<[u32; 4]>,
}

pub struct Passes {
    device: wgpu::Device,
    /// `passes.wgsl`: the sky's levels and bloom.
    layout: wgpu::BindGroupLayout,
    module: wgpu::ShaderModule,
    pipelines: RefCell<HashMap<&'static str, wgpu::RenderPipeline>>,
    pub linear: wgpu::Sampler,
    depth: OnceCell<(wgpu::BindGroupLayout, wgpu::RenderPipeline)>,
    post: OnceCell<(wgpu::BindGroupLayout, wgpu::ShaderModule)>,
    post_pipelines: RefCell<HashMap<(&'static str, wgpu::TextureFormat), wgpu::RenderPipeline>>,
    present: OnceCell<wgpu::ShaderModule>,
    present_pipelines: RefCell<HashMap<(&'static str, wgpu::TextureFormat), (wgpu::BindGroupLayout, wgpu::RenderPipeline)>>,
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
            layout: layout(device, "r3d-passes", &[Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Picture)]),
            module: module(device, "r3d-passes", include_str!("shaders/passes.wgsl")),
            pipelines: RefCell::new(HashMap::new()),
            linear,
            depth: OnceCell::new(),
            post: OnceCell::new(),
            post_pipelines: RefCell::new(HashMap::new()),
            present: OnceCell::new(),
            present_pipelines: RefCell::new(HashMap::new()),
            sort: OnceCell::new(),
        }
    }

    /// Draws `entry` of `passes.wgsl` into `target`, reading `src` and `base`.
    pub fn draw(&self, scratch: &Scratch, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, src: &wgpu::TextureView, base: &wgpu::TextureView, sampler: &wgpu::Sampler, a: [f32; 4], texel: [f32; 4]) {
        let pipeline = self.pipelines.borrow_mut().entry(entry).or_insert_with(|| fullscreen(&self.device, &self.layout, &self.module, entry, HDR_FORMAT, None)).clone();
        let u = scratch.push(bytemuck::cast_slice(&[a, texel]));
        use wgpu::BindingResource::{Sampler, TextureView};
        cover(&self.device, enc, entry, target, false, &self.layout, &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(sampler)), (3, TextureView(base))]);
    }

    /// Draws `entry` of `post.wgsl` over `target`, reading `src` and `data` (view distance, or object ids). `blend`
    /// puts it onto what is there instead of in its place.
    #[allow(clippy::too_many_arguments)]
    pub fn post(&self, scratch: &Scratch, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, blend: Option<wgpu::BlendState>, src: &wgpu::TextureView, data: &wgpu::TextureView, uniforms: [[f32; 4]; 3]) {
        let (layout, module) = self.post.get_or_init(|| {
            (
                layout(&self.device, "r3d-post", &[Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Texels)]),
                module(&self.device, "r3d-post", include_str!("shaders/post.wgsl")),
            )
        });
        let pipeline = self.post_pipelines.borrow_mut().entry((entry, format)).or_insert_with(|| fullscreen(&self.device, layout, module, entry, format, blend)).clone();
        let u = scratch.push(bytemuck::cast_slice(&uniforms));
        use wgpu::BindingResource::{Sampler, TextureView};
        cover(&self.device, enc, entry, target, blend.is_some(), layout, &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(&self.linear)), (3, TextureView(data))]);
    }

    /// Copies a multisampled depth buffer's first sample into `target` (R32Float) as view distance.
    pub fn copy_depth(&self, scratch: &Scratch, enc: &mut Recorder, depth: &wgpu::TextureView, target: &wgpu::TextureView, a: [f32; 4]) {
        let (layout, pipeline) = self.depth.get_or_init(|| {
            let l = layout(&self.device, "r3d-depth", &[Some(Slot::Uniform), Some(Slot::Depth)]);
            let m = module(&self.device, "r3d-depth", include_str!("shaders/depth.wgsl"));
            let p = fullscreen(&self.device, &l, &m, "fs", wgpu::TextureFormat::R32Float, None);
            (l, p)
        });
        let u = scratch.push(bytemuck::cast_slice(&a));
        cover(&self.device, enc, "r3d-depth", target, false, layout, pipeline, &[(0, u.binding()), (1, wgpu::BindingResource::TextureView(depth))]);
    }

    /// The frame's samples as one linear picture, for its effects.
    pub fn resolve(&self, scratch: &Scratch, enc: &mut Recorder, target: &wgpu::TextureView, from: &Present) {
        self.end(scratch, enc, "fs_resolve", target, HDR_FORMAT, from);
    }

    /// The frame on its canvas: tone mapped, encoded, premultiplied.
    pub fn present(&self, scratch: &Scratch, enc: &mut Recorder, target: &wgpu::TextureView, format: wgpu::TextureFormat, from: &Present) {
        let entry = match (from.picture, from.marks) {
            (None, None) => "fs_samples",
            (None, Some(_)) => "fs_samples_marked",
            (Some(_), None) => "fs_picture",
            (Some(_), Some(_)) => "fs_picture_marked",
        };
        self.end(scratch, enc, entry, target, format, from);
    }

    fn end(&self, scratch: &Scratch, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, from: &Present) {
        let marks = from.marks.filter(|_| entry != "fs_resolve");
        let mut pipelines = self.present_pipelines.borrow_mut();
        let (layout, pipeline) = pipelines.entry((entry, format)).or_insert_with(|| {
            let slots = [Some(Slot::Uniform), from.picture.is_none().then_some(Slot::Samples), marks.map(|_| Slot::Samples), from.picture.map(|_| Slot::Texels)];
            let l = layout(&self.device, entry, &slots);
            let m = self.present.get_or_init(|| module(&self.device, "r3d-present", PRESENT_WGSL));
            let p = fullscreen(&self.device, &l, m, entry, format, None);
            (l, p)
        });
        let u = scratch.push(bytemuck::cast_slice(&from.uniforms));
        let mut bindings = vec![(0, u.binding())];
        match from.picture {
            Some(p) => bindings.push((3, wgpu::BindingResource::TextureView(p))),
            None => bindings.push((1, wgpu::BindingResource::TextureView(from.samples))),
        }
        bindings.extend(marks.map(|m| (2, wgpu::BindingResource::TextureView(m))));
        cover_area(&self.device, enc, if entry == "fs_resolve" { "r3d-resolve" } else { "r3d-present" }, target, false, layout, pipeline, &bindings, from.area);
    }

    fn sorter(&self) -> &Sorter {
        self.sort.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-sort"), source: wgpu::ShaderSource::Wgsl(include_str!("shaders/sort.wgsl").into()) });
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
                self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: Some(entry), layout: Some(&pl), module: &module, entry_point: Some(entry), compilation_options: Default::default(), cache: None })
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
