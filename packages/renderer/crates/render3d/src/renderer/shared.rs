//! What every [`Renderer3D`] on one device shares: modules, layouts, pipelines, samplers and stand-in textures.

use super::*;
use crate::trimmed::Modules;

/// What `ms_clusters::pack` wrote, wherever its numbers are held.
pub type KeptClusters = dyn std::ops::Deref<Target = [u32]>;

/// GPU state every [`Renderer3D`] on one device shares: shader modules,
/// bind group and pipeline layouts, pipelines, the DFG
/// LUT and samplers. Whoever made the device keeps it with the device, so
/// renderers built with [`Renderer3D::with_shared`] compile each pipeline
/// once; it is freed with the last renderer that holds it. Never found by
/// comparing devices: wgpu's handles of two natively made ones can be equal.
pub struct Shared3D {
    pub(super) device: wgpu::Device,
    pub(super) queue: wgpu::Queue,
    pub(super) modules: Modules,
    pub(super) shadow_module: wgpu::ShaderModule,
    pub(super) frame_layout: wgpu::BindGroupLayout,
    pub(super) draw_layout: wgpu::BindGroupLayout,
    pub(super) shadow_layout: wgpu::BindGroupLayout,
    /// A material's maps, all of them; and those a user shader binds beside its own textures, by which (`PipeKey::slots`).
    pub(super) maps_layout: wgpu::BindGroupLayout,
    pub(super) some_maps: RefCell<HashMap<u16, wgpu::BindGroupLayout>>,
    pub(super) mip_layout: wgpu::BindGroupLayout,
    pub(super) pipe_layout: wgpu::PipelineLayout,
    /// The frame's with what rays go through and what they met (`rays.rs`).
    pub(super) hit_frame_layout: wgpu::BindGroupLayout,
    pub(super) hit_pipe_layout: wgpu::PipelineLayout,
    pub(super) shadow_pipe_layout: wgpu::PipelineLayout,
    pub(super) mip_pipeline: wgpu::RenderPipeline,
    pub(super) reduce_layout: wgpu::BindGroupLayout,
    /// A shadow map's reductions: see `shaders/reduce.wgsl`.
    pub(super) reduce_pipelines: [wgpu::RenderPipeline; 2],
    pub(super) depth_sampler: wgpu::Sampler,
    pub(super) dfg_view: wgpu::TextureView,
    pub(super) sampler: wgpu::Sampler,
    pub(super) shadow_sampler: wgpu::Sampler,
    /// Trilinear, clamped: the layers' sampler.
    pub(super) mip_sampler: wgpu::Sampler,
    pub(super) sky_sampler: wgpu::Sampler,
    pub(super) bounced: std::cell::OnceCell<bounced::BouncedPasses>,
    pub(super) reflected: std::cell::OnceCell<reflected::ReflectedPasses>,
    pub(super) stood: std::cell::OnceCell<stood::StoodPasses>,
    pub(super) deform: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    pub(super) bands: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    pub(super) bars: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    pub(super) felt: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    pub(super) indirect: std::cell::OnceCell<IndirectPasses>,
    pub(super) panels: std::cell::OnceCell<panels::PanelPasses>,
    pub(super) environment: EnvPasses,
    pub(super) dressed_shadow_layout: std::cell::OnceCell<wgpu::PipelineLayout>,
    /// A layer stack's atlas: a picture into its tile, a level from the one above.
    pub(super) atlas: std::cell::OnceCell<(wgpu::RenderPipeline, wgpu::RenderPipeline)>,
    pub(super) packs: std::cell::OnceCell<packs::PackPasses>,
    pub(super) covers: std::cell::OnceCell<covers::CoverPasses>,
    pub(super) id_modules: Modules,
    pub(super) traced_modules: Modules,
    pub(super) told_module: std::cell::OnceCell<Arc<Module>>,
    pub(super) white: wgpu::TextureView,
    /// Layers with nothing in them, and a depth nothing is nearer than.
    pub(super) no_layers: wgpu::TextureView,
    pub(super) far: wgpu::TextureView,
    /// A shadow map with nothing in it, for passes that draw into the real ones.
    pub(super) no_shadow: wgpu::TextureView,
    pub(super) white_color: wgpu::Buffer,
    /// A vertex's `charts::Lay` with nothing in it, for every one of a mesh.
    pub(super) no_lay: wgpu::Buffer,
    /// Stands in for a mesh's own folds, and has none.
    pub(super) no_folds: wgpu::Buffer,
    /// Stands in for a mesh's own `within::Within`.
    pub(super) solid: wgpu::Buffer,
    pub(super) passes: Passes,
    pub(super) compiled: Compiled,
    pub(super) ahead: RefCell<looks::Ahead>,
    pub(super) samplers: Mutex<HashMap<u8, wgpu::Sampler>>,
    /// Whether it is worth telling the GPU what is in front before it shades any of it.
    pub(super) depth_first: bool,
    /// The largest error in pixels a mesh of many triangles is drawn with, by its clusters; none are where there is none.
    pub cluster_pixels: Option<f32>,
    /// The host makes the clusters, on time of its own.
    pub clusters_by_host: bool,
    /// Those that came with a file, by their mesh's key: taken before any are made here.
    pub kept_clusters: RefCell<HashMap<u64, Rc<KeptClusters>>>,
    /// A frame hangs on nothing but its time, and waits for what it lacks: an export's.
    pub exact: std::cell::Cell<bool>,
    pub(super) clusters: std::cell::OnceCell<clusters::Passes>,
    pub(super) stands: [std::cell::OnceCell<crowd::Stands>; 2],
}

