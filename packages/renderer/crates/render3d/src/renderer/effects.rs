//! What is drawn over a lit scene: air, the effects in document order, the tone map, outlines.

use super::*;

/// How far a point out of focus spreads at most, as a share of the picture's height.
const WIDEST_BLUR: f32 = 0.06;

/// Which object each pixel shows.
pub(super) struct IdTarget {
    pub w: u32,
    pub h: u32,
    pub view: wgpu::TextureView,
    pub depth: wgpu::TextureView,
    pub textures: [wgpu::Texture; 2],
}

impl Renderer3D {
    /// The lit scene on its canvas: through air and the effects in document order where it has any, then the tone curve.
    /// `area`: all the scene drew into, where that is known.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish(&self, enc: &mut Recorder, target: &wgpu::TextureView, scene: &Scene, f: &Frame, plan: &Plan, frame: &FrameU, eye: &Eye, area: Option<[u32; 4]>, shadow: &wgpu::TextureView, sky: &wgpu::TextureView, reach: f32, programs: &Programs3D) {
        let t = self.target.as_ref().unwrap();
        let passes = &self.shared.passes;
        let marks = t.marks.as_ref().filter(|_| plan.marks);
        let present = Present { samples: &t.color, marks, picture: None, uniforms: [frame.tone, frame.fog], area };
        let Some(p) = self.pictures.as_ref().filter(|_| plan.effects) else {
            return passes.present(&self.scratch, enc, target, self.format, &present);
        };
        passes.resolve(&self.scratch, enc, &p.views[0], &present);
        let terms = [eye.proj.z_axis.z, eye.proj.w_axis.z, if eye.ortho { 1.0 } else { 0.0 }, FAR];
        let distance = match &self.prepass {
            Some(d) if plan.late_depth => {
                passes.copy_depth(&self.scratch, enc, &t.depth, &d.distance, terms, plan.blur.is_some());
                &d.distance
            }
            _ => &self.shared.far,
        };
        // A shader over the picture reads it where the opaque scene would be.
        self.queue.write_buffer(&self.post_frame_buf, 0, bytemuck::bytes_of(&FrameU { places: [-1.0, -1.0, 0.0, -1.0], wide: [-1.0, 0.0, 1.0, 1.0], reflections: [plan.blur.map_or(0.0, |b| b.focus), 0.0, 0.0, 0.0], ..*frame }));
        let mut cur = 0;
        let full = |enc: &mut Recorder, label: &str, shader: &ShaderUse, steps: u32, reach: f32, cur: &mut usize| {
            let Some(program) = programs.get(&shader.program) else { return };
            let engine = EngineU {
                shadow_vp: mat(Mat4::IDENTITY),
                model: mat(Mat4::IDENTITY),
                inv_model: mat(Mat4::IDENTITY),
                time: shader.time,
                soft: 0.0,
                first_instance: 0,
                steps,
                size: [reach, 0.0, 0.0, 0.0],
            };
            let (buf, at) = self.full_uniforms(program, shader, engine_bytes(&engine));
            let Some(group) = self.user_group(program, shader, &buf, ENGINE_SIZE, &self.no_order) else { return };
            let read = self.frame_group_for(&self.post_frame_buf, shadow, &p.arrays[*cur], distance, sky, &self.shared.no_layers);
            let mut pass = enc.over(label, &p.views[1 - *cur], false);
            pass.set_pipeline(&self.full_pipeline(program, "ms_fs_post", false));
            pass.set_bind_group(0, &read, &[]);
            pass.set_bind_group(1, &self.draw_group, &[0]);
            pass.set_bind_group(2, &self.user_map_groups[&NO_MAPS], &[]);
            pass.set_bind_group(3, &group, &at);
            pass.draw(0..3, 0..1);
            drop(pass);
            *cur = 1 - *cur;
        };
        if let Some(air) = plan.air {
            full(enc, "r3d-air", &air.shader, air.steps, if air.reach.is_nan() { reach } else { air.reach }, &mut cur);
        }
        let [width, height, ..] = frame.viewport;
        if let Some(blur) = plan.blur {
            let distance = match &self.seen {
                Some(seen) if plan.through => {
                    self.draw_through(enc, f, &self.frame_group_for(&self.post_frame_buf, &self.shared.no_shadow, &self.shared.no_layers, distance, sky, &self.shared.no_layers));
                    passes.copy_depth(&self.scratch, enc, &t.depth, &seen.distance, terms, true);
                    &seen.distance
                }
                _ => distance,
            };
            let u = [[width, height, 0.0, 0.0], [blur.focus, blur.reach, WIDEST_BLUR * height, 0.0], [0.0; 4]];
            for entry in ["fs_dof", "fs_dof_fill"] {
                passes.post(&self.scratch, enc, entry, &p.views[1 - cur], HDR_FORMAT, &p.views[cur], distance, u);
                cur = 1 - cur;
            }
        }
        for post in &scene.settings.post {
            match post {
                PostDesc::Shader(shader) => full(enc, "r3d-post", shader, 0, 0.0, &mut cur),
                PostDesc::Bloom { threshold, strength, radius } => {
                    self.bloom(enc, &p.views[cur], &p.views[1 - cur], width as u32, height as u32, *threshold, *strength, *radius);
                    cur = 1 - cur;
                }
                // Shaded with the surfaces, or drawn over the finished picture.
                PostDesc::Outline { .. } | PostDesc::Ssr { .. } => {}
            }
        }
        passes.present(&self.scratch, enc, target, self.format, &Present { picture: Some(&p.views[cur]), area: None, ..present });
    }

    /// Draws which object each pixel shows, then a line where they change.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_outline(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, f: &Frame, color: Vec4, thickness: f32) {
        if thickness <= 0.0 || color.w <= 0.0 {
            return;
        }
        // Twice the picture's size, so the line's edge is smooth.
        let k = if width.max(height) * 2 <= self.device.limits().max_texture_dimension_2d { 2 } else { 1 };
        let (w, h) = (width * k, height * k);
        if !matches!(&self.ids, Some(t) if t.w == w && t.h == h) {
            if let Some(old) = self.ids.take() {
                old.textures.iter().for_each(wgpu::Texture::destroy);
            }
            let make = |format, usage| {
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-ids"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage,
                    view_formats: &[],
                })
            };
            let ids = make(wgpu::TextureFormat::R32Float, wgpu::TextureUsages::TEXTURE_BINDING);
            let depth = make(DEPTH_FORMAT, wgpu::TextureUsages::empty());
            self.ids = Some(IdTarget { w, h, view: ids.create_view(&Default::default()), depth: depth.create_view(&Default::default()), textures: [ids, depth] });
        }
        let ids = self.ids.as_ref().unwrap();
        {
            let mut pass = enc.render(
                "r3d-ids",
                &[Some(wgpu::RenderPassColorAttachment {
                    view: &ids.view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &ids.depth,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
                    stencil_ops: None,
                }),
            );
            pass.set_bind_group(0, &f.standins, &[]);
            for it in f.draws.items().filter(|it| it.solid) {
                match it.user {
                    Some(u) => {
                        let Some(d) = &f.users[u] else { continue };
                        let pipeline = {
                            let mut hash = std::collections::hash_map::DefaultHasher::new();
                            ("ids", it.pipe).hash(&mut hash);
                            d.program
                                .pipelines
                                .borrow_mut()
                                .entry(hash.finish())
                                .or_insert_with(|| self.shared.make_id_pipeline(it.pipe, &self.user_pipe_layout(&d.program), &d.program.module, "ms_vs_main", "ms_fs_id"))
                                .clone()
                        };
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                        pass.set_bind_group(2, &self.user_map_groups[&it.maps], &[]);
                    }
                    None => {
                        pass.set_pipeline(&self.shared.id_pipeline(it.pipe));
                        pass.set_bind_group(2, &self.map_groups[&it.maps], &[]);
                    }
                }
                self.draw_mesh(&mut pass, f, it, copies::View::Picture);
            }
        }
        let u = [[width as f32, height as f32, 0.0, 0.0], [thickness * 0.5 * k as f32, k as f32, 0.0, 0.0], color.to_array()];
        self.shared.passes.post(&self.scratch, enc, "fs_outline", target, self.format, &self.shared.white, &ids.view, u);
    }

    pub(super) fn ensure_bloom(&mut self, width: u32, height: u32) {
        // Six halvings, as far as the image allows.
        let mut sizes = Vec::new();
        let (mut w, mut h) = (width, height);
        for _ in 0..6 {
            w = (w / 2).max(1);
            h = (h / 2).max(1);
            sizes.push((w, h));
            if w < 8 || h < 8 {
                break;
            }
        }
        let fits = self.bloom.as_ref().is_some_and(|b| b.len() == sizes.len() && b.iter().zip(&sizes).all(|(t, s)| (t.0.width(), t.0.height()) == *s));
        if !fits {
            for (t, _, u, _) in self.bloom.take().into_iter().flatten() {
                t.destroy();
                u.destroy();
            }
            let make = |(w, h): (u32, u32)| {
                let t = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-bloom"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: HDR_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                });
                let v = t.create_view(&Default::default());
                (t, v)
            };
            self.bloom = Some(
                sizes
                    .iter()
                    .map(|s| {
                        let (a, av) = make(*s);
                        let (b, bv) = make(*s);
                        (a, av, b, bv)
                    })
                    .collect(),
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn bloom(&self, enc: &mut Recorder, src: &wgpu::TextureView, out: &wgpu::TextureView, width: u32, height: u32, threshold: f32, strength: f32, radius: f32) {
        let levels = self.bloom.as_ref().unwrap();
        let size = |i: usize| (levels[i].0.width(), levels[i].0.height());
        let p = &self.shared.passes;
        let texel = |w: u32, h: u32| [1.0 / w as f32, 1.0 / h as f32, 0.0, 0.0];
        let a = [threshold.max(0.0), strength.max(0.0), radius.clamp(0.0, 1.0), 0.0];
        p.draw(&self.scratch, enc, "fs_bloom_bright", &levels[0].1, src, &self.shared.white, &p.linear, a, texel(width, height));
        for i in 1..levels.len() {
            let (w, h) = size(i - 1);
            p.draw(&self.scratch, enc, "fs_bloom_down", &levels[i].1, &levels[i - 1].1, &self.shared.white, &p.linear, a, texel(w, h));
        }
        // Up again: each level blended with the one under it, into its second texture.
        let last = levels.len() - 1;
        for i in (0..last).rev() {
            let below = if i + 1 == last { &levels[last].1 } else { &levels[i + 1].3 };
            let (w, h) = size(i + 1);
            p.draw(&self.scratch, enc, "fs_bloom_up", &levels[i].3, below, &levels[i].1, &p.linear, a, texel(w, h));
        }
        let glow = if last == 0 { &levels[0].1 } else { &levels[0].3 };
        p.draw(&self.scratch, enc, "fs_bloom_add", out, glow, src, &p.linear, a, texel(width, height));
    }
}
