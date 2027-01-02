//! Which of a scene's materials is where: asked of one point, or marked over the picture. Nothing here runs for a scene
//! nobody asks about.

use super::*;
use crate::gather;

/// A material whose place is marked, for a host.
#[derive(Clone, Debug, PartialEq)]
pub struct Mark3D {
    /// The materials it is among (`Draw::made`).
    pub made: Vec<(u32, u32)>,
    /// 0 for the material's own surface, 1 on for the layers over it, bottom first.
    pub entry: u32,
    /// sRGB, and how much of it there is where nothing but the material shows.
    pub color: [f32; 4],
}

/// A line round things for a host, over the finished picture.
#[derive(Clone, Debug, PartialEq)]
pub struct Outline3D {
    /// What it is round (`Draw::made`), as one.
    pub made: Vec<(u32, u32)>,
    /// sRGB.
    pub color: [f32; 4],
    /// Pixels, outside the shape; along the picture's edge where the shape goes on past it.
    pub width: f32,
    /// How much of the line is left where something stands in front.
    pub hidden: f32,
    /// How dark the line's own edge is.
    pub shade: f32,
    /// How far apart the lines of a grid draped over it are, in the scene's units; 0 for none.
    pub grid: f32,
}

/// The widest an outline gets, in pixels.
const WIDEST_LINE: f32 = 12.0;

/// The answer to a [`pick`](Renderer3D::pick), once `buffer` maps.
pub struct Picked {
    pub buffer: wgpu::Buffer,
    made: Vec<(u32, u32)>,
    /// How many pixels each way round the one asked about there are.
    reach: u32,
    /// From the picture asked about, its depth included, to the scene.
    back: Mat4,
}

/// Bytes from one row of a [`Picked`] buffer to the next. What is there comes first, then how deep it is.
const PICKED_ROW: u32 = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;

impl Picked {
    /// What `bytes` of the mapped buffer say: `Draw::made` of what is there, or else nearest, which entry of it, as
    /// [`Mark3D::entry`], and where in the scene, as the bits of its three floats.
    pub fn read(&self, bytes: &[u8]) -> Option<[u32; 6]> {
        let word = |at: u32| u32::from_le_bytes(bytes[at as usize..at as usize + 4].try_into().unwrap());
        let (reach, side) = (self.reach as i32, 2 * self.reach + 1);
        let texels = (0..side).flat_map(|y| (0..side).map(move |x| (x, y)));
        let away = |(x, y): (u32, u32)| (x as i32 - reach).pow(2) + (y as i32 - reach).pow(2);
        let (x, y) = texels.filter(|&(x, y)| away((x, y)) <= reach * reach && word(y * PICKED_ROW + x * 8) != 0).min_by_key(|t| away(*t))?;
        let at = y * PICKED_ROW + x * 8;
        let (op, nth) = *self.made.get(word(at) as usize - 1)?;
        let deep = f32::from_bits(word((side + y) * PICKED_ROW + x * 4));
        let across = |i: u32| (2 * i + 1) as f32 / side as f32 - 1.0;
        let p = self.back.project_point3(Vec3::new(across(x), -across(y), deep));
        Some([op, nth, word(at + 4), p.x.to_bits(), p.y.to_bits(), p.z.to_bits()])
    }
}

/// What an outline is found in: all of what it is round, and what of that nothing stands in front of.
pub(super) struct OutlineTarget {
    w: u32,
    h: u32,
    samples: wgpu::TextureView,
    whole: wgpu::TextureView,
    shown: wgpu::TextureView,
    depth: wgpu::TextureView,
}

impl OutlineTarget {
    pub(super) fn destroy(&self) {
        [&self.samples, &self.whole, &self.shown, &self.depth].into_iter().for_each(|v| v.texture().destroy());
    }
}

pub(super) struct MarkTarget {
    w: u32,
    h: u32,
    samples: wgpu::TextureView,
    share: wgpu::TextureView,
    depth: wgpu::TextureView,
}

