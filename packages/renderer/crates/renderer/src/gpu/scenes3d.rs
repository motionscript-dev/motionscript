//! The 3D scenes of a frame: each drawn by a renderer of its own, into the image the 2D scene shows.

use super::*;

/// How a 3D map of `kind` is sampled, and its levels drawn.
pub(super) fn map_format(kind: TextureKind) -> wgpu::TextureFormat {
    if kind == TextureKind::Color { wgpu::TextureFormat::Rgba8UnormSrgb } else { IMAGE_FORMAT }
}

/// An image as a 3D map: straight alpha, with smaller levels averaged as its
/// kind is (as `ms-render3d`'s own uploads), built on the GPU from the image
/// store and rebuilt when the image changes.
pub(super) struct Map3d {
    pub(super) tex: wgpu::Texture,
    generation: u64,
}

/// A 3D scene's texture `tex` taken from image `image`; `seen` is the map
/// generation last bound.
pub(super) struct Binding3d {
    pub(super) tex: u32,
    pub(super) image: u32,
    kind: TextureKind,
    pub(super) seen: u64,
}

impl Gpu {
    /// A 3D scene as image `id`, `w`×`h` px: drawn by `ms-render3d` straight
    /// into the image texture on this device before the next frame's 2D
    /// passes, and only again when the scene changes.
    pub fn set_scene3d(&mut self, id: u32, w: u32, h: u32, scene: ms_render3d::Scene) {
        self.ensure_image(id, w, h, 1);
        if let Some(ghosts) = scene.motion.as_ref().and_then(|m| m.ghosts) {
            self.drop_scene3d(ghosts);
            self.ensure_image(ghosts, w, h, 1);
        }
        self.unbind3d(id, &scene.dropped_textures);
        let shared = self.shared3d.get_or_insert_with(|| self.kept.three(&self.device, &self.queue));
        let renderer = self.scenes3d.entry(id).or_insert_with(|| ms_render3d::Renderer3D::with_shared(shared, IMAGE_FORMAT));
        renderer.set_scene(scene);
        if !self.dirty3d.contains(&id) {
            self.dirty3d.push(id);
        }
    }

    /// What the scenes on this device share: their pipelines, and what is known to be drawn before it is.
    pub fn shared3d(&mut self) -> &ms_render3d::Shared3D {
        self.shared3d.get_or_insert_with(|| self.kept.three(&self.device, &self.queue))
    }

    /// Takes in what is going to be drawn in 3D (`Shared3D::prepare`).
    pub fn prepare_looks(&mut self, words: &[u32]) -> Result<(), String> {
        self.shared3d();
        self.known3d().map_or(Ok(()), |s| s.prepare(words, &self.programs3d))
    }

    /// What this surface's scenes have been drawn with, in words (`Shared3D::write_drawn`).
    pub fn drawn3d(&self, shaders: &[u32]) -> Vec<u32> {
        self.known3d().map_or_else(Vec::new, |s| s.write_drawn(&self.drawn3d, &self.programs3d, shaders))
    }

    /// Has what `drawn3d` wrote compiled.
    pub fn prepare_drawn3d(&mut self, words: &[u32], shaders: &[u32]) {
        self.shared3d();
        if let Some(s) = self.known3d() {
            s.prepare_drawn(words, &self.programs3d, shaders);
        }
    }

    /// How many pipelines there are for 3D: the device's, and those of this canvas's own shaders.
    pub fn compiled3d(&self) -> usize {
        self.known3d().map_or(0, |s| s.compiled()) + self.programs3d.values().map(|p| p.compiled()).sum::<usize>()
    }

    /// The same, if there has been any 3D.
    pub fn known3d(&self) -> Option<&ms_render3d::Shared3D> {
        self.shared3d.as_deref()
    }

