//! What every [`Renderer3D`] on one device shares: modules, layouts, pipelines, samplers and stand-in textures.

use super::*;

/// GPU state every [`Renderer3D`] on one device can share: shader modules,
/// bind group and pipeline layouts, pipelines (per target format), the DFG
/// LUT and samplers. [`Shared3D::get`] returns the device's live one, so
/// renderers built with [`Renderer3D::with_shared`] compile each pipeline
/// once; it is freed with the last renderer that holds it.
pub struct Shared3D {
    pub(super) device: wgpu::Device,
    pub(super) queue: wgpu::Queue,
    pub(super) module: wgpu::ShaderModule,
    pub(super) shadow_module: wgpu::ShaderModule,
    pub(super) frame_layout: wgpu::BindGroupLayout,
    pub(super) draw_layout: wgpu::BindGroupLayout,
    pub(super) shadow_layout: wgpu::BindGroupLayout,
    /// A material's maps: all of them for built-in materials, the first two for user shaders (whose own textures take the rest).
    pub(super) maps_layout: wgpu::BindGroupLayout,
    pub(super) map_layout: wgpu::BindGroupLayout,
    pub(super) mip_layout: wgpu::BindGroupLayout,
    pub(super) pipe_layout: wgpu::PipelineLayout,
    pub(super) shadow_pipe_layout: wgpu::PipelineLayout,
    pub(super) mip_pipeline: wgpu::RenderPipeline,
    pub(super) dfg_view: wgpu::TextureView,
    pub(super) sampler: wgpu::Sampler,
    pub(super) shadow_sampler: wgpu::Sampler,
    /// Trilinear, clamped: the layers' sampler.
    pub(super) mip_sampler: wgpu::Sampler,
    pub(super) sky_sampler: wgpu::Sampler,
    pub(super) deform: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    pub(super) indirect: std::cell::OnceCell<IndirectPasses>,
    pub(super) environment: EnvPasses,
    pub(super) displaced_layout: std::cell::OnceCell<wgpu::PipelineLayout>,
    /// A layer stack's atlas: a picture into its tile, a level from the one above.
    pub(super) atlas: std::cell::OnceCell<(wgpu::RenderPipeline, wgpu::RenderPipeline)>,
    pub(super) displaced_pipelines: RefCell<HashMap<(u8, bool, VertexShape), wgpu::RenderPipeline>>,
    pub(super) id_module: std::cell::OnceCell<wgpu::ShaderModule>,
    pub(super) id_pipelines: std::cell::RefCell<HashMap<PipeKey, wgpu::RenderPipeline>>,
    pub(super) white: wgpu::TextureView,
    /// Layers with nothing in them, and a depth nothing is nearer than.
    pub(super) no_layers: wgpu::TextureView,
    pub(super) far: wgpu::TextureView,
    /// A shadow map with nothing in it, for passes that draw into the real ones.
    pub(super) no_shadow: wgpu::TextureView,
    pub(super) white_color: wgpu::Buffer,
    pub(super) passes: Passes,
    pub(super) pipelines: Mutex<HashMap<PipeKey, wgpu::RenderPipeline>>,
    pub(super) shadow_pipelines: Mutex<HashMap<(u8, bool, VertexShape), wgpu::RenderPipeline>>,
    pub(super) samplers: Mutex<HashMap<u8, wgpu::Sampler>>,
}

impl Drop for Shared3D {
    fn drop(&mut self) {
        for v in [&self.dfg_view, &self.white, &self.no_layers, &self.far, &self.no_shadow] {
            v.texture().destroy();
        }
        self.white_color.destroy();
    }
}

thread_local! {
    static SHARED: RefCell<Vec<Weak<Shared3D>>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn texture_entry(binding: u32, visibility: wgpu::ShaderStages, sample_type: wgpu::TextureSampleType, dim: wgpu::TextureViewDimension) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Texture { sample_type, view_dimension: dim, multisampled: false },
        count: None,
    }
}

pub(super) fn sampler_entry(binding: u32, visibility: wgpu::ShaderStages, ty: wgpu::SamplerBindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Sampler(ty), count: None }
}

impl Shared3D {
    /// The shared resources of `device`: the one a live renderer already
    /// holds, or a new one (kept only as long as some renderer holds it).
    #[allow(clippy::arc_with_non_send_sync)]
    pub fn get(device: &wgpu::Device, queue: &wgpu::Queue) -> Arc<Shared3D> {
        SHARED.with(|list| {
            let mut list = list.borrow_mut();
            list.retain(|w| w.strong_count() > 0);
            if let Some(s) = list.iter().filter_map(Weak::upgrade).find(|s| s.device == *device) {
                return s;
            }
            let s = Arc::new(Shared3D::new(device, queue));
            list.push(Arc::downgrade(&s));
            s
        })
    }

