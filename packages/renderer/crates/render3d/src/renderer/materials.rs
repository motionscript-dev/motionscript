//! A material as a draw reads it: its uniform block, the pictures it binds, and what its pipeline must have compiled in;
//! and the shadow pass of a mesh whose heights move it.

use super::*;

pub(super) const G_SHEEN: u32 = 1;
pub(super) const G_BRUSHED: u32 = 2;
pub(super) const G_BRUSHED_MAP: u32 = 4;
pub(super) const G_FILM: u32 = 8;
pub(super) const G_FILM_MAP: u32 = 16;
pub(super) const G_HEIGHT: u32 = 32;
/// Per source (colour 0, roughness 1, normal 2, height 3), shifted by its index.
pub(super) const G_NOISE: u32 = 256;

/// How the shaders tell materials apart (`draw.flags.x`); 4 is the background.
pub(super) fn shader_kind(kind: MaterialKind) -> u32 {
    match kind {
        MaterialKind::Lit | MaterialKind::User => 1,
        MaterialKind::Normal => 2,
        MaterialKind::Shadow => 3,
        MaterialKind::Toon => 5,
        MaterialKind::Depth => 6,
        MaterialKind::Unlit | MaterialKind::Points | MaterialKind::Line | MaterialKind::Sprite => 0,
    }
}

pub(super) struct Dressed {
    /// Without what only the draw knows: its flags, object, stack and mirror.
    pub(super) uniform: DrawU,
    pub(super) keys: MapKey,
    pub(super) mapped: bool,
    pub(super) layered: bool,
    /// A picture, noise or layer makes it smoother in places than its own roughness says.
    pub(super) varies: bool,
}

impl Dressed {
    pub(super) fn moves(&self) -> bool {
        self.uniform.feat[0] & G_HEIGHT != 0
    }
}

impl Renderer3D {
    /// `m` with the pictures the host has provided; one that isn't there yet leaves its value as it is, but for metal:
    /// a metalness is 1 only for its picture's sake, and what should be wood must not flash up as gold. `kind` is the
    /// draw's: heights move only a mesh's vertices.
    pub(super) fn dress(&self, m: &MaterialDesc, kind: DrawKind, lines: bool) -> Dressed {
        let mut keys = NO_MAPS;
        let mut flags = 0u32;
        let mut feat = 0u32;
        let mut flips = 0u32;
        let lit = m.kind == MaterialKind::Lit && !lines;
        let shaded = lit || (m.kind == MaterialKind::Toon && !lines);
        let loaded = |o: &Option<MapDesc>| o.filter(|o| self.textures.contains_key(&o.texture));
        let mut bind = |slot: usize, o: MapDesc| {
            keys[slot] = (o.texture, sampler_key(&o));
            flips |= (o.flip_y as u32) << slot;
        };
        if m.surface.is_none() {
            if let Some(o) = loaded(&m.maps.color) {
                flags |= F_MAP;
                bind(S_COLOR, o);
            }
            if let Some((o, channels)) = self.packs.surface(m, shaded, &self.textures) {
                flags |= channels;
                bind(S_ORM, o);
            }
        }
        if shaded {
            if let Some(o) = loaded(&m.maps.normal) {
                flags |= F_NORMAL_MAP;
                bind(S_NORMAL, o);
            }
            if let Some(o) = loaded(&m.maps.emission) {
                flags |= F_EMISSION_MAP;
                bind(S_EMISSION, o);
            }
        }
        if let Some(o) = loaded(&m.ramp).filter(|_| m.kind == MaterialKind::Toon) {
            flags |= F_RAMP;
            bind(S_RAMP, o);
        }

        let mut brushed = [0.0; 4];
        if lit {
            if m.sheen.color != Vec3::ZERO {
                feat |= G_SHEEN;
            }
            if m.brushed.amount != 0.0 {
                feat |= G_BRUSHED;
                let (sin, cos) = m.brushed.angle.sin_cos();
                brushed = [m.brushed.amount * cos, m.brushed.amount * sin, 0.0, 0.0];
            }
            if m.film.amount > 0.0 {
                feat |= G_FILM;
            }
            if let Some((o, channels)) = self.packs.finish(m, &self.textures) {
                feat |= channels;
                bind(S_FINISH, o);
            }
        }

        let mesh = kind == DrawKind::Mesh && !lines && m.surface.is_none();
        let mut noise = [[0.0; 4]; 4];
        for (i, n) in m.noise.of.iter().enumerate() {
            let read = match i {
                0 => m.surface.is_none(),
                3 => mesh,
                _ => shaded,
            };
            if let Some(n) = n.filter(|_| read) {
                feat |= G_NOISE << i;
                noise[i] = n;
            }
        }
        if mesh && m.relief.height != 0.0 {
            if let Some(o) = loaded(&m.maps.height) {
                feat |= G_HEIGHT;
                bind(S_HEIGHT, o);
            }
            if feat & (G_NOISE << 3) != 0 {
                feat |= G_HEIGHT;
            }
        }
        match m.place.projection {
            Projection::Uv => {}
            Projection::Object => flags |= F_PROJECTED,
            Projection::World => flags |= F_PROJECTED | F_WORLD,
        }
        let mut t = m.place.rows;
        if kind == DrawKind::Points {
            // A point's corners are half a tile from its centre.
            t[2] += (t[0] + t[1]) * 0.5;
            t[5] += (t[3] + t[4]) * 0.5;
        }

        let metalness = if m.maps.metalness.is_some() && flags & F_METALNESS == 0 { 0.0 } else { m.metalness };
        let coat = if lit { m.coat } else { Coat::default() };
        let glass = if lit { m.glass } else { Glass::default() };
        let dash = m.dash.unwrap_or([0.0; 3]);
        let pictures = F_NORMAL_MAP | F_EMISSION_MAP | F_OCCLUSION | F_ROUGHNESS | F_METALNESS | F_OPACITY;
        Dressed {
            mapped: flags & pictures != 0 || feat & (G_NOISE | G_NOISE << 1 | G_NOISE << 2) != 0,
            layered: lit && (feat & (G_SHEEN | G_BRUSHED | G_FILM) != 0 || coat.amount > 0.0 || glass.amount > 0.0 || !m.layers.is_empty()),
            varies: flags & F_ROUGHNESS != 0 || feat & (G_NOISE << 1) != 0 || (lit && !m.layers.is_empty()),
            uniform: DrawU {
                color: v4(m.color, m.opacity),
                emissive: v4(m.emission, m.environment),
                pbr: [m.roughness, metalness, m.alpha_test, if m.kind == MaterialKind::Sprite { m.turn } else { m.size }],
                flags: [shader_kind(m.kind), flags, flips, 0],
                map0: [t[0], t[1], t[2], m.relief.normal],
                map1: [t[3], t[4], t[5], m.relief.occlusion],
                layer0: [coat.amount, coat.roughness, glass.amount, glass.thickness],
                layer1: [m.ior, if glass.depth > 0.0 { glass.depth } else { -1.0 }, dash[0], dash[1]],
                layer2: v4(glass.tint, dash[2]),
                feat: [feat, 0, 0, 0],
                sheen: v4(m.sheen.color, m.sheen.roughness),
                brushed,
                film: [m.film.amount, m.film.ior, m.film.thickness[0], m.film.thickness[1]],
                disp: [m.relief.height, -m.relief.level * m.relief.height, m.place.sharpness, 0.0],
                noise,
                noise_lo: m.noise.colors[0].to_array(),
                noise_hi: m.noise.colors[1].to_array(),
            },
            keys,
        }
    }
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
