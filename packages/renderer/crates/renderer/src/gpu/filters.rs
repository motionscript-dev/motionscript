//! Effects, blurs and filters over a layer's picture.

use super::*;

/// A blur of `cur`, sigma `along` its direction and `across` it, at a size halved `steps` times. All in px of that size.
pub(super) struct Blur {
    cur: Region,
    along: f32,
    across: f32,
    dir: [f32; 2],
    steps: u32,
    mirror: bool,
}

#[derive(Clone, Copy)]
pub(super) enum BlurStep {
    Halve,
    Taps { sigma: f32, dir: [f32; 2] },
}

impl Blur {
    /// Sigmas in px of `src`. Large ones run at reduced resolution; bilinear sampling scales back up.
    fn new(src: Region, along: f32, across: f32, angle: f32, mirror: bool) -> Blur {
        let least = along.min(across);
        let mut steps = 0u32;
        while least / (1u32 << steps) as f32 > 4.0 && steps < 3 {
            steps += 1;
        }
        let (f, (sin, cos)) = ((1u32 << steps) as f32, angle.sin_cos());
        Blur { cur: src, along: along / f, across: across / f, dir: [cos, sin], steps, mirror }
    }

    fn taps(&self, sigma: f32, dir: [f32; 2]) -> Option<BlurStep> {
        (sigma > 0.0).then_some(BlurStep::Taps { sigma, dir })
    }
}

pub(super) fn is_plain_blur(e: &DevEffect) -> bool {
    e.flags & 1 == 0 && crate::effects::EFFECTS.get(e.index as usize).is_some_and(|(name, _)| *name == "blur")
}

/// A `Params` block: at least 16 bytes, so a binding is never empty.
pub(super) fn padded(params: &[f32]) -> Vec<f32> {
    let mut v = params.to_vec();
    v.resize(v.len().max(4).div_ceil(4) * 4, 0.0);
    v.truncate((SLOT / 4) as usize);
    v
}

