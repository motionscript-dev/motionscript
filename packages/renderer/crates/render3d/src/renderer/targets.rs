//! The images a frame is drawn into, kept while its size holds.

use super::*;

/// The multisampled scene: linear, premultiplied colour, reversed depth, and what of the colour the tone curve leaves
/// alone (`Shaded.marks`, in a frame that has any).
pub(super) struct SceneTarget {
    w: u32,
    h: u32,
    pub(super) color: wgpu::TextureView,
    pub(super) depth: wgpu::TextureView,
    pub(super) marks: Option<wgpu::TextureView>,
    pub(super) data: Option<wgpu::TextureView>,
    textures: Vec<wgpu::Texture>,
}

impl SceneTarget {
    pub(super) fn size(&self) -> (u32, u32) {
        (self.w, self.h)
    }
}

/// What passes of a frame draw for later ones to read: full-size half-float layers with mips, in one array.
pub(super) struct Layers {
    w: u32,
    h: u32,
    count: u32,
    texture: wgpu::Texture,
    /// Each layer's levels.
    pub(super) levels: Vec<Vec<wgpu::TextureView>>,
    /// Bind groups sampling level `i` of a layer (to draw level `i + 1`).
    blits: Vec<Vec<wgpu::BindGroup>>,
}

/// The opaque scene's view distance.
pub(super) struct Prepass {
    w: u32,
    h: u32,
    pub(super) distance: wgpu::TextureView,
    pub(super) depth: wgpu::TextureView,
    textures: [wgpu::Texture; 2],
}

/// The wide view (`WideView`): what is there, the light it sends, and what light reaches it; then what the soft boxes' pictures take
/// (`panels.rs`), in a frame that has them.
pub(super) struct Wide {
    size: (u32, u32),
    pub(super) layers: Vec<wgpu::TextureView>,
    /// All of them, as the meshes read them.
    pub(super) view: wgpu::TextureView,
    /// How far back what is there goes.
    pub(super) far_sides: wgpu::TextureView,
    pub(super) depth: wgpu::TextureView,
    textures: [wgpu::Texture; 3],
}

/// The distances a lens blur goes by, where they are not the ones all else reads.
pub(super) struct Seen {
    w: u32,
    h: u32,
    pub(super) distance: wgpu::TextureView,
    texture: wgpu::Texture,
}

/// The two pictures effects draw from and into in turn.
pub(super) struct Pictures {
    w: u32,
    h: u32,
    pub(super) views: [wgpu::TextureView; 2],
    /// The same as arrays of one, which is how a shader's frame group reads them.
    pub(super) arrays: [wgpu::TextureView; 2],
    textures: [wgpu::Texture; 2],
}

impl SceneTarget {
    pub(super) fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }
}

impl Layers {
    /// The first `count` layers, for a pass that draws into a later one.
    pub(super) fn first(&self, count: u32) -> wgpu::TextureView {
        self.texture.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), array_layer_count: Some(count), ..Default::default() })
    }

    /// One of them with its mips, as a picture.
    pub(super) fn one(&self, layer: u32) -> wgpu::TextureView {
        self.texture.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2), base_array_layer: layer, array_layer_count: Some(1), ..Default::default() })
    }

    pub(super) fn destroy(&self) {
        self.texture.destroy();
    }
}

impl Prepass {
    pub(super) fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }
}

impl Wide {
    /// `count` layers from `base` on, for a pass that draws into others.
    pub(super) fn some(&self, base: u32, count: u32) -> wgpu::TextureView {
        self.textures[0].create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), base_array_layer: base, array_layer_count: Some(count), ..Default::default() })
    }

    pub(super) fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }
}

impl Seen {
    pub(super) fn destroy(&self) {
        self.texture.destroy();
    }
}

impl Pictures {
    pub(super) fn destroy(&self) {
        self.textures.iter().for_each(wgpu::Texture::destroy);
    }
}

const DRAWN: wgpu::TextureUsages = wgpu::TextureUsages::RENDER_ATTACHMENT;
const READ: wgpu::TextureUsages = wgpu::TextureUsages::RENDER_ATTACHMENT.union(wgpu::TextureUsages::TEXTURE_BINDING);

/// How large a texture is, with its samples, layers and mips.
fn bytes(t: &wgpu::Texture) -> u64 {
    let texel = t.format().block_copy_size(None).or(t.format().block_copy_size(Some(wgpu::TextureAspect::DepthOnly))).unwrap_or(4) as u64;
    (0..t.mip_level_count()).map(|m| (t.width() >> m).max(1) as u64 * (t.height() >> m).max(1) as u64).sum::<u64>() * t.depth_or_array_layers() as u64 * t.sample_count() as u64 * texel
}

