//! The passes around a scene: its sky's map, the depth shaders read, bloom, the tone map after post, and sorting.

use crate::hooks::without_maps;
use crate::renderer::HDR_FORMAT;
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;

const TONEMAP: &str = include_str!("shaders/tonemap.part.txt");

/// A fullscreen pass of `passes.wgsl`, by its fragment entry.
pub struct Passes {
    device: wgpu::Device,
    layout: wgpu::BindGroupLayout,
    module: wgpu::ShaderModule,
    pipe_layout: wgpu::PipelineLayout,
    pipelines: RefCell<HashMap<&'static str, wgpu::RenderPipeline>>,
    pub linear: wgpu::Sampler,
    depth: OnceCell<(wgpu::BindGroupLayout, wgpu::RenderPipeline)>,
    post: OnceCell<(wgpu::BindGroupLayout, wgpu::PipelineLayout, wgpu::ShaderModule)>,
    post_pipelines: RefCell<HashMap<(&'static str, wgpu::TextureFormat), wgpu::RenderPipeline>>,
    tonemap: RefCell<HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>>,
    sort: OnceCell<Sorter>,
}

pub struct Sorter {
    layout: wgpu::BindGroupLayout,
    keys: wgpu::ComputePipeline,
    swap: wgpu::ComputePipeline,
}

impl Passes {
    pub fn new(device: &wgpu::Device) -> Passes {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-passes"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/passes.wgsl").into()),
        });
        let fs = wgpu::ShaderStages::FRAGMENT;
        let texture = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: fs,
            ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
            count: None,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-passes"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: fs,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
                texture(1),
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: fs, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
                texture(3),
            ],
        });
        let pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-passes"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let linear = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("r3d-passes"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        Passes {
            device: device.clone(),
            layout,
            module,
            pipe_layout,
            pipelines: RefCell::new(HashMap::new()),
            linear,
            depth: OnceCell::new(),
            post: OnceCell::new(),
            post_pipelines: RefCell::new(HashMap::new()),
            tonemap: RefCell::new(HashMap::new()),
            sort: OnceCell::new(),
        }
    }

    fn pipeline(&self, entry: &'static str) -> wgpu::RenderPipeline {
        self.pipelines
            .borrow_mut()
            .entry(entry)
            .or_insert_with(|| {
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some(entry),
                    layout: Some(&self.pipe_layout),
                    vertex: wgpu::VertexState { module: &self.module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &self.module,
                        entry_point: Some(entry),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format: HDR_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            })
            .clone()
    }

    /// Draws `entry` into `target`, reading `src` and `base`.
    pub fn draw(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder, entry: &'static str, target: &wgpu::TextureView, src: &wgpu::TextureView, base: &wgpu::TextureView, sampler: &wgpu::Sampler, a: [f32; 4], texel: [f32; 4]) {
        let u = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("r3d-pass"), size: 32, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        queue.write_buffer(&u, 0, bytemuck::cast_slice(&[a, texel]));
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-pass"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(sampler) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(base) },
            ],
        });
        let mut pass = begin(enc, entry, target);
        pass.set_pipeline(&self.pipeline(entry));
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// Draws `entry` of `post.wgsl` over `target`, reading `src` and `data` (view distance, or object ids). `blend`
    /// puts it onto what is there instead of in its place.
    #[allow(clippy::too_many_arguments)]
    pub fn post(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, blend: Option<wgpu::BlendState>, src: &wgpu::TextureView, data: &wgpu::TextureView, uniforms: [[f32; 4]; 4]) {
        let (layout, pipe_layout, module) = self.post.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-post"), source: wgpu::ShaderSource::Wgsl(include_str!("shaders/post.wgsl").into()) });
            let texture = |binding, filterable| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
                count: None,
            };
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-post"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                        count: None,
                    },
                    texture(1, true),
                    wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
                    texture(3, false),
                ],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-post"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            (layout, pl, module)
        });
        let pipeline = self
            .post_pipelines
            .borrow_mut()
            .entry((entry, format))
            .or_insert_with(|| {
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some(entry),
                    layout: Some(pipe_layout),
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
            })
            .clone();
        let u = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("r3d-post"), size: 64, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        queue.write_buffer(&u, 0, bytemuck::cast_slice(&uniforms));
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-post"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&self.linear) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(data) },
            ],
        });
        let load = if blend.is_some() { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT) };
        let mut pass = begin_with(enc, entry, target, load);
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// Copies a multisampled depth buffer's first sample into `target` (R32Float) as view distance.
    pub fn copy_depth(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder, depth: &wgpu::TextureView, target: &wgpu::TextureView, a: [f32; 4]) {
        let (layout, pipeline) = self.depth.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-depth"), source: wgpu::ShaderSource::Wgsl(include_str!("shaders/depth.wgsl").into()) });
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-depth"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                        count: None,
                    },
                    wgpu::BindGroupLayoutEntry {
                        binding: 1,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Depth, view_dimension: wgpu::TextureViewDimension::D2, multisampled: true },
                        count: None,
                    },
                ],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-depth"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("r3d-depth"),
                layout: Some(&pl),
                vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &module,
                    entry_point: Some("fs"),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState { format: wgpu::TextureFormat::R32Float, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                }),
                multiview_mask: None,
                cache: None,
            });
            (layout, pipeline)
        });
        let u = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("r3d-depth"), size: 16, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        queue.write_buffer(&u, 0, bytemuck::cast_slice(&a));
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-depth"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(depth) },
            ],
        });
        let mut pass = begin(enc, "r3d-depth", target);
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }

    /// The tone map into `format`, on the renderer's own frame group (its `trans_tex` the HDR image).
    pub fn tonemap_pipeline(&self, frame_layout: &wgpu::BindGroupLayout, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
        self.tonemap
            .borrow_mut()
            .entry(format)
            .or_insert_with(|| {
                let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-tonemap"), source: wgpu::ShaderSource::Wgsl(format!("{}{TONEMAP}", without_maps()).into()) });
                let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-tonemap"), bind_group_layouts: &[Some(frame_layout)], immediate_size: 0 });
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("r3d-tonemap"),
                    layout: Some(&pl),
                    vertex: wgpu::VertexState { module: &module, entry_point: Some("vs_tonemap"), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &module,
                        entry_point: Some("fs_tonemap"),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            })
            .clone()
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
    pub fn sort(&self, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder, elements: &wgpu::Buffer, order: &wgpu::Buffer, count: u32, stride: u32, position: u32, plane: [f32; 4]) {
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
        let u = self.device.create_buffer(&wgpu::BufferDescriptor { label: Some("r3d-sort"), size: data.len() as u64, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        queue.write_buffer(&u, 0, &data);
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-sort"),
            layout: &s.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &u, offset: 0, size: wgpu::BufferSize::new(48) }) },
                wgpu::BindGroupEntry { binding: 1, resource: elements.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: order.as_entire_binding() },
            ],
        });
        for (i, _) in steps.iter().enumerate() {
            let mut cp = enc.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("r3d-sort"), timestamp_writes: None });
            cp.set_pipeline(if i == 0 { &s.keys } else { &s.swap });
            cp.set_bind_group(0, &group, &[(i * 256) as u32]);
            cp.dispatch_workgroups(if i == 0 { n.div_ceil(256) } else { (n / 2).div_ceil(256) }, 1, 1);
        }
    }
}

pub fn begin<'e>(enc: &'e mut wgpu::CommandEncoder, label: &str, target: &wgpu::TextureView) -> wgpu::RenderPass<'e> {
    begin_with(enc, label, target, wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT))
}

fn begin_with<'e>(enc: &'e mut wgpu::CommandEncoder, label: &str, target: &wgpu::TextureView, load: wgpu::LoadOp<wgpu::Color>) -> wgpu::RenderPass<'e> {
    enc.begin_render_pass(&wgpu::RenderPassDescriptor {
        label: Some(label),
        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
            view: target,
            depth_slice: None,
            resolve_target: None,
            ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
        })],
        depth_stencil_attachment: None,
        timestamp_writes: None,
        occlusion_query_set: None,
        multiview_mask: None,
    })
}