/// Whether the GPU draws a tile at a time, as Apple's and phones' do. Such a one finds out by itself what is in front before it shades.
fn draws_tiles(device: &wgpu::Device) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        let info = device.as_webgpu().map(|d| d.adapter_info()).filter(|i| !i.is_undefined());
        info.is_some_and(|i| matches!(i.vendor().as_str(), "apple" | "arm" | "img-tec" | "qualcomm"))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        device.adapter_info().transient_saves_memory == Some(true)
    }
}

impl Drop for Shared3D {
    fn drop(&mut self) {
        for v in [&self.dfg_view, &self.white, &self.no_layers, &self.far, &self.no_shadow] {
            v.texture().destroy();
        }
        self.white_color.destroy();
        self.no_lay.destroy();
        self.solid.destroy();
    }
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

/// Those of `frame_layout`, which every fragment has room for.
pub(super) const FRAME_TEXTURES: u32 = 6;

/// A material's pictures in `slots`.
fn maps_layout(device: &wgpu::Device, slots: u16) -> wgpu::BindGroupLayout {
    let entries: Vec<_> = (0..MAP_SLOTS)
        .filter(|i| slots & 1 << i != 0)
        .flat_map(|i| {
            // Heights move vertices, or pixels look for them, as a hit's do for its vertices.
            let stage = match i {
                S_HEIGHT if slots & HEIGHTS_BY_PIXELS != 0 => wgpu::ShaderStages::VERTEX_FRAGMENT,
                S_HEIGHT => wgpu::ShaderStages::VERTEX,
                _ => wgpu::ShaderStages::FRAGMENT,
            };
            let dim = if i >= S_COVER_COLOR { wgpu::TextureViewDimension::D2Array } else { wgpu::TextureViewDimension::D2 };
            let at = i as u32 * 2;
            [texture_entry(at, stage, wgpu::TextureSampleType::Float { filterable: true }, dim), sampler_entry(at + 1, stage, wgpu::SamplerBindingType::Filtering)]
        })
        .collect();
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-maps"), entries: &entries })
}

impl Shared3D {
    pub(super) fn some_maps(&self, slots: u16) -> wgpu::BindGroupLayout {
        self.some_maps.borrow_mut().entry(slots).or_insert_with(|| maps_layout(&self.device, slots)).clone()
    }

