//! What is drawn over a lit scene: air, the effects in document order, the tone map, outlines.

use super::*;
use crate::passes::{Shows, self, Over, cover, cover_all};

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
    pub(super) fn finish(&self, enc: &mut Recorder, target: &wgpu::TextureView, ghosts: Option<&wgpu::TextureView>, scene: &Scene, f: &Frame, plan: &Plan, moves: Option<&Motion>, frame: &FrameU, eye: &Eye, area: Option<[u32; 4]>, shadow: &wgpu::TextureView, sky: &wgpu::TextureView, reach: f32, programs: &Programs3D, lights: &Uses) {
        let t = self.target.as_ref().unwrap();
        let marks = t.marks.as_ref().filter(|_| plan.marks);
        let toned = scene.settings.toned.as_ref().and_then(|s| Some((s, programs.get(&s.program)?)));
        let single = scene.settings.single;
        let [tone, exposure] = if plan.own { [ToneMapping::None as u32 as f32, 1.0] } else { [frame.tone[0], frame.tone[1]] };
        let present = Present { samples: &t.color, marks, picture: None, moving: None, uniforms: [[tone, exposure, f32::from(plan.air.is_some()), f32::from(single)], frame.fog, scene.settings.under.map_or([0.0; 4], |c| c.to_array())], area };
        let Some(p) = self.pictures.as_ref().filter(|_| plan.effects) else {
            return self.present(enc, target, Shows::Samples, &present, toned, frame);
        };
        // The frame's samples as one linear picture, for its effects.
        self.end(enc, passes::RESOLVE, &p.views[0], &Present { marks: None, ..present }, None);
        let terms = [eye.proj.z_axis.z, eye.proj.w_axis.z, if eye.ortho { 1.0 } else { 0.0 }, FAR];
        let distance = match &self.prepass {
            Some(d) if plan.late_depth => {
                self.copy_depth(enc, &t.depth, &d.distance, terms, plan.blur.is_some() && !single);
                &d.distance
            }
            _ => &self.shared.far,
        };
        let asked = self.asked.as_ref().filter(|_| plan.told || plan.data || plan.moves);
        if let Some(asked) = asked {
            self.draw_asked(enc, f, asked, plan, moves, distance, single);
        }
        // A shader over the picture reads it where the opaque scene would be.
        self.queue.write_buffer(&self.post_frame_buf, 0, bytemuck::bytes_of(&FrameU { places: [-1.0, -1.0, 0.0, -1.0], glass: [0.0, 0.0, if plan.data { plan.told as u32 as f32 + 1.0 } else { 0.0 }, 0.0], wide: [-1.0, 0.0, 1.0, 1.0], reflections: [plan.blur.map_or(0.0, |b| b.focus), 0.0, 0.0, 0.0], ..*frame }));
        let mut cur = 0;
        let full = |enc: &mut Recorder, label: &str, shader: &ShaderUse, steps: u32, reach: f32, cur: &mut usize| {
            let Some(laid) = self.laid(programs, shader, Stage::Post, (steps, reach), plan.many, lights) else { return };
            let read = self.frame_group_for(&self.post_frame_buf, shadow, &p.arrays[*cur], distance, sky, asked.map_or(&self.shared.no_layers, |a| &a.view));
            for (k, tile) in enc.tiles().into_iter().enumerate() {
                enc.next();
                let mut pass = enc.over(label, &p.views[1 - *cur], k > 0);
                if let Some([x, y, w, h]) = tile {
                    pass.set_scissor_rect(x, y, w, h);
                }
                self.lay(&mut pass, &laid, &read);
            }
            *cur = 1 - *cur;
        };
        if let Some(air) = plan.air {
            let reach = if air.reach.is_nan() { reach } else { air.reach };
            let scene = cur;
            full(enc, "r3d-air", &air.shader, air.steps, reach, &mut cur);
            if cur != scene {
                self.post_by(enc, "fs_air", &p.views[scene], HDR_FORMAT, &p.views[cur], distance, Some(&t.depth), [[0.0; 4], [reach, terms[0], terms[1], terms[2]], [0.0; 4]]);
                cur = scene;
            }
        }
        let [width, height, ..] = frame.viewport;
        if let Some(blur) = plan.blur {
            let distance = match &self.seen {
                Some(seen) if plan.through => {
                    self.draw_through(enc, f, &self.frame_group_for(&self.post_frame_buf, &self.shared.no_shadow, &self.shared.no_layers, distance, sky, &self.shared.no_layers));
                    self.copy_depth(enc, &t.depth, &seen.distance, terms, !single);
                    &seen.distance
                }
                _ => distance,
            };
            let u = [[width, height, 0.0, 0.0], [blur.focus, blur.reach, WIDEST_BLUR * height, 0.0], [0.0; 4]];
            for entry in ["fs_dof", "fs_dof_fill"] {
                self.post(enc, entry, &p.views[1 - cur], HDR_FORMAT, &p.views[cur], distance, u);
                cur = 1 - cur;
            }
        }
        if let Some(motion) = plan.motion {
            self.draw_motion(enc, f, motion, distance, &p.views[cur], &p.views[1 - cur]);
            cur = 1 - cur;
        }
        for post in &scene.settings.post {
            match post {
                PostDesc::Shader(shader) => full(enc, "r3d-post", shader, 0, 0.0, &mut cur),
                PostDesc::Bloom { threshold, strength, radius } => {
                    self.bloom(enc, &p.views[cur], &p.views[1 - cur], width as u32, height as u32, *threshold, *strength, *radius);
                    cur = 1 - cur;
                }
                // Shaded with the surfaces, or drawn over the finished picture.
                PostDesc::Outline(_) | PostDesc::Ssr { .. } => {}
            }
        }
        let whole = Present { picture: Some(&p.views[cur]), area: None, ..present };
        match (ghosts, plan.motion.and(self.moved.as_ref())) {
            (Some(ghosts), Some(moved)) => {
                let apart = Present { moving: Some(&moved.moving), ..whole };
                self.present(enc, target, Shows::Rest, &apart, toned, frame);
                self.present(enc, ghosts, Shows::Ghosts, &apart, toned, frame);
            }
            _ => self.present(enc, target, Shows::Picture, &whole, toned, frame),
        }
    }

    /// Draws `entry` of `post.wgsl` over `target`, reading `src` and `data` (view distance, or object ids, or how much of a mark
    /// there is). An outline and a mark are put onto what is there.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn post(&self, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, src: &wgpu::TextureView, data: &wgpu::TextureView, uniforms: [[f32; 4]; 3]) {
        self.post_by(enc, entry, target, format, src, data, None, uniforms);
    }

    #[allow(clippy::too_many_arguments)]
    fn post_by(&self, enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, format: wgpu::TextureFormat, src: &wgpu::TextureView, data: &wgpu::TextureView, depth: Option<&wgpu::TextureView>, uniforms: [[f32; 4]; 3]) {
        let over = Over::Post(entry, format);
        let Some(pipeline) = self.pipe(Program::Over(over)) else { return };
        let passes = &self.shared.passes;
        let u = self.scratch.push(bytemuck::cast_slice(&uniforms));
        use wgpu::BindingResource::{Sampler, TextureView};
        let mut bindings = vec![(0, u.binding()), (1, TextureView(src)), (2, Sampler(&passes.linear)), (3, TextureView(data))];
        bindings.extend(depth.map(|d| (4, TextureView(d))));
        cover(&self.device, enc, entry, target, passes::onto(entry), &passes.layout(over), &pipeline, &bindings);
    }

    /// Copies a multisampled depth buffer into `target` (R32Float) as view distance: a pixel's first sample, or its
    /// `nearest`, for what must not miss a line thinner than a pixel.
    fn copy_depth(&self, enc: &mut Recorder, depth: &wgpu::TextureView, target: &wgpu::TextureView, a: [f32; 4], nearest: bool) {
        let Some(pipeline) = self.pipe(Program::Over(Over::Depth)) else { return };
        let u = self.scratch.push(bytemuck::cast_slice(&[a, [f32::from(nearest), 0.0, 0.0, 0.0]]));
        cover(&self.device, enc, "r3d-depth", target, false, &self.shared.passes.layout(Over::Depth), &pipeline, &[(0, u.binding()), (1, wgpu::BindingResource::TextureView(depth))]);
    }

    /// What scripts passed on, as one value a pixel: the mean of its samples, or where a pixel shows a `single` one, that one's.
    pub(super) fn resolve_data(&self, enc: &mut Recorder, samples: &wgpu::TextureView, target: &wgpu::TextureView, single: bool) {
        let over = passes::DATA[single as usize];
        let Some(pipeline) = self.pipe(Program::Over(over)) else { return };
        cover(&self.device, enc, "r3d-data", target, false, &self.shared.passes.layout(over), &pipeline, &[(0, wgpu::BindingResource::TextureView(samples))]);
    }

    /// The frame on its canvas: tone mapped, encoded, premultiplied. `toned`: by an author's curve.
    fn present(&self, enc: &mut Recorder, target: &wgpu::TextureView, shows: Shows, from: &Present, toned: Option<(&ShaderUse, &Rc<crate::programs::Program3D>)>, frame: &FrameU) {
        let over = passes::end(shows, from.marks.is_some(), self.format);
        let own = toned.and_then(|(shader, program)| {
            let none = Uses::default();
            let (buf, at, uses) = self.full_uniforms(program, shader, &none, bytemuck::cast_slice(&[frame.viewport[0], frame.viewport[1], shader.time, frame.pixel[2]]));
            let given = self.user_group(program, &uses, &buf, 16, &self.no_order)?;
            Some((self.user_pipe(program, Stage::End(over))?, (given, at)))
        });
        self.end(enc, over, target, from, own);
    }

    fn end(&self, enc: &mut Recorder, over: Over, target: &wgpu::TextureView, from: &Present, own: Option<(wgpu::RenderPipeline, (wgpu::BindGroup, [u32; 2]))>) {
        let (pipeline, given) = match own {
            Some((pipeline, given)) => (pipeline, Some(given)),
            None => {
                let Some(pipeline) = self.pipe(Program::Over(over)) else { return };
                (pipeline, None)
            }
        };
        let u = self.scratch.push(bytemuck::cast_slice(&from.uniforms));
        let mut bindings = vec![(0, u.binding())];
        match from.picture {
            Some(p) => bindings.push((3, wgpu::BindingResource::TextureView(p))),
            None => bindings.push((1, wgpu::BindingResource::TextureView(from.samples))),
        }
        bindings.extend(from.marks.map(|m| (2, wgpu::BindingResource::TextureView(m))));
        bindings.extend(from.moving.map(|m| (4, wgpu::BindingResource::TextureView(m))));
        cover_all(&self.device, enc, if over == passes::RESOLVE { "r3d-resolve" } else { "r3d-present" }, &[target], false, &self.shared.passes.layout(over), &pipeline, &bindings, from.area, given.as_ref());
    }

    /// Draws which object each pixel shows, then a line where they change.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_outline(&mut self, enc: &mut Recorder, target: &wgpu::TextureView, width: u32, height: u32, f: &Frame, color: Vec4, thickness: f32, single: bool) {
        if thickness <= 0.0 || color.w <= 0.0 {
            return;
        }
        // Twice the picture's size, so the line's edge is smooth where it may be.
        let k = if !single && width.max(height) * 2 <= self.device.limits().max_texture_dimension_2d { 2 } else { 1 };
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
                self.draw_told(&mut pass, f, it, Told::Object);
            }
        }
        let u = [[width as f32, height as f32, 0.0, 0.0], [thickness * 0.5 * k as f32, k as f32, f32::from(single), 0.0], color.to_array()];
        self.post(enc, "fs_outline", target, self.format, &self.shared.white, &ids.view, u);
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
        let texel = |w: u32, h: u32| [1.0 / w as f32, 1.0 / h as f32, 0.0, 0.0];
        let a = [threshold.max(0.0), strength.max(0.0), radius.clamp(0.0, 1.0), 0.0];
        let draw = |enc: &mut Recorder, entry: &'static str, target: &wgpu::TextureView, src: &wgpu::TextureView, base: &wgpu::TextureView, texel: [f32; 4]| {
            let Some(pipeline) = self.pipe(Program::Over(Over::Bloom(entry))) else { return };
            let passes = &self.shared.passes;
            let u = self.scratch.push(bytemuck::cast_slice(&[a, texel]));
            use wgpu::BindingResource::{Sampler, TextureView};
            cover(&self.device, enc, entry, target, false, &passes.layout(Over::Bloom(entry)), &pipeline, &[(0, u.binding()), (1, TextureView(src)), (2, Sampler(&passes.linear)), (3, TextureView(base))]);
        };
        draw(enc, "fs_bloom_bright", &levels[0].1, src, &self.shared.white, texel(width, height));
        for i in 1..levels.len() {
            let (w, h) = size(i - 1);
            draw(enc, "fs_bloom_down", &levels[i].1, &levels[i - 1].1, &self.shared.white, texel(w, h));
        }
        // Up again: each level blended with the one under it, into its second texture.
        let last = levels.len() - 1;
        for i in (0..last).rev() {
            let below = if i + 1 == last { &levels[last].1 } else { &levels[i + 1].3 };
            let (w, h) = size(i + 1);
            draw(enc, "fs_bloom_up", &levels[i].3, below, &levels[i].1, texel(w, h));
        }
        let glow = if last == 0 { &levels[0].1 } else { &levels[0].3 };
        draw(enc, "fs_bloom_add", out, glow, src, texel(width, height));
    }
}
