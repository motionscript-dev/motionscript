//! Pictures of one channel each, packed four to a texture: a surface's occlusion, roughness, metalness and opacity, and
//! a finish's scratches and film. A picture that already is what the shader reads (glTF's occlusion, roughness and
//! metalness in one) is bound as it is. This table owns what it draws.

use super::*;

/// Pack ids, above any the host hands out and below the layer stacks' atlases.
const PACK_IDS: u32 = 0xE000_0000;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
/// Frames a pack outlives its last use by.
const KEPT: u64 = 120;

/// What fills red, green, blue and alpha.
type Sources = [Option<MapDesc>; 4];

struct Pack {
    id: u32,
    texture: wgpu::Texture,
    used: u64,
    /// One of its pictures has changed since it was drawn.
    stale: bool,
}

#[derive(Default)]
pub(super) struct Packs {
    packs: HashMap<Sources, Pack>,
    next: u32,
}

/// The one picture that already has `sources` in its channels.
fn alone(sources: &Sources) -> Option<MapDesc> {
    if sources[3].is_some() {
        return None;
    }
    let mut given = sources.iter().flatten();
    let first = given.next()?;
    given.all(|s| s.texture == first.texture && s.flip_y == first.flip_y).then_some(*first)
}

fn surface_sources(m: &MaterialDesc, shaded: bool, textures: &HashMap<u32, wgpu::TextureView>) -> Sources {
    let there = |o: &Option<MapDesc>, read: bool| o.filter(|o| read && textures.contains_key(&o.texture));
    [there(&m.maps.occlusion, shaded), there(&m.maps.roughness, shaded), there(&m.maps.metalness, shaded), there(&m.maps.opacity, m.surface.is_none())]
}

fn finish_sources(m: &MaterialDesc, textures: &HashMap<u32, wgpu::TextureView>) -> Sources {
    let there = |o: &Option<MapDesc>, on: bool| o.filter(|o| on && textures.contains_key(&o.texture));
    let brushed = there(&m.maps.brushed, m.brushed.amount != 0.0);
    [brushed, brushed, brushed, there(&m.maps.film, m.film.amount > 0.0)]
}

impl Packs {
    fn find(&self, sources: Sources) -> Option<MapDesc> {
        alone(&sources).or_else(|| {
            let pack = self.packs.get(&sources)?;
            Some(MapDesc { texture: pack.id, ..*sources.iter().flatten().next()? })
        })
    }

    /// The picture with `m`'s occlusion, roughness, metalness and opacity, and which of them it has (`F_*`).
    pub(super) fn surface(&self, m: &MaterialDesc, shaded: bool, textures: &HashMap<u32, wgpu::TextureView>) -> Option<(MapDesc, u32)> {
        let sources = surface_sources(m, shaded, textures);
        let bits = [F_OCCLUSION, F_ROUGHNESS, F_METALNESS, F_OPACITY];
        let has = sources.iter().zip(bits).filter(|(s, _)| s.is_some()).fold(0, |all, (_, bit)| all | bit);
        Some((self.find(sources)?, has))
    }

    /// The picture with `m`'s scratches and film, and which of them it has (`G_*`).
    pub(super) fn finish(&self, m: &MaterialDesc, textures: &HashMap<u32, wgpu::TextureView>) -> Option<(MapDesc, u32)> {
        let sources = finish_sources(m, textures);
        let has = if sources[0].is_some() { G_BRUSHED_MAP } else { 0 } | if sources[3].is_some() { G_FILM_MAP } else { 0 };
        Some((self.find(sources)?, has))
    }

    /// `texture` has other pixels now.
    pub(super) fn changed(&mut self, texture: u32) {
        for (sources, pack) in &mut self.packs {
            pack.stale |= sources.iter().flatten().any(|s| s.texture == texture);
        }
    }

    /// Lets go of packs of `texture`, or of those no frame has read for a while; returns the ids that are gone.
    pub(super) fn retire(&mut self, frame: u64, texture: Option<u32>, textures: &mut HashMap<u32, wgpu::TextureView>) -> Vec<u32> {
        let mut gone = Vec::new();
        self.packs.retain(|sources, pack| {
            let keep = match texture {
                Some(t) => sources.iter().flatten().all(|s| s.texture != t),
                None => frame.saturating_sub(pack.used) < KEPT,
            };
            if !keep {
                pack.texture.destroy();
                textures.remove(&pack.id);
                gone.push(pack.id);
            }
            keep
        });
        gone
    }

    pub(super) fn destroy(&self) {
        self.packs.values().for_each(|p| p.texture.destroy());
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.packs.len()
    }
}

impl Renderer3D {
    /// Draws the packs `m` reads, unless they are there.
    pub(super) fn pack(&mut self, encoder: &mut Recorder, m: &MaterialDesc) {
        let lit = m.kind == MaterialKind::Lit;
        self.draw_pack(encoder, surface_sources(m, lit || m.kind == MaterialKind::Toon, &self.textures));
        if lit {
            self.draw_pack(encoder, finish_sources(m, &self.textures));
        }
    }

