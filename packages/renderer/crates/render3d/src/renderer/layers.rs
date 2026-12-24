//! The material layers beyond three's core set (sheen, anisotropy, iridescence, triplanar and noise sources,
//! displacement): the uniform block the mesh module reads them from, and the shadow pass of a displaced mesh.

use super::*;

pub(super) const G_SHEEN: u32 = 1;
pub(super) const G_ANISOTROPY: u32 = 2;
pub(super) const G_ANISOTROPY_MAP: u32 = 4;
pub(super) const G_IRIDESCENCE: u32 = 8;
pub(super) const G_IRIDESCENCE_MAP: u32 = 16;
pub(super) const G_DISPLACEMENT: u32 = 32;
/// Per source (map 0, roughness 1, normal 2, displacement 3), shifted by its index.
pub(super) const G_TRIPLANAR: u32 = 256;
pub(super) const G_NOISE: u32 = 4096;

/// Where the extra maps sit in a [`MapKey`]: anisotropy, iridescence thickness, displacement.
const EXTRA_KEYS: usize = 8;

/// `DrawU`'s tail, field for field as `mesh/frame.wgsl` declares it after `maps`.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct LayersU {
    feat: [u32; 4],
    sheen: [f32; 4],
    aniso: [f32; 4],
    irid: [f32; 4],
    disp: [f32; 4],
    noise: [[f32; 4]; 4],
    noise_lo: [f32; 4],
    noise_hi: [f32; 4],
    xmaps: [[f32; 4]; 3],
}

impl LayersU {
    /// Noise or a triplanar map changes the roughness from place to place.
    pub(super) fn varies_roughness(&self) -> bool {
        self.feat[0] & ((G_TRIPLANAR | G_NOISE) << 1) != 0
    }

    pub(super) fn displaced(&self) -> bool {
        self.feat[0] & G_DISPLACEMENT != 0
    }

    /// Where the draw's material stack starts in the stack buffer, in vec4s, and how many layers it has.
    pub(super) fn set_stack(&mut self, at: u32, count: u32) {
        self.feat[2] = at;
        self.feat[3] = count;
    }
}

impl Renderer3D {
    /// The layers `m` turns on, with the maps they read put in `keys`; a source projected triplanar takes its map's
    /// uv flag out of `flags`. `lit`: a built-in standard or physical draw; `mesh`: one whose vertices may move.
    pub(super) fn layers(&self, m: &MaterialDesc, lit: bool, mesh: bool, keys: &mut MapKey, flags: &mut u32) -> LayersU {
        let l = &m.layers;
        let mut u = LayersU::zeroed();
        let loaded = |o: &Option<MapDesc>| o.clone().filter(|o| self.textures.contains_key(&o.texture));
        let mut extra = |i: usize, o: &MapDesc, u: &mut LayersU| {
            u.xmaps[i] = [o.transform[2], o.transform[5], o.transform[0], o.transform[4]];
            u.feat[1] |= (o.flip_y as u32) << i;
            keys[EXTRA_KEYS + i] = (o.texture, sampler_key(o));
        };
        if lit && l.sheen != Vec3::ZERO {
            u.feat[0] |= G_SHEEN;
            u.sheen = v4(l.sheen, l.sheen_roughness);
        }
        if lit && l.anisotropy != 0.0 {
            u.feat[0] |= G_ANISOTROPY;
            let (sin, cos) = l.anisotropy_rotation.sin_cos();
            u.aniso = [l.anisotropy * cos, l.anisotropy * sin, 0.0, 0.0];
            if let Some(o) = loaded(&l.anisotropy_map) {
                u.feat[0] |= G_ANISOTROPY_MAP;
                extra(0, &o, &mut u);
            }
        }
        if lit && l.iridescence > 0.0 {
            u.feat[0] |= G_IRIDESCENCE;
            u.irid = [l.iridescence, l.iridescence_ior, l.iridescence_thickness[0], l.iridescence_thickness[1]];
            if let Some(o) = loaded(&l.iridescence_map) {
                u.feat[0] |= G_IRIDESCENCE_MAP;
                extra(1, &o, &mut u);
            }
        }
        let displacement = loaded(&l.displacement_map);
        for (s, source) in l.sources.iter().enumerate() {
            match *source {
                Source::Noise(c) if s < 3 || mesh => {
                    u.feat[0] |= G_NOISE << s;
                    u.noise[s] = c;
                }
                Source::Triplanar => {
                    let uv_flag = match s {
                        0 => F_MAP,
                        1 => F_NORMAL_MAP << 1,
                        2 => F_NORMAL_MAP,
                        _ => 0,
                    };
                    if (uv_flag != 0 && *flags & uv_flag != 0) || (s == 3 && displacement.is_some()) {
                        u.feat[0] |= G_TRIPLANAR << s;
                        *flags &= !uv_flag;
                    }
                }
                _ => {}
            }
        }
        if mesh && (u.feat[0] & (G_NOISE << 3) != 0 || displacement.is_some()) {
            u.feat[0] |= G_DISPLACEMENT;
            u.disp[0] = l.displacement[0];
            u.disp[1] = l.displacement[1];
            if let Some(o) = &displacement {
                extra(2, o, &mut u);
            }
        }
        u.disp[2] = l.triplanar_sharpness;
        u.noise_lo = l.noise_colors[0].to_array();
        u.noise_hi = l.noise_colors[1].to_array();
        u
    }
}

/// How far a material's displacement may move a vertex, for bounds.
pub(super) fn displacement_reach(m: &MaterialDesc) -> f32 {
    let l = &m.layers;
    if l.displacement_map.is_none() && !matches!(l.sources[3], Source::Noise(_)) {
        return 0.0;
    }
    l.displacement[0].abs() + l.displacement[1].abs()
}

impl Shared3D {
    /// A displaced mesh's shadow pass: `mesh/vertex.wgsl`'s `vs_displaced_shadow`, over the main pass's groups and the shadow
    /// layer's projection in group 3.
    pub(super) fn displaced_shadow_pipeline(&self, cull: u8, cw: bool, shape: VertexShape) -> wgpu::RenderPipeline {
        let layout = self.displaced_layout.get_or_init(|| {
            self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("r3d-displaced-shadow"),
                bind_group_layouts: &[Some(&self.frame_layout), Some(&self.draw_layout), Some(&self.maps_layout), Some(&self.shadow_layout)],
                immediate_size: 0,
            })
        });
        self.displaced_pipelines
            .borrow_mut()
            .entry((cull, cw, shape))
            .or_insert_with(|| {
                let layouts = user::vertex_layouts(shape);
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("r3d-displaced-shadow"),
                    layout: Some(layout),
                    vertex: wgpu::VertexState { module: &self.module, entry_point: Some("vs_displaced_shadow"), compilation_options: Default::default(), buffers: &layouts },
                    primitive: wgpu::PrimitiveState {
                        front_face: if cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                        cull_mode: match cull {
                            1 => Some(wgpu::Face::Back),
                            2 => Some(wgpu::Face::Front),
                            _ => None,
                        },
                        ..Default::default()
                    },
                    depth_stencil: Some(wgpu::DepthStencilState {
                        format: DEPTH_FORMAT,
                        depth_write_enabled: Some(true),
                        depth_compare: Some(wgpu::CompareFunction::LessEqual),
                        stencil: Default::default(),
                        bias: Default::default(),
                    }),
                    multisample: Default::default(),
                    fragment: None,
                    multiview_mask: None,
                    cache: None,
                })
            })
            .clone()
    }
}
