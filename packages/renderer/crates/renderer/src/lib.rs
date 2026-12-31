//! Experimental retained-mode 2D renderer on wgpu/WebGPU.
//!
//! The JS side owns the document. It writes property deltas into a word buffer
//! that lives in this module's linear memory (`delta_buffer`), then calls
//! `apply` and `render`. See `DESIGN.md` at the repo root.

#[cfg(test)]
mod coverage_test;
#[cfg(test)]
mod layout_parity_test;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod accum;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod average3d;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod bc7;
#[cfg_attr(not(any(target_arch = "wasm32", feature = "native")), allow(dead_code))]
mod checked;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod core_renderer;
#[cfg_attr(not(any(target_arch = "wasm32", feature = "native")), allow(dead_code))]
mod effect_programs;
mod field;
mod frame;
mod fxhash;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod gpu;
#[cfg(any(target_arch = "wasm32", feature = "native"))]
mod keep;
#[cfg(feature = "native")]
pub mod native;
mod paths;
pub use paths::merged_rings;
mod protocol;
pub mod ribbon;
#[cfg(feature = "native")]
pub mod replay;
mod scene;
mod strokes;
mod union;
pub mod user_shader;
pub mod user_shader3d;

/// Built-in effects (`src/effects/*.wgsl`) and the header each is compiled with.
pub mod effects {
    include!(concat!(env!("OUT_DIR"), "/effects_gen.rs"));
    pub const HEADER: &str = ms_render3d::bare!(include_str!("effects/_header.wgsl"));
    /// Floats an effect pass takes (`EffectU.p`).
    pub const PARAMS: usize = 64;

    /// The WGSL module of effect `body`: header, body, and the prefilter entry
    /// when the effect defines `prefilter`.
    pub fn module(body: &str) -> (String, bool) {
        let prefilter = body.contains("fn prefilter(");
        let mut src = format!("{HEADER}\n{body}\n");
        if prefilter {
            src.push_str("@fragment\nfn fs_prefilter(in: EffectV) -> @location(0) vec4f {\n    return prefilter(device_of(in.pos.xy));\n}\n");
        }
        (src, prefilter)
    }
}

/// The brushes the renderer draws itself, as brush programs.
pub mod brushes {
    const LIB: &str = ms_render3d::bare!(include_str!("brushes/_lib.wgsl"));
    const BODIES: &[(&str, &str)] = &[
        ("stamp", ms_render3d::bare!(include_str!("brushes/stamp.wgsl"))),
        ("bristle", ms_render3d::bare!(include_str!("brushes/bristle.wgsl"))),
        ("wash", ms_render3d::bare!(include_str!("brushes/wash.wgsl"))),
        ("stretch", ms_render3d::bare!(include_str!("brushes/stretch.wgsl"))),
        ("pattern", ms_render3d::bare!(include_str!("brushes/pattern.wgsl"))),
    ];

    pub fn names() -> impl Iterator<Item = &'static str> {
        BODIES.iter().map(|s| s.0)
    }

    pub fn source(name: &str) -> Option<String> {
        BODIES.iter().find(|s| s.0 == name).map(|s| format!("{LIB}{}", s.1))
    }
}

// The WebGPU entry points exist only on wasm32; the scene, protocol, outline
// and frame code also build natively, for tests, and `native.rs` is the same
// core on a native device.
#[cfg(target_arch = "wasm32")]
pub use api::*;

#[cfg(target_arch = "wasm32")]
mod api {
    use super::*;

    use std::cell::RefCell;
    use std::rc::Rc;

    use wasm_bindgen::prelude::*;
    use wasm_bindgen::JsCast;

    thread_local! {
        static PANIC_LISTENER: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
    }

    /// `panic = "abort"` traps, and the instance is not safe to call again
    /// (a `RefCell` may be left borrowed), so the host is told what happened
    /// before the trap unwinds into whichever call it was. Unwinding on
    /// wasm32 needs a nightly std.
    #[wasm_bindgen(start)]
    fn start() {
        std::panic::set_hook(Box::new(|info| {
            console_error_panic_hook::hook(info);
            let message = JsValue::from_str(&info.to_string());
            PANIC_LISTENER.with(|l| {
                if let Ok(l) = l.try_borrow() {
                    if let Some(f) = l.as_ref() {
                        let _ = f.call1(&JsValue::NULL, &message);
                    }
                }
            });
        }));
    }