impl MarkTarget {
    pub(super) fn destroy(&self) {
        [&self.samples, &self.share, &self.depth].into_iter().for_each(|v| v.texture().destroy());
    }
}

/// What effects ask about each pixel, by layer: what is there (`seen.part.txt`), what scripts pass on, and last how far it moved
/// (`motion.wgsl`).
pub(super) struct Asked {
    size: (u32, u32),
    layers: Vec<wgpu::TextureView>,
    pub(super) view: wgpu::TextureView,
    depth: Option<wgpu::TextureView>,
}

impl Asked {
    pub(super) fn textures(&self) -> impl Iterator<Item = &wgpu::Texture> {
        [&self.view].into_iter().chain(&self.depth).map(|v| v.texture())
    }

    pub(super) fn destroy(&self) {
        self.textures().for_each(wgpu::Texture::destroy);
    }
}

pub(super) fn target(device: &wgpu::Device, (w, h): (u32, u32), samples: u32, format: wgpu::TextureFormat, usage: wgpu::TextureUsages) -> wgpu::TextureView {
    device
        .create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-traced"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: samples,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage,
            view_formats: &[],
        })
        .create_view(&Default::default())
}

fn cleared<'a>(view: &'a wgpu::TextureView, resolve_target: Option<&'a wgpu::TextureView>) -> Option<wgpu::RenderPassColorAttachment<'a>> {
    let store = if resolve_target.is_some() { wgpu::StoreOp::Discard } else { wgpu::StoreOp::Store };
    Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target, ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store } })
}

fn depth(view: &wgpu::TextureView) -> Option<wgpu::RenderPassDepthStencilAttachment<'_>> {
    Some(wgpu::RenderPassDepthStencilAttachment { view, depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }), stencil_ops: None })
}

impl Renderer3D {
    /// What a host marks or goes around is drawn by itself, not with all that is like it.
    pub(super) fn stand_out(&self, scene: &mut Scene) {
        let ops: foldhash::HashSet<u32> = self.mark.iter().map(|m| &m.made).chain(self.outlines.iter().map(|o| &o.made)).flatten().map(|m| m.0).collect();
        if !ops.is_empty() {
            gather::part(&mut scene.draws, Some(&ops));
        }
    }

    pub(super) fn ensure_asked(&mut self, size: (u32, u32), told: bool, data: bool, moves: bool) {
        let count = told as u32 + data as u32 + moves as u32;
        if self.asked.as_ref().is_some_and(|a| a.size == size && a.layers.len() == count as usize && a.depth.is_some() == told) {
            return;
        }
        self.asked.take().iter().for_each(Asked::destroy);
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-asked"),
            size: wgpu::Extent3d { width: size.0, height: size.1, depth_or_array_layers: count },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: Told::Seen.format(),
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = |dimension, first, count| texture.create_view(&wgpu::TextureViewDescriptor { dimension: Some(dimension), base_array_layer: first, array_layer_count: Some(count), ..Default::default() });
        self.asked = Some(Asked {
            size,
            layers: (0..count).map(|i| view(wgpu::TextureViewDimension::D2, i, 1)).collect(),
            view: view(wgpu::TextureViewDimension::D2Array, 0, count),
            depth: told.then(|| target(&self.device, size, 1, DEPTH_FORMAT, wgpu::TextureUsages::empty())),
        });
    }

    pub(super) fn draw_asked(&self, enc: &mut Recorder, f: &Frame, asked: &Asked, plan: &Plan, moves: Option<&Motion>, distance: &wgpu::TextureView, single: bool) {
        if let Some(deep) = &asked.depth {
            let mut pass = enc.render("r3d-asked", &[cleared(&asked.layers[0], None)], depth(deep));
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.items().filter(|it| it.solid || it.line || it.pipe.lines) {
                self.draw_told(&mut pass, f, it, Told::Seen);
            }
        }
        if let Some(from) = self.target.as_ref().and_then(|t| t.data.as_ref()).filter(|_| plan.data) {
            self.resolve_data(enc, from, &asked.layers[plan.told as usize], single);
        }
        if let Some(to) = asked.layers.last().filter(|_| plan.moves) {
            match moves {
                Some(moves) => self.draw_moves(enc, f, moves, distance, to),
                None => drop(enc.over("r3d-unmoved", to, false)),
            }
        }
    }