impl Renderer3D {
    /// What the images a frame is drawn into take.
    pub fn target_bytes(&self) -> u64 {
        let scene = self.target.iter().chain(&self.asides).flat_map(|t| &t.textures);
        let early = self.prepass.iter().flat_map(|t| &t.textures).chain(self.wide.iter().flat_map(|t| &t.textures));
        let rest = self.pictures.iter().flat_map(|t| &t.textures).chain(self.seen.iter().map(|t| &t.texture));
        let rest = rest.chain(self.moved_bytes()).chain(self.asked.iter().flat_map(traced::Asked::textures));
        let arrays = self.layers.iter().map(|t| &t.texture).chain(self.shadow_maps.iter().map(|t| &t.texture));
        let glow = self.bloom.iter().flatten().flat_map(|(a, _, b, _)| [a, b]);
        let ids = self.ids.iter().flat_map(|t| &t.textures);
        let lines = self.lines.iter().flat_map(lines::LineTarget::textures);
        scene.chain(early).chain(rest).chain(arrays).chain(glow).chain(ids).chain(lines).map(bytes).sum()
    }

    fn image(&self, label: &str, (w, h): (u32, u32), samples: u32, format: wgpu::TextureFormat, usage: wgpu::TextureUsages) -> wgpu::Texture {
        self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: samples,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage,
            view_formats: &[],
        })
    }

    pub(super) fn ensure_scene_target(&mut self, w: u32, h: u32, marks: bool, data: bool) {
        if self.target.as_ref().is_some_and(|t| t.w == w && t.h == h && (t.marks.is_some() || !marks) && (t.data.is_some() || !data)) {
            return;
        }
        self.target.take().iter().for_each(SceneTarget::destroy);
        let color = self.image("r3d-scene", (w, h), SAMPLE_COUNT, HDR_FORMAT, READ);
        let depth = self.image("r3d-depth", (w, h), SAMPLE_COUNT, DEPTH_FORMAT, READ);
        let marked = marks.then(|| self.image("r3d-marks", (w, h), SAMPLE_COUNT, MARKS_FORMAT, READ));
        let handed = data.then(|| self.image("r3d-data", (w, h), SAMPLE_COUNT, HDR_FORMAT, READ));
        let view = |t: &wgpu::Texture| t.create_view(&Default::default());
        self.target = Some(SceneTarget { w, h, color: view(&color), depth: view(&depth), marks: marked.as_ref().map(view), data: handed.as_ref().map(view), textures: [color, depth].into_iter().chain(marked).chain(handed).collect() });
    }

    pub(super) fn ensure_prepass(&mut self, w: u32, h: u32) {
        if self.prepass.as_ref().is_some_and(|t| t.w == w && t.h == h) {
            return;
        }
        self.prepass.take().iter().for_each(Prepass::destroy);
        let distance = self.image("r3d-distance", (w, h), 1, DISTANCE_FORMAT, READ);
        let depth = self.image("r3d-prepass-depth", (w, h), 1, DEPTH_FORMAT, DRAWN);
        let view = |t: &wgpu::Texture| t.create_view(&Default::default());
        self.prepass = Some(Prepass { w, h, distance: view(&distance), depth: view(&depth), textures: [distance, depth] });
    }

    pub(super) fn ensure_wide(&mut self, size: (u32, u32), layers: u32, traced: bool) {
        if self.wide.as_ref().is_some_and(|t| t.size == size && t.layers.len() as u32 >= layers && (!traced || t.textures[0].usage().contains(wgpu::TextureUsages::STORAGE_BINDING))) {
            return;
        }
        self.wide.take().iter().for_each(Wide::destroy);
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-wide"),
            size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: layers },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: if traced { READ | wgpu::TextureUsages::STORAGE_BINDING } else { READ },
            view_formats: &[],
        });
        let depth = self.image("r3d-wide-depth", size, 1, DEPTH_FORMAT, DRAWN);
        let far_sides = self.image("r3d-far-sides", size, 1, DISTANCE_FORMAT, READ);
        let layer = |i| texture.create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2), base_array_layer: i, array_layer_count: Some(1), ..Default::default() });
        self.wide = Some(Wide { size, layers: (0..layers).map(layer).collect(), view: texture.create_view(&Default::default()), far_sides: far_sides.create_view(&Default::default()), depth: depth.create_view(&Default::default()), textures: [texture, far_sides, depth] });
    }

    pub(super) fn ensure_seen(&mut self, w: u32, h: u32) {
        if self.seen.as_ref().is_some_and(|t| t.w == w && t.h == h) {
            return;
        }
        self.seen.take().iter().for_each(Seen::destroy);
        let texture = self.image("r3d-seen", (w, h), 1, DISTANCE_FORMAT, READ);
        self.seen = Some(Seen { w, h, distance: texture.create_view(&Default::default()), texture });
    }

    pub(super) fn ensure_pictures(&mut self, w: u32, h: u32) {
        if self.pictures.as_ref().is_some_and(|t| t.w == w && t.h == h) {
            return;
        }
        self.pictures.take().iter().for_each(Pictures::destroy);
        let textures = [0, 1].map(|_| self.image("r3d-picture", (w, h), 1, HDR_FORMAT, READ));
        let array = wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() };
        self.pictures = Some(Pictures { w, h, views: [0, 1].map(|i| textures[i].create_view(&Default::default())), arrays: [0, 1].map(|i| textures[i].create_view(&array)), textures });
    }

    pub(super) fn ensure_layers(&mut self, w: u32, h: u32, count: u32) {
        if count == 0 || self.layers.as_ref().is_some_and(|t| t.w == w && t.h == h && t.count >= count) {
            return;
        }
        self.layers.take().iter().for_each(Layers::destroy);
        let mips = mip_levels(w, h);
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-layers"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: count },
            mip_level_count: mips,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: READ,
            view_formats: &[],
        });
        let level = |layer, mip| {
            texture.create_view(&wgpu::TextureViewDescriptor {
                dimension: Some(wgpu::TextureViewDimension::D2),
                base_array_layer: layer,
                array_layer_count: Some(1),
                base_mip_level: mip,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let levels: Vec<Vec<_>> = (0..count).map(|l| (0..mips).map(|m| level(l, m)).collect()).collect();
        let sh = &self.shared;
        let blit = |src: &wgpu::TextureView| {
            self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("r3d-mip"),
                layout: &sh.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&sh.sampler) },
                ],
            })
        };
        let blits = levels.iter().map(|l| l[..l.len() - 1].iter().map(blit).collect()).collect();
        self.layers = Some(Layers { w, h, count, texture, levels, blits });
    }

    /// Fills a layer's mips, each level from the one above.
    pub(super) fn draw_mips(&self, encoder: &mut Recorder, layer: u32) {
        let t = self.layers.as_ref().unwrap();
        let levels = &t.levels[layer as usize];
        for (level, src) in t.blits[layer as usize].iter().enumerate() {
            let mut pass = encoder.over("r3d-mip", &levels[level + 1], false);
            pass.set_pipeline(&self.shared.mip_pipeline);
            pass.set_bind_group(0, src, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    /// `reduced`: with each map's reductions (`shaders/reduce.wgsl`), for finding what blocks a light.
    pub(super) fn ensure_shadow_maps(&mut self, layers: u32, size: u32, reduced: bool) {
        let layers = layers.max(1);
        let size = size.max(1);
        if matches!(&self.shadow_maps, Some(m) if m.key == (layers, size, reduced)) {
            return;
        }
        if let Some(m) = self.shadow_maps.take() {
            m.texture.destroy();
        }
        let levels = if reduced { mip_levels(size, size) - 1 } else { 1 };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-shadow-maps"),
            size: wgpu::Extent3d { width: size, height: size, depth_or_array_layers: layers },
            mip_level_count: levels,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        });
        let one = |layer: u32, level: u32| {
            texture.create_view(&wgpu::TextureViewDescriptor {
                dimension: Some(wgpu::TextureViewDimension::D2),
                base_array_layer: layer,
                array_layer_count: Some(1),
                base_mip_level: level,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let reductions = |layer: u32| {
            let level = |level: u32| {
                let from = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("r3d-reduce"),
                    layout: &self.shared.reduce_layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&one(layer, level - 1)) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.shared.depth_sampler) },
                    ],
                });
                (from, one(layer, level))
            };
            (1..levels).map(level).collect()
        };
        let key = (layers, size, reduced);
        let layers = (0..layers).map(|layer| (one(layer, 0), reductions(layer))).collect();
        self.shadow_maps = Some(ShadowMaps { key, texture, view, layers });
    }
}

/// The shadow maps, one layer of a texture each.
pub(super) struct ShadowMaps {
    /// How many, how wide, and whether each has its reductions.
    key: (u32, u32, bool),
    pub(super) texture: wgpu::Texture,
    /// All of them, as the meshes read them.
    pub(super) view: wgpu::TextureView,
    pub(super) layers: Vec<ShadowLayer>,
}

/// What a map is drawn into, and its reductions: what each is made from, and into.
pub(super) type ShadowLayer = (wgpu::TextureView, Vec<(wgpu::BindGroup, wgpu::TextureView)>);

pub(super) fn mip_levels(w: u32, h: u32) -> u32 {
    32 - w.max(h).leading_zeros()
}