    fn draw_pack(&mut self, encoder: &mut Recorder, sources: Sources) {
        let Some(first) = sources.iter().flatten().next() else { return };
        if alone(&sources).is_some() {
            return;
        }
        let views = sources.map(|s| self.textures[&s.map_or(WHITE.0, |s| s.texture)].clone());
        // As fine as the finest of them.
        let size = |of: fn(&wgpu::Texture) -> u32| views.iter().map(|v| of(v.texture())).max().unwrap_or(1);
        let (w, h) = (size(wgpu::Texture::width), size(wgpu::Texture::height));
        if let Some(pack) = self.packs.packs.get_mut(&sources) {
            pack.used = self.frame_no;
            if !pack.stale {
                return;
            }
            if (pack.texture.width(), pack.texture.height()) == (w, h) {
                pack.stale = false;
                let texture = pack.texture.clone();
                return self.fill_pack(encoder, &texture, &views, first, &sources);
            }
            let old = self.packs.packs.remove(&sources).unwrap();
            old.texture.destroy();
            self.textures.remove(&old.id);
            self.forget_textures(&[old.id]);
        }
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-pack"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: mip_levels(w, h),
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        self.fill_pack(encoder, &texture, &views, first, &sources);
        let id = PACK_IDS + self.packs.next;
        self.packs.next = (self.packs.next + 1) & 0x0FFF_FFFF;
        self.textures.insert(id, texture.create_view(&Default::default()));
        self.packs.packs.insert(sources, Pack { id, texture, used: self.frame_no, stale: false });
    }

    fn fill_pack(&self, encoder: &mut Recorder, texture: &wgpu::Texture, views: &[wgpu::TextureView; 4], first: &MapDesc, sources: &Sources) {
        let passes = self.shared.pack_passes();
        let level = |l: u32| texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: l, mip_level_count: Some(1), ..Default::default() });
        // Its edges wrap as the picture will.
        let sampler = self.shared.sampler(first.wrap_s | first.wrap_t << 2);
        let mut entries: Vec<wgpu::BindGroupEntry> =
            views.iter().enumerate().map(|(i, v)| wgpu::BindGroupEntry { binding: i as u32, resource: wgpu::BindingResource::TextureView(v) }).collect();
        entries.push(wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&sampler) });
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-pack"), layout: &passes.layout, entries: &entries });
        let turned = sources.iter().enumerate().fold(0, |bits, (i, s)| bits | (s.is_some_and(|s| s.flip_y != first.flip_y) as u32) << i);
        let mut above = level(0);
        {
            let mut p = encoder.over("r3d-pack", &above, false);
            p.set_pipeline(&passes.pack);
            p.set_bind_group(0, &group, &[]);
            p.draw(0..3, turned..turned + 1);
        }
        for l in 1..texture.mip_level_count() {
            let view = level(l);
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("r3d-pack"),
                layout: &self.shared.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&above) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.shared.sampler) },
                ],
            });
            let mut p = encoder.over("r3d-pack", &view, false);
            p.set_pipeline(&passes.mip);
            p.set_bind_group(0, &group, &[]);
            p.draw(0..3, 0..1);
            drop(p);
            above = view;
        }
    }
}

/// What draws a pack, and its smaller levels.
pub(super) struct PackPasses {
    layout: wgpu::BindGroupLayout,
    pack: wgpu::RenderPipeline,
    mip: wgpu::RenderPipeline,
}

impl Shared3D {
    fn pack_passes(&self) -> &PackPasses {
        self.packs.get_or_init(|| {
            let fs = wgpu::ShaderStages::FRAGMENT;
            let mut entries: Vec<wgpu::BindGroupLayoutEntry> =
                (0..4).map(|i| shared::texture_entry(i, fs, wgpu::TextureSampleType::Float { filterable: true }, wgpu::TextureViewDimension::D2)).collect();
            entries.push(shared::sampler_entry(4, fs, wgpu::SamplerBindingType::Filtering));
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-pack"), entries: &entries });
            let pipeline = |source: &'static str, layout: &wgpu::BindGroupLayout, vs: &str, fs: &str| {
                let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-pack"), source: wgpu::ShaderSource::Wgsl(source.into()) });
                let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-pack"), bind_group_layouts: &[Some(layout)], immediate_size: 0 });
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("r3d-pack"),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module: &module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &module,
                        entry_point: Some(fs),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format: FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            };
            PackPasses {
                pack: pipeline(include_str!("../shaders/packs.wgsl"), &layout, "vs_pack", "fs_pack"),
                mip: pipeline(include_str!("../shaders/mip.wgsl"), &self.mip_layout, "vs", "fs"),
                layout,
            }
        })
    }
}