    /// Draws `it` as what is `asked` of it.
    pub(super) fn draw_told(&self, pass: &mut crate::record::Pass, f: &Frame, it: &Item, asked: Told) {
        self.draw_told_by(pass, f, it, asked, it.uniform);
    }

    /// The same at another size than the picture's, of which its clusters were picked.
    pub(super) fn draw_told_whole(&self, pass: &mut crate::record::Pass, f: &Frame, it: &Item, asked: Told) {
        self.draw_told_cut(pass, f, it, asked, it.uniform, false);
    }

    /// The same, with other uniforms than its own.
    pub(super) fn draw_told_by(&self, pass: &mut crate::record::Pass, f: &Frame, it: &Item, asked: Told, uniform: u32) {
        self.draw_told_cut(pass, f, it, asked, uniform, true);
    }

    fn draw_told_cut(&self, pass: &mut crate::record::Pass, f: &Frame, it: &Item, asked: Told, uniform: u32, cuts: bool) {
        // Of what the picture was, whose depth it is held against.
        let cut = f.cuts.of(it.uniform, View::Picture).filter(|_| cuts && matches!(asked, Told::Motion | Told::Seen));
        let pipe = it.pipe.clustered(cut.is_some());
        let user = it.user.filter(|_| it.own);
        match user {
            Some(u) => {
                let Some(d) = &f.users[u] else { return };
                let key = asked.key(pipe, false);
                let Some(pipeline) = self.user_pipe(&d.program, Stage::Told(asked, key)) else { return };
                pass.set_pipeline(&pipeline);
                pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                pass.set_bind_group(2, &self.user_map_group(it.maps, key.slots()), &[]);
            }
            None => {
                let Some(pipeline) = self.pipe(Program::Told(asked, asked.key(pipe, true))) else { return };
                pass.set_pipeline(&pipeline);
                pass.set_bind_group(2, &self.map_groups[&it.maps], &[]);
            }
        }
        match cut {
            Some(cut) => cut.draw(pass, f, user, uniform),
            None => self.draw_mesh_by(pass, f, it, View::Picture, uniform),
        }
    }

    fn traced_group(&self, frame: &FrameU) -> wgpu::BindGroup {
        self.queue.write_buffer(&self.traced_frame_buf, 0, bytemuck::bytes_of(frame));
        let sh = &self.shared;
        self.frame_group_for(&self.traced_frame_buf, &sh.no_shadow, &sh.no_layers, &sh.far, &sh.white, &sh.no_layers)
    }

    /// Tints what `mark` names, over the finished picture.
    pub(super) fn draw_mark(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, f: &Frame, frame: &FrameU) {
        let Some(mark) = self.mark.clone().filter(|m| !m.made.is_empty()) else {
            self.marked.take().iter().for_each(MarkTarget::destroy);
            return;
        };
        if !matches!(&self.marked, Some(t) if (t.w, t.h) == (width, height)) {
            self.marked.take().iter().for_each(MarkTarget::destroy);
            let make = |samples, format, usage| self::target(&self.device, (width, height), samples, format, usage);
            self.marked = Some(MarkTarget {
                w: width,
                h: height,
                samples: make(SAMPLE_COUNT, Told::Share.format(), wgpu::TextureUsages::empty()),
                share: make(1, Told::Share.format(), wgpu::TextureUsages::TEXTURE_BINDING),
                depth: make(SAMPLE_COUNT, DEPTH_FORMAT, wgpu::TextureUsages::empty()),
            });
        }
        let t = self.marked.as_ref().unwrap();
        let group = self.traced_group(&FrameU { reflections: [mark.entry as f32, 0.0, 0.0, 0.0], ..*frame });
        {
            let mut pass = enc.render("r3d-mark", &[cleared(&t.samples, Some(&t.share))], depth(&t.depth));
            pass.set_bind_group(0, &group, &[]);
            for it in f.draws.items().filter(|it| it.solid) {
                pass.set_blend_constant(if mark.made.contains(&it.made) { wgpu::Color::WHITE } else { wgpu::Color::TRANSPARENT });
                self.draw_told(&mut pass, f, it, Told::Share);
            }
        }
        self.post(enc, "fs_mark", target, self.format, &self.shared.white, &t.share, [[0.0; 4], [0.0; 4], mark.color]);
    }