    /// `canvas`: the format its renderers draw into.
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, canvas: wgpu::TextureFormat) -> Shared3D {
        let shadow_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-shadow"),
            source: wgpu::ShaderSource::Wgsl(bare!(include_str!("../shaders/shadow.wgsl")).into()),
        });
        let mip_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-mip"),
            source: wgpu::ShaderSource::Wgsl(bare!(include_str!("../shaders/mip.wgsl")).into()),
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
        let mut frame_entries = vec![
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
                texture_entry(10, fs, float, wgpu::TextureViewDimension::D2Array),
                sampler_entry(11, fs, wgpu::SamplerBindingType::NonFiltering),
        ];
        let frame_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-frame"), entries: &frame_entries });
        let words = |binding, visibility| wgpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None },
            count: None,
        };
        let draw_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-draw"),
            entries: &[
                uniform(0, vf, true),
                // The frame's material stacks (renderer/stack.rs), the mesh's folds (folds.rs), and what its vertices have of them (renderer/felt.rs).
                words(1, fs),
                words(2, fs),
                words(3, vf),
            ],
        });
        let shadow_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-shadow"),
            entries: &[uniform(0, wgpu::ShaderStages::VERTEX, true)],
        });
        let maps_layout = maps_layout(device, u16::MAX);
        let mip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-mip"),
            entries: &[texture_entry(0, fs, float, d2), sampler_entry(1, fs, wgpu::SamplerBindingType::Filtering)],
        });
        let pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d"),
            bind_group_layouts: &[Some(&frame_layout), Some(&draw_layout), Some(&maps_layout)],
            immediate_size: 0,
        });
        frame_entries.extend([words(12, fs), words(13, fs)]);
        let hit_frame_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-hit-frame"), entries: &frame_entries });
        let hit_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-hit"),
            bind_group_layouts: &[Some(&hit_frame_layout), Some(&draw_layout), Some(&maps_layout)],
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

        let reduce_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-reduce"),
            entries: &[texture_entry(0, fs, wgpu::TextureSampleType::Depth, d2), sampler_entry(1, fs, wgpu::SamplerBindingType::NonFiltering)],
        });
        let depth_sampler = device.create_sampler(&wgpu::SamplerDescriptor { label: Some("r3d-depth"), ..Default::default() });
        let reduce_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-reduce"),
            source: wgpu::ShaderSource::Wgsl(bare!(include_str!("../shaders/reduce.wgsl")).into()),
        });
        let reduce_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-reduce"),
            bind_group_layouts: &[Some(&reduce_layout)],
            immediate_size: 0,
        });
        let reduce_pipelines = ["fs_first", "fs_next"].map(|entry| device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-reduce"),
            layout: Some(&reduce_pipe_layout),
            vertex: wgpu::VertexState { module: &reduce_module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
            primitive: Default::default(),
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::Always),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState { module: &reduce_module, entry_point: Some(entry), compilation_options: Default::default(), targets: &[] }),
            multiview_mask: None,
            cache: None,
        }));

        let dfg = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-dfg"),
            // The soft boxes' three tables of 32 (`dfg.rs`), and in the last quarter the one of all light.
            size: wgpu::Extent3d { width: 64, height: 64, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let table = |x: u32, y: u32, side: u32, texels: &[u8]| {
            queue.write_texture(
                wgpu::TexelCopyTextureInfo { texture: &dfg, mip_level: 0, origin: wgpu::Origin3d { x, y, z: 0 }, aspect: wgpu::TextureAspect::All },
                texels,
                wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(side * 8), rows_per_image: Some(side) },
                wgpu::Extent3d { width: side, height: side, depth_or_array_layers: 1 },
            );
        };
        for (texels, (x, y)) in AREA_TABLES.chunks(AREA_TABLES.len() / 3).zip([(0, 0), (32, 0), (0, 32)]) {
            table(x, y, 32, texels);
        }
        let dfg_texels: Vec<u16> = DFG_LUT.chunks(2).flat_map(|p| [p[0], p[1], 0, 0]).collect();
        table(32, 32, 16, bytemuck::cast_slice(&dfg_texels));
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
            // Never a reduction: naga's Metal takes the level a compare names as none named.
            lod_max_clamp: 0.0,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            compare: Some(wgpu::CompareFunction::LessEqual),
            ..Default::default()
        });
        Shared3D {
            depth_first: !draws_tiles(device),
            cluster_pixels: None,
            clusters_by_host: cfg!(target_arch = "wasm32"),
            kept_clusters: Default::default(),
            exact: std::cell::Cell::new(!cfg!(target_arch = "wasm32")),
            clusters: Default::default(),
            stands: Default::default(),
            device: device.clone(),
            queue: queue.clone(),
            modules: Default::default(),
            shadow_module,
            frame_layout,
            draw_layout,
            shadow_layout,
            maps_layout,
            some_maps: Default::default(),
            mip_layout,
            pipe_layout,
            hit_frame_layout,
            hit_pipe_layout,
            shadow_pipe_layout,
            mip_pipeline,
            reduce_layout,
            reduce_pipelines,
            depth_sampler,
            dfg_view: dfg.create_view(&Default::default()),
            sampler: linear("r3d-linear", false),
            shadow_sampler,
            mip_sampler: linear("r3d-trilinear", true),
            bounced: Default::default(),
            reflected: Default::default(),
            stood: Default::default(),
            deform: Default::default(),
            bands: Default::default(),
            bars: Default::default(),
            felt: Default::default(),
            atlas: Default::default(),
            packs: Default::default(),
            covers: Default::default(),
            indirect: Default::default(),
            panels: Default::default(),
            environment: Default::default(),
            dressed_shadow_layout: Default::default(),
            id_modules: Default::default(),
            traced_modules: Default::default(),
            told_module: Default::default(),
            // A panorama's left edge meets its right one.
            sky_sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("r3d-sky"),
                address_mode_u: wgpu::AddressMode::Repeat,
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: wgpu::MipmapFilterMode::Linear,
                ..Default::default()
            }),
            white: upload_rgba(device, queue, &[255; 4], 1, 1, TextureKind::Data, false),
            no_layers: upload_rgba(device, queue, &[0; 4], 1, 1, TextureKind::Data, false)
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
            no_lay: init_buffer(device, queue, "r3d-no-lay", bytemuck::bytes_of(&charts::Lay::default()), wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
            no_folds: buffer(device, "r3d-no-folds", 48, wgpu::BufferUsages::STORAGE),
            solid: init_buffer(device, queue, "r3d-solid", bytemuck::bytes_of(&Within::UNKNOWN), wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
            white_color: init_buffer(device, queue, "r3d-white-color", bytemuck::cast_slice(&[1.0f32, 1.0, 1.0, 0.0]), wgpu::BufferUsages::VERTEX),
            passes: Passes::new(device),
            compiled: Default::default(),
            ahead: RefCell::new(looks::Ahead::new(canvas)),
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

/// An RGBA8 texture from straight-alpha rows, with its smaller levels where `mips`: each the 2x2 average of the one
/// above, as its `kind` averages.
pub(super) fn upload_rgba(device: &wgpu::Device, queue: &wgpu::Queue, rgba: &[u8], w: u32, h: u32, kind: TextureKind, mips: bool) -> wgpu::TextureView {
    let (w, h) = (w.max(1), h.max(1));
    let levels = if mips { mip_levels(w, h) } else { 1 };
    let srgb = kind == TextureKind::Color;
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
    let mut level: Vec<u8> = rgba[..(w * h * 4) as usize].to_vec();
    if kind == TextureKind::Normal {
        for p in level.chunks_exact_mut(4) {
            p.copy_from_slice(&normal_bytes(normal_of(p), 0.0));
        }
    }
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
        let mut next = Vec::with_capacity((nw * nh * 4) as usize);
        for y in 0..nh {
            for x in 0..nw {
                let four = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(dx, dy)| {
                    let i = (((y * 2 + dy).min(lh - 1) * lw + (x * 2 + dx).min(lw - 1)) * 4) as usize;
                    [level[i], level[i + 1], level[i + 2], level[i + 3]]
                });
                next.extend(match kind {
                    TextureKind::Normal => mean_normal(&four),
                    _ => mean_texel(&four, srgb),
                });
            }
        }
        level = next;
        lw = nw;
        lh = nh;
    }
    tex.create_view(&Default::default())
}

