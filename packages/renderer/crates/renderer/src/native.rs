//! The renderer without a browser (feature `native`): the core every front end
//! shares (`core_renderer.rs`) on a native wgpu device, drawing into texture
//! views it is handed or reading a frame back. `replay.rs` applies a page's
//! recorded export stream to it.

use crate::core_renderer::CoreRenderer;
use crate::gpu;

pub use gpu::Gpu;
/// Runs [`NativeRenderer::new`] to completion on the calling thread.
pub use pollster::block_on;

pub struct NativeRenderer {
    core: CoreRenderer,
}

impl NativeRenderer {
    /// Creates a renderer on the shared native device (high-performance adapter).
    pub async fn new(width: u32, height: u32) -> Result<NativeRenderer, String> {
        Ok(NativeRenderer { core: CoreRenderer::new(gpu::Gpu::new_offscreen(width, height).await?) })
    }

    pub fn device(&self) -> &wgpu::Device {
        &self.core.gpu.device
    }

    pub fn queue(&self) -> &wgpu::Queue {
        &self.core.gpu.queue
    }

    pub fn adapter_info(&self) -> &str {
        &self.core.gpu.adapter_info
    }

    /// The adapter's PCI vendor id (0x10DE NVIDIA, 0x1002 AMD, 0x8086 Intel, 0x106B Apple).
    pub fn adapter_vendor(&self) -> u32 {
        self.core.gpu.adapter().map_or(0, |i| i.vendor)
    }

    pub fn size(&self) -> (u32, u32) {
        self.core.gpu.size()
    }

    /// Clusters that came with a file, by the key of the mesh they are of, or that they are gone with it.
    pub fn keep_clusters3d(&mut self, key: &str, list: Option<std::rc::Rc<ms_render3d::KeptClusters>>) {
        if let Ok(key) = u64::from_str_radix(key, 16) {
            self.core.gpu.keep_clusters3d(key, list);
        }
    }

