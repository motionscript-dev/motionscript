//! The render graph. Layers are grouped by nesting level (a layer with no
//! layers inside is level 0; one that composites level-k layers is k+1). Each
//! level is drawn in a handful of passes regardless of how many layers it has:
//!
//!   1. backdrop passes  — for advanced blends, re-render the region of the
//!                         parent's ops under the layer (no framebuffer read)
//!   2. content passes   — every layer of the level, shelf-packed into atlas pages
//!   3. filter passes    — one pass per blur step for all filtered layers
//!
//! then the canvas target gets its own backdrops and a single pass that draws
//! everything else, composites included.

use super::*;

/// A rectangle inside a single-sample working texture (an atlas page).
#[derive(Clone, Copy, Debug)]
pub(super) struct Region {
    pub(super) tex: usize,
    pub(super) x: u32,
    pub(super) y: u32,
    pub(super) w: u32,
    pub(super) h: u32,
}

/// A finished layer waiting to be composited.
#[derive(Clone, Copy)]
pub(super) struct Ready {
    pub(super) src: Region,
    /// Device px a texel of `src` is wide: above 1 for a blur kept at the size it ran at.
    pub(super) scale: f32,
    pub(super) shadow: Option<(Region, f32, f32, [f32; 4])>,
    /// Backdrop for an advanced blend and the device origin it starts at.
    backdrop: Option<(Region, [f32; 2])>,
}

pub(super) struct Exec<'g> {
    pub(super) gpu: &'g mut Gpu,
    pub(super) enc: wgpu::CommandEncoder,
    pub(super) pass: Option<wgpu::RenderPass<'static>>,
    pub(super) ready: Vec<Option<Ready>>,
    /// Composite uniform slot + bind group per layer, made on first use.
    pub(super) comp_cache: Vec<Option<(u32, wgpu::BindGroup, usize)>>,
    pub(super) cur_vp: u32,
    pub(super) uniforms: Uniforms,
    pub(super) flags: [u32; 4],
    pub(super) passes: u32,
    pub(super) draws: u32,
    pub(super) cur_pipe: usize,
    /// Image bound at group(1) for shape draws (`u32::MAX - 1` = unknown).
    pub(super) cur_image: u32,
    /// Set while the canvas pass draws straight into the output: which
    /// `Pipelines::direct` set to use.
    pub(super) direct: Option<usize>,
    /// Which targets start from a kept picture, and the layers then left to draw.
    pub(super) plan: Option<&'g Plan>,
}

pub(super) const PIPE_PRIM: usize = 0;

pub(super) const PIPE_COMP: usize = 8;

pub(super) const PIPE_COMP_ADV: usize = 12;

/// Gap kept transparent around every packed region, so bilinear samples at a
/// region's edge (offset drop shadows) never pick up a neighbour.
pub(super) const GUTTER: u32 = 2;

pub(super) const PAGE: u32 = 2048;