    /// Called with the message when the renderer panics, just before the trap.
    #[wasm_bindgen]
    pub fn set_panic_listener(listener: Option<js_sys::Function>) {
        PANIC_LISTENER.with(|l| *l.borrow_mut() = listener);
    }

    /// A mesh for the cluster builder, copied out list by list.
    #[wasm_bindgen]
    pub struct WantedClusters3D(ms_render3d::WantedClusters);

    #[wasm_bindgen]
    impl WantedClusters3D {
        /// What `put_clusters3d` knows it by, the same for the same mesh.
        pub fn key(&self) -> String {
            format!("{:016x}", self.0.key)
        }
        pub fn positions(&self) -> js_sys::Float32Array {
            js_sys::Float32Array::from(self.0.mesh.positions.as_flattened())
        }
        pub fn normals(&self) -> js_sys::Float32Array {
            js_sys::Float32Array::from(self.0.mesh.normals.as_flattened())
        }
        pub fn uvs(&self) -> js_sys::Float32Array {
            js_sys::Float32Array::from(self.0.mesh.uvs.as_flattened())
        }
        pub fn colors(&self) -> js_sys::Float32Array {
            js_sys::Float32Array::from(self.0.mesh.colors.as_deref().unwrap_or(&[]).as_flattened())
        }
        /// Whether it is one part of a mesh.
        pub fn part(&self) -> bool {
            self.0.part()
        }
        pub fn indices(&self) -> js_sys::Uint32Array {
            js_sys::Uint32Array::from(self.0.mesh.indices.as_deref().unwrap_or(&[]))
        }
    }

    /// What the clusters of a model file's mesh are made of, for keeping them in the file; `words` as the scene stream has a buffer
    /// geometry. Nothing for one that is always drawn whole.
    #[wasm_bindgen]
    pub fn mesh_for_clusters3d(words: &[u32]) -> Option<WantedClusters3D> {
        ms_render3d::WantedClusters::of(words).map(WantedClusters3D)
    }

    /// See `paths::merged_rings`.
    #[wasm_bindgen]
    pub fn merge_rings(points: &[f32], counts: &[u32]) -> Vec<f32> {
        paths::merged_rings(points, counts)
    }

    #[wasm_bindgen]
    pub struct Renderer {
        core: core_renderer::CoreRenderer,
        deltas: Vec<u32>,
    }

    #[wasm_bindgen]
    impl Renderer {
        /// Gets the GPU device every renderer on the page shares ready, ahead of the first `create`.
        pub async fn prewarm() -> Result<(), JsValue> {
            gpu::prewarm().await.map_err(|e| JsValue::from_str(&e))
        }

        /// Drops the shared device and its pipelines, so the next `prewarm` or
        /// `create` asks for a new one. For a host that learnt of a lost device
        /// before wgpu's own callback ran.
        pub fn forget_device() {
            gpu::forget_shared_device();
        }

        /// Creates a renderer drawing into an `HTMLCanvasElement` or `OffscreenCanvas`.
        pub async fn create(canvas: JsValue, width: u32, height: u32) -> Result<Renderer, JsValue> {
            let target = if canvas.is_instance_of::<web_sys::HtmlCanvasElement>() {
                wgpu::SurfaceTarget::Canvas(canvas.unchecked_into())
            } else {
                wgpu::SurfaceTarget::OffscreenCanvas(canvas.unchecked_into())
            };
            let gpu = gpu::Gpu::new(target, width, height).await.map_err(|e| JsValue::from_str(&e))?;
            Ok(Renderer { core: core_renderer::CoreRenderer::new(gpu), deltas: vec![0; 1 << 16] })
        }

