//! All of a layer's material, where it has more than a colour, a roughness and a metalness (`RICH` in `mesh/frame.wgsl`):
//! what `mesh/covers.wgsl` reads of it, and the pictures of a stack's layers, in two arrays so that a shader reads any of them.

use super::*;

/// Cover ids, above any the host hands out and below the packs'.
const COVER_IDS: u32 = 0xD000_0000;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
/// The most bytes an array takes: five pictures of 4096 texels a side fit, and 22 of 2048. Beyond it all of its pictures are halved.
const MOST: u64 = 512 << 20;
/// Frames that pictures nobody has drawn with are kept for.
const KEPT: u64 = 120;

const C_WHOLE: u32 = 1;
const C_ROUGHNESS_MAP: u32 = 512;
const C_METALNESS_MAP: u32 = 1024;
const C_NORMAL_MAP: u32 = 2048;
const C_MEASURED: u32 = 4096;
const C_NOISE: u32 = 8192;
const C_NORMAL_DOWN: u32 = 65536;

/// One layer of the array: a colour with what is cut out of it in alpha, or a normal's x and y, a roughness and a metalness.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Slice {
    color: bool,
    sources: [Option<MapDesc>; 3],
}

struct Array {
    id: u32,
    texture: wgpu::Texture,
    used: u64,
    /// The slices whose pictures have changed since they were drawn, by bit.
    stale: u64,
}

#[derive(Default)]
pub(super) struct Covers {
    arrays: HashMap<Vec<Slice>, Array>,
    next: u32,
}

/// Which slices a layer reads, and which of its pictures are in them.
#[derive(Clone, Copy, Default)]
pub(super) struct Shown {
    color: Option<u32>,
    data: Option<u32>,
    has: u32,
    /// Whether its colour's sampler, and its data's, ends where the pictures do.
    ends: [bool; 2],
}

/// What a draw binds, and which slices each of its layers reads.
pub(super) struct Found {
    pub(super) color: (u32, u8),
    pub(super) data: (u32, u8),
    pub(super) layers: Vec<Shown>,
}

/// The slices of `m`'s layers, the colours and the rest, of the pictures the host has provided.
fn slices(m: &MaterialDesc, textures: &HashMap<u32, wgpu::TextureView>) -> ([Vec<Slice>; 2], Vec<Shown>) {
    let there = |o: &Option<MapDesc>| o.filter(|o| textures.contains_key(&o.texture));
    let mut both: [Vec<Slice>; 2] = Default::default();
    let mut place = |slice: Slice| {
        let all = &mut both[!slice.color as usize];
        slice.sources.iter().any(|s| s.is_some()).then(|| {
            all.iter().position(|s| *s == slice).unwrap_or_else(|| {
                all.push(slice);
                all.len() - 1
            }) as u32
        })
    };
    let shown = m
        .layers
        .iter()
        .map(|l| {
            let maps = &l.material.maps;
            let data = [there(&maps.normal), there(&maps.roughness), there(&maps.metalness)];
            let mut has = data.iter().zip([C_NORMAL_MAP, C_ROUGHNESS_MAP, C_METALNESS_MAP]).filter(|(s, _)| s.is_some()).fold(0, |all, (_, bit)| all | bit);
            if data[0].is_some_and(|n| n.flip_y) {
                has |= C_NORMAL_DOWN;
            }
            Shown { color: place(Slice { color: true, sources: [there(&maps.color), there(&maps.opacity), None] }), data: place(Slice { color: false, sources: data }), has, ends: [false; 2] }
        })
        .collect();
    (both, shown)
}

/// How large an array of `count` pictures is, the largest `w` by `h`.
fn room(mut w: u32, mut h: u32, count: usize) -> (u32, u32) {
    while bytes(w, h, count) > MOST && w.max(h) > 1 {
        (w, h) = ((w / 2).max(1), (h / 2).max(1));
    }
    (w, h)
}

fn bytes(w: u32, h: u32, count: usize) -> u64 {
    (0..mip_levels(w, h)).map(|l| (w >> l).max(1) as u64 * (h >> l).max(1) as u64 * 4).sum::<u64>() * count as u64
}