fn byte(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

fn mean_texel(four: &[[u8; 4]; 4], srgb: bool) -> [u8; 4] {
    std::array::from_fn(|c| {
        let curved = srgb && c < 3;
        let mean = four.iter().map(|p| p[c] as f32 / 255.0).map(|v| if curved { srgb_to_linear(v) } else { v }).sum::<f32>() / 4.0;
        byte(if !curved {
            mean
        } else if mean <= 0.0031308 {
            mean * 12.92
        } else {
            1.055 * mean.powf(1.0 / 2.4) - 0.055
        })
    })
}

fn normal_of(texel: &[u8]) -> Vec3 {
    (Vec3::new(texel[0] as f32, texel[1] as f32, texel[2] as f32) / 127.5 - 1.0).try_normalize().unwrap_or(Vec3::Z)
}

fn normal_bytes(n: Vec3, spread: f32) -> [u8; 4] {
    let n = n * 0.5 + 0.5;
    [byte(n.x), byte(n.y), byte(n.z), byte(spread)]
}

/// The mean direction, and the root of how much the normals under it differ: what they differed by already, and by how
/// much their mean falls short of one (twice the variance of their slope).
fn mean_normal(four: &[[u8; 4]; 4]) -> [u8; 4] {
    let mean = four.iter().map(|p| normal_of(p)).sum::<Vec3>() / 4.0;
    let under = four.iter().map(|p| (p[3] as f32 / 255.0).powi(2)).sum::<f32>() / 4.0;
    let spread = under + (1.0 - mean.length_squared()).max(0.0);
    normal_bytes(mean.try_normalize().unwrap_or(Vec3::Z), spread.sqrt())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_smaller_level_keeps_what_a_normal_map_loses() {
        let flat = [128, 128, 255, 0];
        assert_eq!(mean_normal(&[flat; 4])[3], 0);
        let ridges = [[218, 128, 218, 0], [38, 128, 218, 0], [218, 128, 218, 0], [38, 128, 218, 0]];
        let mean = mean_normal(&ridges);
        assert!(mean[0].abs_diff(128) <= 1 && mean[2] == 255, "{mean:?}");
        // Slopes of 45 degrees either way: half the light a mirror would hold together is gone.
        assert!(mean[3].abs_diff((0.5f32.sqrt() * 255.0) as u8) <= 2, "{mean:?}");
        assert!(mean_normal(&[mean; 4])[3].abs_diff(mean[3]) <= 1);
    }

    #[test]
    fn colour_is_averaged_in_linear_light() {
        let checks = [[255, 255, 255, 255], [0, 0, 0, 255], [255, 255, 255, 255], [0, 0, 0, 255]];
        assert_eq!(mean_texel(&checks, true)[0], 188);
        assert_eq!(mean_texel(&checks, false)[0], 128);
    }
}