        /// Pointer (byte offset into WASM memory) of a word buffer holding at least
        /// `min_words` words. May reallocate, so callers re-read the pointer and
        /// refresh their views after calling it.
        pub fn delta_buffer(&mut self, min_words: u32) -> u32 {
            if (self.deltas.len() as u32) < min_words {
                self.deltas.resize(min_words.next_power_of_two() as usize, 0);
            }
            self.deltas.as_mut_ptr() as u32
        }

        pub fn delta_capacity(&self) -> u32 {
            self.deltas.len() as u32
        }

        /// Applies the first `words` words of the delta buffer to the scene.
        pub fn apply(&mut self, words: u32) -> Result<(), JsValue> {
            let n = (words as usize).min(self.deltas.len());
            self.core.apply(&self.deltas[..n]).map_err(|e| JsValue::from_str(&e))
        }

        pub fn resize(&mut self, width: u32, height: u32) {
            self.core.resize(width, height);
        }

        /// Registers font bytes under a family name; returns the font id, or
        /// -1 if the bytes aren't a font.
        pub fn register_font(&mut self, bytes: &[u8], family: &str) -> i32 {
            self.core.register_font(bytes, family)
        }

        /// Uploads image `id` from an `ImageBitmap`, `VideoFrame`,
        /// `HTMLImageElement`, `HTMLVideoElement`, `HTMLCanvasElement` or
        /// `OffscreenCanvas` (a GPU copy). Call again with each new video
        /// frame; the texture is reused. `mipmaps` for still images.
        pub fn upload_image(&mut self, id: u32, source: JsValue, mipmaps: bool) -> Result<(), JsValue> {
            use wgpu::ExternalImageSource as S;
            let (src, w, h) = if let Some(b) = source.dyn_ref::<web_sys::ImageBitmap>() {
                (S::ImageBitmap(b.clone()), b.width(), b.height())
            } else if let Some(f) = source.dyn_ref::<web_sys::VideoFrame>() {
                (S::VideoFrame(<web_sys::VideoFrame as Clone>::clone(f)), f.display_width(), f.display_height())
            } else if let Some(i) = source.dyn_ref::<web_sys::HtmlImageElement>() {
                (S::HTMLImageElement(i.clone()), i.natural_width(), i.natural_height())
            } else if let Some(v) = source.dyn_ref::<web_sys::HtmlVideoElement>() {
                (S::HTMLVideoElement(v.clone()), v.video_width(), v.video_height())
            } else if let Some(c) = source.dyn_ref::<web_sys::HtmlCanvasElement>() {
                (S::HTMLCanvasElement(c.clone()), c.width(), c.height())
            } else if let Some(c) = source.dyn_ref::<web_sys::OffscreenCanvas>() {
                (S::OffscreenCanvas(c.clone()), c.width(), c.height())
            } else {
                return Err(JsValue::from_str("upload_image: unsupported source"));
            };
            if w == 0 || h == 0 {
                return Err(JsValue::from_str("upload_image: empty source"));
            }
            self.core.replace_image(id, |gpu| gpu.upload_image(id, src, w, h, mipmaps));
            Ok(())
        }

        /// A 3D scene (the word stream `web/src/r3d/encode.ts` writes from
        /// core's `Scene3D`) as image `id`, drawn at `width`×`height` px on
        /// this renderer's device and sampled by image paints like any image.
        pub fn set_scene3d(&mut self, id: u32, width: u32, height: u32, words: &[u32]) -> Result<(), JsValue> {
            self.core.set_scene3d(id, width, height, words).map_err(|e| JsValue::from_str(&e))
        }

        /// Image `id` is the 2D subtree under node `root` (a detached group),
        /// drawn at `width`×`height` px whenever the scene changes: a
        /// `Tex.surface` source for 3D maps, and an image for image paints.
        pub fn set_surface(&mut self, id: u32, root: u32, width: u32, height: u32) {
            self.core.set_surface(id, root, width, height);
        }

        /// Scene `scene`'s texture `tex` (an encoder texture id) is image
        /// `image`: an uploaded image or a surface.
        pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) {
            self.core.scene3d_bind(scene, tex, image, kind);
        }