impl Exec<'_> {
    /// Node effect chains for a level. Step j of every layer runs together:
    /// prefilter passes, then the blur that feeds `blurred()`, then the
    /// effect passes, each batched into shared pages (one pass per page).
    pub(super) fn effects(&mut self, frame: &Frame, layers: &[u32]) {
        let max_len = layers.iter().map(|&l| frame.layers[l as usize].effects.1).max().unwrap_or(0);
        for step in 0..max_len {
            // (layer, effect index into frame.effects, current input region)
            let mut items: Vec<(u32, usize, Region)> = Vec::new();
            for &l in layers {
                let layer = &frame.layers[l as usize];
                if step >= layer.effects.1 {
                    continue;
                }
                let Some(r) = self.ready[l as usize] else { continue };
                let e = (layer.effects.0 + step) as usize;
                // A user effect still compiling is skipped (the layer passes through).
                if self.gpu.effect_ready(frame.effects[e].index) {
                    items.push((l, e, r.src));
                }
            }
            if items.is_empty() {
                continue;
            }
            // Prefilters, then blurs (of the prefiltered image, else the input).
            let mut feed: Vec<Option<Region>> = vec![None; items.len()];
            let pre: Vec<usize> = (0..items.len()).filter(|&k| self.gpu.has_prefilter(frame.effects[items[k].1].index)).collect();
            if !pre.is_empty() {
                let outs = self.effect_batch(frame, &items, &pre, &vec![None; items.len()], true);
                for (k, r) in pre.iter().zip(outs) {
                    feed[*k] = Some(r);
                }
            }
            let mut blurs: Vec<Blur> = Vec::new();
            let mut of: Vec<usize> = Vec::new();
            for (k, &(l, e, src)) in items.iter().enumerate() {
                let [along, across, angle] = frame.effects[e].blur;
                if along > 0.0 || across > 0.0 {
                    of.push(k);
                    blurs.push(Blur::new(feed[k].unwrap_or(src), along, across, angle, frame.layers[l as usize].backdrop));
                }
            }
            self.blur(&mut blurs);
            let mut blurred: Vec<Option<(Region, f32)>> = vec![None; items.len()];
            for (&k, b) in of.iter().zip(&blurs) {
                blurred[k] = Some((b.cur, (1u32 << b.steps) as f32));
            }
            // A plain blur that ends a chain is drawn from the blurred picture as it is; one over a backdrop has edges to hold to.
            let (done, all): (Vec<usize>, Vec<usize>) = (0..items.len()).partition(|&k| {
                let layer = &frame.layers[items[k].0 as usize];
                blurred[k].is_some() && step + 1 == layer.effects.1 && !layer.backdrop && is_plain_blur(&frame.effects[items[k].1])
            });
            for k in done {
                if let (Some(rd), Some((r, scale))) = (self.ready[items[k].0 as usize].as_mut(), blurred[k]) {
                    (rd.src, rd.scale) = (r, scale);
                }
            }
            let outs = self.effect_batch(frame, &items, &all, &blurred, false);
            for (&k, r) in all.iter().zip(outs) {
                if let Some(rd) = self.ready[items[k].0 as usize].as_mut() {
                    rd.src = r;
                }
            }
        }
    }

    /// Runs every blur at once: each halving, then the pass along, then the one across, packed into shared pages.
    fn blur(&mut self, blurs: &mut [Blur]) {
        for step in 0..blurs.iter().map(|b| b.steps).max().unwrap_or(0) {
            self.blur_batch(blurs, |b| (b.steps > step).then_some(BlurStep::Halve));
        }
        self.blur_batch(blurs, |b| b.taps(b.along, [b.dir[0], b.dir[1]]));
        self.blur_batch(blurs, |b| b.taps(b.across, [-b.dir[1], b.dir[0]]));
    }

    fn effect_group(&mut self, src: usize, blur: usize, aux: Option<&wgpu::TextureView>, aux_id: u64, field: u64) -> wgpu::BindGroup {
        let id = |i: usize| if i == usize::MAX { 0 } else { self.gpu.pool.items[i].id };
        let key = (id(src), id(blur), aux_id, field);
        if let Some(g) = self.gpu.effect_groups.get(&key) {
            return g.clone();
        }
        let view = |i: usize| if i == usize::MAX { &self.gpu.dummy } else { &self.gpu.pool.items[i].view };
        let g = self.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("effect"),
            layout: &self.gpu.effect_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view(src)) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(view(blur)) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(aux.unwrap_or(&self.gpu.dummy)) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler_nearest) },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.gpu.uniform_buf,
                        offset: 0,
                        size: wgpu::BufferSize::new(SLOT),
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: wgpu::BindingResource::TextureView(self.gpu.fields.get(&field).map(|f| &f.0).unwrap_or(&self.gpu.dummy)),
                },
            ],
        });
        self.gpu.effect_groups.insert(key, g.clone());
        g
    }

    /// One effect (or prefilter) pass for the selected items, outputs packed
    /// into fresh pages at the input's size.
    fn effect_batch(
        &mut self,
        frame: &Frame,
        items: &[(u32, usize, Region)],
        sel: &[usize],
        blurred: &[Option<(Region, f32)>],
        prefilter: bool,
    ) -> Vec<Region> {
        let sizes: Vec<[u32; 2]> = sel.iter().map(|&k| [items[k].2.w, items[k].2.h]).collect();
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        let mut outs = vec![Region { tex: 0, x: 0, y: 0, w: 0, h: 0 }; sel.len()];
        for (p, &tex) in texs.iter().enumerate() {
            let mut pass = self
                .enc
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some(if prefilter { "effect-prefilter" } else { "effect" }),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &self.gpu.pool.items[tex].view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                })
                .forget_lifetime();
            self.passes += 1;
            for (j, &k) in sel.iter().enumerate() {
                if place[j].0 != p {
                    continue;
                }
                let (l, e, src) = items[k];
                let layer = frame.layers[l as usize];
                let eff = &frame.effects[e];
                let dst = Region { tex, x: place[j].1, y: place[j].2, w: sizes[j][0], h: sizes[j][1] };
                let origin = [layer.rect[0] as f32, layer.rect[1] as f32];
                let sp = self.tex_size(src.tex);
                let mut u = EffectU {
                    src_rect: [src.x as f32, src.y as f32, src.w as f32, src.h as f32],
                    src_origin: origin,
                    src_page: sp,
                    dst_off: [dst.x as f32, dst.y as f32],
                    dst_origin: origin,
                    blur_scale: 1.0,
                    clip: if !prefilter && eff.flags & 1 == 1 { 1.0 } else { 0.0 },
                    box_: layer.effect_box,
                    node: [
                        [layer.node_frame[0], layer.node_frame[1], layer.node_frame[2], layer.node_frame[3]],
                        [layer.node_frame[4], layer.node_frame[5], layer.node_frame[6], layer.node_frame[7]],
                    ],
                    scale: eff.scale,
                    time: eff.time,
                    ..Default::default()
                };
                let mut blur_tex = usize::MAX;
                if let Some((b, f)) = blurred[k] {
                    u.blur_rect = [b.x as f32, b.y as f32, b.w as f32, b.h as f32];
                    u.blur_page = self.tex_size(b.tex);
                    u.blur_scale = f;
                    blur_tex = b.tex;
                }
                // A user effect's params are its blend (+1, 0 = replace), then
                // its `Params` bytes, bound at group(1).
                let user = eff.index >= USER_EFFECT;
                let own = if user { eff.params.len().min(1) } else { eff.params.len() };
                // The packer refuses more (`MAX_PARAMS`, web/src/effects/_pack.ts).
                debug_assert!(own <= crate::effects::PARAMS, "effect packed {own} params");
                for (i, v) in eff.params[..own].iter().take(crate::effects::PARAMS).enumerate() {
                    u.p[i / 4][i % 4] = *v;
                }
                let user_off = user.then(|| self.uniforms.push_bytes(bytemuck::cast_slice(&padded(&eff.params[own..]))));
                let aux = self.gpu.images.get(eff.aux as usize).and_then(|i| i.as_ref());
                if let Some(a) = aux {
                    u.aux_size = [a.w as f32, a.h as f32];
                }
                let aux_view = aux.map(|a| a.tex.create_view(&Default::default()));
                let aux_id = if aux.is_some() { 1u64 << 63 | eff.aux as u64 } else { 0 };
                let mut field_id = 0;
                if let Some(f) = frame.fields.get(eff.field as usize) {
                    u.field = [eff.field_origin[0], eff.field_origin[1], f.texel, f.max_distance];
                    u.field_size = [f.w as f32, f.h as f32];
                    field_id = f.id;
                }
                let off = self.uniforms.push(&u);
                let bg = self.effect_group(src.tex, blur_tex, aux_view.as_ref(), aux_id, field_id);
                if let Some(off) = user_off {
                    let ug = self.gpu.user_group();
                    pass.set_bind_group(1, &ug, &[off]);
                    pass.set_pipeline(self.gpu.user_pipe(eff.index - USER_EFFECT, KIND_EFFECT, 0).unwrap());
                } else {
                    let (main, pre) = self.gpu.effect(eff.index);
                    pass.set_pipeline(if prefilter { pre.as_ref().unwrap() } else { main });
                }
                pass.set_viewport(dst.x as f32, dst.y as f32, dst.w as f32, dst.h as f32, 0.0, 1.0);
                pass.set_scissor_rect(dst.x, dst.y, dst.w, dst.h);
                pass.set_bind_group(0, &bg, &[off]);
                pass.draw(0..3, 0..1);
                self.draws += 1;
                outs[j] = dst;
            }
        }
        outs
    }

    /// Blur and drop-shadow filters for a level.
    pub(super) fn filters(&mut self, frame: &Frame, layers: &[u32]) {
        let mut of: Vec<u32> = Vec::new();
        let mut blurs: Vec<Blur> = Vec::new();
        for &l in layers {
            let sigma = match frame.layers[l as usize].filter {
                DevFilter::None => continue,
                DevFilter::Blur { sigma } | DevFilter::DropShadow { sigma, .. } | DevFilter::Shadow { sigma, .. } => sigma,
            };
            let Some(r) = self.ready[l as usize] else { continue };
            of.push(l);
            blurs.push(Blur::new(r.src, sigma, sigma, 0.0, false));
        }
        self.blur(&mut blurs);
        for (l, c) in of.into_iter().zip(blurs) {
            let l = l as usize;
            let Some(r) = self.ready[l].as_mut() else { continue };
            match frame.layers[l].filter {
                DevFilter::Blur { .. } => r.src = c.cur,
                DevFilter::DropShadow { dx, dy, color, .. } | DevFilter::Shadow { dx, dy, color, .. } => {
                    r.shadow = Some((c.cur, dx, dy, color))
                }
                DevFilter::None => {}
            }
        }
    }

    /// One step of the blurs `step` gives one, packed into fresh pages; each one's region is replaced by its output.
    /// Taps past a region read transparent, or mirrored its own edge folded back.
    fn blur_batch(&mut self, blurs: &mut [Blur], step: impl Fn(&Blur) -> Option<BlurStep>) {
        let sel: Vec<(usize, BlurStep)> = blurs.iter().enumerate().filter_map(|(i, b)| step(b).map(|s| (i, s))).collect();
        if sel.is_empty() {
            return;
        }
        let sizes: Vec<[u32; 2]> = sel
            .iter()
            .map(|&(i, s)| {
                let r = &blurs[i].cur;
                if matches!(s, BlurStep::Halve) { [r.w.div_ceil(2).max(1), r.h.div_ceil(2).max(1)] } else { [r.w, r.h] }
            })
            .collect();
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        for (p, &tex) in texs.iter().enumerate() {
            let mut pass = self
                .enc
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("blur"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &self.gpu.pool.items[tex].view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                })
                .forget_lifetime();
            self.passes += 1;
            pass.set_pipeline(&self.gpu.pipes.blur);
            for (k, &(i, step)) in sel.iter().enumerate() {
                if place[k].0 != p {
                    continue;
                }
                let src = blurs[i].cur;
                let (downsample, mut sigma, mut dir) = match step {
                    BlurStep::Halve => (true, 0.0, [0.0; 2]),
                    BlurStep::Taps { sigma, dir } => (false, sigma, dir),
                };
                // Past 32 taps a side, space the taps out (bilinear fills in
                // between) instead of truncating the kernel.
                let stride = ((3.0 * sigma) / 32.0).ceil().max(1.0);
                dir = [dir[0] * stride, dir[1] * stride];
                sigma /= stride;
                let dst = Region { tex, x: place[k].1, y: place[k].2, w: sizes[k][0], h: sizes[k][1] };
                let st = self.tex_size(src.tex);
                let radius = if downsample { 0.0 } else { (3.0 * sigma).ceil().min(32.0) };
                let u = self.uniforms.push(&CompU {
                    dst: [if downsample { 2.0 } else { 1.0 }, 0.0, src.w as f32, src.h as f32],
                    uv: [dir[0], dir[1], sigma.max(1e-3), radius],
                    tint: [st[0], st[1], 0.0, 0.0],
                    params: [blurs[i].mirror as u32 as f32, 0.0, 0.0, 0.0],
                    back: [dst.x as f32, dst.y as f32, src.x as f32, src.y as f32],
                    mask: [0.0; 4],
                });
                let bg = self.comp_group(src.tex, usize::MAX, usize::MAX);
                pass.set_viewport(dst.x as f32, dst.y as f32, dst.w as f32, dst.h as f32, 0.0, 1.0);
                pass.set_scissor_rect(dst.x, dst.y, dst.w, dst.h);
                pass.set_bind_group(0, &self.gpu.globals_bg, &[self.cur_vp]);
                pass.set_bind_group(1, &bg, &[u]);
                pass.draw(0..3, 0..1);
                self.draws += 1;
                blurs[i].cur = dst;
            }
        }
    }
}