    /// Draws `outlines` over the finished picture.
    pub(super) fn draw_outlines(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, f: &Frame, frame: &FrameU) {
        let there = |o: &Outline3D| o.width > 0.0 && f.draws.items().any(|it| o.made.contains(&it.made));
        if !self.outlines.iter().any(there) {
            self.outlined.take().iter().for_each(OutlineTarget::destroy);
            return;
        }
        if !matches!(&self.outlined, Some(t) if (t.w, t.h) == (width, height)) {
            self.outlined.take().iter().for_each(OutlineTarget::destroy);
            let make = |samples, format, usage| self::target(&self.device, (width, height), samples, format, usage);
            let read = || make(1, Told::Shown.format(), wgpu::TextureUsages::TEXTURE_BINDING);
            self.outlined = Some(OutlineTarget {
                w: width,
                h: height,
                samples: make(SAMPLE_COUNT, Told::Shown.format(), wgpu::TextureUsages::empty()),
                whole: read(),
                shown: read(),
                depth: make(SAMPLE_COUNT, DEPTH_FORMAT, wgpu::TextureUsages::empty()),
            });
        }
        let t = self.outlined.as_ref().unwrap();
        // A frame of its own each: a buffer is written before anything is drawn.
        while self.outline_frames.len() < self.outlines.len() {
            self.outline_frames.push(buffer(&self.device, "r3d-outline-frame", std::mem::size_of::<FrameU>() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST));
        }
        for (o, uniforms) in self.outlines.iter().zip(&self.outline_frames).filter(|(o, _)| there(o)) {
            self.queue.write_buffer(uniforms, 0, bytemuck::bytes_of(&FrameU { reflections: [o.grid.max(0.0), 0.0, 0.0, 0.0], ..*frame }));
            let sh = &self.shared;
            let group = self.frame_group_for(uniforms, &sh.no_shadow, &sh.no_layers, &sh.far, &sh.white, &sh.no_layers);
            for (into, others) in [(&t.whole, false), (&t.shown, true)] {
                let mut pass = enc.render("r3d-outlined", &[cleared(&t.samples, Some(into))], depth(&t.depth));
                pass.set_bind_group(0, &group, &[]);
                for it in f.draws.items() {
                    let own = o.made.contains(&it.made);
                    // A line or a sprite of its own counts; of the rest, what can hide something does.
                    if !(own || others && it.solid) {
                        continue;
                    }
                    pass.set_blend_constant(if own { wgpu::Color::WHITE } else { wgpu::Color::TRANSPARENT });
                    self.draw_told(&mut pass, f, it, Told::Shown);
                }
            }
            let u = [[width as f32, height as f32, o.hidden.clamp(0.0, 1.0), 0.0], [o.width.min(WIDEST_LINE), o.shade.clamp(0.0, 1.0), 0.0, 0.0], o.color];
            self.post(enc, "fs_around", target, self.format, &t.whole, &t.shown, u);
        }
    }