impl Covers {
    pub(super) fn find(&self, m: &MaterialDesc, textures: &HashMap<u32, wgpu::TextureView>) -> Option<Found> {
        let (keys, mut layers) = slices(m, textures);
        if keys.iter().all(Vec::is_empty) {
            return None;
        }
        let anisotropy = keys.iter().flatten().flat_map(|s| s.sources.iter().flatten()).map(|s| s.anisotropy).max().unwrap_or(0);
        // Where they don't all go on alike past their edges they repeat, and the shader holds those that end. At a slant its
        // samples still reach a little over an edge.
        let [color, data] = keys.each_ref().map(|key| {
            let mut wraps = key.iter().flat_map(|s| s.sources.iter().flatten()).map(|s| s.wrap_s | s.wrap_t << 2);
            let first = wraps.next();
            first.filter(|w| wraps.all(|o| o == *w))
        });
        layers.iter_mut().for_each(|l| l.ends = [color.is_some(), data.is_some()]);
        let sampler = |wrap: Option<u8>| wrap.unwrap_or(1 | 1 << 2) | anisotropy << 6;
        let bound = |key: &Vec<Slice>, wrap| if key.is_empty() { Some(textures::NO_ARRAY) } else { self.arrays.get(key).map(|a| (a.id, sampler(wrap))) };
        Some(Found { color: bound(&keys[0], color)?, data: bound(&keys[1], data)?, layers })
    }

    /// `texture` has other pixels now.
    pub(super) fn changed(&mut self, texture: u32) {
        for (key, array) in &mut self.arrays {
            array.stale |= key.iter().enumerate().fold(0, |all, (i, s)| all | (reads(s, texture) as u64) << i);
        }
    }

    /// Lets go of the arrays no frame has drawn with for a while, and of those that read `texture`; returns their ids.
    pub(super) fn retire(&mut self, frame: u64, texture: Option<u32>, textures: &mut HashMap<u32, wgpu::TextureView>) -> Vec<u32> {
        let mut gone = Vec::new();
        self.arrays.retain(|key, a| {
            let keep = frame.saturating_sub(a.used) < KEPT && texture.is_none_or(|t| !key.iter().any(|s| reads(s, t)));
            if !keep {
                a.texture.destroy();
                textures.remove(&a.id);
                gone.push(a.id);
            }
            keep
        });
        gone
    }

    pub(super) fn destroy(&self) {
        self.arrays.values().for_each(|a| a.texture.destroy());
    }
}

fn reads(slice: &Slice, texture: u32) -> bool {
    slice.sources.iter().flatten().any(|s| s.texture == texture)
}

impl Renderer3D {
    /// The bytes of the pictures of layers.
    pub fn cover_bytes(&self) -> u64 {
        self.covers.arrays.values().map(|a| bytes(a.texture.width(), a.texture.height(), a.texture.depth_or_array_layers() as usize)).sum()
    }

    /// Draws the pictures of `m`'s layers, unless they are there.
    pub(super) fn cover(&mut self, encoder: &mut Recorder, m: &MaterialDesc) {
        if m.rich(m.wireframe) {
            let (keys, _) = slices(m, &self.textures);
            keys.into_iter().filter(|key| !key.is_empty()).for_each(|key| self.cover_array(encoder, key));
        }
    }

