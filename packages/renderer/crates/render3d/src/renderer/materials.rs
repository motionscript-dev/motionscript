//! A material as a draw reads it: its uniform block, the pictures it binds, and what its pipeline must have compiled in;
//! and the shadow pass of a mesh whose heights move it, or that is cut out.

use super::*;

pub(super) const G_SHEEN: u32 = 1;
pub(super) const G_BRUSHED: u32 = 2;
pub(super) const G_BRUSHED_MAP: u32 = 4;
pub(super) const G_FILM: u32 = 8;
pub(super) const G_FILM_MAP: u32 = 16;
pub(super) const G_HEIGHT: u32 = 32;
pub(super) const G_GLASS: u32 = 64;
/// Per source (colour 0, roughness 1, normal 2, height 3), shifted by its index.
pub(super) const G_SUNK: u32 = 128;
pub(super) const G_NOISE: u32 = 256;
pub(super) const G_CASTS_NONE: u32 = 4096;
pub(super) const G_LETS_OUT: u32 = 65536;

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
        let mut wraps = 0u32;
        let mut occlusion = 0;
        let lit = m.lit(lines);
        let shaded = lit || (m.kind == MaterialKind::Toon && !lines);
        let loaded = |o: &Option<MapDesc>| o.filter(|o| self.textures.contains_key(&o.texture));
        let mut bind = |slot: usize, o: MapDesc| {
            keys[slot] = (o.texture, sampler_key(&o));
            flips |= (o.flip_y as u32) << slot | (o.second as u32) << (16 + slot);
        };
        if let Some(o) = loaded(&m.maps.color) {
            flags |= F_MAP;
            bind(S_COLOR, o);
            if let Some(fill) = m.place.fill {
                flags |= if fill.object { F_FILL | F_FILL_OBJECT } else { F_FILL };
            }
        }
        if let Some(p) = self.packs.surface(m, shaded, &self.textures) {
            flags |= p.has;
            wraps |= p.wraps;
            // How dark a corner is is often measured over the whole mesh, beside pictures that repeat.
            let second = |o: &Option<MapDesc>| loaded(o).is_some_and(|o| o.second);
            bind(S_ORM, MapDesc { second: second(&m.maps.roughness) || second(&m.maps.metalness), ..p.map });
            occlusion = (second(&m.maps.occlusion) as u32) << 31;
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
            if m.any(|m| m.sheen.color != Vec3::ZERO) {
                feat |= G_SHEEN;
            }
            if m.glassy() {
                feat |= G_GLASS;
            }
            if m.any(|m| m.brushed.amount != 0.0) {
                feat |= G_BRUSHED;
                let (sin, cos) = m.brushed.angle.sin_cos();
                brushed = [m.brushed.amount * cos, m.brushed.amount * sin, m.brushed.up, 0.0];
            }
            if m.any(|m| m.film.amount > 0.0) {
                feat |= G_FILM;
            }
            if let Some(p) = self.packs.finish(m, &self.textures) {
                feat |= p.has;
                wraps |= p.wraps << 16;
                bind(S_FINISH, p.map);
            }
        }

        let mesh = kind == DrawKind::Mesh && !lines;
        let mut noise = [[0.0; 4]; 4];
        for (i, n) in m.noise.of.iter().enumerate() {
            let read = match i {
                0 => true,
                3 => mesh,
                _ => shaded,
            };
            if let Some(n) = n.filter(|_| read) {
                feat |= G_NOISE << i;
                noise[i] = n;
            }
        }
        if mesh && m.relief.height != 0.0 {
            let used = if m.relief.by_pixels { G_SUNK } else { G_HEIGHT };
            if let Some(o) = loaded(&m.maps.height) {
                feat |= used;
                bind(S_HEIGHT, o);
            }
            if feat & (G_NOISE << 3) != 0 {
                feat |= used;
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
        let fill = m.place.fill.map_or([0.0; 6], |f| f.rows);
        // Where only a layer has one, there is none of the mesh's own, but of a kind that can be worked out.
        let sheen = if m.sheen.color == Vec3::ZERO { Sheen { roughness: 1.0, ..m.sheen } } else { m.sheen };
        let film = if m.film.amount > 0.0 { m.film } else { Film { amount: 0.0, ior: 1.3, thickness: [400.0; 2] } };
        // Its layers aren't seen through with it (`paint_stack`).
        let opacity = if m.stacked(lines) { m.opacity } else { m.opacity * m.strength };
        Dressed {
            uniform: DrawU {
                color: v4(m.color, opacity),
                emissive: v4(m.emission, m.environment),
                pbr: [m.roughness, metalness, m.alpha_test, if m.kind == MaterialKind::Sprite { m.turn } else { m.size }],
                flags: [shader_kind(m.kind), flags, flips | occlusion, m.place.breakup.map_or(0, |[x, y]| x | y << 16)],
                map0: [t[0], t[1], t[2], m.relief.normal],
                map1: [t[3], t[4], t[5], m.relief.occlusion],
                layer0: [coat.amount, coat.roughness, glass.amount, glass.thickness],
                layer1: [m.ior, glass.depth.max(0.0), dash[0], dash[1]],
                layer2: v4(glass.tint, if lines { dash[2] } else { 0.0 }),
                feat: [feat, wraps, 0, 0],
                sheen: v4(sheen.color, sheen.roughness),
                brushed,
                film: [film.amount, film.ior, film.thickness[0], film.thickness[1]],
                disp: [m.relief.height, -m.relief.level * m.relief.height, m.place.sharpness, 0.0],
                noise,
                noise_lo: m.noise.colors[0].to_array(),
                noise_hi: m.noise.colors[1].to_array(),
                unit: [1.0, 1.0, 1.0, 0.0],
                within: v4(m.inside().reach(), m.subsurface.amount),
                through: v4(m.subsurface.color, 0.0),
                copies: [[0.0; 4]; 6],
                fill0: [fill[0], fill[1], fill[2], 0.0],
                fill1: [fill[3], fill[4], fill[5], 0.0],
            },
            keys,
        }
    }
}