    /// Asks what is at pixel `x`, `y` of the scene as `width` x `height`, or nearest to it at most `reach` pixels off. Submits, so no encoder of a
    /// [`render`](Self::render) may be under way.
    pub fn pick(&mut self, x: f32, y: f32, reach: u32, width: u32, height: u32, programs: &Programs3D) -> Picked {
        let (width, height) = (width.max(1), height.max(1));
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("r3d-pick") });
        let mut enc = Recorder::new(&mut encoder, None);
        self.scratch.begin();
        self.stacks.staged.clear();
        let mut scene = std::mem::take(&mut self.scene);
        gather::part(&mut scene.draws, None);
        // No light is needed to tell what is there.
        let lights = std::mem::take(&mut scene.lights);
        let (placed, extent) = self.place(&scene, programs);
        let still = crate::sample::Sample3D::default();
        let eye = Eye::new(&scene, &still, extent.span, width, height);
        let none = Written::default();
        let lighting = Lighting::new(&scene, &[], &none, &[], &still, &shadows::Stage { bodies: &[], shot: &eye, all: false, deepest: f32::INFINITY, size: scene.settings.shadow_map_size, filter: shadows::Filter::Few });
        let mut draws = self.collect(&mut enc, &scene, programs, &placed, &eye, Canvas::new((width, height), (width, height)), &lighting, &none.uses, false, &mut Stats::default());
        self.sent_through = None;
        let users = self.user_draws(&mut draws);
        let Draws { opaque, readers, transparent, uniforms, .. } = &mut draws;
        let mut made = Vec::new();
        let found = |it: &Item| it.solid || it.line && !scene.scenery.contains(&it.made.0);
        for it in opaque.iter().chain(&*readers).chain(&*transparent).filter(|it| found(it)) {
            made.push(it.made);
            let flags = &mut uniforms[it.uniform as usize].flags[2];
            *flags = *flags & 0xff | (made.len() as u32) << 8;
        }
        self.upload(&draws, &[]);
        self.map_groups_of(&draws);

        // The pixels asked about fill the target.
        let reach = reach.min(PICKED_ROW / 8 / 2 - 1);
        let side = 2 * reach + 1;
        let (w, h, s) = (width as f32, height as f32, side as f32);
        let middle = Vec3::new(w - 2.0 * x.floor() - 1.0, 2.0 * y.floor() + 1.0 - h, 0.0) / s;
        let proj = Mat4::from_translation(middle) * Mat4::from_scale(Vec3::new(w / s, h / s, 1.0)) * eye.proj;
        let picture = proj * eye.view;
        let back = picture.inverse();
        self.cull(&mut draws, &placed, &Views { eye: &eye, picture, shown: f32::INFINITY, wide: None, mirror: None, maps: &[], size: 1, lowest: 0.0, deepest: f32::INFINITY, height });
        let frame = FrameU { proj: mat(proj), ..FrameU::new(&scene.settings, &eye, &lighting, None, side, side) };
        let f = Frame { draws: &draws, users: &users, cuts: Default::default(), standins: self.traced_group(&frame), shadows: false, areas: false, many: false, first: false };
        let told = target(&self.device, (side, side), 1, Told::Material.format(), wgpu::TextureUsages::COPY_SRC);
        let deep = target(&self.device, (side, side), 1, DEPTH_FORMAT, wgpu::TextureUsages::COPY_SRC);
        {
            let kept = wgpu::RenderPassDepthStencilAttachment { view: &deep, depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Store }), stencil_ops: None };
            let mut pass = enc.render("r3d-pick", &[cleared(&told, None)], Some(kept));
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.items().filter(|it| found(it)) {
                self.draw_told(&mut pass, &f, it, Told::Material);
            }
        }
        let buffer = buffer(&self.device, "r3d-picked", (PICKED_ROW * side * 2) as u64, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST);
        for (view, offset) in [(&told, 0), (&deep, (PICKED_ROW * side) as u64)] {
            encoder.copy_texture_to_buffer(
                view.texture().as_image_copy(),
                wgpu::TexelCopyBufferInfo { buffer: &buffer, layout: wgpu::TexelCopyBufferLayout { offset, bytes_per_row: Some(PICKED_ROW), rows_per_image: None } },
                wgpu::Extent3d { width: side, height: side, depth_or_array_layers: 1 },
            );
        }
        self.queue.submit([encoder.finish()]);
        told.texture().destroy();
        deep.texture().destroy();
        drop(f);
        drop(draws);
        scene.lights = lights;
        self.scene = scene;
        // A render says them.
        self.issues.clear();
        self.shape_errors.clear();
        self.refusals.get_mut().clear();
        Picked { buffer, made, reach, back }
    }
}
