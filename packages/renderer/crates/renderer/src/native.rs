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
    /// The textures and buffer a readback reuses, kept while the size and factor hold.
    readback: Option<ReadbackTargets>,
    /// One box-filter pipeline per downsample factor.
    downsamplers: std::collections::HashMap<u32, wgpu::RenderPipeline>,
}

struct ReadbackTargets {
    width: u32,
    height: u32,
    factor: u32,
    /// What the scene is drawn into, at the renderer's size.
    drawn: wgpu::Texture,
    /// The downsampled frame, the bind group reading `drawn` and the pass; `None` at factor 1.
    small: Option<(wgpu::Texture, wgpu::BindGroup, wgpu::RenderPipeline)>,
    buffer: wgpu::Buffer,
    /// Bytes per buffer row: the frame's, padded to wgpu's 256.
    row: u32,
}

impl NativeRenderer {
    /// Creates a renderer on the shared native device (high-performance adapter).
    pub async fn new(width: u32, height: u32) -> Result<NativeRenderer, String> {
        Ok(NativeRenderer {
            core: CoreRenderer::new(gpu::Gpu::new_offscreen(width, height).await?),
            readback: None,
            downsamplers: Default::default(),
        })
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

    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, srgb: bool) {
        self.core.scene3d_bind(scene, tex, image, srgb);
    }

    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, srgb: bool) {
        self.core.scene3d_pixels(scene, tex, rgba, width, height, srgb);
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

    /// Validates and adds user program `id`; returns whether it compiled.
    /// Native pipelines are built synchronously by `shader_build`.
    pub fn shader_add(&mut self, id: u32, kind: u32, source: &str) -> bool {
        self.core.shader_add(id, kind, source).is_ok()
    }

    /// [`Self::shader_add`] returning the WASM `shader_add`'s JSON report.
    pub fn shader_add_report(&mut self, id: u32, kind: u32, source: &str) -> String {
        crate::user_shader::report_json(&self.core.shader_add(id, kind, source))
    }

    pub fn shader_build(&mut self, id: u32) {
        self.core.shader_build(id);
    }

    pub fn shader_remove(&mut self, id: u32) {
        self.core.shader_remove(id);
    }

    pub fn shader_formats(&self, kind: u32) -> Vec<String> {
        self.core.shader_formats(kind)
    }

    pub fn invalidate(&mut self) {
        self.core.invalidate();
    }

    /// Draws the current scene into `view`, an `Rgba8Unorm` texture the size
    /// of this renderer, and submits. `extra` records after the frame in the
    /// same submission (a conversion or copy of the result).
    pub fn render_into(&mut self, view: &wgpu::TextureView, extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>) {
        self.core.prepare();
        self.core.encode(view, true, extra);
    }

    /// Blocks until the GPU has finished all submitted work.
    pub fn wait_gpu(&self) -> Result<(), String> {
        self.core.gpu.device.poll(wgpu::PollType::wait_indefinitely()).map(|_| ()).map_err(|e| format!("poll: {e}"))
    }

    /// The current scene drawn at this renderer's size and averaged down by
    /// `factor` in each axis on the GPU (each output pixel the mean of a
    /// `factor`×`factor` block of the encoded, premultiplied bytes, as ffmpeg's
    /// `area` scaler takes them), as RGBA8 rows, blocking until it arrives. A
    /// supersampled export reads a quarter of the bytes this way and its encoder
    /// skips the resize. The size must be a whole multiple of `factor`.
    pub fn read_pixels_scaled(&mut self, factor: u32) -> Result<Vec<u8>, String> {
        let (w, h) = self.core.gpu.size();
        if factor == 0 || w % factor != 0 || h % factor != 0 {
            return Err(format!("read_pixels: {w}x{h} is not a whole multiple of {factor}"));
        }
        let (out_w, out_h) = (w / factor, h / factor);
        let (row, buffer, drawn_view, copy_from, pass) = {
            let t = self.readback_targets(w, h, factor);
            let copy_from = t.small.as_ref().map_or_else(|| t.drawn.clone(), |(small, _, _)| small.clone());
            let pass = t.small.as_ref().map(|(small, group, pipeline)| (small.create_view(&Default::default()), group.clone(), pipeline.clone()));
            (t.row, t.buffer.clone(), t.drawn.create_view(&Default::default()), copy_from, pass)
        };
        let b2 = buffer.clone();
        self.core.render_for_readback(
            &drawn_view,
            Box::new(move |enc: &mut wgpu::CommandEncoder| {
                if let Some((view, group, pipeline)) = pass {
                    let mut rp = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                        label: Some("downsample"),
                        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                            view: &view,
                            depth_slice: None,
                            resolve_target: None,
                            ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                        })],
                        depth_stencil_attachment: None,
                        timestamp_writes: None,
                        occlusion_query_set: None,
                        multiview_mask: None,
                    });
                    rp.set_pipeline(&pipeline);
                    rp.set_bind_group(0, &group, &[]);
                    rp.draw(0..3, 0..1);
                }
                enc.copy_texture_to_buffer(
                    wgpu::TexelCopyTextureInfo { texture: &copy_from, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
                    wgpu::TexelCopyBufferInfo {
                        buffer: &b2,
                        layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: Some(out_h) },
                    },
                    wgpu::Extent3d { width: out_w, height: out_h, depth_or_array_layers: 1 },
                );
            }),
        );
        let (tx, rx) = std::sync::mpsc::channel();
        buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.core.gpu.device.poll(wgpu::PollType::wait_indefinitely()).map_err(|e| format!("poll: {e}"))?;
        rx.recv().map_err(|e| e.to_string())?.map_err(|e| format!("map failed: {e}"))?;
        let line = (out_w * 4) as usize;
        let pixels = {
            let mapped = buffer.slice(..).get_mapped_range().map_err(|e| format!("map range failed: {e:?}"))?;
            if row as usize == line {
                mapped[..line * out_h as usize].to_vec()
            } else {
                let mut packed = vec![0u8; line * out_h as usize];
                for y in 0..out_h as usize {
                    packed[y * line..(y + 1) * line].copy_from_slice(&mapped[y * row as usize..y * row as usize + line]);
                }
                packed
            }
        };
        buffer.unmap();
        Ok(pixels)
    }

    fn readback_targets(&mut self, width: u32, height: u32, factor: u32) -> &ReadbackTargets {
        let fits = self.readback.as_ref().is_some_and(|t| t.width == width && t.height == height && t.factor == factor);
        if !fits {
            let device = self.core.gpu.device.clone();
            let texture = |label, w, h, usage| {
                device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rgba8Unorm,
                    usage,
                    view_formats: &[],
                })
            };
            let drawn = texture(
                "readback",
                width,
                height,
                wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::TEXTURE_BINDING,
            );
            let small = (factor > 1).then(|| {
                let pipeline = self.downsamplers.entry(factor).or_insert_with(|| downsampler(&device, factor)).clone();
                let small = texture(
                    "readback downsampled",
                    width / factor,
                    height / factor,
                    wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                );
                let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("downsample"),
                    layout: &pipeline.get_bind_group_layout(0),
                    entries: &[wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(&drawn.create_view(&Default::default())),
                    }],
                });
                (small, group, pipeline)
            });
            let row = (width / factor * 4).div_ceil(256) * 256;
            let buffer = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("readback"),
                size: (row * (height / factor)) as u64,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.readback = Some(ReadbackTargets { width, height, factor, drawn, small, buffer, row });
        }
        self.readback.as_ref().expect("set above")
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