    fn cover_array(&mut self, encoder: &mut Recorder, key: Vec<Slice>) {
        let kept = self.covers.arrays.get_mut(&key).map(|a| {
            a.used = self.frame_no;
            (a.id, a.texture.clone(), std::mem::take(&mut a.stale))
        });
        if kept.as_ref().is_some_and(|k| k.2 == 0) {
            return;
        }
        let size = |of: fn(&wgpu::Texture) -> u32| key.iter().flat_map(|s| s.sources.iter().flatten()).map(|s| of(self.textures[&s.texture].texture())).max().unwrap_or(1);
        let (w, h) = room(size(wgpu::Texture::width), size(wgpu::Texture::height), key.len());
        if let Some((id, texture, stale)) = kept {
            if (texture.width(), texture.height()) == (w, h) {
                return self.fill_cover(encoder, &texture, &key, stale);
            }
            texture.destroy();
            self.covers.arrays.remove(&key);
            self.textures.remove(&id);
            self.forget_textures(&[id]);
        }
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-cover"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: key.len() as u32 },
            mip_level_count: mip_levels(w, h),
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[FORMAT.add_srgb_suffix()],
        });
        self.fill_cover(encoder, &texture, &key, u64::MAX);
        let id = COVER_IDS + self.covers.next;
        self.covers.next = (self.covers.next + 1) & 0x0FFF_FFFF;
        let format = if key[0].color { FORMAT.add_srgb_suffix() } else { FORMAT };
        let view = wgpu::TextureViewDescriptor { format: Some(format), dimension: Some(wgpu::TextureViewDimension::D2Array), usage: Some(wgpu::TextureUsages::TEXTURE_BINDING), ..Default::default() };
        self.textures.insert(id, texture.create_view(&view));
        self.covers.arrays.insert(key, Array { id, texture, used: self.frame_no, stale: 0 });
    }

    /// Draws the slices of `which`, by bit.
    fn fill_cover(&self, encoder: &mut Recorder, texture: &wgpu::Texture, key: &[Slice], which: u64) {
        let passes = self.shared.cover_passes();
        for (i, slice) in key.iter().enumerate().filter(|(i, _)| which >> i & 1 == 1) {
            let level = |l: u32| {
                texture.create_view(&wgpu::TextureViewDescriptor {
                    format: Some(if slice.color { FORMAT.add_srgb_suffix() } else { FORMAT }),
                    dimension: Some(wgpu::TextureViewDimension::D2),
                    base_mip_level: l,
                    mip_level_count: Some(1),
                    base_array_layer: i as u32,
                    array_layer_count: Some(1),
                    ..Default::default()
                })
            };
            let samplers = slice.sources.map(|s| self.shared.sampler(s.map_or(0, |s| textures::sampler_key(&MapDesc { anisotropy: 0, ..s }))));
            let mut entries = Vec::with_capacity(6);
            for (k, (source, sampler)) in slice.sources.iter().zip(&samplers).enumerate() {
                let view = &self.textures[&source.map_or(WHITE.0, |s| s.texture)];
                entries.push(wgpu::BindGroupEntry { binding: k as u32 * 2, resource: wgpu::BindingResource::TextureView(view) });
                entries.push(wgpu::BindGroupEntry { binding: k as u32 * 2 + 1, resource: wgpu::BindingResource::Sampler(sampler) });
            }
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-cover"), layout: &passes.layout, entries: &entries });
            let turned = slice.sources.iter().enumerate().fold(0, |bits, (k, s)| bits | (s.is_some_and(|s| s.flip_y) as u32) << k)
                | (slice.sources[1].is_some() as u32) << 3
                | (slice.sources[0].is_some() as u32) << 4;
            let [draw, mip] = &passes.pipelines[slice.color as usize];
            let mut above = level(0);
            {
                let mut p = encoder.over("r3d-cover", &above, false);
                p.set_pipeline(draw);
                p.set_bind_group(0, &group, &[]);
                p.draw(0..3, turned..turned + 1);
            }
            for l in 1..texture.mip_level_count() {
                let view = level(l);
                if !slice.color {
                    // From their own smaller levels, where a normal says what is lost in it.
                    let mut p = encoder.over("r3d-cover", &view, false);
                    p.set_pipeline(draw);
                    p.set_bind_group(0, &group, &[]);
                    p.draw(0..3, turned..turned + 1);
                    continue;
                }
                let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("r3d-cover"),
                    layout: &self.shared.mip_layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&above) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.shared.sampler) },
                    ],
                });
                let mut p = encoder.over("r3d-cover", &view, false);
                p.set_pipeline(mip);
                p.set_bind_group(0, &group, &[]);
                p.draw(0..3, 0..1);
                drop(p);
                above = view;
            }
        }
    }
}

/// How a picture goes on past its edges, as `mesh/pattern.wgsl`'s `held` has it, two bits an axis.
fn edges(s: Option<&MapDesc>) -> f32 {
    let edge = |wrap: u8| [1, 0, 3][wrap.min(2) as usize];
    s.map_or(0, |s| edge(s.wrap_s) | edge(s.wrap_t) << 2) as f32
}