    /// What scene `id` draws as this subframe; a change redraws it.
    pub fn scene3d_sample(&mut self, id: u32, sample: ms_render3d::Sample3D) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.sample != sample
        {
            r.sample = sample;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    /// Marks a material over scene `id`, or nothing; a change redraws it.
    pub fn scene3d_mark(&mut self, id: u32, mark: Option<ms_render3d::Mark3D>) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.mark != mark
        {
            r.mark = mark;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    pub fn scene3d_outline(&mut self, id: u32, outlines: Vec<ms_render3d::Outline3D>) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.outlines != outlines
        {
            r.outlines = outlines;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    /// Asks which material of scene `id` is at a point of its image, across and down from 0 to 1, or nearest to it at most `reach` pixels
    /// off. `hosted` as for `draw_scenes3d`: there is no answer yet while `lacking3d` isn't 0.
    pub fn scene3d_at(&mut self, id: u32, u: f32, v: f32, reach: u32, hosted: bool) -> Option<ms_render3d::Picked> {
        self.refresh_maps3d();
        let Some(Some(img)) = self.images.get(id as usize) else { return None };
        let (shared, renderer) = (self.shared3d.as_ref()?, self.scenes3d.get_mut(&id)?);
        shared.leave_to_host(hosted);
        let picked = renderer.pick(u * img.w as f32, v * img.h as f32, reach, img.w, img.h, &self.programs3d);
        let lacks = shared.lacked();
        if lacks.is_empty() {
            return Some(picked);
        }
        picked.buffer.destroy();
        self.lacks3d.add(lacks);
        None
    }

    pub fn scenes3d(&self) -> impl Iterator<Item = &ms_render3d::Renderer3D> {
        self.scenes3d.values()
    }

    pub fn scene3d_skipped(&self, id: u32) -> Vec<String> {
        self.scenes3d.get(&id).map(|r| r.scene().skipped.iter().map(|s| s.to_string()).collect()).unwrap_or_default()
    }

    /// Scene `scene`'s texture `tex` is image `image` (an uploaded image or a
    /// surface), converted to a 3D map on the GPU.
    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) {
        let kind = TextureKind::of(kind);
        let list = self.bindings3d.entry(scene).or_default();
        // The host binds again every frame; the same binding keeps its map and draws nothing new.
        if list.iter().any(|b| b.tex == tex && b.image == image && b.kind == kind) {
            return;
        }
        list.retain(|b| b.tex != tex);
        list.push(Binding3d { tex, image, kind, seen: 0 });
    }

    /// Scene `scene`'s texture `tex` from straight RGBA8 rows (a data texture).
    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], w: u32, h: u32, kind: u32) {
        if let Some(r) = self.scenes3d.get_mut(&scene) {
            r.upload_texture(tex, rgba, w, h, TextureKind::of(kind));
            if !self.dirty3d.contains(&scene) {
                self.dirty3d.push(scene);
            }
        }
    }