    pub(super) fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Shared3D {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-mesh"),
            source: wgpu::ShaderSource::Wgsl(crate::hooks::MESH_WGSL.into()),
        });
        let shadow_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-shadow"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/shadow.wgsl").into()),
        });
        let mip_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-mip"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/mip.wgsl").into()),
        });
        let vf = wgpu::ShaderStages::VERTEX_FRAGMENT;
        let fs = wgpu::ShaderStages::FRAGMENT;
        let float = wgpu::TextureSampleType::Float { filterable: true };
        let d2 = wgpu::TextureViewDimension::D2;
        let uniform = |binding, visibility, dynamic| wgpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: dynamic, min_binding_size: None },
            count: None,
        };
        let frame_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-frame"),
            entries: &[
                uniform(0, vf, false),
                texture_entry(1, vf, float, d2),
                sampler_entry(2, vf, wgpu::SamplerBindingType::Filtering),
                texture_entry(3, vf, wgpu::TextureSampleType::Depth, wgpu::TextureViewDimension::D2Array),
                sampler_entry(4, vf, wgpu::SamplerBindingType::Comparison),
                texture_entry(5, vf, float, wgpu::TextureViewDimension::D2Array),
                sampler_entry(6, vf, wgpu::SamplerBindingType::Filtering),
                texture_entry(7, vf, wgpu::TextureSampleType::Float { filterable: false }, d2),
                texture_entry(8, vf, float, d2),
                sampler_entry(9, vf, wgpu::SamplerBindingType::Filtering),
            ],
        });
        let draw_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-draw"),
            entries: &[
                uniform(0, vf, true),
                // The frame's material stacks (renderer/stack.rs).
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: fs,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
            ],
        });
        let shadow_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-shadow"),
            entries: &[uniform(0, wgpu::ShaderStages::VERTEX, true)],
        });
        let map_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-map"),
            entries: &[
                texture_entry(0, fs, float, d2),
                sampler_entry(1, fs, wgpu::SamplerBindingType::Filtering),
                texture_entry(2, fs, float, d2),
                sampler_entry(3, fs, wgpu::SamplerBindingType::Filtering),
            ],
        });
        let maps_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-maps"),
            entries: &(0..MAP_SLOTS as u32)
                .flat_map(|i| {
                    // The last slot, the displacement map, moves vertices.
                    let stage = if i as usize == MAP_SLOTS - 1 { wgpu::ShaderStages::VERTEX } else { fs };
                    [texture_entry(i * 2, stage, float, d2), sampler_entry(i * 2 + 1, stage, wgpu::SamplerBindingType::Filtering)]
                })
                .collect::<Vec<_>>(),
        });
        let mip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-mip"),
            entries: &[texture_entry(0, fs, float, d2), sampler_entry(1, fs, wgpu::SamplerBindingType::Filtering)],
        });
        let pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d"),
            bind_group_layouts: &[Some(&frame_layout), Some(&draw_layout), Some(&maps_layout)],
            immediate_size: 0,
        });
        let shadow_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-shadow"),
            bind_group_layouts: &[Some(&shadow_layout)],
            immediate_size: 0,
        });
        let mip_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-mip"),
            bind_group_layouts: &[Some(&mip_layout)],
            immediate_size: 0,
        });
        let mip_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-mip"),
            layout: Some(&mip_pipe_layout),
            vertex: wgpu::VertexState { module: &mip_module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module: &mip_module,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: HDR_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let dfg = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-dfg"),
            size: wgpu::Extent3d { width: 16, height: 16, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rg16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &dfg, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            bytemuck::cast_slice(&DFG_LUT),
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(16 * 4), rows_per_image: Some(16) },
            wgpu::Extent3d { width: 16, height: 16, depth_or_array_layers: 1 },
        );
        let linear = |label, mipmap: bool| {
            device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some(label),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: if mipmap { wgpu::MipmapFilterMode::Linear } else { wgpu::MipmapFilterMode::Nearest },
                ..Default::default()
            })
        };
        let shadow_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("r3d-shadow-cmp"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            compare: Some(wgpu::CompareFunction::LessEqual),
            ..Default::default()
        });
        Shared3D {
            device: device.clone(),
            queue: queue.clone(),
            module,
            shadow_module,
            frame_layout,
            draw_layout,
            shadow_layout,
            maps_layout,
            map_layout,
            mip_layout,
            pipe_layout,
            shadow_pipe_layout,
            mip_pipeline,
            dfg_view: dfg.create_view(&Default::default()),
            sampler: linear("r3d-linear", false),
            shadow_sampler,
            mip_sampler: linear("r3d-trilinear", true),
            deform: Default::default(),
            atlas: Default::default(),
            indirect: Default::default(),
            environment: Default::default(),
            displaced_layout: Default::default(),
            displaced_pipelines: Default::default(),
            id_module: Default::default(),
            id_pipelines: Default::default(),
            // A panorama's left edge meets its right one.
            sky_sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("r3d-sky"),
                address_mode_u: wgpu::AddressMode::Repeat,
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: wgpu::MipmapFilterMode::Linear,
                ..Default::default()
            }),
            white: upload_rgba(device, queue, &[255; 4], 1, 1, false, false),
            no_layers: upload_rgba(device, queue, &[0; 4], 1, 1, false, false)
                .texture()
                .create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() }),
            far: {
                let t = device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-far"),
                    size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::R32Float,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                queue.write_texture(
                    t.as_image_copy(),
                    bytemuck::cast_slice(&[FAR]),
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4), rows_per_image: Some(1) },
                    wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                );
                t.create_view(&Default::default())
            },
            no_shadow: device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-no-shadow"),
                    size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: DEPTH_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() }),
            white_color: init_buffer(device, queue, "r3d-white-color", bytemuck::cast_slice(&[1.0f32; 3]), wgpu::BufferUsages::VERTEX),
            passes: Passes::new(device),
            pipelines: Mutex::new(HashMap::new()),
            shadow_pipelines: Mutex::new(HashMap::new()),
            samplers: Mutex::new(HashMap::new()),
        }
    }

    pub(super) fn sampler(&self, key: u8) -> wgpu::Sampler {
        let mut samplers = self.samplers.lock().unwrap();
        samplers
            .entry(key)
            .or_insert_with(|| {
                let wrap = |w: u8| match w {
                    1 => wgpu::AddressMode::Repeat,
                    2 => wgpu::AddressMode::MirrorRepeat,
                    _ => wgpu::AddressMode::ClampToEdge,
                };
                let filter = |nearest: bool| if nearest { wgpu::FilterMode::Nearest } else { wgpu::FilterMode::Linear };
                self.device.create_sampler(&wgpu::SamplerDescriptor {
                    label: Some("r3d-map"),
                    address_mode_u: wrap(key & 3),
                    address_mode_v: wrap((key >> 2) & 3),
                    mag_filter: filter(key & 16 != 0),
                    // three: minFilter "nearest" is NearestFilter (no mips),
                    // else LinearMipmapLinearFilter.
                    min_filter: filter(key & 32 != 0),
                    mipmap_filter: if key & 32 != 0 { wgpu::MipmapFilterMode::Nearest } else { wgpu::MipmapFilterMode::Linear },
                    lod_max_clamp: if key & 32 != 0 { 0.0 } else { 32.0 },
                    // WebGPU takes anisotropy only with every filter linear.
                    anisotropy_clamp: if key & 48 != 0 { 1 } else { [1, 4, 8, 16][(key >> 6) as usize & 3] },
                    ..Default::default()
                })
            })
            .clone()
    }
}