impl Exec<'_> {
    pub(super) fn tex_size(&self, tex: usize) -> [f32; 2] {
        [self.gpu.pool.items[tex].w as f32, self.gpu.pool.items[tex].h as f32]
    }

    fn end_pass(&mut self) {
        self.pass = None;
        self.cur_pipe = usize::MAX;
    }

    /// Opens a pass drawing into `tex` (a page or the canvas target).
    fn begin_pass(&mut self, tex: usize, clear: wgpu::Color) {
        let pool = &self.gpu.pool;
        let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("draw"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &pool.items[tex].view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(clear), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        self.pass = Some(pass.forget_lifetime());
        self.passes += 1;
        self.cur_image = u32::MAX - 1;
    }

    /// Points the open pass at `r`, drawing device area starting at `origin`.
    fn begin_region(&mut self, r: Region, origin: [f32; 2]) {
        let vp = self.uniforms.push(&ViewportU {
            size: [r.w as f32, r.h as f32],
            origin,
            offset: [r.x as f32, r.y as f32],
            _pad: [0.0; 2],
            flags: self.flags,
        });
        self.cur_vp = vp;
        let pass = self.pass.as_mut().unwrap();
        pass.set_viewport(r.x as f32, r.y as f32, r.w as f32, r.h as f32, 0.0, 1.0);
        pass.set_scissor_rect(r.x, r.y, r.w, r.h);
        pass.set_bind_group(0, &self.gpu.globals_bg, &[vp]);
    }

    fn set_pipe(&mut self, id: usize) {
        if self.cur_pipe == id {
            return;
        }
        self.cur_pipe = id;
        let p = &self.gpu.pipes;
        if let Some(d) = self.direct {
            let set = &p.direct[d].1;
            let pipe = match id {
                0..=3 => &set[id],
                PIPE_COMP..PIPE_COMP_ADV => &set[4 + id - PIPE_COMP],
                _ => &set[8],
            };
            self.pass.as_mut().unwrap().set_pipeline(pipe);
            return;
        }
        let pipe = match id {
            0..=3 => &p.prim[id],
            PIPE_COMP..PIPE_COMP_ADV => &p.comp[id - PIPE_COMP],
            _ => &p.comp_advanced,
        };
        self.pass.as_mut().unwrap().set_pipeline(pipe);
    }

    fn comp_bind_group(&self, src: &wgpu::TextureView, back: &wgpu::TextureView) -> wgpu::BindGroup {
        self.comp_bind_group3(src, back, &self.gpu.dummy)
    }

    /// Bind group for pool textures (`usize::MAX` = none), cached across
    /// frames: atlas pages persist, so a handful of groups serve every layer.
    pub(super) fn comp_group(&mut self, src: usize, back: usize, mask: usize) -> wgpu::BindGroup {
        let generation = (self.gpu.pool.generation, 0);
        if self.gpu.comp_groups_gen != generation {
            self.gpu.comp_groups.clear();
            self.gpu.comp_groups_gen = generation;
        }
        let id = |i: usize| if i == usize::MAX { 0 } else { self.gpu.pool.items[i].id };
        let key = (id(src), id(back), id(mask));
        if let Some(g) = self.gpu.comp_groups.get(&key) {
            return g.clone();
        }
        let view = |i: usize| if i == usize::MAX { &self.gpu.dummy } else { &self.gpu.pool.items[i].view };
        let g = self.comp_bind_group3(view(src), view(back), view(mask));
        self.gpu.comp_groups.insert(key, g.clone());
        g
    }

    fn comp_bind_group3(&self, src: &wgpu::TextureView, back: &wgpu::TextureView, mask: &wgpu::TextureView) -> wgpu::BindGroup {
        self.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("comp"),
            layout: &self.gpu.comp_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(back) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler) },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.gpu.uniform_buf,
                        offset: 0,
                        size: wgpu::BufferSize::new(SLOT),
                    }),
                },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(mask) },
            ],
        })
    }

    pub(super) fn alloc_pages(&mut self, pages: &[[u32; 2]]) -> Vec<usize> {
        let dev = self.gpu.device.clone();
        pages.iter().map(|p| self.gpu.pool.acquire(&dev, p[0].max(1), p[1].max(1), TexClass::Single)).collect()
    }

    pub(super) fn run(&mut self, frame: &Frame, w: u32, h: u32, clear: [f32; 4], out: &wgpu::TextureView, format: wgpu::TextureFormat) {
        let c = wgpu::Color { r: clear[0] as f64, g: clear[1] as f64, b: clear[2] as f64, a: clear[3] as f64 };
        let bg = if self.flags[0] == 1 {
            let lin = |v: f64| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
            wgpu::Color { r: lin(c.r) * c.a, g: lin(c.g) * c.a, b: lin(c.b) * c.a, a: c.a }
        } else {
            wgpu::Color { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a }
        };
        let n = frame.layers.len();
        self.ready = vec![None; n];
        self.comp_cache = (0..n).map(|_| None).collect();

        // Nesting level of every layer.
        let mut level = vec![u32::MAX; n];
        fn level_of(frame: &Frame, l: usize, memo: &mut [u32]) -> u32 {
            if memo[l] != u32::MAX {
                return memo[l];
            }
            let layer = &frame.layers[l];
            // A backdrop layer replays its parent's ops before it, so whatever
            // those composite must be finished first.
            let ops = if layer.backdrop {
                &frame.targets[layer.parent as usize].ops[..layer.prefix as usize]
            } else {
                &frame.targets[layer.target as usize].ops[..]
            };
            let mut lv = 0;
            for op in ops {
                if let Op::Composite(c) = *op {
                    lv = lv.max(level_of(frame, c as usize, memo) + 1);
                    if let Some((m, _)) = frame.layers[c as usize].mask {
                        lv = lv.max(level_of(frame, m as usize, memo) + 1);
                    }
                }
            }
            memo[l] = lv;
            lv
        }
        for l in 0..n {
            level_of(frame, l, &mut level);
        }
        let max_level = level.iter().copied().max().map(|m| m as i64).unwrap_or(-1);

        for k in 0..=max_level {
            let layers: Vec<u32> = (0..n as u32).filter(|&l| level[l as usize] as i64 == k && self.live(l)).collect();
            let targets: Vec<usize> = layers.iter().map(|&l| frame.layers[l as usize].target as usize).collect();
            self.backdrops(frame, &targets, wgpu::Color::TRANSPARENT);
            self.contents(frame, &layers, bg);
            self.effects(frame, &layers);
            self.filters(frame, &layers);
        }

        // The canvas: its backdrops, then one pass.
        self.backdrops(frame, &[0], bg);
        // Nothing reads the canvas target (backdrops replay its ops into their
        // own regions), so it only needs the working texture for what the
        // blit does: linear → sRGB encode and dither. Without either, draw
        // straight into the output in its 8-bit format; that
        // saves a full-size half-float target and a full-screen pass.
        if let Some(d) = self.gpu.direct_set(format) {
            self.direct = Some(d);
            self.bring_up(frame, 0, bg);
            let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("canvas-direct"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(bg), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            self.pass = Some(pass.forget_lifetime());
            self.passes += 1;
            self.cur_image = u32::MAX - 1;
            self.cur_pipe = usize::MAX;
            self.draw_target(frame, 0, Region { tex: usize::MAX, x: 0, y: 0, w, h }, [0, 0]);
            self.end_pass();
            self.direct = None;
            return;
        }
        let dev = self.gpu.device.clone();
        let main = self.gpu.pool.acquire(&dev, w, h, TexClass::Single);
        self.begin_pass(main, bg);
        self.begin_region(Region { tex: main, x: 0, y: 0, w, h }, [0.0, 0.0]);
        let main_vp = self.cur_vp;
        self.replay(frame, 0, 0..frame.targets[0].ops.len(), None);
        self.end_pass();

        // Final blit: working texture → canvas/readback, sRGB encode + dither.
        let blit_u = self.uniforms.push(&CompU::default());
        let bgp = self.comp_bind_group(&self.gpu.pool.items[main].view, &self.gpu.dummy);
        {
            let mut pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("blit"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::BLACK), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(if format == wgpu::TextureFormat::Rgba8Unorm { &self.gpu.pipes.blit_rgba8 } else { &self.gpu.pipes.blit_surface });
            pass.set_bind_group(0, &self.gpu.globals_bg, &[main_vp]);
            pass.set_bind_group(1, &bgp, &[blit_u]);
            pass.draw(0..3, 0..1);
        }
        self.passes += 1;
        // Every page goes back to the pool at end of frame (Pool::end_frame).
    }

    fn live(&self, l: u32) -> bool {
        self.plan.is_none_or(|p| p.live[l as usize])
    }

    /// Draws the picture target `t` is planned to start from, if it is not up to date.
    fn bring_up(&mut self, frame: &Frame, t: usize, clear: wgpu::Color) {
        let Some(plan) = self.plan.and_then(|p| p.targets[t]) else { return };
        let Some((i, to)) = plan.build else { return };
        let pictures = &self.gpu.keep.pictures;
        let pic = &pictures[i];
        let (w, h) = (pic.tex.width(), pic.tex.height());
        if let Some((b, _)) = plan.base {
            self.enc.copy_texture_to_texture(pictures[b].tex.as_image_copy(), pic.tex.as_image_copy(), pic.tex.size());
        }
        let load = if plan.base.is_some() { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(clear) };
        let origin = [pic.rect[0] as f32, pic.rect[1] as f32];
        let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("keep"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &pic.view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        self.pass = Some(pass.forget_lifetime());
        self.passes += 1;
        self.cur_image = u32::MAX - 1;
        self.cur_pipe = usize::MAX;
        self.begin_region(Region { tex: usize::MAX, x: 0, y: 0, w, h }, origin);
        self.draw_between(frame, t, plan.base.map_or(Cut::default(), |b| b.1), to);
        self.end_pass();
    }

    /// All of target `t` into `region` of the open pass: its kept picture first, if it has one.
    fn draw_target(&mut self, frame: &Frame, t: usize, region: Region, origin: [i32; 2]) {
        self.begin_region(region, origin.map(|v| v as f32));
        let mut from = Cut::default();
        if let Some(plan) = self.plan.and_then(|p| p.targets[t]) {
            let (i, cut) = plan.start();
            from = cut;
            self.copy_picture(i, region, origin);
        }
        self.draw_between(frame, t, from, Cut { op: frame.targets[t].ops.len(), prim: 0 });
    }

    fn copy_picture(&mut self, i: usize, region: Region, origin: [i32; 2]) {
        let pic = &self.gpu.keep.pictures[i];
        let shift = [origin[0] - pic.rect[0] - region.x as i32, origin[1] - pic.rect[1] - region.y as i32];
        let off = self.uniforms.push(&CompU { back: [shift[0] as f32, shift[1] as f32, 0.0, 0.0], ..Default::default() });
        let group = self.comp_bind_group(&pic.view, &self.gpu.dummy);
        let format = pic.tex.format();
        let pipe = self.gpu.pipes.copy.iter().find(|(f, _)| *f == format).map(|(_, p)| p).expect("a copy pipeline per kept format");
        let pass = self.pass.as_mut().unwrap();
        pass.set_pipeline(pipe);
        pass.set_bind_group(1, &group, &[off]);
        pass.draw(0..3, 0..1);
        self.draws += 1;
        self.cur_pipe = usize::MAX;
        self.cur_image = u32::MAX - 1;
    }

    /// Target `t`'s ops from one cut to another.
    fn draw_between(&mut self, frame: &Frame, t: usize, from: Cut, to: Cut) {
        for (k, op) in frame.targets[t].ops.iter().enumerate().take(to.op + 1).skip(from.op) {
            match *op {
                Op::Prims { start, count, image, blend } => {
                    let a = if k == from.op { from.prim } else { 0 };
                    let b = if k == to.op { to.prim } else { count };
                    if a < b {
                        self.draw_op(frame, Op::Prims { start: start + a, count: b - a, image, blend });
                    }
                }
                op if k < to.op => self.draw_op(frame, op),
                _ => {}
            }
        }
    }

    /// Backdrops for every advanced composite in `targets`. Jobs whose region
    /// overlaps an earlier advanced composite in the same target wait for a
    /// later wave, because their replay draws that composite.
    fn backdrops(&mut self, frame: &Frame, targets: &[usize], clear: wgpu::Color) {
        struct Job {
            target: usize,
            layer: u32,
            wave: u32,
        }
        let mut jobs: Vec<Job> = Vec::new();
        for &t in targets {
            let first = jobs.len();
            for op in &frame.targets[t].ops {
                let Op::Composite(l) = *op else { continue };
                if !self.live(l) {
                    continue;
                }
                let layer = &frame.layers[l as usize];
                if hardware_blend(layer.blend).is_some() {
                    continue;
                }
                let r = layer.rect;
                let wave = jobs[first..]
                    .iter()
                    .filter(|j| {
                        let o = frame.layers[j.layer as usize].rect;
                        o[0] < r[2] && o[2] > r[0] && o[1] < r[3] && o[3] > r[1]
                    })
                    .map(|j| j.wave + 1)
                    .max()
                    .unwrap_or(0);
                jobs.push(Job { target: t, layer: l, wave });
            }
        }
        if jobs.is_empty() {
            return;
        }
        // Each job replays the ops under its rect. Many jobs over a long op
        // list (a board full of blended cards) would rescan it per job, so
        // index the ops by grid cell once per target.
        let mut grids: Vec<(usize, OpGrid)> = Vec::new();
        for &t in targets {
            if jobs.iter().filter(|j| j.target == t).count() >= 8 && !grids.iter().any(|g| g.0 == t) {
                grids.push((t, OpGrid::new(&frame.targets[t].bounds)));
            }
        }
        let mut list: Vec<u32> = Vec::new();
        let max_wave = jobs.iter().map(|j| j.wave).max().unwrap();
        for wave in 0..=max_wave {
            let these: Vec<&Job> = jobs.iter().filter(|j| j.wave == wave).collect();
            let sizes: Vec<[u32; 2]> = these
                .iter()
                .map(|j| {
                    let r = frame.layers[j.layer as usize].rect;
                    [(r[2] - r[0]).max(1) as u32, (r[3] - r[1]).max(1) as u32]
                })
                .collect();
            let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
            let texs = self.alloc_pages(&pages);
            for (p, &tex) in texs.iter().enumerate() {
                self.begin_pass(tex, clear);
                for (i, j) in these.iter().enumerate() {
                    if place[i].0 != p {
                        continue;
                    }
                    let layer = frame.layers[j.layer as usize];
                    let r = layer.rect;
                    let region = Region { tex, x: place[i].1, y: place[i].2, w: sizes[i][0], h: sizes[i][1] };
                    let origin = [r[0] as f32, r[1] as f32];
                    self.begin_region(region, origin);
                    if let Some((_, grid)) = grids.iter().find(|g| g.0 == j.target) {
                        grid.query(r, layer.prefix, &mut list);
                        self.replay_ops(frame, j.target, &list, Some(r));
                    } else {
                        self.replay(frame, j.target, 0..layer.prefix as usize, Some(r));
                    }
                    if let Some(rd) = self.ready[j.layer as usize].as_mut() {
                        rd.backdrop = Some((region, origin));
                    }
                }
                self.end_pass();
            }
        }
    }

    /// Draws the content of every layer in `layers` into shared atlas pages.
    /// Backdrop layers over the canvas start from its clear colour.
    fn contents(&mut self, frame: &Frame, layers: &[u32], bg: wgpu::Color) {
        let (canvas, rest): (Vec<u32>, Vec<u32>) =
            layers.iter().copied().partition(|&l| frame.layers[l as usize].backdrop && frame.layers[l as usize].parent == 0);
        self.contents_with(frame, &rest, wgpu::Color::TRANSPARENT);
        self.contents_with(frame, &canvas, bg);
    }

    fn contents_with(&mut self, frame: &Frame, layers: &[u32], clear: wgpu::Color) {
        if layers.is_empty() {
            return;
        }
        let sizes: Vec<[u32; 2]> = layers
            .iter()
            .map(|&l| {
                let r = frame.layers[l as usize].rect;
                [(r[2] - r[0]).max(1) as u32, (r[3] - r[1]).max(1) as u32]
            })
            .collect();
        for &l in layers {
            self.bring_up(frame, frame.layers[l as usize].target as usize, wgpu::Color::TRANSPARENT);
        }
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        for (p, &tex) in texs.iter().enumerate() {
            self.begin_pass(tex, clear);
            for (i, &l) in layers.iter().enumerate() {
                if place[i].0 != p {
                    continue;
                }
                let layer = frame.layers[l as usize];
                let region = Region { tex, x: place[i].1, y: place[i].2, w: sizes[i][0], h: sizes[i][1] };
                if layer.backdrop {
                    self.begin_region(region, [layer.rect[0] as f32, layer.rect[1] as f32]);
                    self.replay(frame, layer.parent as usize, 0..layer.prefix as usize, Some(layer.rect));
                } else {
                    self.draw_target(frame, layer.target as usize, region, [layer.rect[0], layer.rect[1]]);
                }
                // Keep a backdrop that was attached before the content existed.
                let backdrop = self.ready[l as usize].and_then(|r| r.backdrop);
                self.ready[l as usize] = Some(Ready { src: region, scale: 1.0, shadow: None, backdrop });
            }
            self.end_pass();
        }
    }

    /// Replays `range` of a target's ops into the current region. With `cull`,
    /// ops whose bounds miss it are skipped.
    fn replay(&mut self, frame: &Frame, tidx: usize, range: std::ops::Range<usize>, cull: Option<[i32; 4]>) {
        for k in range {
            self.replay_op(frame, tidx, k, cull);
        }
    }

    /// `replay` over a sorted subset of the target's ops.
    fn replay_ops(&mut self, frame: &Frame, tidx: usize, list: &[u32], cull: Option<[i32; 4]>) {
        for &k in list {
            self.replay_op(frame, tidx, k as usize, cull);
        }
    }

    fn replay_op(&mut self, frame: &Frame, tidx: usize, k: usize, cull: Option<[i32; 4]>) {
        let ops = &frame.targets[tidx];
        if let Some(c) = cull {
            let b = ops.bounds[k];
            if b[0] >= c[2] as f32 || b[2] <= c[0] as f32 || b[1] >= c[3] as f32 || b[3] <= c[1] as f32 {
                return;
            }
        }
        self.draw_op(frame, ops.ops[k]);
    }

    fn draw_op(&mut self, frame: &Frame, op: Op) {
        match op {
            Op::Prims { start, count, image, .. } if image != NONE && image & USER_FILL != 0 => {
                self.user_fill(frame, image & !USER_FILL, start, count);
            }
            Op::Prims { start, count, image, blend } => {
                self.set_pipe(PIPE_PRIM + blend as usize);
                if self.cur_image != image {
                    let group = self
                        .gpu
                        .images
                        .get(image as usize)
                        .and_then(|i| i.as_ref())
                        .map(|i| &i.group)
                        .unwrap_or(&self.gpu.no_image);
                    self.pass.as_mut().unwrap().set_bind_group(1, group, &[]);
                    self.cur_image = image;
                }
                self.pass.as_mut().unwrap().draw(0..6, start..start + count);
                self.draws += 1;
            }
            Op::Composite(l) => self.draw_layer(frame, l),
        }
    }

    /// Prims painted by user fill or brush `paint`: its own pipeline, textures and
    /// `Params`. Skipped while the program compiles (or if it failed).
    fn user_fill(&mut self, frame: &Frame, paint: u32, start: u32, count: u32) {
        let Some(Some(up)) = frame.user_paints.get(paint as usize) else { return };
        let kind = if up.brush.is_some() { KIND_BRUSH } else { KIND_FILL };
        let k = match up.brush {
            Some(flags) if flags & BRUSH_UNION != 0 => 1 + self.gpu.direct_formats.len(),
            _ => self.direct.map(|d| d + 1).unwrap_or(0),
        };
        if self.gpu.user_pipe(up.program, kind, k).is_none() {
            return;
        }
        let off = self.uniforms.push_bytes(bytemuck::cast_slice(&padded(&up.params)));
        let ug = self.gpu.user_group();
        let more = self.gpu.more_textures(&up.more);
        let image = self.gpu.images.get(up.texture as usize).and_then(|i| i.as_ref()).map(|i| i.group.clone());
        let pass = self.pass.as_mut().unwrap();
        pass.set_pipeline(self.gpu.user_pipe(up.program, kind, k).unwrap());
        pass.set_bind_group(1, image.as_ref().unwrap_or(&self.gpu.no_image), &[]);
        pass.set_bind_group(2, &ug, &[off]);
        pass.set_bind_group(3, &more, &[]);
        if up.brush.is_some() {
            // A ribbon's quads are its vertices: one draw each, of its own length.
            for i in start..start + count {
                pass.draw(0..6 * frame.prims[i as usize].ext[1].saturating_sub(1), i..i + 1);
                self.draws += 1;
            }
        } else {
            pass.draw(0..6, start..start + count);
            self.draws += 1;
        }
        self.cur_pipe = usize::MAX;
        self.cur_image = u32::MAX - 1;
    }

    fn draw_layer(&mut self, frame: &Frame, l: u32) {
        let layer = frame.layers[l as usize];
        let Some(r) = self.ready[l as usize] else { return };
        let rect = [layer.rect[0] as f32, layer.rect[1] as f32, layer.rect[2] as f32, layer.rect[3] as f32];
        if let Some((b, dx, dy, color)) = r.shadow {
            let dst = [rect[0] + dx, rect[1] + dy, rect[2] + dx, rect[3] + dy];
            self.composite(b, dst, layer.opacity, 0, Some(color), None, None, layer.clip, None, 1.0);
        }
        if matches!(layer.filter, DevFilter::Shadow { .. }) {
            return;
        }
        let mask = layer.mask.and_then(|(ml, mode)| self.ready[ml as usize].map(|m| (m.src, mode)));
        self.composite(r.src, rect, layer.opacity, layer.blend, None, r.backdrop, mask, layer.clip, Some(l), r.scale);
    }

    /// Draws region `src`, a texel of it `scale` px wide, over device rect `dst` in the open pass. Advanced
    /// blends read `backdrop`, which holds exactly what the target contains
    /// under `dst` at this point.
    #[allow(clippy::too_many_arguments)]
    fn composite(
        &mut self,
        src: Region,
        dst: [f32; 4],
        opacity: f32,
        blend: u8,
        tint: Option<[f32; 4]>,
        backdrop: Option<(Region, [f32; 2])>,
        mask: Option<(Region, u8)>,
        clip: u32,
        cache: Option<u32>,
        scale: f32,
    ) {
        let pipe = match (hardware_blend(blend), backdrop) {
            (Some(hw), _) => PIPE_COMP + hw,
            (None, Some(_)) => PIPE_COMP_ADV,
            (None, None) => return,
        };
        let cached = cache.and_then(|l| self.comp_cache[l as usize].as_ref().map(|(o, b, _)| (*o, b.clone())));
        let (off, bg) = match cached {
            Some(c) => c,
            None => {
                let ts = self.tex_size(src.tex);
                // A picture at a fraction of its size may hold a part of a texel more than `dst`.
                let span = if scale == 1.0 { [src.w as f32, src.h as f32] } else { [(dst[2] - dst[0]) / scale, (dst[3] - dst[1]) / scale] };
                let uv = [
                    src.x as f32 / ts[0],
                    src.y as f32 / ts[1],
                    (src.x as f32 + span[0]) / ts[0],
                    (src.y as f32 + span[1]) / ts[1],
                ];
                // Texel of the backdrop = device position − back.xy.
                // back.xy: texel of the backdrop = device − back.xy; back.z: clip.
                let back = backdrop
                    .map(|(r, o)| [o[0] - r.x as f32, o[1] - r.y as f32, clip as f32, 0.0])
                    .unwrap_or([0.0, 0.0, clip as f32, 0.0]);
                // A mask region has the layer's rect, so it maps with the same corners.
                let mask_uv = mask
                    .map(|(r, _)| {
                        let ms = self.tex_size(r.tex);
                        [r.x as f32 / ms[0], r.y as f32 / ms[1], (r.x + r.w) as f32 / ms[0], (r.y + r.h) as f32 / ms[1]]
                    })
                    .unwrap_or([0.0; 4]);
                let off = self.uniforms.push(&CompU {
                    dst,
                    uv,
                    tint: tint.unwrap_or([0.0; 4]),
                    params: [opacity, blend as f32, tint.is_some() as u32 as f32, mask.map(|m| m.1 as f32).unwrap_or(0.0)],
                    back,
                    mask: mask_uv,
                });
                let bg = self.comp_group(
                    src.tex,
                    backdrop.map(|(r, _)| r.tex).unwrap_or(usize::MAX),
                    mask.map(|(r, _)| r.tex).unwrap_or(usize::MAX),
                );
                if let Some(l) = cache {
                    self.comp_cache[l as usize] = Some((off, bg.clone(), src.tex));
                }
                (off, bg)
            }
        };
        self.set_pipe(pipe);
        self.cur_image = u32::MAX - 1;
        let pass = self.pass.as_mut().unwrap();
        pass.set_bind_group(1, &bg, &[off]);
        pass.draw(0..6, 0..1);
        self.draws += 1;
    }
}