    /// Names of the built-in effects, in `OP_EFFECTS` index order.
    pub fn effect_names() -> Vec<&'static str> {
        CoreRenderer::effect_names()
    }

    pub fn last_apply_ms(&self) -> f64 {
        self.core.last_apply_ms
    }

    pub fn last_build_ms(&self) -> f64 {
        self.core.last_build_ms
    }

    pub fn last_encode_ms(&self) -> f64 {
        self.core.last_encode_ms
    }

    /// The WASM `Renderer`'s `stats()`, in the same order.
    pub fn stats(&self) -> Vec<f64> {
        self.core.stats()
    }

    pub fn apply(&mut self, words: &[u32]) -> Result<(), String> {
        self.core.apply(words)
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.core.resize(width, height);
    }

    /// How many of the frame's pixels across are averaged into one of what is written.
    pub fn set_oversample(&mut self, n: u32) {
        self.core.set_oversample(n);
    }

    pub fn register_font(&mut self, bytes: &[u8], family: &str) -> i32 {
        self.core.register_font(bytes, family)
    }

    /// Image `id` from premultiplied sRGB-encoded RGBA8 rows.
    pub fn upload_rgba(&mut self, id: u32, width: u32, height: u32, rgba: &[u8], mipmaps: bool) -> Result<(), String> {
        if width == 0 || height == 0 {
            return Err("upload_rgba: empty image".into());
        }
        if rgba.len() < (width * height * 4) as usize {
            return Err(format!("upload_rgba: {} bytes for {width}x{height}", rgba.len()));
        }
        self.core.replace_image(id, |gpu| gpu.upload_rgba(id, width, height, rgba, mipmaps));
        Ok(())
    }

    pub fn set_scene3d(&mut self, id: u32, width: u32, height: u32, words: &[u32]) -> Result<(), String> {
        self.core.set_scene3d(id, width, height, words)
    }

    pub fn set_surface(&mut self, id: u32, root: u32, width: u32, height: u32) {
        self.core.set_surface(id, root, width, height);
    }

    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) {
        self.core.scene3d_bind(scene, tex, image, kind);
    }

    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, kind: u32) {
        self.core.scene3d_pixels(scene, tex, rgba, width, height, kind);
    }

    pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], width: u32, height: u32) {
        self.core.scene3d_env(scene, id, half, width, height);
    }

    pub fn prepare3d(&mut self, words: &[u32]) -> Result<(), String> {
        self.core.prepare3d(words)
    }

    /// Compiles what is going to be drawn in 3D, as `prepare3d` was told.
    pub fn compile3d(&self) {
        self.core.unprepared3d().inspect(|s| s.compile());
    }

    pub fn scene3d_skipped(&self, id: u32) -> Vec<String> {
        self.core.scene3d_skipped(id)
    }

    pub fn free_image(&mut self, id: u32) {
        self.core.free_image(id);
    }

    pub fn measure_text(&mut self, text: &str, size: f32, family: &str, weight: f32, letter_spacing: f32, slant: u32) -> Vec<f32> {
        self.core.measure_text(text, size, family, weight, letter_spacing, slant)
    }

    pub fn text_block_layout(&mut self, id: u32) -> Vec<f32> {
        self.core.text_block_layout(id)
    }

    pub fn set_options(&mut self, linear: bool, dither: bool) {
        self.core.set_options(linear, dither);
    }

    /// Whether `render_into` keeps what stays the same from one frame to the next (`keep.rs`). Off by default.
    pub fn set_keep(&mut self, on: bool) {
        self.core.set_keep(on);
    }

    /// Validates and adds user program `id`; returns whether it compiled.
    /// Native pipelines are built synchronously by `shader_build`.
    pub fn shader_add(&mut self, id: u32, kind: u32, source: &str) -> bool {
        self.core.shader_add(id, kind, source).is_ok()
    }

    /// [`Self::shader_add`] returning the WASM `shader_add`'s JSON report.
    pub fn shader_add_report(&mut self, id: u32, kind: u32, source: &str) -> String {
        crate::user_shader::report_json(self.core.shader_add(id, kind, source).as_ref().map(|s| &s.compiled))
    }

    /// An `Err` says why the GPU refused the program; it then draws nothing.
    pub fn shader_build(&mut self, id: u32) -> Result<(), String> {
        self.core.shader_build(id)
    }

    /// The GPU error raised since the last call, if any: a frame drawn over one is not to be trusted.
    pub fn check(&self) -> Result<(), String> {
        match self.core.gpu.fault.lock().ok().and_then(|mut f| f.take()) {
            Some(e) => Err(format!("gpu: {e}")),
            None => Ok(()),
        }
    }

    pub fn shader_remove(&mut self, id: u32) {
        self.core.shader_remove(id);
    }

    /// What scenes could not do since the last call: those told but not drawn yet are drawn now, as a frame would.
    pub fn scene3d_issues(&mut self) -> Vec<String> {
        if self.core.gpu.waiting3d() {
            self.core.prepare(false);
        }
        self.core.scene3d_issues()
    }

    /// Where the GPU time of 3D scene `id`'s last draw went, pass by pass; empty unless the process runs with
    /// `MS_GPU_TIMERS=1` on an adapter that has timestamp queries.
    pub fn scene3d_times(&self, id: u32) -> Result<Vec<ms_render3d::PassTime>, String> {
        self.core.gpu.scene3d_times(id)
    }

    pub fn shader_formats(&self, kind: u32) -> Vec<String> {
        self.core.shader_formats(kind)
    }

    pub fn invalidate(&mut self) {
        self.core.invalidate();
    }

    /// Starts averaging a frame's samples (see `accum.rs`); false when it cannot at this size.
    pub fn accum_begin(&mut self) -> bool {
        self.core.accum_begin()
    }

    pub fn accum_add(&mut self, shift: [f32; 2]) {
        self.core.accum_add(shift);
    }

    /// What is drawn from now until `accum_begin` or `accum_clear` is the average.
    pub fn accum_end(&mut self) {
        self.core.accum_end();
    }

    pub fn accum_clear(&mut self) {
        self.core.accum_clear();
    }

    /// What 3D scene `id` draws as this subframe: a shift in texels, a lens point, a light point and how much of a light's width the subframe stands for. `of`: 0 for none, 2 for the soft boxes alone.
    pub fn scene3d_sample(&mut self, id: u32, of: u32, jitter: [f32; 2], lens: [f32; 2], light: [f32; 2], part: f32) {
        self.core.scene3d_sample(id, ms_render3d::Sample3D { active: of > 0, boxes: of == 2, jitter, lens, light, part });
    }

    /// Marks a material over 3D scene `id` (`Renderer::scene3d_mark` of the WASM build).
    pub fn scene3d_mark(&mut self, id: u32, made: &[u32], entry: u32, color: [f32; 4]) {
        self.core.scene3d_mark(id, made, entry, color);
    }

    /// Draws lines round things of 3D scene `id` (`Renderer::scene3d_outline` of the WASM build).
    pub fn scene3d_outline(&mut self, id: u32, made: &[u32], counts: &[u32], styles: &[f32]) {
        self.core.scene3d_outline(id, made, counts, styles);
    }

    /// Which material of 3D scene `id` is at a point of its image, across and down from 0 to 1, or nearest to it at most `reach` pixels off: the op, which of its materials, which entry.
    pub fn scene3d_at(&mut self, id: u32, u: f32, v: f32, reach: u32) -> Result<Option<[u32; 6]>, String> {
        let Some(picked) = self.core.gpu.scene3d_at(id, u, v, reach, false) else { return Ok(None) };
        let (tx, rx) = std::sync::mpsc::channel();
        picked.buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.wait_gpu()?;
        self.check()?;
        rx.recv().map_err(|e| e.to_string())?.map_err(|e| format!("map failed: {e}"))?;
        let found = picked.read(&picked.buffer.slice(..).get_mapped_range().map_err(|e| format!("map range failed: {e:?}"))?);
        picked.buffer.destroy();
        Ok(found)
    }

    /// Draws the current scene into `view`, an `Rgba8Unorm` texture the size
    /// of this renderer, and submits. `extra` records after the frame in the
    /// same submission (a conversion or copy of the result).
    pub fn render_into(&mut self, view: &wgpu::TextureView, extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>) {
        self.core.prepare(false);
        self.core.encode(view, true, extra);
    }

    /// Blocks until the GPU has finished all submitted work.
    pub fn wait_gpu(&self) -> Result<(), String> {
        self.core.gpu.device.poll(wgpu::PollType::wait_indefinitely()).map(|_| ()).map_err(|e| format!("poll: {e}"))
    }

    /// The current scene as RGBA8 pixels (row-major, tightly packed), blocking
    /// until the GPU has drawn it.
    pub fn read_pixels(&mut self) -> Result<Vec<u8>, String> {
        let rb = self.core.readback();
        let (tx, rx) = std::sync::mpsc::channel();
        rb.buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.core.gpu.device.poll(wgpu::PollType::wait_indefinitely()).map_err(|e| format!("poll: {e}"))?;
        self.check()?;
        let mapped = rx.recv().map_err(|e| e.to_string())?;
        rb.texture.destroy();
        let packed = match mapped {
            Ok(()) => rb.buffer.slice(..).get_mapped_range().map(|data| rb.pack(&data)).map_err(|e| format!("map range failed: {e:?}")),
            Err(e) => Err(format!("map failed: {e}")),
        };
        if packed.is_ok() {
            rb.buffer.unmap();
        }
        rb.buffer.destroy();
        packed
    }
}