/// Creates an RGBA8 texture from straight-alpha rows, with a box-filtered mip
/// chain when `mips` (in linear light when `srgb`, like WebGL's
/// `generateMipmap` on an sRGB texture).
pub(super) fn upload_rgba(device: &wgpu::Device, queue: &wgpu::Queue, rgba: &[u8], w: u32, h: u32, srgb: bool, mips: bool) -> wgpu::TextureView {
    let (w, h) = (w.max(1), h.max(1));
    let levels = if mips { 32 - w.max(h).leading_zeros() } else { 1 };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("r3d-texture"),
        size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: levels,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: if srgb { wgpu::TextureFormat::Rgba8UnormSrgb } else { wgpu::TextureFormat::Rgba8Unorm },
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let to_lin = |c: u8| if srgb { srgb_to_linear(c as f32 / 255.0) } else { c as f32 / 255.0 };
    let to_byte = |v: f32| {
        let v = v.clamp(0.0, 1.0);
        let e = if srgb { if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 } } else { v };
        (e * 255.0 + 0.5) as u8
    };
    let mut level: Vec<u8> = rgba[..(w * h * 4) as usize].to_vec();
    let (mut lw, mut lh) = (w, h);
    for mip in 0..levels {
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: mip, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            &level,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(lw * 4), rows_per_image: Some(lh) },
            wgpu::Extent3d { width: lw, height: lh, depth_or_array_layers: 1 },
        );
        if mip + 1 == levels {
            break;
        }
        let (nw, nh) = ((lw / 2).max(1), (lh / 2).max(1));
        let mut next = vec![0u8; (nw * nh * 4) as usize];
        for y in 0..nh {
            for x in 0..nw {
                let mut acc = [0f32; 4];
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let sx = (x * 2 + dx).min(lw - 1);
                    let sy = (y * 2 + dy).min(lh - 1);
                    let i = ((sy * lw + sx) * 4) as usize;
                    for c in 0..3 {
                        acc[c] += to_lin(level[i + c]);
                    }
                    acc[3] += level[i + 3] as f32 / 255.0;
                }
                let o = ((y * nw + x) * 4) as usize;
                for c in 0..3 {
                    next[o + c] = to_byte(acc[c] / 4.0);
                }
                next[o + 3] = ((acc[3] / 4.0).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            }
        }
        level = next;
        lw = nw;
        lh = nh;
    }
    tex.create_view(&Default::default())
}
