//! The 2D pipelines and their layouts, made once for a device and a format.

use super::*;

/// A pipeline made when something is first drawn with it: few documents take them all, and a page stands still while a browser makes one.
#[derive(Clone)]
pub(super) struct Pipe(std::rc::Rc<PipeOf>);

pub(super) struct PipeOf {
    device: wgpu::Device,
    label: &'static str,
    layout: wgpu::PipelineLayout,
    module: wgpu::ShaderModule,
    vs: &'static str,
    fs: &'static str,
    target: wgpu::ColorTargetState,
    made: std::cell::OnceCell<wgpu::RenderPipeline>,
}

impl std::ops::Deref for Pipe {
    type Target = wgpu::RenderPipeline;

    fn deref(&self) -> &wgpu::RenderPipeline {
        let PipeOf { device, label, layout, module, vs, fs, target, made } = &*self.0;
        made.get_or_init(|| {
            kept::draws(device, (), wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(layout),
                vertex: wgpu::VertexState { module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState { module, entry_point: Some(fs), compilation_options: Default::default(), targets: &[Some(target.clone())] }),
                multiview_mask: None,
                cache: None,
            })
        })
    }
}

#[derive(Clone)]
pub(super) struct Pipelines {
    pub(super) prim: [Pipe; 4],
    pub(super) clip_mask: Pipe,
    pub(super) mip: Pipe,
    pub(super) mip_srgb: Pipe,
    pub(super) unpremul: Pipe,
    pub(super) normal: Pipe,
    pub(super) normal_mip: Pipe,
    pub(super) comp: [Pipe; 4],
    pub(super) comp_advanced: Pipe,
    pub(super) blur: Pipe,
    pub(super) blit_surface: Pipe,
    pub(super) blit_rgba8: Pipe,
    /// A kept picture's texels as they are, by target format.
    pub(super) copy: Vec<(wgpu::TextureFormat, Pipe)>,
    /// The canvas pass drawn straight into an 8-bit output (surface or
    /// readback), by output format: prim ×4, comp ×4, comp-advanced.
    pub(super) direct: Vec<(wgpu::TextureFormat, [Pipe; 9])>,
    pub(super) effects: std::rc::Rc<EffectPrograms>,
}

pub(super) fn blend_state(i: usize) -> wgpu::BlendState {
    use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as O};
    let over = C { src_factor: F::One, dst_factor: F::OneMinusSrcAlpha, operation: O::Add };
    match i {
        1 => wgpu::BlendState {
            color: C { src_factor: F::One, dst_factor: F::One, operation: O::Add },
            alpha: C { src_factor: F::One, dst_factor: F::One, operation: O::Add },
        },
        4 => {
            let max = C { src_factor: F::One, dst_factor: F::One, operation: O::Max };
            wgpu::BlendState { color: max, alpha: max }
        }
        2 => wgpu::BlendState {
            color: C { src_factor: F::One, dst_factor: F::OneMinusSrc, operation: O::Add },
            alpha: over,
        },
        // Multiply over an opaque target: s·d + d·(1 − sa).
        3 => wgpu::BlendState { color: C { src_factor: F::Dst, dst_factor: F::OneMinusSrcAlpha, operation: O::Add }, alpha: over },
        _ => wgpu::BlendState { color: over, alpha: over },
    }
}

/// What surfaces of one output format share on the shared device.
#[derive(Clone)]
pub(super) struct Core {
    pub(super) globals_layout: wgpu::BindGroupLayout,
    pub(super) comp_layout: wgpu::BindGroupLayout,
    pub(super) image_layout: wgpu::BindGroupLayout,
    pub(super) effect_layout: wgpu::BindGroupLayout,
    pub(super) mip_layout: wgpu::BindGroupLayout,
    pub(super) user_layout: wgpu::BindGroupLayout,
    pub(super) more_layout: wgpu::BindGroupLayout,
    pub(super) user_fill_pl: wgpu::PipelineLayout,
    pub(super) user_effect_pl: wgpu::PipelineLayout,
    pub(super) sampler: wgpu::Sampler,
    pub(super) sampler_nearest: wgpu::Sampler,
    pub(super) image_sampler: wgpu::Sampler,
    pub(super) pipes: Pipelines,
    pub(super) direct_formats: Vec<wgpu::TextureFormat>,
}