/// Drops the shared device and its pipelines. Call after the last renderer is
/// dropped and before the process exits: left to thread-local teardown, the
/// device outlives the driver's DLLs and the process faults on exit.
pub fn release_device() {
    gpu::forget_shared_device();
    ms_render3d::kept::sweep();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::OP_VIEWPORT;

    /// Needs a GPU adapter; skipped (with a note) on a machine without one.
    #[test]
    fn reads_back_the_cleared_frame() {
        let mut r = match pollster::block_on(NativeRenderer::new(8, 4)) {
            Ok(r) => r,
            Err(e) => return eprintln!("skipped, no adapter: {e}"),
        };
        let clear = [1.0f32, 0.0, 0.0, 1.0].map(f32::to_bits);
        r.apply(&[OP_VIEWPORT, 8, 4, 1.0f32.to_bits(), clear[0], clear[1], clear[2], clear[3]]).unwrap();
        let px = r.read_pixels().unwrap();
        assert_eq!(px.len(), 8 * 4 * 4);
        assert!(px.chunks_exact(4).all(|p| p == [255, 0, 0, 255]), "{:?}", &px[..8]);
        drop(r);
        release_device();
    }

    /// Needs a GPU adapter, as above. The first renderer lives on, as a host's does that has yet to learn of the loss.
    #[test]
    fn a_lost_device_leaves_nothing_to_the_next() {
        let draws = |r: &mut NativeRenderer| {
            let clear = [0.0f32, 1.0, 0.0, 1.0].map(f32::to_bits);
            r.apply(&[OP_VIEWPORT, 8, 4, 1.0f32.to_bits(), clear[0], clear[1], clear[2], clear[3]]).unwrap();
            r.read_pixels().unwrap()
        };
        let mut old = match pollster::block_on(NativeRenderer::new(8, 4)) {
            Ok(r) => r,
            Err(e) => return eprintln!("skipped, no adapter: {e}"),
        };
        draws(&mut old);
        let was = std::ptr::from_ref(old.core.gpu.shared3d());
        old.device().destroy();
        let _ = old.device().poll(wgpu::PollType::wait_indefinitely());
        let mut new = pollster::block_on(NativeRenderer::new(8, 4)).unwrap();
        assert!(!std::ptr::eq(was, new.core.gpu.shared3d()));
        assert!(draws(&mut new).chunks_exact(4).all(|p| p == [0, 255, 0, 255]));
        assert!(!std::ptr::eq(new.core.gpu.shared3d(), old.core.gpu.shared3d()));
        drop((old, new));
        release_device();
    }
}
