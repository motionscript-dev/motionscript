//! Which of a scene's materials is where: asked of one point, or marked over the picture. Nothing here runs for a scene
//! nobody asks about.

use super::*;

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

/// The answer to a [`pick`](Renderer3D::pick), once `buffer` maps.
pub struct Picked {
    pub buffer: wgpu::Buffer,
    made: Vec<(u32, u32)>,
}

impl Picked {
    /// What `bytes` of the mapped buffer say: `Draw::made` of what is there, and which entry of it, as [`Mark3D::entry`].
    pub fn read(&self, bytes: &[u8]) -> Option<[u32; 3]> {
        let word = |i: usize| u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().unwrap());
        let (op, nth) = *self.made.get(word(0).checked_sub(1)? as usize)?;
        Some([op, nth, word(1)])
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

fn target(device: &wgpu::Device, (w, h): (u32, u32), samples: u32, format: wgpu::TextureFormat, usage: wgpu::TextureUsages) -> wgpu::TextureView {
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
    /// Draws `it` as what is `asked` of it.
    pub(super) fn draw_told(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, asked: Told) {
        match it.user {
            Some(u) => {
                let Some(d) = &f.users[u] else { return };
                let made = self.accepted(&d.program, (asked, it.pipe), || self.shared.make_id_pipeline(asked, it.pipe, &self.shared.user_pipe_layout(&d.program), Ok(&d.program)));
                let Some(pipeline) = made else { return };
                pass.set_pipeline(&pipeline);
                pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                pass.set_bind_group(2, &self.user_map_groups[&it.maps], &[]);
            }
            None => {
                pass.set_pipeline(&self.shared.id_pipeline(asked, it.pipe));
                pass.set_bind_group(2, &self.map_groups[&it.maps], &[]);
            }
        }
        self.draw_mesh(pass, f, it, copies::View::Picture);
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
        self.shared.passes.post(&self.scratch, enc, "fs_mark", target, self.format, &self.shared.white, &t.share, [[0.0; 4], [0.0; 4], mark.color]);
    }

    /// Asks what is at pixel `x`, `y` of the scene as `width` x `height`. Submits, so no encoder of a
    /// [`render`](Self::render) may be under way.
    pub fn pick(&mut self, x: f32, y: f32, width: u32, height: u32, programs: &Programs3D) -> Picked {
        let (width, height) = (width.max(1), height.max(1));
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("r3d-pick") });
        let mut enc = Recorder::new(&mut encoder, None);
        self.scratch.begin();
        self.stacks.staged.clear();
        let mut scene = std::mem::take(&mut self.scene);
        // No light is needed to tell what is there.
        let lights = std::mem::take(&mut scene.lights);
        let (placed, extent) = self.place(&scene);
        let still = crate::sample::Sample3D::default();
        let eye = Eye::new(&scene, &still, extent.span, width, height);
        let lighting = Lighting::new(&scene, &[], &still, &shadows::Stage { bodies: &[], shot: &eye, all: false, size: scene.settings.shadow_map_size, filter: shadows::Filter::Few });
        let mut draws = self.collect(&mut enc, &scene, programs, &placed, &eye, &lighting, false, &mut Stats::default());
        let users = self.user_draws(&mut draws);
        let Draws { opaque, readers, transparent, uniforms, .. } = &mut draws;
        let mut made = Vec::new();
        for it in opaque.iter().chain(&*readers).chain(&*transparent).filter(|it| it.solid) {
            made.push(it.made);
            let flags = &mut uniforms[it.uniform as usize].flags[2];
            *flags = *flags & 0xff | (made.len() as u32) << 8;
        }
        self.upload(&draws, &[]);
        for it in draws.items() {
            self.map_group(it.maps, it.user.is_some());
        }
        self.cull(&mut draws, &eye, None, None, &[], scene.settings.shadow_map_size, 0.0, height);

        // The one pixel fills the target.
        let (w, h) = (width as f32, height as f32);
        let middle = Vec3::new(w - 2.0 * x.floor() - 1.0, 2.0 * y.floor() + 1.0 - h, 0.0);
        let proj = Mat4::from_translation(middle) * Mat4::from_scale(Vec3::new(w, h, 1.0)) * eye.proj;
        let frame = FrameU { proj: mat(proj), ..FrameU::new(&scene.settings, &eye, &lighting, None, 1, 1) };
        let f = Frame { draws: &draws, users: &users, standins: self.traced_group(&frame), shadows: false, areas: false };
        let told = target(&self.device, (1, 1), 1, Told::Material.format(), wgpu::TextureUsages::COPY_SRC);
        let deep = target(&self.device, (1, 1), 1, DEPTH_FORMAT, wgpu::TextureUsages::empty());
        {
            let mut pass = enc.render("r3d-pick", &[cleared(&told, None)], depth(&deep));
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.items().filter(|it| it.solid) {
                self.draw_told(&mut pass, &f, it, Told::Material);
            }
        }
        let buffer = buffer(&self.device, "r3d-picked", 8, wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST);
        encoder.copy_texture_to_buffer(
            told.texture().as_image_copy(),
            wgpu::TexelCopyBufferInfo { buffer: &buffer, layout: Default::default() },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );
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
        Picked { buffer, made }
    }
}
