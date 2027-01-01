//! Subframe accumulation: a frame drawn several times (through the shutter,
//! across a pixel, the lens and a light's area) and averaged in linear light.
//! Each sample renders into an RGBA8 target like a readback, a compute pass
//! adds it to an f32 sum, and the output draws the sum's average instead of
//! the scene until the next frame begins.
//!
//! A sample's shift moves what ends at the frame's edge off the outermost pixels of one side, so those leave that sample out.

use std::collections::HashMap;

pub(crate) struct Accum {
    size: (u32, u32),
    sample: Option<(wgpu::Texture, wgpu::TextureView)>,
    sum: Option<wgpu::Buffer>,
    add_uniform: Option<wgpu::Buffer>,
    resolve_uniform: Option<wgpu::Buffer>,
    add: Option<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    resolve_layout: Option<(wgpu::BindGroupLayout, wgpu::PipelineLayout, wgpu::ShaderModule)>,
    resolve: HashMap<wgpu::TextureFormat, wgpu::RenderPipeline>,
    /// Samples added since the frame began.
    pub count: u32,
    /// How many of them count: in the first, the inner and the last column, for the first, the inner and the last row.
    weights: [[f32; 3]; 3],
    /// The output shows the average rather than the scene.
    pub showing: bool,
    /// This frame's sum fits on the device; when not, samples are drawn and dropped.
    pub enabled: bool,
}

impl Default for Accum {
    fn default() -> Self {
        Accum {
            size: (0, 0),
            sample: None,
            sum: None,
            add_uniform: None,
            resolve_uniform: None,
            add: None,
            resolve_layout: None,
            resolve: HashMap::new(),
            count: 0,
            weights: Default::default(),
            showing: false,
            enabled: false,
        }
    }
}

fn uniform_entry(binding: u32, visibility: wgpu::ShaderStages) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
        count: None,
    }
}

fn storage_entry(binding: u32, visibility: wgpu::ShaderStages, read_only: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None },
        count: None,
    }
}

/// What a sample counts for in the first, the inner and the last of `n` pixels across, `shift` of a pixel along: next to nothing where the
/// shift leaves a part of one bare, and not nothing, for a corner that every sample leaves bare.
fn counts(shift: f32, n: u32) -> [f32; 3] {
    let bare = |b: bool| if b && n > 1 { 1e-3 } else { 1.0 };
    [bare(shift > 0.0), 1.0, bare(shift < 0.0)]
}

impl Accum {
    /// Whether a `w`×`h` sum fits in one storage binding on `device`.
    pub fn fits(device: &wgpu::Device, w: u32, h: u32) -> bool {
        let bytes = w as u64 * h as u64 * 16;
        let limits = device.limits();
        bytes <= limits.max_storage_buffer_binding_size as u64 && bytes <= limits.max_buffer_size
    }

    /// Starts a frame: nothing summed, the scene shown again.
    pub fn begin(&mut self, enabled: bool) {
        self.count = 0;
        self.showing = false;
        self.enabled = enabled;
    }