        /// Scene `scene`'s texture `tex` from straight RGBA8 rows (a data texture).
        pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, kind: u32) {
            self.core.scene3d_pixels(scene, tex, rgba, width, height, kind);
        }

        /// Panorama `id` of scene `scene`: rows of linear RGBA half floats, top first.
        pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], width: u32, height: u32) {
            self.core.scene3d_env(scene, id, half, width, height);
        }

        /// What 3D scenes are going to draw (`web/src/r3d/looks.ts`), to compile ahead of them.
        pub fn prepare3d(&mut self, words: &[u32]) -> Result<(), JsValue> {
            self.core.prepare3d(words).map_err(|e| JsValue::from_str(&e))
        }

        /// What the 3D scenes have been drawn with so far, for `prepare_drawn3d`: each pipeline as a count and that many words, those of
        /// the first frame first. `shaders`: ids of authors' shaders, which the words name by their place in it.
        pub fn drawn3d(&self, shaders: &[u32]) -> Vec<u32> {
            self.core.gpu.drawn3d(shaders)
        }

        /// Has pipelines that this same build (`stamp`) wrote with `drawn3d` compiled ahead of a scene; `shaders` as there.
        pub fn prepare_drawn3d(&mut self, words: &[u32], shaders: &[u32]) {
            self.core.gpu.prepare_drawn3d(words, shaders);
        }

        /// What tells this build from every other: what one writes down for itself, no other can read.
        pub fn stamp() -> String {
            env!("MS_STAMP").into()
        }

        /// Whether `ask3d` may have something to ask for.
        pub fn unprepared3d(&self) -> bool {
            self.core.unprepared3d().is_some()
        }

        /// How many 3D pipelines are going to be needed, or were lacked by a frame, beside those told of before. Each is for
        /// `begin3d`, once there is room to compile it.
        pub fn ask3d(&self) -> usize {
            self.core.unprepared3d().map_or(0, |s| s.ask())
        }

        /// Asks the device for the 3D pipeline that is wanted soonest: one `createRenderPipeline`, and its ticket. What the device
        /// answers is dropped, so the caller can have it compile that on its own time; then `take3d`. Nothing where none is left.
        pub fn begin3d(&self) -> Option<u32> {
            self.core.gpu.known3d().and_then(|s| s.begin())
        }

        /// Asks the device for `ticket`'s pipeline again, which has it compiled now, and keeps it for every renderer on it. `refused`:
        /// why it can't be had. False where the ticket isn't one of this renderer's device.
        pub fn take3d(&self, ticket: u32, refused: Option<String>) -> bool {
            self.core.gpu.known3d().is_some_and(|s| s.take(ticket, refused))
        }

        /// How many pipelines the last frame, or `scene3d_at`, still waits for.
        pub fn lacking3d(&mut self) -> usize {
            self.core.gpu.lacking3d()
        }

        /// Whether what is drawn from now on is an export's: its frames wait for clusters where a preview draws a mesh whole.
        pub fn set_exact3d(&mut self, exact: bool) {
            self.core.gpu.set_exact3d(exact);
        }

        /// A mesh whose clusters are to be made away from the page, and given with `put_clusters3d`. Each is told once.
        pub fn wanted_clusters3d(&mut self) -> Option<WantedClusters3D> {
            self.core.gpu.wanted_clusters3d().map(WantedClusters3D)
        }

        /// Whether the scene last prepared waits for some.
        pub fn awaits_clusters3d(&self) -> bool {
            self.core.gpu.awaits_clusters3d()
        }

        /// The clusters of the mesh `key`; nothing where they can't be had, and it is drawn whole.
        pub fn put_clusters3d(&mut self, key: &str, list: Option<js_sys::Uint32Array>) {
            let Ok(key) = u64::from_str_radix(key, 16) else { return };
            let mut part = |r: std::ops::Range<usize>| list.as_ref().unwrap().subarray(r.start as u32, r.end as u32).to_vec();
            let len = list.as_ref().map(|l| l.length() as usize);
            self.core.gpu.put_clusters3d(key, len.map(|n| (n, &mut part as _)));
        }

        pub fn scene3d_skipped(&self, id: u32) -> Vec<String> {
            self.core.scene3d_skipped(id)
        }

        pub fn free_image(&mut self, id: u32) {
            self.core.free_image(id);
        }

        /// core's `measureText`: `[width, height]`.
        pub fn measure_text(&mut self, text: &str, size: f32, family: &str, weight: f32, letter_spacing: f32, slant: u32) -> Vec<f32> {
            self.core.measure_text(text, size, family, weight, letter_spacing, slant)
        }

        /// core's `layoutTextBlock` for a text node already in the scene, flat:
        /// `[width, height, lineCount, then per line: start, end, top,
        /// bottom, caretCount, carets…]`; empty when there is none.
        pub fn text_block_layout(&mut self, id: u32) -> Vec<f32> {
            self.core.text_block_layout(id)
        }

        pub fn set_options(&mut self, linear: bool, dither: bool) {
            self.core.set_options(linear, dither);
        }

        /// How many of the frame's pixels across are averaged into one of what is written: 3D pictures are averaged as light for it.
        pub fn set_oversample(&mut self, n: u32) {
            self.core.set_oversample(n);
        }

        /// Whether `render` keeps what stays the same from one frame to the next (`keep.rs`). Off by default; a
        /// readback never does.
        pub fn set_keep(&mut self, on: bool) {
            self.core.set_keep(on);
        }

        /// Draws what the current scene is made of, its 3D scenes. False where one lacks a pipeline: it is no frame to show, and is
        /// prepared again once `lacking3d` is 0.
        pub fn prepare(&mut self) -> bool {
            self.core.prepare(true)
        }

        /// The images `prepare` lacked: let go of once 3D had its maps of them, and now read by something else. `upload_image` them
        /// and prepare again.
        pub fn wanted_images(&mut self) -> Vec<u32> {
            self.core.gpu.wanted_images()
        }

        /// Shows the scene last prepared on the canvas.
        pub fn render(&mut self) -> Result<(), JsValue> {
            let t0 = core_renderer::now();
            let tex = self.core.gpu.next_picture().map_err(|e| JsValue::from_str(&e))?;
            let view = tex.texture.create_view(&Default::default());
            self.core.encode(&view, false, None);
            self.core.gpu.queue.present(tex);
            // The canvas's encode time includes acquiring and presenting its texture.
            self.core.last_encode_ms = core_renderer::now() - t0;
            Ok(())
        }

        /// Starts averaging a frame's samples (see `accum.rs`); false when it cannot at this size.
        pub fn accum_begin(&mut self) -> bool {
            self.core.accum_begin()
        }

        /// Adds the scene as synced to the average, which this sample moved `x` right and `y` down.
        pub fn accum_add(&mut self, x: f32, y: f32) {
            self.core.accum_add([x, y]);
        }

        /// Puts the average on the canvas, and keeps drawing it until `accum_begin` or `accum_clear`.
        pub fn accum_end(&mut self) -> Result<(), JsValue> {
            self.core.accum_end();
            self.render()
        }

        pub fn accum_clear(&mut self) {
            self.core.accum_clear();
        }

        /// What 3D scene `id` draws as this subframe: a shift in texels, a lens point, a light point and how much of a light's width the subframe stands for. `of`: 0 for none, 2 for the soft boxes alone.
        #[allow(clippy::too_many_arguments)]
        pub fn scene3d_sample(&mut self, id: u32, of: u32, jx: f32, jy: f32, lx: f32, ly: f32, gx: f32, gy: f32, part: f32) {
            self.core.scene3d_sample(id, ms_render3d::Sample3D { active: of > 0, boxes: of == 2, jitter: [jx, jy], lens: [lx, ly], light: [gx, gy], part });
        }

        /// Marks a material over 3D scene `id` until told otherwise: `made` names what it is among, as `scene3d_at`
        /// answers, flat pairs (none clears the mark), and `entry` which of its layers, from 1 at the bottom; 0 is its own.
        #[allow(clippy::too_many_arguments)]
        pub fn scene3d_mark(&mut self, id: u32, made: &[u32], entry: u32, r: f32, g: f32, b: f32, a: f32) {
            self.core.scene3d_mark(id, made, entry, [r, g, b, a]);
        }

        /// Draws lines round things of 3D scene `id` until told otherwise: `made` names what each is round, one after
        /// another, `counts` how many of those pairs each has, and `styles` how each looks (`Core::scene3d_outline`).
        pub fn scene3d_outline(&mut self, id: u32, made: &[u32], counts: &[u32], styles: &[f32]) {
            self.core.scene3d_outline(id, made, counts, styles);
        }

        /// Which material of 3D scene `id` is at a point of its image, across and down from 0 to 1, or nearest to it at most
        /// `reach` of its pixels off. The promise yields the op of the stream
        /// that drew it, which of that op's materials it is, and which entry of it (as `scene3d_mark`), or null; undefined while it
        /// can't be told for lack of a pipeline (`lacking3d`).
        pub fn scene3d_at(&mut self, id: u32, u: f32, v: f32, reach: u32) -> js_sys::Promise {
            let Some(picked) = self.core.gpu.scene3d_at(id, u, v, reach, true) else {
                let none = if self.core.gpu.lacking3d() > 0 { JsValue::UNDEFINED } else { JsValue::NULL };
                return js_sys::Promise::resolve(&none);
            };
            let picked = Rc::new(picked);
            js_sys::Promise::new(&mut |resolve, _| {
                let picked = picked.clone();
                picked.buffer.clone().slice(..).map_async(wgpu::MapMode::Read, move |res| {
                    let found = res.ok().and_then(|_| picked.buffer.slice(..).get_mapped_range().ok().map(|bytes| picked.read(&bytes)));
                    picked.buffer.destroy();
                    // A device lost meanwhile has no answer; the next frame starts a new one.
                    let _ = resolve.call1(&JsValue::NULL, &found.flatten().map_or(JsValue::NULL, |f| js_sys::Uint32Array::from(&f[..]).into()));
                });
            })
        }

        /// Renders the scene offscreen and resolves to RGBA8 pixels (row-major,
        /// tightly packed). The promise yields a `Uint8Array`.
        pub fn read_pixels(&mut self) -> js_sys::Promise {
            let rb = Rc::new(self.core.readback());
            js_sys::Promise::new(&mut |resolve, reject| {
                let rb = rb.clone();
                let buffer = rb.buffer.clone();
                buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
                    // The copy out of it is done once the buffer maps.
                    rb.texture.destroy();
                    if res.is_err() {
                        rb.buffer.destroy();
                        let _ = reject.call1(&JsValue::NULL, &JsValue::from_str("map failed"));
                        return;
                    }
                    let packed = {
                        let Ok(data) = rb.buffer.slice(..).get_mapped_range() else {
                            rb.buffer.destroy();
                            let _ = reject.call1(&JsValue::NULL, &JsValue::from_str("map range failed"));
                            return;
                        };
                        rb.pack(&data)
                    };
                    rb.buffer.unmap();
                    rb.buffer.destroy();
                    let out = js_sys::Uint8Array::new_with_length(packed.len() as u32);
                    out.copy_from(&packed);
                    let _ = resolve.call1(&JsValue::NULL, &out);
                });
            })
        }

        /// Resolves once the GPU has finished all submitted work.
        pub fn wait_gpu(&self) -> js_sys::Promise {
            let device = &self.core.gpu.device;
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("fence"),
                size: 4,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let mut enc = device.create_command_encoder(&Default::default());
            enc.clear_buffer(&buf, 0, None);
            self.core.gpu.queue.submit([enc.finish()]);
            let cell: Rc<RefCell<Option<wgpu::Buffer>>> = Rc::new(RefCell::new(Some(buf.clone())));
            js_sys::Promise::new(&mut |resolve, _reject| {
                let cell = cell.clone();
                buf.slice(..).map_async(wgpu::MapMode::Read, move |_| {
                    if let Some(b) = cell.borrow_mut().take() {
                        b.unmap();
                        b.destroy();
                    }
                    let _ = resolve.call0(&JsValue::NULL);
                });
            })
        }

        /// [build ms, encode+submit ms, apply ms, prims, ops, layers, passes,
        ///  draws, culled, outlines built this frame, pool textures, pool MiB,
        ///  cached outline segments, prims reused from recorded subtrees,
        ///  prims left on the GPU from the previous build, 3D decode + set ms,
        ///  3D draw CPU ms, 3D map refresh ms, surfaces redrawn, surfaces,
        ///  band sets built this frame]
        pub fn stats(&self) -> Vec<f64> {
            self.core.stats()
        }

        /// Validates user shader `source` (`kind` 0 = fill, 1 = effect, 11 = brush) and,
        /// when valid, adds it as program `id` on this device. Its draws are
        /// skipped until `shader_build`; the caller compiles the pipelines
        /// asynchronously first (see `web/src/user-shaders.ts`). Returns the
        /// report `validate_shader` does, as JSON.
        pub fn shader_add(&mut self, id: u32, kind: u32, source: &str) -> String {
            user_shader::report_json(self.core.shader_add(id, kind, source).as_ref().map(|s| &s.compiled))
        }

        /// `shader_add` of a source this same build (`stamp`) has checked before, with what `shader_checked` then gave.
        pub fn shader_add_checked(&mut self, id: u32, kind: u32, source: &str, checked: &[u8]) -> String {
            user_shader::report_json(self.core.shader_add_checked(id, kind, source, checked).as_ref().map(|s| &s.compiled))
        }

        /// What checking program `id` found, which takes tens of milliseconds to find again.
        pub fn shader_checked(&self, id: u32) -> Vec<u8> {
            self.core.gpu.user_checked(id)
        }

        /// Creates program `id`'s pipelines; from the next render it draws.
        pub fn shader_build(&mut self, id: u32) -> Result<(), JsValue> {
            self.core.shader_build(id).map_err(|e| JsValue::from_str(&e))
        }

        pub fn shader_remove(&mut self, id: u32) {
            self.core.shader_remove(id);
        }

        /// The output formats of a user program's pipelines, in order (WebGPU names).
        pub fn shader_formats(&self, kind: u32) -> Vec<String> {
            self.core.shader_formats(kind)
        }

        /// What 3D scenes' user shaders could not do since the last call.
        pub fn scene3d_issues(&mut self) -> Vec<String> {
            self.core.scene3d_issues()
        }

        /// The `GPUDevice` this renderer draws with.
        pub fn gpu_device(&self) -> JsValue {
            self.core.gpu.device.as_webgpu().map(|d| JsValue::from(d.clone())).unwrap_or(JsValue::NULL)
        }

        /// Names of the built-in effects, in `OP_EFFECTS` index order.
        pub fn effect_names(&self) -> Vec<String> {
            core_renderer::CoreRenderer::effect_names().into_iter().map(String::from).collect()
        }

        /// Asks the device for what built-in effect `index` is drawn with, for the host to take the descriptors from it and
        /// compile them on its own time; then `effect_make`.
        pub fn effect_ask(&self, index: u32) {
            self.core.gpu.effect_ask(index);
        }

        /// Makes what `effect_ask` asked for.
        pub fn effect_make(&self, index: u32) {
            self.core.gpu.effect_make(index);
        }

        pub fn adapter_info(&self) -> String {
            self.core.gpu.adapter_info.clone()
        }

        /// Forces the next render to rebuild the frame program even if no delta
        /// arrived, to measure the full CPU path.
        pub fn invalidate(&mut self) {
            self.core.invalidate();
        }
    }
}

/// Validates a user shader without a device: `kind` 0 = fill, 1 = effect, 11 = brush.
/// JSON `{ ok, diagnostics: [{ line, column, length, message }], fields:
/// [{ name, offset, scalar, components, elements, stride, type }], size, wgsl }`;
/// `line` is 1-based in `source`, 0 for a problem outside it.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn validate_shader(kind: u32, source: &str) -> String {
    user_shader::report_json(user_shader::compile(kind, source).as_ref())
}