/// Stages what `l`'s material is beyond its first values, as `mesh/covers.wgsl` reads it. `lo`, `hi`: the mesh's box in metres.
pub(super) fn cover_block(staged: &mut Vec<[f32; 4]>, l: &StackLayer, shown: Shown, (lo, hi): (Vec3, Vec3)) {
    let m = &*l.material;
    // What it states follows its first bit in the same order, but for roughness and metalness, which have places of their own.
    let mut flags = shown.has | (l.states >> 2 << 1) | if l.whole { C_WHOLE } else { 0 };
    if m.maps.color.is_some() || m.glass.amount > 0.0 {
        flags |= C_MEASURED;
    }
    for i in 0..3 {
        flags |= if m.noise.of[i].is_some() { C_NOISE << i } else { 0 };
    }
    // Which way it is brushed has no front or back: angles are mixed as twice what they are.
    let (sin, cos) = (2.0 * m.brushed.angle).sin_cos();
    let slice = |s: Option<u32>| s.map_or(-1.0, |s| s as f32);
    let projection = match m.place.projection {
        Projection::Uv if m.place.metres => 3.0,
        Projection::Uv => 0.0,
        Projection::Object => 1.0,
        Projection::World => 2.0,
    };
    let rows = |r: [f32; 6], a: f32, b: f32| [[r[0], r[1], r[2], a], [r[3], r[4], r[5], b]];
    let data = m.maps.normal.as_ref().or(m.maps.roughness.as_ref()).or(m.maps.metalness.as_ref());
    let fill = m.place.fill;
    let own = fill.map_or(0.0, |f| if f.object { 2.0 } else { 1.0 });
    let mut colour = rows(fill.map_or(m.place.rows, |f| f.rows), own, 0.0);
    if fill.is_some_and(|f| f.object) {
        colour = [v4(Vec3::from_slice(&materials::over_box(colour[0], lo, hi)), own), v4(Vec3::from_slice(&materials::over_box(colour[1], lo, hi)), 0.0)];
    }
    let [across, up] = m.place.breakup.unwrap_or([0, 0]);
    staged.push([m.coat.amount, m.coat.roughness, m.ior, m.sheen.roughness]);
    staged.push(v4(m.sheen.color, flags as f32));
    staged.push(v4(m.emission, m.relief.normal));
    staged.push([m.brushed.amount * cos, m.brushed.amount * sin, m.film.amount, m.film.ior]);
    staged.push([m.film.thickness[1], m.glass.amount, m.glass.thickness, m.glass.depth.max(0.0)]);
    staged.push(v4(m.glass.tint, 0.0));
    staged.push(v4(m.subsurface.color, if m.subsurface.radius > 0.0 { m.subsurface.amount } else { 0.0 }));
    staged.push([slice(shown.color), slice(shown.data), projection, m.place.sharpness]);
    let [color, data] = [(m.maps.color.as_ref().or(m.maps.opacity.as_ref()), shown.ends[0]), (data, shown.ends[1])].map(|(s, ends)| if ends { 0.0 } else { edges(s) });
    staged.extend(rows(m.place.rows, color, data));
    staged.extend(colour);
    staged.push([across as f32, up as f32, 0.0, 0.0]);
    staged.extend(m.noise.of[..3].iter().map(|n| n.unwrap_or([0.0; 4])));
    staged.extend(m.noise.colors.map(|c| c.to_array()));
}

/// What draws a slice from its pictures, and its smaller levels.
pub(super) struct CoverPasses {
    layout: wgpu::BindGroupLayout,
    /// Of measurements, and of colours.
    pipelines: [[wgpu::RenderPipeline; 2]; 2],
}

impl Shared3D {
    fn cover_passes(&self) -> &CoverPasses {
        self.covers.get_or_init(|| {
            let fs = wgpu::ShaderStages::FRAGMENT;
            let entries: Vec<wgpu::BindGroupLayoutEntry> = (0..3)
                .flat_map(|i| [shared::texture_entry(i * 2, fs, wgpu::TextureSampleType::Float { filterable: true }, wgpu::TextureViewDimension::D2), shared::sampler_entry(i * 2 + 1, fs, wgpu::SamplerBindingType::Filtering)])
                .collect();
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-cover"), entries: &entries });
            let module = |source: &'static str| self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-cover"), source: wgpu::ShaderSource::Wgsl(source.into()) });
            let (cover, mip) = (module(bare!(include_str!("../shaders/covers.wgsl"))), module(bare!(include_str!("../shaders/mip.wgsl"))));
            let pipeline = |module: &wgpu::ShaderModule, layout: &wgpu::BindGroupLayout, vs: &str, entry: &str, format: wgpu::TextureFormat| {
                let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-cover"), bind_group_layouts: &[Some(layout)], immediate_size: 0 });
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("r3d-cover"),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module,
                        entry_point: Some(entry),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            };
            let pair = |entry: &str, format| [pipeline(&cover, &layout, "vs_cover", entry, format), pipeline(&mip, &self.mip_layout, "vs", "fs", format)];
            let pipelines = [pair("fs_data", FORMAT), pair("fs_color", FORMAT.add_srgb_suffix())];
            CoverPasses { layout, pipelines }
        })
    }
}

#[test]
fn an_array_is_as_large_as_its_pictures_while_there_is_room() {
    assert_eq!(room(4096, 4096, 5), (4096, 4096));
    assert_eq!(room(2048, 1024, 8), (2048, 1024));
    assert_eq!(room(8192, 8192, 1), (8192, 8192));
    assert_eq!(room(4096, 2048, 16), (2048, 1024));
    assert_eq!(room(4096, 4096, crate::material::MAX_STACK), (1024, 1024));
    assert!((1..=16).all(|n| bytes(room(8192, 8192, n).0, room(8192, 8192, n).1, n) <= MOST));
}
