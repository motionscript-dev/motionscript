//! The renderer with no platform glue: the scene, the frame builder, text and
//! the GPU executor behind one set of calls. The WASM `Renderer` (`lib.rs`)
//! and `NativeRenderer` (`native.rs`) are thin front ends over it that only
//! differ in where images come from, what they draw into, and how a readback
//! is awaited.

use std::collections::HashMap;

use crate::{accum, frame, gpu, paths, protocol, scene, user_shader};

/// Milliseconds on a monotonic clock, for the stats.
#[cfg(target_arch = "wasm32")]
pub(crate) fn now() -> f64 {
    #[wasm_bindgen::prelude::wasm_bindgen]
    extern "C" {
        // Works in windows and workers alike.
        #[wasm_bindgen(js_namespace = performance, js_name = now)]
        fn performance_now() -> f64;
    }
    performance_now()
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn now() -> f64 {
    static EPOCH: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    EPOCH.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.0
}

/// How many numbers a line of `scene3d_outline` looks by.
const OUTLINE_STYLE: usize = 8;

pub(crate) struct CoreRenderer {
    pub scene: scene::Scene,
    pub gpu: gpu::Gpu,
    builder: frame::FrameBuilder,
    frame: frame::Frame,
    geom: paths::GeomCache,
    text: ms_text::TextEngine,
    built_revision: u64,
    /// Per surface image: root node, size, the scene revision it was drawn at
    /// and the generations of the images it painted with.
    surfaces: HashMap<u32, (u32, u32, u32, u64, u64)>,
    surface_frame: frame::Frame,
    pub last_apply_ms: f64,
    pub last_build_ms: f64,
    pub last_encode_ms: f64,
    last_scene3d_set_ms: f64,
    /// `set_scene3d` decode + hand-over since the last draw.
    scene3d_set_ms: f64,
    scene3d_draw_ms: f64,
    scene3d_maps_ms: f64,
    /// Surfaces redrawn by the last frame.
    surfaces_drawn: u32,
    accum: accum::Accum,
    keep: bool,
    oversample: u32,
}

/// An offscreen frame on its way to the CPU: map `buffer`, then [`Readback::pack`].
pub(crate) struct Readback {
    pub texture: wgpu::Texture,
    pub buffer: wgpu::Buffer,
    row: u32,
    pub width: u32,
    pub height: u32,
}

impl Readback {
    /// The mapped rows without their 256-byte alignment padding.
    pub fn pack(&self, mapped: &[u8]) -> Vec<u8> {
        let (row, line) = (self.row as usize, (self.width * 4) as usize);
        let mut packed = vec![0u8; line * self.height as usize];
        for y in 0..self.height as usize {
            packed[y * line..(y + 1) * line].copy_from_slice(&mapped[y * row..y * row + line]);
        }
        packed
    }
}

impl CoreRenderer {
    pub fn new(gpu: gpu::Gpu) -> CoreRenderer {
        CoreRenderer {
            scene: scene::Scene::new(),
            gpu,
            builder: Default::default(),
            frame: Default::default(),
            geom: Default::default(),
            text: ms_text::TextEngine::new(),
            built_revision: u64::MAX,
            surfaces: Default::default(),
            surface_frame: Default::default(),
            last_apply_ms: 0.0,
            last_build_ms: 0.0,
            last_encode_ms: 0.0,
            last_scene3d_set_ms: 0.0,
            scene3d_set_ms: 0.0,
            scene3d_draw_ms: 0.0,
            scene3d_maps_ms: 0.0,
            surfaces_drawn: 0,
            accum: Default::default(),
            keep: false,
            oversample: 1,
        }
    }

    pub fn apply(&mut self, words: &[u32]) -> Result<(), String> {
        let t0 = now();
        protocol::apply(&mut self.scene, words)?;
        if self.scene.paints.dirty {
            let (p, s) = self.scene.paints.pack();
            self.gpu.upload_paints(&p, &s);
        }
        self.last_apply_ms = now() - t0;
        Ok(())
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.gpu.resize(width, height);
        self.built_revision = u64::MAX;
    }

    /// Registers font bytes under a family name; returns the font id, or -1
    /// if the bytes aren't a font.
    pub fn register_font(&mut self, bytes: &[u8], family: &str) -> i32 {
        let id = self.text.register_font(bytes.to_vec(), family).map(|f| f.0 as i32).unwrap_or(-1);
        // Text already in the scene may lay out differently now.
        self.scene.revision += 1;
        self.scene.flush_rev = self.scene.revision;
        self.scene.content_flush = self.scene.revision;
        for t in self.scene.text.iter_mut().flatten() {
            t.rev = self.scene.revision;
        }
        id
    }

    /// Image `id` becomes what `upload` writes: no longer a surface or a 3D
    /// scene, and the next draw rebinds it (draws bind images at encode time).
    pub fn replace_image(&mut self, id: u32, upload: impl FnOnce(&mut gpu::Gpu)) {
        self.surfaces.remove(&id);
        self.gpu.drop_scene3d(id);
        upload(&mut self.gpu);
        self.built_revision = u64::MAX;
    }

    pub fn set_scene3d(&mut self, id: u32, width: u32, height: u32, words: &[u32]) -> Result<(), String> {
        // An image id is one thing at a time.
        self.surfaces.remove(&id);
        let t0 = now();
        let scene = ms_render3d::decode(words)?;
        self.gpu.set_scene3d(id, width.max(1), height.max(1), scene);
        self.scene3d_set_ms += now() - t0;
        Ok(())
    }

    pub fn set_surface(&mut self, id: u32, root: u32, width: u32, height: u32) {
        let (w, h) = (width.max(1), height.max(1));
        self.gpu.drop_scene3d(id);
        self.gpu.ensure_surface(id, w, h);
        // Handed over again as it was (a host rebuilding its document every
        // frame): what it drew stands until its content changes.
        if !matches!(self.surfaces.get(&id), Some(s) if (s.0, s.1, s.2) == (root, w, h)) {
            self.surfaces.insert(id, (root, w, h, u64::MAX, 0));
        }
    }

    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) {
        self.gpu.scene3d_bind(scene, tex, image, kind);
    }

    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, kind: u32) {
        self.gpu.scene3d_pixels(scene, tex, rgba, width, height, kind);
    }

    pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], width: u32, height: u32) {
        self.gpu.scene3d_env(scene, id, half, width, height);
    }

    /// Takes in what 3D scenes are going to draw (`web/src/r3d/looks.ts`), to compile it ahead of them.
    pub fn prepare3d(&mut self, words: &[u32]) -> Result<(), String> {
        self.gpu.prepare_looks(words)
    }

    /// What scenes share, where it may have something to compile.
    pub fn unprepared3d(&self) -> Option<&ms_render3d::Shared3D> {
        self.gpu.known3d().filter(|s| s.unprepared())
    }

    pub fn scene3d_skipped(&self, id: u32) -> Vec<String> {
        self.gpu.scene3d_skipped(id)
    }

    pub fn free_image(&mut self, id: u32) {
        self.surfaces.remove(&id);
        self.gpu.free_image(id);
    }

    /// core's `measureText`: `[width, height]`.
    pub fn measure_text(&mut self, text: &str, size: f32, family: &str, weight: f32, letter_spacing: f32, slant: u32) -> Vec<f32> {
        let (w, h) = self.text.measure_text(text, size, family, weight, letter_spacing, ms_text::Slant::from_index(slant));
        vec![w, h]
    }

    /// core's `layoutTextBlock` for a text node already in the scene, flat:
    /// `[width, height, lineCount, then per line: start, end, top, bottom,
    /// caretCount, carets…]`; empty when there is none.
    pub fn text_block_layout(&mut self, id: u32) -> Vec<f32> {
        let Some(Some(t)) = self.scene.text.get(id as usize) else { return Vec::new() };
        if t.path != scene::NONE {
            return Vec::new();
        }
        let Some(l) = self.text.text_block_layout(&t.state.clone()) else { return Vec::new() };
        let mut out = vec![l.width, l.height, l.lines.len() as f32];
        for line in &l.lines {
            out.extend_from_slice(&[line.start as f32, line.end as f32, line.top, line.bottom, line.carets.len() as f32]);
            out.extend_from_slice(&line.carets);
        }
        out
    }

    pub fn set_options(&mut self, linear: bool, dither: bool) {
        self.gpu.linear = linear;
        self.gpu.dither = dither;
    }

    /// How many of the frame's pixels across are averaged into one of what is written (`average3d.rs`).
    pub fn set_oversample(&mut self, n: u32) {
        self.oversample = n.max(1);
    }

    /// Whether `encode` keeps pictures between frames (`keep.rs`).
    pub fn set_keep(&mut self, on: bool) {
        self.keep = on;
        if !on {
            self.gpu.keep.clear();
        }
    }

    /// Validates user shader `source` (`kind` 0 = fill, 1 = effect, 11 = brush) and, when
    /// valid, adds it as program `id`. Its draws are skipped until `shader_build`.
    pub fn shader_add(&mut self, id: u32, kind: u32, source: &str) -> Result<std::rc::Rc<crate::gpu::Shader>, Vec<user_shader::Diagnostic>> {
        self.gpu.user_add(id, kind, source)
    }

    /// [`shader_add`](Self::shader_add) with what checking it found before (`shader_checked`).
    #[cfg(target_arch = "wasm32")]
    pub fn shader_add_checked(&mut self, id: u32, kind: u32, source: &str, checked: &[u8]) -> Result<std::rc::Rc<crate::gpu::Shader>, Vec<user_shader::Diagnostic>> {
        self.gpu.user_add_checked(id, kind, source, checked)
    }

    pub fn shader_build(&mut self, id: u32) -> Result<(), String> {
        self.gpu.user_build(id)
    }

    pub fn shader_remove(&mut self, id: u32) {
        self.gpu.user_remove(id);
    }

    /// What scenes could not do since the last call.
    pub fn scene3d_issues(&mut self) -> Vec<String> {
        let mut issues = std::mem::take(&mut self.gpu.issues3d);
        issues.extend(self.gpu.late_issues3d());
        issues
    }

    /// The output formats of a user program's pipelines, in order (WebGPU names).
    pub fn shader_formats(&self, kind: u32) -> Vec<String> {
        self.gpu
            .user_formats(kind)
            .into_iter()
            .map(|f| match f {
                wgpu::TextureFormat::Rgba16Float => "rgba16float",
                wgpu::TextureFormat::Bgra8Unorm => "bgra8unorm",
                _ => "rgba8unorm",
            })
            .map(String::from)
            .collect()
    }

    /// Names of the built-in effects, in `OP_EFFECTS` index order.
    pub fn effect_names() -> Vec<&'static str> {
        crate::effects::EFFECTS.iter().map(|(n, _)| *n).collect()
    }

    /// Forces the next draw to rebuild the frame program even if no delta
    /// arrived, to measure the full CPU path.
    pub fn invalidate(&mut self) {
        self.built_revision = u64::MAX;
        self.builder.flush();
    }

    /// Redraws every surface whose subtree changed since it was drawn, or an
    /// image it paints with (so a surface's 3D maps rebuild only then). The
    /// main frame rebuilds after these (their geometry is uploaded and drawn
    /// before the main build sweeps the cache).
    fn render_surfaces(&mut self) {
        let rev = self.scene.revision;
        let s = &self.scene;
        let stale: Vec<(u32, u64)> = self
            .surfaces
            .iter()
            .filter_map(|(&id, &(root, _, _, drawn, images))| {
                let sig = self.subtree_images(root);
                let changed = drawn == u64::MAX
                    || s.content_rev.get(root as usize).is_none_or(|&r| r > drawn)
                    || s.content_flush > drawn
                    || sig != images;
                changed.then_some((id, sig))
            })
            .collect();
        self.surfaces_drawn = stale.len() as u32;
        for (id, sig) in stale {
            let (root, w, h, _, _) = self.surfaces[&id];
            self.builder.build_subtree(&self.scene, &mut self.geom, &mut self.text, root, w, h, &mut self.surface_frame);
            self.gpu.render_surface(&self.surface_frame, &mut self.geom, id);
            let e = self.surfaces.get_mut(&id).unwrap();
            (e.3, e.4) = (rev, sig);
        }
    }

    /// The generations of the images `root`'s subtree paints with, folded.
    fn subtree_images(&self, root: u32) -> u64 {
        let s = &self.scene;
        let paints = &s.paints.paints;
        let mut sig = 0u64;
        let mut fold = |p: u32| {
            if let Some(paint) = paints.get(p as usize)
                && paint.head[0] & 0xff == scene::PAINT_IMAGE
            {
                let image = paint.head[3];
                sig = sig.rotate_left(7) ^ ((image as u64) << 40) ^ self.gpu.image_generation(image);
            }
        };
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            let i = id as usize;
            if i >= s.len() {
                continue;
            }
            fold(s.fill[i]);
            fold(s.stroke[i].paint);
            if let Some(t) = &s.text[i] {
                t.run_paints.iter().for_each(|&p| fold(p));
            }
            stack.extend_from_slice(&s.children[i]);
        }
        sig
    }

    fn build(&mut self) {
        self.render_surfaces();
        if self.built_revision != self.scene.revision {
            let t0 = now();
            self.builder.build(&self.scene, &mut self.geom, &mut self.text, &mut self.frame);
            self.built_revision = self.scene.revision;
            self.last_build_ms = now() - t0;
        } else {
            self.last_build_ms = 0.0;
        }
        self.gpu.place_scenes3d(self.oversample, &self.scene.paints.paints, &self.frame);
    }

    fn clear_color(&self) -> [f32; 4] {
        self.scene.viewport.as_ref().map(|v| v.clear).unwrap_or([0.0, 0.0, 0.0, 1.0])
    }

    /// Builds the frame and draws the 3D scenes it samples; then [`Self::encode`]. `hosted`: what they lack is left for the host to
    /// compile, and while they lack any the answer is false: that frame isn't one to show.
    pub fn prepare(&mut self, hosted: bool) -> bool {
        self.build();
        let t0 = now();
        self.gpu.hold_images(&self.frame);
        self.gpu.refresh_maps3d();
        let t1 = now();
        let whole = self.gpu.draw_scenes3d(hosted);
        self.scene3d_maps_ms = t1 - t0;
        self.scene3d_draw_ms = now() - t1;
        whole && !self.gpu.wants_images()
    }

    /// Records and submits the prepared frame into `view`. `rgba8` when `view`
    /// is an `Rgba8Unorm` texture rather than the canvas; `extra` records after
    /// the frame in the same submission (a conversion or copy of the result).
    pub fn encode(&mut self, view: &wgpu::TextureView, rgba8: bool, extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>) {
        let t0 = now();
        if self.accum.showing {
            let format = if rgba8 { wgpu::TextureFormat::Rgba8Unorm } else { self.gpu.output_format() };
            self.resolve_into(view, format, extra);
            self.last_encode_ms = now() - t0;
            return;
        }
        let clear = self.clear_color();
        let defs = self.keep.then_some(&self.scene.def_words);
        self.gpu.render(&self.frame, &mut self.geom, view, rgba8, clear, extra, defs);
        self.last_encode_ms = now() - t0;
        self.last_scene3d_set_ms = std::mem::take(&mut self.scene3d_set_ms);
    }

    /// Draws the scene offscreen, undithered, and submits a copy of it into a
    /// mappable buffer.
    pub fn readback(&mut self) -> Readback {
        let (w, h) = self.gpu.size();
        let device = self.gpu.device.clone();
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("readback"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let row = (w * 4).div_ceil(256) * 256;
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("readback"),
            size: (row * h) as u64,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let view = texture.create_view(&Default::default());
        let (t2, b2) = (texture.clone(), buffer.clone());
        self.render_for_readback(
            &view,
            Box::new(move |enc: &mut wgpu::CommandEncoder| {
                enc.copy_texture_to_buffer(
                    wgpu::TexelCopyTextureInfo { texture: &t2, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
                    wgpu::TexelCopyBufferInfo {
                        buffer: &b2,
                        layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: Some(h) },
                    },
                    wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                );
            }),
        );
        Readback { texture, buffer, row, width: w, height: h }
    }

    /// Builds and draws the scene undithered into `view` (an `Rgba8Unorm`
    /// texture this renderer's size), with `extra` recorded after it in the
    /// same submission: the draw every readback makes.
    pub(crate) fn render_for_readback(&mut self, view: &wgpu::TextureView, extra: Box<dyn FnOnce(&mut wgpu::CommandEncoder)>) {
        if self.accum.showing {
            self.resolve_into(view, wgpu::TextureFormat::Rgba8Unorm, Some(extra));
            return;
        }
        self.build();
        let clear = self.clear_color();
        let dither = self.gpu.dither;
        self.gpu.dither = false;
        self.gpu.render(&self.frame, &mut self.geom, view, true, clear, Some(extra), None);
        self.gpu.dither = dither;
    }

    /// Starts averaging a frame's samples; false when this size's sum does not fit in one GPU buffer.
    pub fn accum_begin(&mut self) -> bool {
        let (w, h) = self.gpu.size();
        let fits = accum::Accum::fits(&self.gpu.device, w, h);
        self.accum.begin(fits);
        fits
    }

    /// Draws the scene as synced (3D scenes included), undithered, and adds it to the average. `shift`: how far right and down this sample moved the picture.
    pub fn accum_add(&mut self, shift: [f32; 2]) {
        if !self.accum.enabled {
            return;
        }
        self.prepare(false);
        let (w, h) = self.gpu.size();
        let device = self.gpu.device.clone();
        let view = self.accum.target(&device, w, h);
        let add = self.accum.record_add(&device, &self.gpu.queue, shift);
        let clear = self.clear_color();
        let dither = self.gpu.dither;
        self.gpu.dither = false;
        self.gpu.render(&self.frame, &mut self.geom, &view, true, clear, Some(add), None);
        self.gpu.dither = dither;
    }

    /// From now until the next `accum_begin` or `accum_clear`, what is drawn is the average.
    pub fn accum_end(&mut self) {
        self.accum.showing = self.accum.count > 0;
    }

    /// Draws the scene again rather than an average.
    pub fn accum_clear(&mut self) {
        self.accum.begin(false);
    }

    /// What 3D scene `id` draws as this subframe.
    pub fn scene3d_sample(&mut self, id: u32, sample: ms_render3d::Sample3D) {
        self.gpu.scene3d_sample(id, sample);
    }

    /// Marks a material over 3D scene `id`: `made` is `Draw::made` of each it is among, flat; none for no mark.
    pub fn scene3d_mark(&mut self, id: u32, made: &[u32], entry: u32, color: [f32; 4]) {
        let made: Vec<(u32, u32)> = made.chunks_exact(2).map(|m| (m[0], m[1])).collect();
        self.gpu.scene3d_mark(id, (!made.is_empty()).then_some(ms_render3d::Mark3D { made, entry, color }));
    }

    /// Draws lines over 3D scene `id`: for each, how many of `made` (as for a mark, flat) it is round, and how it looks in
    /// `styles`: the colour, width, share left where hidden, how dark its edge is, grid step. None for no lines.
    pub fn scene3d_outline(&mut self, id: u32, made: &[u32], counts: &[u32], styles: &[f32]) {
        let mut rest = made.chunks_exact(2).map(|m| (m[0], m[1]));
        let outlines = counts.iter().zip(styles.chunks_exact(OUTLINE_STYLE)).map(|(n, s)| ms_render3d::Outline3D {
            made: rest.by_ref().take(*n as usize).collect(),
            color: [s[0], s[1], s[2], s[3]],
            width: s[4],
            hidden: s[5],
            shade: s[6],
            grid: s[7],
        });
        let outlines = outlines.collect();
        self.gpu.scene3d_outline(id, outlines);
    }

    fn resolve_into(&mut self, view: &wgpu::TextureView, format: wgpu::TextureFormat, extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>) {
        let device = self.gpu.device.clone();
        let mut enc = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("accum-resolve") });
        self.accum.record_resolve(&device, &self.gpu.queue, &mut enc, view, format);
        if let Some(extra) = extra {
            extra(&mut enc);
        }
        self.gpu.queue.submit([enc.finish()]);
    }

    /// [build ms, encode+submit ms, apply ms, prims, ops, layers, passes,
    ///  draws, culled, outlines built this frame, pool textures, pool MiB,
    ///  cached outline segments, prims reused from recorded subtrees, prims
    ///  left on the GPU from the previous build, 3D decode + set ms, 3D draw
    ///  CPU ms, 3D map refresh ms, surfaces redrawn, surfaces, band sets built
    ///  this frame, 3D pipelines, 3D pictures held, MiB of those
    ///  packed from others, MiB of 3D targets, 3D copies, MiB of those, MiB
    ///  of the 2D pictures kept between frames, 3D draws, 3D meshes drawn by
    ///  their clusters, MiB of those]
    pub fn stats(&self) -> Vec<f64> {
        vec![
            self.last_build_ms,
            self.last_encode_ms,
            self.last_apply_ms,
            self.frame.prims.len() as f64,
            self.frame.op_count() as f64,
            self.frame.layers.len() as f64,
            self.gpu.last_passes as f64,
            self.gpu.last_draws as f64,
            self.frame.culled as f64,
            self.geom.built_this_frame as f64,
            self.gpu.pool.count() as f64,
            self.gpu.pool.bytes() as f64 / (1024.0 * 1024.0),
            self.geom.segs.len() as f64,
            self.frame.reused as f64,
            self.frame.clean.iter().map(|r| r[1] - r[0]).sum::<u32>() as f64,
            self.last_scene3d_set_ms,
            self.scene3d_draw_ms,
            self.scene3d_maps_ms,
            self.surfaces_drawn as f64,
            self.surfaces.len() as f64,
            self.geom.banded_this_frame as f64,
            self.gpu.compiled3d() as f64,
            self.gpu.scenes3d().map(|s| s.texture_count() as f64).sum(),
            self.gpu.scenes3d().map(|s| (s.packed_bytes() + s.cover_bytes()) as f64).sum::<f64>() / (1024.0 * 1024.0),
            self.gpu.scenes3d().map(|s| s.target_bytes() as f64).sum::<f64>() / (1024.0 * 1024.0),
            self.gpu.scenes3d().map(|s| s.stats.copies as f64).sum(),
            self.gpu.scenes3d().map(|s| s.copy_bytes() as f64).sum::<f64>() / (1024.0 * 1024.0),
            self.gpu.keep.bytes() as f64 / (1024.0 * 1024.0),
            self.gpu.scenes3d().map(|s| s.stats.draws as f64).sum(),
            self.gpu.scenes3d().map(|s| s.stats.clustered as f64).sum(),
            self.gpu.scenes3d().map(|s| s.cluster_bytes() as f64).sum::<f64>() / (1024.0 * 1024.0),
        ]
    }
}
