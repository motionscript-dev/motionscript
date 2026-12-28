//! The passes around a scene: the depth shaders read, the effects, the end of the frame, and sorting.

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
pub fn fullscreen(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, module: &wgpu::ShaderModule, entry: &str, format: wgpu::TextureFormat, blend: Option<wgpu::BlendState>, constants: &[(&str, f64)]) -> wgpu::RenderPipeline {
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
            compilation_options: wgpu::PipelineCompilationOptions { constants, ..Default::default() },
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
pub fn cover_area(device: &wgpu::Device, enc: &mut Recorder, label: &str, target: &wgpu::TextureView, keep: bool, layout: &wgpu::BindGroupLayout, pipeline: &wgpu::RenderPipeline, bindings: &[(u32, wgpu::BindingResource)], area: Option<[u32; 4]>) {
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

/// A pass over the whole picture, by the entry it draws and what it draws into.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Over {
    /// A multisampled depth as distances.
    Depth,
    /// Of `passes.wgsl`: bloom.
    Bloom(&'static str),
    /// Of `post.wgsl`: what reads distances or ids.
    Post(&'static str, wgpu::TextureFormat),
    /// Of `present.part.txt`: the end of a frame.
    End(&'static str, wgpu::TextureFormat),
}

pub const BLOOM: [Over; 4] = [Over::Bloom("fs_bloom_bright"), Over::Bloom("fs_bloom_down"), Over::Bloom("fs_bloom_up"), Over::Bloom("fs_bloom_add")];
pub const LENS_BLUR: [Over; 3] = [Over::Depth, Over::Post("fs_dof", HDR_FORMAT), Over::Post("fs_dof_fill", HDR_FORMAT)];
pub const RESOLVE: Over = Over::End("fs_resolve", HDR_FORMAT);

/// What puts a frame on its canvas: from its samples or the one picture effects left, with `marks` or without.
pub fn end(picture: bool, marks: bool, format: wgpu::TextureFormat) -> Over {
    let entry = match (picture, marks) {
        (false, false) => "fs_samples",
        (false, true) => "fs_samples_marked",
        (true, false) => "fs_picture",
        (true, true) => "fs_picture_marked",
    };
    Over::End(entry, format)
}

/// Whether `entry` of `post.wgsl` is drawn over what is there.
fn onto(entry: &str) -> bool {
    matches!(entry, "fs_outline" | "fs_mark")
}

pub type Pass = (wgpu::BindGroupLayout, wgpu::RenderPipeline);

pub struct Passes {
    device: wgpu::Device,
    pub linear: wgpu::Sampler,
    depth: OnceCell<wgpu::ShaderModule>,
    bloom: OnceCell<wgpu::ShaderModule>,
    post: OnceCell<wgpu::ShaderModule>,
    end: OnceCell<wgpu::ShaderModule>,
    made: RefCell<HashMap<Over, Pass>>,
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
            depth: OnceCell::new(),
            bloom: OnceCell::new(),
            post: OnceCell::new(),
            end: OnceCell::new(),
            made: RefCell::new(HashMap::new()),
            sort: OnceCell::new(),
        }
    }

    pub fn has(&self, over: Over) -> bool {
        self.made.borrow().contains_key(&over)
    }

    pub fn count(&self) -> usize {
        self.made.borrow().len()
    }

    pub fn keep(&self, over: Over, made: Pass) {
        self.made.borrow_mut().entry(over).or_insert(made);
    }

    pub fn make(&self, over: Over) -> Pass {
        let device = &self.device;
        let source = |label: &str, wgsl: &str| module(device, label, wgsl);
        let (slots, module, entry, format, blend) = match over {
            Over::Depth => (vec![Some(Slot::Uniform), Some(Slot::Depth)], self.depth.get_or_init(|| source("r3d-depth", include_str!("shaders/depth.wgsl"))), "fs", wgpu::TextureFormat::R32Float, None),
            Over::Bloom(entry) => (
                vec![Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Picture)],
                self.bloom.get_or_init(|| source("r3d-passes", include_str!("shaders/passes.wgsl"))),
                entry,
                HDR_FORMAT,
                None,
            ),
            Over::Post(entry, format) => (
                vec![Some(Slot::Uniform), Some(Slot::Picture), Some(Slot::Sampler), Some(Slot::Texels)],
                self.post.get_or_init(|| source("r3d-post", include_str!("shaders/post.wgsl"))),
                entry,
                format,
                // A line and a mark go onto the picture, the rest in its place.
                onto(entry).then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
            ),
            Over::End(entry, format) => {
                let picture = entry.starts_with("fs_picture");
                let slots = vec![Some(Slot::Uniform), (!picture).then_some(Slot::Samples), entry.ends_with("_marked").then_some(Slot::Samples), picture.then_some(Slot::Texels)];
                (slots, self.end.get_or_init(|| source("r3d-present", PRESENT_WGSL)), entry, format, None)
            }
        };
        let l = layout(device, entry, &slots);
        let p = fullscreen(device, &l, module, entry, format, blend, &[]);
        (l, p)
    }

    fn pass(&self, over: Over) -> Pass {
        self.made.borrow_mut().entry(over).or_insert_with(|| self.make(over)).clone()
    }

    /// Draws `entry` of `passes.wgsl` into `target`, reading `src` and `base`.
    pub fn draw(&self, scratch: &Scratch, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, src: &wgpu::TextureView, base: &wgpu::TextureView, sampler: &wgpu::Sampler, a: [f32; 4], texel: [f32; 4]) {
        let (layout, pipeline) = self.pass(Over::Bloom(entry));
        let u = scratch.push(bytemuck::cast_slice(&[a, texel]));
        use wgpu::BindingResource::{Sampler, TextureView};
        cover(&self.device, enc, entry, target, false, &layout, &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(sampler)), (3, TextureView(base))]);
    }

    /// Draws `entry` of `post.wgsl` over `target`, reading `src` and `data` (view distance, or object ids, or how much of a mark
    /// there is). An outline and a mark are put onto what is there.
    #[allow(clippy::too_many_arguments)]
    pub fn post(&self, scratch: &Scratch, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, src: &wgpu::TextureView, data: &wgpu::TextureView, uniforms: [[f32; 4]; 3]) {
        let (layout, pipeline) = self.pass(Over::Post(entry, format));
        let u = scratch.push(bytemuck::cast_slice(&uniforms));
        use wgpu::BindingResource::{Sampler, TextureView};
        cover(&self.device, enc, entry, target, onto(entry), &layout, &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(&self.linear)), (3, TextureView(data))]);
    }

    /// Copies a multisampled depth buffer into `target` (R32Float) as view distance: a pixel's first sample, or its
    /// `nearest`, for what must not miss a line thinner than a pixel.
    pub fn copy_depth(&self, scratch: &Scratch, enc: &mut Recorder, depth: &wgpu::TextureView, target: &wgpu::TextureView, a: [f32; 4], nearest: bool) {
        let (layout, pipeline) = self.pass(Over::Depth);
        let u = scratch.push(bytemuck::cast_slice(&[a, [f32::from(nearest), 0.0, 0.0, 0.0]]));
        cover(&self.device, enc, "r3d-depth", target, false, &layout, &pipeline, &[(0, u.binding()), (1, wgpu::BindingResource::TextureView(depth))]);
    }

    /// The frame's samples as one linear picture, for its effects.
    pub fn resolve(&self, scratch: &Scratch, enc: &mut Recorder, target: &wgpu::TextureView, from: &Present) {
        self.end(scratch, enc, RESOLVE, target, &Present { marks: None, ..*from });
    }

    /// The frame on its canvas: tone mapped, encoded, premultiplied.
    pub fn present(&self, scratch: &Scratch, enc: &mut Recorder, target: &wgpu::TextureView, format: wgpu::TextureFormat, from: &Present) {
        self.end(scratch, enc, end(from.picture.is_some(), from.marks.is_some(), format), target, from);
    }

    fn end(&self, scratch: &Scratch, enc: &mut Recorder, over: Over, target: &wgpu::TextureView, from: &Present) {
        let (layout, pipeline) = self.pass(over);
        let u = scratch.push(bytemuck::cast_slice(&from.uniforms));
        let mut bindings = vec![(0, u.binding())];
        match from.picture {
            Some(p) => bindings.push((3, wgpu::BindingResource::TextureView(p))),
            None => bindings.push((1, wgpu::BindingResource::TextureView(from.samples))),
        }
        bindings.extend(from.marks.map(|m| (2, wgpu::BindingResource::TextureView(m))));
        cover_area(&self.device, enc, if over == RESOLVE { "r3d-resolve" } else { "r3d-present" }, target, false, &layout, &pipeline, &bindings, from.area);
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
