//! What is drawn over a lit scene: air, the effects in document order, the tone map, outlines.

use super::*;
use crate::scene::AirDesc;

/// What the post chain knows of the frame it runs over.
pub(super) struct PostFrame<'a> {
    pub width: u32,
    pub height: u32,
    pub proj: Mat4,
    pub ortho: bool,
    /// The distance a depth of field that names none keeps sharp.
    pub focus: f32,
    pub air: Option<&'a AirDesc>,
    pub shadow: &'a wgpu::TextureView,
    pub sky: &'a wgpu::TextureView,
}

/// Which object each pixel shows.
pub(super) struct IdTarget {
    pub w: u32,
    pub h: u32,
    pub view: wgpu::TextureView,
    pub depth: wgpu::TextureView,
    pub textures: [wgpu::Texture; 2],
}

impl Renderer3D {
    /// Runs the post chain and volumetric fog over `hdr`'s first image, then tone maps into `target`.
    pub(super) fn run_post(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, f: &PostFrame, post: &[PostDesc], programs: &Programs3D) {
        let PostFrame { width, height, air, shadow, sky, .. } = *f;
        let lens = [f.proj.x_axis.x, f.proj.y_axis.y, if f.ortho { 1.0 } else { 0.0 }, FAR];
        let size = [width as f32, height as f32, 0.0, 0.0];
        let hdr = self.hdr.take().unwrap();
        let depth = self.depth_copy.as_ref().map(|d| d.2.clone()).unwrap_or_else(|| self.shared.far.clone());
        let mut cur = 0;
        let full = |this: &Self, enc: &mut Recorder, shader: &ShaderUse, steps: u32, reach: f32, cur: &mut usize| {
            let Some(program) = programs.get(&shader.program).cloned() else { return };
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
            let (buf, at) = this.small_uniforms(&[(bytemuck::cast_slice(&shader.params), program.source.params_size.max(16) as u64), (engine_bytes(&engine), ENGINE_SIZE)]);
            let Some(group) = this.user_group(&program, shader, &buf, ENGINE_SIZE, &this.no_order) else { return };
            let frame = this.frame_group_for(&this.frame_buf, shadow, &hdr.views[*cur], &depth, &this.shared.clear, sky);
            let pipeline = this.full_pipeline(&program, "ms_fs_post", false);
            let mut pass = enc.over("r3d-post", &hdr.views[1 - *cur], false);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &frame, &[]);
            pass.set_bind_group(1, &this.draw_group, &[0]);
            pass.set_bind_group(2, &this.user_map_groups[&NO_MAPS], &[]);
            pass.set_bind_group(3, &group, &[at[0], at[1]]);
            pass.draw(0..3, 0..1);
            drop(pass);
            *cur = 1 - *cur;
        };
        // Creases belong to the surfaces, so they darken before the air is laid over them.
        for p in post {
            let PostDesc::Ssao { radius, intensity } = p else { continue };
            let u = [lens, size, [*radius, *intensity, 0.0, 0.0], [0.0; 4]];
            let passes = &self.shared.passes;
            passes.post(&self.queue, enc, "fs_ssao", &hdr.views[2], HDR_FORMAT, None, &self.shared.white, &depth, u);
            passes.post(&self.queue, enc, "fs_ssao_blur", &hdr.views[cur], HDR_FORMAT, Self::blend_state(4), &hdr.views[2], &depth, u);
        }
        if let Some(air) = air {
            full(self, enc, &air.shader, air.steps, air.reach, &mut cur);
        }
        for p in post {
            match p {
                PostDesc::Shader(shader) => full(self, enc, shader, 0, 0.0, &mut cur),
                PostDesc::Bloom { threshold, strength, radius } => {
                    let (a, b) = (hdr.views[cur].clone(), hdr.views[1 - cur].clone());
                    self.bloom(enc, &a, &b, width, height, *threshold, *strength, *radius);
                    cur = 1 - cur;
                }
                // A sampled frame draws its depth of field through the lens (`sample.rs`).
                PostDesc::Dof { .. } if self.sample.active => {}
                PostDesc::Dof { focus, aperture, max_blur } => {
                    let u = [lens, size, [if focus.is_nan() { f.focus } else { *focus }, *aperture, max_blur.max(0.0) * height as f32, 0.0], [0.0; 4]];
                    self.shared.passes.post(&self.queue, enc, "fs_dof", &hdr.views[1 - cur], HDR_FORMAT, None, &hdr.views[cur], &depth, u);
                    cur = 1 - cur;
                }
                // Already drawn, drawn over the finished picture, or shaded with the surfaces.
                PostDesc::Ssao { .. } | PostDesc::Outline { .. } | PostDesc::Ssr { .. } => {}
            }
        }
        let frame = self.frame_group_for(&self.post_frame_buf, shadow, &hdr.views[cur], &depth, &self.shared.clear, &sky);
        let pipeline = self.shared.passes.tonemap_pipeline(&self.shared.frame_layout, self.format);
        {
            let mut pass = enc.over("r3d-tonemap", target, false);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &frame, &[]);
            pass.draw(0..3, 0..1);
        }
        self.hdr = Some(hdr);
    }

    /// Draws which object each pixel shows, then a line where they change.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_outline(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, frame: &wgpu::BindGroup, items: &[&Item], meshes: &[GpuMesh], users: &[Option<UserDraw>], color: Vec4, thickness: f32) {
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
            pass.set_bind_group(0, frame, &[]);
            for it in items {
                match it.user {
                    Some(u) => {
                        let Some(d) = &users[u] else { continue };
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
                pass.set_bind_group(1, &self.draw_group, &[(it.uniform as u64 * DRAW_STRIDE) as u32]);
                let g = &self.geoms[&it.geom];
                let mesh = it.mesh.map(|m| &meshes[m]);
                pass.set_vertex_buffer(0, mesh.map_or(&g.vbuf, |m| &m.vertices).slice(..));
                pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                pass.set_vertex_buffer(2, self.inst_buf.slice(..));
                draw_geometry(&mut pass, g, mesh, it.range, it.first_instance, it.instances, it.indirect.as_ref());
            }
        }
        let u = [[0.0; 4], [width as f32, height as f32, 0.0, 0.0], [thickness * 0.5 * k as f32, k as f32, 0.0, 0.0], color.to_array()];
        let over = wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING;
        self.shared.passes.post(&self.queue, enc, "fs_outline", target, self.format, Some(over), &self.shared.white, &ids.view, u);
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn bloom(&mut self, enc: &mut Recorder, src: &wgpu::TextureView, out: &wgpu::TextureView, width: u32, height: u32, threshold: f32, strength: f32, radius: f32) {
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
        let levels = self.bloom.as_ref().unwrap();
        let p = &self.shared.passes;
        let texel = |w: u32, h: u32| [1.0 / w as f32, 1.0 / h as f32, 0.0, 0.0];
        let a = [threshold.max(0.0), strength.max(0.0), radius.clamp(0.0, 1.0), 0.0];
        p.draw(&self.queue, enc, "fs_bloom_bright", &levels[0].1, src, &self.shared.white, &p.linear, a, texel(width, height));
        for i in 1..levels.len() {
            let (w, h) = sizes[i - 1];
            p.draw(&self.queue, enc, "fs_bloom_down", &levels[i].1, &levels[i - 1].1, &self.shared.white, &p.linear, a, texel(w, h));
        }
        // Up again: each level blended with the one under it, into its second texture.
        let last = levels.len() - 1;
        for i in (0..last).rev() {
            let below = if i + 1 == last { &levels[last].1 } else { &levels[i + 1].3 };
            let (w, h) = sizes[i + 1];
            p.draw(&self.queue, enc, "fs_bloom_up", &levels[i].3, below, &levels[i].1, &p.linear, a, texel(w, h));
        }
        let glow = if last == 0 { &levels[0].1 } else { &levels[0].3 };
        p.draw(&self.queue, enc, "fs_bloom_add", out, glow, src, &p.linear, a, texel(width, height));
    }
}