/// A row of a 3x2 that reads 0 to 1 across the box from `lo` to `hi`, made to read what lies there. A box with no
/// width reads its middle.
pub(super) fn over_box([a, b, c, _]: [f32; 4], lo: Vec3, hi: Vec3) -> [f32; 4] {
    let size = (hi - lo).abs();
    let [x, y] = [(a, lo.x, size.x), (b, lo.y, size.y)].map(|(k, lo, size)| if size > 1e-9 { (k / size, -k * lo / size) } else { (0.0, k * 0.5) });
    [x.0, y.0, c + x.1 + y.1, 0.0]
}

impl Shared3D {
    /// The shadow pass of a mesh its heights move, or of one that is cut out: `vs_dressed_shadow` of `mesh/vertex.wgsl`, over the main
    /// pass's groups and the shadow layer's projection in group 3.
    pub(super) fn make_dressed_shadow(&self, cut: bool, shape: VertexShape) -> wgpu::RenderPipeline {
        let layout = self.dressed_shadow_layout.get_or_init(|| {
            self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("r3d-dressed-shadow"),
                bind_group_layouts: &[Some(&self.frame_layout), Some(&self.draw_layout), Some(&self.maps_layout), Some(&self.shadow_layout)],
                immediate_size: 0,
            })
        });
        let (layout, entry) = if shape.clustered { (self.clustered_shadow_layouts().1, "vs_dressed_clusters") } else { (layout, "vs_dressed_shadow") };
        let layouts = user::vertex_layouts(shape);
        let told = Switches::colour(shape).told("");
        let told = told.each_ref().map(|(name, v)| (name.as_str(), *v));
        let module = self.mesh_module(&told, &[entry, "fs_cut_shadow"][..1 + cut as usize]);
        self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-dressed-shadow"),
            layout: Some(layout),
            vertex: wgpu::VertexState { module: &module, entry_point: Some(entry), compilation_options: Default::default(), buffers: if shape.clustered { &[] } else { &layouts } },
            primitive: Default::default(),
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::LessEqual),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            fragment: cut.then(|| wgpu::FragmentState { module: &module, entry_point: Some("fs_cut_shadow"), compilation_options: Default::default(), targets: &[] }),
            multiview_mask: None,
            cache: None,
        })
    }
}