/// A pass averaging each `factor`×`factor` block of an `Rgba8Unorm` texture
/// into one pixel of its target: a full-screen triangle whose fragments load
/// their block (no sampler, so no filtering decides the weights).
fn downsampler(device: &wgpu::Device, factor: u32) -> wgpu::RenderPipeline {
    let source = format!(
        "const F: i32 = {factor};
@group(0) @binding(0) var src: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {{
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {{
    let base = vec2i(pos.xy) * F;
    var sum = vec4f(0.0);
    for (var y = 0; y < F; y++) {{
        for (var x = 0; x < F; x++) {{
            sum += textureLoad(src, base + vec2i(x, y), 0);
        }}
    }}
    return sum / f32(F * F);
}}"
    );
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("downsample"), source: wgpu::ShaderSource::Wgsl(source.into()) });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("downsample"),
        layout: None,
        vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
        primitive: wgpu::PrimitiveState::default(),
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        fragment: Some(wgpu::FragmentState {
            module: &module,
            entry_point: Some("fs"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState { format: wgpu::TextureFormat::Rgba8Unorm, blend: None, write_mask: wgpu::ColorWrites::ALL })],
        }),
        multiview_mask: None,
        cache: None,
    })
}

/// Drops the shared device and its pipelines. Call after the last renderer is
/// dropped and before the process exits: left to thread-local teardown, the
/// device outlives the driver's DLLs and the process faults on exit.
pub fn release_device() {
    gpu::forget_shared_device();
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

    /// The scaled path's wiring: factor 1 matches `read_pixels`, factor 2 halves
    /// each axis, and a size that factor does not divide is refused. That the
    /// average is a box mean of a drawn scene is checked from Node
    /// (`renderer-native`'s `gpu.test.ts`).
    #[test]
    fn reads_back_a_frame_averaged_down() {
        let mut r = match pollster::block_on(NativeRenderer::new(4, 2)) {
            Ok(r) => r,
            Err(e) => return eprintln!("skipped, no adapter: {e}"),
        };
        let clear = [0.0f32, 1.0, 0.0, 1.0].map(f32::to_bits);
        r.apply(&[OP_VIEWPORT, 4, 2, 1.0f32.to_bits(), clear[0], clear[1], clear[2], clear[3]]).unwrap();
        let full = r.read_pixels_scaled(1).unwrap();
        assert_eq!(full, r.read_pixels().unwrap());
        let half = r.read_pixels_scaled(2).unwrap();
        assert_eq!(half.len(), 2 * 4);
        assert!(half.chunks_exact(4).all(|p| p == [0, 255, 0, 255]), "{half:?}");
        assert!(r.read_pixels_scaled(3).is_err());
        drop(r);
        release_device();
    }
}