    /// The target a sample renders into, (re)made at `w`×`h` with the sum.
    pub fn target(&mut self, device: &wgpu::Device, w: u32, h: u32) -> wgpu::TextureView {
        if self.size != (w, h) || self.sample.is_none() {
            if let Some((t, _)) = self.sample.take() {
                t.destroy();
            }
            if let Some(b) = self.sum.take() {
                b.destroy();
            }
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("accum-sample"),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let view = texture.create_view(&Default::default());
            self.sample = Some((texture, view));
            self.sum = Some(device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("accum-sum"),
                size: (w as u64 * h as u64 * 16).max(16),
                usage: wgpu::BufferUsages::STORAGE,
                mapped_at_creation: false,
            }));
            self.size = (w, h);
            self.count = 0;
        }
        self.sample.as_ref().unwrap().1.clone()
    }

    /// Records adding the sample target to the sum; the first sample of a frame replaces it. `shift`: how far right and down the
    /// sample moved the picture.
    pub fn record_add(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, shift: [f32; 2]) -> Box<dyn FnOnce(&mut wgpu::CommandEncoder)> {
        let (layout, pipeline) = self.add.get_or_insert_with(|| {
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("accum-add"),
                source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("shaders/accum_add.wgsl")).into()),
            });
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("accum-add"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::COMPUTE,
                        ty: wgpu::BindingType::Texture {
                            sample_type: wgpu::TextureSampleType::Float { filterable: false },
                            view_dimension: wgpu::TextureViewDimension::D2,
                            multisampled: false,
                        },
                        count: None,
                    },
                    storage_entry(1, wgpu::ShaderStages::COMPUTE, false),
                    uniform_entry(2, wgpu::ShaderStages::COMPUTE),
                ],
            });
            let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("accum-add"),
                bind_group_layouts: &[Some(&layout)],
                immediate_size: 0,
            });
            let pipeline = ms_render3d::kept::works(device, (), wgpu::ComputePipelineDescriptor {
                label: Some("accum-add"),
                layout: Some(&pl),
                module: &module,
                entry_point: Some("add"),
                compilation_options: Default::default(),
                cache: None,
            });
            (layout, pipeline)
        });
        let uniform = self.add_uniform.get_or_insert_with(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("accum-add"),
                size: 48,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        let (w, h) = self.size;
        let first = u32::from(self.count == 0);
        let [columns, rows] = [counts(shift[0], w), counts(shift[1], h)];
        let mut words = [w, h, first, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for i in 0..3 {
            words[4 + i] = columns[i].to_bits();
            words[8 + i] = rows[i].to_bits();
        }
        if first == 1 {
            self.weights = Default::default();
        }
        for (all, row) in self.weights.iter_mut().zip(rows) {
            for (one, column) in all.iter_mut().zip(columns) {
                *one += row * column;
            }
        }
        queue.write_buffer(uniform, 0, bytemuck::cast_slice(&words));
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("accum-add"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&self.sample.as_ref().unwrap().1) },
                wgpu::BindGroupEntry { binding: 1, resource: self.sum.as_ref().unwrap().as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: uniform.as_entire_binding() },
            ],
        });
        let pipeline = pipeline.clone();
        self.count += 1;
        Box::new(move |enc: &mut wgpu::CommandEncoder| {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("accum-add"), timestamp_writes: None });
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(w.div_ceil(8), h.div_ceil(8), 1);
        })
    }

    /// Records the average into `view` (`format`, this accumulator's size).
    pub fn record_resolve(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, enc: &mut wgpu::CommandEncoder, view: &wgpu::TextureView, format: wgpu::TextureFormat) {
        let (layout, pl, module) = self.resolve_layout.get_or_insert_with(|| {
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("accum-resolve"),
                source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("shaders/accum_resolve.wgsl")).into()),
            });
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("accum-resolve"),
                entries: &[storage_entry(0, wgpu::ShaderStages::FRAGMENT, true), uniform_entry(1, wgpu::ShaderStages::FRAGMENT)],
            });
            let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("accum-resolve"),
                bind_group_layouts: &[Some(&layout)],
                immediate_size: 0,
            });
            (layout, pl, module)
        });
        let pipeline = self.resolve.entry(format).or_insert_with(|| {
            ms_render3d::kept::draws(device, (), wgpu::RenderPipelineDescriptor {
                label: Some("accum-resolve"),
                layout: Some(pl),
                vertex: wgpu::VertexState { module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module,
                    entry_point: Some("fs"),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                }),
                multiview_mask: None,
                cache: None,
            })
        });
        let uniform = self.resolve_uniform.get_or_insert_with(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("accum-resolve"),
                size: 64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        let (w, h) = self.size;
        let encode = u32::from(!format.is_srgb());
        let mut words = [0u32; 16];
        words[..3].copy_from_slice(&[w, h, encode]);
        for (row, weights) in self.weights.iter().enumerate() {
            for (column, weight) in weights.iter().enumerate() {
                words[4 + 4 * row + column] = (1.0 / weight).to_bits();
            }
        }
        queue.write_buffer(uniform, 0, bytemuck::cast_slice(&words));
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("accum-resolve"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: self.sum.as_ref().unwrap().as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: uniform.as_entire_binding() },
            ],
        });
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("accum-resolve"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..3, 0..1);
    }
}