    /// Panorama `id` of scene `scene`: rows of linear RGBA half floats.
    pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], w: u32, h: u32) {
        if let Some(r) = self.scenes3d.get_mut(&scene) {
            r.upload_environment(id, half, w, h);
            if !self.dirty3d.contains(&scene) {
                self.dirty3d.push(scene);
            }
        }
    }

    /// Brings every bound map up to date with its image and rebinds the
    /// scenes whose maps changed (they redraw).
    pub fn refresh_maps3d(&mut self) {
        if self.bindings3d.is_empty() {
            return;
        }
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("maps3d") });
        let mut built = false;
        let scenes: Vec<u32> = self.bindings3d.keys().copied().collect();
        for scene in scenes {
            let n = self.bindings3d[&scene].len();
            for k in 0..n {
                let (image, kind, tex, seen) = {
                    let b = &self.bindings3d[&scene][k];
                    (b.image, b.kind, b.tex, b.seen)
                };
                let Some(Some(img)) = self.images.get(image as usize) else { continue };
                let (generation, spent) = (img.generation, img.spent);
                if generation == 0 {
                    continue;
                }
                let fresh = matches!(self.maps3d.get(&(image, kind)), Some(m) if m.generation == generation);
                if !fresh {
                    if spent && !self.hold(image) {
                        continue;
                    }
                    let old = self.maps3d.remove(&(image, kind)).map(|m| m.tex);
                    let mut tex = self.build_map3d(&mut enc, image, kind, old);
                    // A surface and a video's frame, which have no smaller levels, come anew too often to compress.
                    let still = self.images[image as usize].as_ref().is_some_and(|i| i.mips > 1);
                    if still && kind == TextureKind::Color && crate::bc7::compresses(&self.device, self.adapter(), tex.width(), tex.height()) {
                        let packed = self.bc7.get_or_insert_with(|| crate::bc7::Bc7::new(&self.device)).encode(&self.device, &mut enc, &tex);
                        // Submitted at once, so that many pictures are never all there whole.
                        let next = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("maps3d") });
                        self.queue.submit([std::mem::replace(&mut enc, next).finish()]);
                        std::mem::replace(&mut tex, packed).destroy();
                    }
                    self.maps3d.insert((image, kind), Map3d { tex, generation });
                    built = true;
                }
                if seen != generation {
                    let map = &self.maps3d[&(image, kind)].tex;
                    let view = map.create_view(&wgpu::TextureViewDescriptor {
                        format: Some(if map.format() == IMAGE_FORMAT { map_format(kind) } else { map.format() }),
                        ..Default::default()
                    });
                    if let Some(r) = self.scenes3d.get_mut(&scene) {
                        r.set_texture_view(tex, view);
                    }
                    self.bindings3d.get_mut(&scene).unwrap()[k].seen = generation;
                    if !self.dirty3d.contains(&scene) {
                        self.dirty3d.push(scene);
                    }
                }
            }
        }
        if built {
            self.queue.submit([enc.finish()]);
            self.spend();
        }
    }

    /// Image `image` as a straight-alpha map with a full mip chain, each level
    /// from the one above: a colour's through an sRGB view, so the average is
    /// taken in linear light, a normal map's with what the average loses.
    /// `old` is the map this replaces: a surface redrawn every frame rebuilds
    /// its map every frame, into the same texture while the size holds.
    fn build_map3d(&self, enc: &mut wgpu::CommandEncoder, image: u32, kind: TextureKind, old: Option<wgpu::Texture>) -> wgpu::Texture {
        let img = self.images[image as usize].as_ref().unwrap();
        let (w, h) = (img.w.max(1), img.h.max(1));
        let mips = 32 - w.max(h).leading_zeros();
        let tex = match old {
            Some(t) if t.width() == w && t.height() == h && t.mip_level_count() == mips && t.format() == IMAGE_FORMAT => t,
            old => {
                if let Some(t) = old {
                    t.destroy();
                }
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("map3d"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: mips,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: IMAGE_FORMAT,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[wgpu::TextureFormat::Rgba8UnormSrgb],
                })
            }
        };
        let format = map_format(kind);
        let level = |t: &wgpu::Texture, l: u32, f: wgpu::TextureFormat| {
            t.create_view(&wgpu::TextureViewDescriptor {
                format: Some(f),
                base_mip_level: l,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let src0 = level(&img.tex, 0, IMAGE_FORMAT);
        let mut step = |src: &wgpu::TextureView, dst: &wgpu::TextureView, pipe: &wgpu::RenderPipeline| {
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("map3d"),
                layout: &self.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                ],
            });
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("map3d"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: dst,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipe);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        };
        let (first, pipe) = match kind {
            TextureKind::Data => (&self.pipes.unpremul, &self.pipes.mip),
            TextureKind::Color => (&self.pipes.unpremul, &self.pipes.mip_srgb),
            TextureKind::Normal => (&self.pipes.normal, &self.pipes.normal_mip),
        };
        step(&src0, &level(&tex, 0, IMAGE_FORMAT), first);
        for l in 1..mips {
            step(&level(&tex, l - 1, format), &level(&tex, l, format), pipe);
        }
        tex
    }

    /// Whether a 3D scene has changed since it was drawn.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn waiting3d(&self) -> bool {
        !self.dirty3d.is_empty()
    }

    /// Where each 3D scene lies in `frame`, `n` by `n` pixels of which are averaged into one. One that lies otherwise than it was
    /// drawn for is drawn again.
    pub fn place_scenes3d(&mut self, n: u32, paints: &[GpuPaint], frame: &Frame) {
        if n < 2 && self.grids3d.is_empty() {
            return;
        }
        for &id in self.scenes3d.keys() {
            let size = self.images.get(id as usize).and_then(|i| i.as_ref()).map(|i| [i.w, i.h]);
            let grid = size.filter(|_| n > 1).and_then(|size| Grid::of(n, id, size, paints, frame));
            let was = match grid {
                Some(grid) => self.grids3d.insert(id, grid),
                None => self.grids3d.remove(&id),
            };
            if was != grid && !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
        if n < 2 {
            self.averager.free();
        }
    }

    /// Draws the 3D scenes that changed into their images. `hosted`: one that lacks a pipeline is left for when the host has compiled it
    /// (`Shared3D::ask`), and the answer is false; else what they lack is compiled here, side by side, and they are drawn again.
    pub fn draw_scenes3d(&mut self, hosted: bool) -> bool {
        let Some(shared) = self.shared3d.clone().filter(|_| !hosted && cfg!(not(target_arch = "wasm32")) && !self.dirty3d.is_empty()) else {
            return self.draw_dirty3d(hosted);
        };
        shared.compile_lacking(true);
        // What is drawn with one thing may show that another is lacking. It ends sooner, or each is made where it is drawn.
        for _ in 0..8 {
            shared.gather(true);
            let whole = self.draw_dirty3d(false);
            shared.gather(false);
            if self.lacks3d.is_empty() {
                return whole;
            }
            shared.compile_lacking(false);
        }
        self.draw_dirty3d(false)
    }

    fn draw_dirty3d(&mut self, hosted: bool) -> bool {
        if self.dirty3d.is_empty() {
            return true;
        }
        let Some(shared) = self.shared3d.clone() else { return true };
        shared.leave_to_host(hosted);
        self.lacks3d = Default::default();
        self.awaits_clusters = false;
        self.drawn3d.next_frame();
        shared.note_in(&mut self.drawn3d);
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("scenes3d") });
        let drawn = std::mem::take(&mut self.dirty3d);
        for &id in &drawn {
            let (Some(Some(img)), Some(renderer)) = (self.images.get(id as usize), self.scenes3d.get_mut(&id)) else {
                continue;
            };
            let view = img.tex.create_view(&Default::default());
            let ghosts = renderer.scene().motion.as_ref().and_then(|m| m.ghosts);
            let apart = ghosts.and_then(|g| self.images.get(g as usize)?.as_ref()).map(|g| g.tex.create_view(&Default::default()));
            renderer.render_apart(&mut enc, &view, apart.as_ref(), img.w, img.h, &self.programs3d);
            if let Some(&grid) = self.grids3d.get(&id) {
                let under = renderer.scene().settings.under.map_or([0.0; 4], |c| c.to_array());
                self.averager.record(&self.device, &mut enc, &view, [img.w, img.h], grid, under);
                if let Some(ghosts) = &apart {
                    self.averager.record(&self.device, &mut enc, ghosts, [img.w, img.h], grid, [0.0; 4]);
                }
            }
            let shapes = renderer.shape_errors.drain(..).map(|(def, e)| format!("geometry {id} {def}: {e}"));
            for issue in renderer.issues.drain(..).chain(shapes) {
                if !self.issues3d.contains(&issue) {
                    self.issues3d.push(issue);
                }
            }
            let lacks = shared.lacked();
            let awaits = renderer.awaits_clusters();
            if awaits || !lacks.is_empty() {
                self.dirty3d.push(id);
                self.lacks3d.add(lacks);
                self.awaits_clusters |= awaits;
            }
            self.touch_image(id);
            ghosts.into_iter().for_each(|g| self.touch_image(g));
        }
        shared.note_in(&mut self.drawn3d);
        self.queue.submit([enc.finish()]);
        self.averager.submitted();
        for id in drawn {
            if let Some(renderer) = self.scenes3d.get_mut(&id) {
                renderer.submitted();
            }
        }
        self.lacks3d.is_empty() && !self.awaits_clusters
    }

    /// A mesh the host is to make the clusters of, for `put_clusters3d`.
    pub fn wanted_clusters3d(&mut self) -> Option<ms_render3d::WantedClusters> {
        self.scenes3d.values_mut().find_map(|r| r.wanted_clusters())
    }

    /// Whether the last frame isn't one to show until clusters are made.
    pub fn awaits_clusters3d(&self) -> bool {
        self.awaits_clusters
    }

    /// Clusters that came with a file, by their mesh's key, or that they are gone with it.
    #[cfg(feature = "native")]
    pub fn keep_clusters3d(&mut self, key: u64, list: Option<std::rc::Rc<ms_render3d::KeptClusters>>) {
        let mut kept = self.shared3d().kept_clusters.borrow_mut();
        match list {
            Some(list) => drop(kept.insert(key, list)),
            None => drop(kept.remove(&key)),
        }
    }

    /// See `Renderer3D::put_clusters`.
    pub fn put_clusters3d(&mut self, key: u64, mut list: Option<(usize, &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>)>) {
        for (id, r) in &mut self.scenes3d {
            if r.put_clusters(key, list.as_mut().map(|(n, part)| (*n, &mut **part as _))) && !self.dirty3d.contains(id) {
                self.dirty3d.push(*id);
            }
        }
    }

    /// What only the GPU knew of the scenes last drawn.
    pub fn late_issues3d(&self) -> impl Iterator<Item = String> {
        self.scenes3d.values().filter_map(|r| r.late_issue())
    }

    /// How many pipelines the scenes last drawn still wait for.
    pub fn lacking3d(&mut self) -> usize {
        self.shared3d.as_ref().map_or(0, |s| self.lacks3d.left(s))
    }

    /// Image `id` is no longer a 3D scene: its renderer and bindings go, or
    /// it would go on drawing the scene into whatever the id holds now.
    pub fn drop_scene3d(&mut self, id: u32) {
        self.scenes3d.remove(&id);
        self.grids3d.remove(&id);
        self.dirty3d.retain(|&d| d != id);
        if self.bindings3d.remove(&id).is_some() {
            self.sweep_maps3d();
        }
    }

    /// Scene `scene` will not draw with `textures` again.
    fn unbind3d(&mut self, scene: u32, textures: &[u32]) {
        if textures.is_empty() {
            return;
        }
        if let Some(list) = self.bindings3d.get_mut(&scene) {
            list.retain(|b| !textures.contains(&b.tex));
        }
        self.sweep_maps3d();
    }

    /// Lets go of the maps no scene binds.
    fn sweep_maps3d(&mut self) {
        let bindings = &self.bindings3d;
        self.maps3d.retain(|&(image, kind), m| {
            let bound = bindings.values().flatten().any(|b| b.image == image && b.kind == kind);
            if !bound {
                m.tex.destroy();
            }
            bound
        });
    }
}