pub(super) fn build_core(device: &wgpu::Device, format: wgpu::TextureFormat) -> Core {
    let vis = wgpu::ShaderStages::VERTEX_FRAGMENT;
    let ro_storage = wgpu::BindingType::Buffer {
        ty: wgpu::BufferBindingType::Storage { read_only: true },
        has_dynamic_offset: false,
        min_binding_size: None,
    };
    let dyn_uniform = wgpu::BindingType::Buffer {
        ty: wgpu::BufferBindingType::Uniform,
        has_dynamic_offset: true,
        min_binding_size: None,
    };
    let globals_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("globals"),
        entries: &[
            wgpu::BindGroupLayoutEntry { binding: 0, visibility: vis, ty: dyn_uniform, count: None },
            wgpu::BindGroupLayoutEntry { binding: 1, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 2, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 3, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 4, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 5, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry {
                binding: 6,
                visibility: vis,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2Array,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 7, visibility: vis, ty: ro_storage, count: None },
        ],
    });
    let tex_entry = |binding| wgpu::BindGroupLayoutEntry {
        binding,
        visibility: vis,
        ty: wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable: true },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
        count: None,
    };
    let comp_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("composite"),
        entries: &[
            tex_entry(0),
            tex_entry(1),
            wgpu::BindGroupLayoutEntry {
                binding: 2,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 3, visibility: vis, ty: dyn_uniform, count: None },
            tex_entry(4),
        ],
    });

    let prim_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("prim"),
        source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("../shaders/prim.wgsl")).into()),
    });
    let comp_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("composite"),
        source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("../shaders/composite.wgsl")).into()),
    });
    // group(1) of the shape pipeline: the image an image paint samples.
    let image_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("image"),
        entries: &[
            tex_entry(0),
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
        ],
    });
    let prim_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("prim"),
        bind_group_layouts: &[Some(&globals_layout), Some(&image_layout)],
        immediate_size: 0,
    });
    let comp_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("composite"),
        bind_group_layouts: &[Some(&globals_layout), Some(&comp_layout)],
        immediate_size: 0,
    });

    let make = |label: &'static str, layout: &wgpu::PipelineLayout, module: &wgpu::ShaderModule, vs: &'static str, fs: &'static str, target: wgpu::ColorTargetState| {
        Pipe(std::rc::Rc::new(PipeOf { device: device.clone(), label, layout: layout.clone(), module: module.clone(), vs, fs, target, made: Default::default() }))
    };
    let work_target = |b: Option<wgpu::BlendState>| wgpu::ColorTargetState {
        format: WORK_FORMAT,
        blend: b,
        write_mask: wgpu::ColorWrites::ALL,
    };

    let prim = [0, 1, 2, 3].map(|i| {
        make("prim", &prim_layout, &prim_mod, "vs_quad", "fs_prim", work_target(Some(blend_state(i))))
    });
    let clip_mask = make(
        "clip-mask", &prim_layout, &prim_mod, "vs_clipmask", "fs_clipmask",
        wgpu::ColorTargetState { format: CLIP_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL },
    );
    let comp = [0, 1, 2, 3].map(|i| {
        make("comp", &comp_pl, &comp_mod, "vs_comp", "fs_comp", work_target(Some(blend_state(i))))
    });
    let comp_advanced = make("comp-adv", &comp_pl, &comp_mod, "vs_comp", "fs_comp_advanced", work_target(None));
    let blur = make("blur", &comp_pl, &comp_mod, "vs_full", "fs_blur", work_target(None));
    let out_target = |f| wgpu::ColorTargetState { format: f, blend: None, write_mask: wgpu::ColorWrites::ALL };
    let blit_surface = make("blit", &comp_pl, &comp_mod, "vs_full", "fs_blit", out_target(format));
    let blit_rgba8 = make("blit-rgba8", &comp_pl, &comp_mod, "vs_full", "fs_blit", out_target(wgpu::TextureFormat::Rgba8Unorm));
    let mut direct_formats = vec![format];
    if format != wgpu::TextureFormat::Rgba8Unorm {
        direct_formats.push(wgpu::TextureFormat::Rgba8Unorm);
    }
    let copy: Vec<_> = std::iter::once(WORK_FORMAT)
        .chain(direct_formats.iter().copied())
        .map(|f| (f, make("copy", &comp_pl, &comp_mod, "vs_full", "fs_copy", out_target(f))))
        .collect();
    let direct: Vec<(wgpu::TextureFormat, [Pipe; 9])> = direct_formats
        .into_iter()
        .filter(|f| matches!(f, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Rgba8Unorm))
        .map(|f| {
            let t = |b: Option<wgpu::BlendState>| wgpu::ColorTargetState { format: f, blend: b, write_mask: wgpu::ColorWrites::ALL };
            let set = [
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(0)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(1)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(2)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(3)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(0)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(1)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(2)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(3)))),
                make("comp-adv-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp_advanced", t(None)),
            ];
            (f, set)
        })
        .collect();

    let image_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("image-trilinear"),
        // Repeat in hardware so tiled images wrap seamlessly across tile
        // edges; clamp, mirror and decal are applied to uv in the shader.
        address_mode_u: wgpu::AddressMode::Repeat,
        address_mode_v: wgpu::AddressMode::Repeat,
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        mipmap_filter: wgpu::MipmapFilterMode::Linear,
        ..Default::default()
    });
    let mip_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("mip"),
        source: wgpu::ShaderSource::Wgsl(MIP_WGSL.into()),
    });
    let mip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("mip"),
        entries: &[
            tex_entry(0),
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
        ],
    });
    let mip_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("mip"),
        bind_group_layouts: &[Some(&mip_layout)],
        immediate_size: 0,
    });
    let mip = make("mip", &mip_pl, &mip_mod, "vs", "fs", out_target(IMAGE_FORMAT));
    let mip_srgb = make("mip-srgb", &mip_pl, &mip_mod, "vs", "fs", out_target(wgpu::TextureFormat::Rgba8UnormSrgb));
    let unpremul = make("unpremul", &mip_pl, &mip_mod, "vs", "fs_unpremul", out_target(IMAGE_FORMAT));
    let normal = make("map3d-normal", &mip_pl, &mip_mod, "vs", "fs_normal", out_target(IMAGE_FORMAT));
    let normal_mip = make("map3d-normal-mip", &mip_pl, &mip_mod, "vs", "fs_normal_mip", out_target(IMAGE_FORMAT));
    let effect_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("effect"),
        entries: &[
            tex_entry(0),
            tex_entry(1),
            tex_entry(2),
            wgpu::BindGroupLayoutEntry {
                binding: 3,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 4,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 5, visibility: vis, ty: dyn_uniform, count: None },
            tex_entry(6),
        ],
    });
    let direct_formats: Vec<wgpu::TextureFormat> = direct.iter().map(|d| d.0).collect();
    let user_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("user-params"),
        entries: &[wgpu::BindGroupLayoutEntry { binding: 0, visibility: vis, ty: dyn_uniform, count: None }],
    });
    let more_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("user-textures"),
        entries: &[tex_entry(0), tex_entry(1), tex_entry(2)],
    });
    let user_fill_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("user-fill"),
        bind_group_layouts: &[Some(&globals_layout), Some(&image_layout), Some(&user_layout), Some(&more_layout)],
        immediate_size: 0,
    });
    let user_effect_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("user-effect"),
        bind_group_layouts: &[Some(&effect_layout), Some(&user_layout)],
        immediate_size: 0,
    });

    let effects = std::rc::Rc::new(EffectPrograms::new(device, &effect_layout, WORK_FORMAT));
    let sampler_nearest = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("nearest-clamp"),
        ..Default::default()
    });
    let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("linear-clamp"),
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        ..Default::default()
    });
    Core {
        globals_layout,
        comp_layout,
        image_layout,
        effect_layout,
        mip_layout,
        user_layout,
        more_layout,
        user_fill_pl,
        user_effect_pl,
        sampler,
        sampler_nearest,
        image_sampler,
        pipes: Pipelines { effects, prim, clip_mask, mip, mip_srgb, unpremul, normal, normal_mip, comp, comp_advanced, blur, blit_surface, blit_rgba8, copy, direct },
        direct_formats,
    }
}
