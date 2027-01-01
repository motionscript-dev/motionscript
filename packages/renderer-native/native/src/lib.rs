//! The renderer as a Node addon. `NativeRenderer` is `ms-renderer`'s native
//! front end; `MsText` and `validateShader` are the calls the page gets from
//! the WASM build; the image functions stand in for the browser's decoders and
//! canvas encoders. `packages/renderer-native/index.js` adapts this to the WASM
//! `Renderer`'s surface. Every call runs on the JS thread: the GPU device is
//! held per thread.

mod export;

use std::io::Cursor;
use std::path::PathBuf;

use napi::bindgen_prelude::*;
use napi_derive::napi;

fn err(e: impl std::fmt::Display) -> Error {
    Error::from_reason(e.to_string())
}

#[napi(js_name = "NativeRenderer")]
pub struct Renderer {
    inner: Option<ms_renderer::native::NativeRenderer>,
    /// The video export this renderer's frames go to, between `export_begin` and `export_finish`.
    export: Option<export::VideoExport>,
}

/// What `export_begin` encodes: the output size and rate, the codec, container and bitrate, the ffmpeg to run and
/// where the file goes.
#[napi(object)]
pub struct VideoExportOptions {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// `avc`, `hevc`, `av1` or `vp9`.
    pub codec: String,
    /// `mp4` or `webm`.
    pub container: String,
    pub bitrate: u32,
    /// Seconds between key frames.
    pub key_frame_interval: f64,
    pub ffmpeg: String,
    /// An ffmpeg encoder by name; else the best that opens on this GPU, hardware first unless `prefer_software`.
    pub encoder: Option<String>,
    pub prefer_software: Option<bool>,
    /// Keep what is see-through: `vp9` in `webm` only.
    pub transparent: Option<bool>,
    /// NVENC encoders taking GOPs in turn: two by default on the GPU-memory route, one through ffmpeg.
    pub lanes: Option<u32>,
    /// Allow NVENC to encode frames where they lie in GPU memory (NVIDIA under Vulkan, Windows and Linux); default true.
    pub direct: Option<bool>,
    /// The finished file.
    pub out: String,
}

/// The mixed soundtrack `export_finish` muxes: interleaved little-endian f32.
#[napi(object)]
pub struct VideoExportAudio {
    pub sample_rate: u32,
    pub channels: u32,
    pub pcm: Buffer,
    pub bitrate: u32,
}

/// One GPU pass of a 3D scene, in milliseconds from the scene's first. Passes may overlap.
#[napi(object)]
pub struct PassTime {
    pub pass: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

#[napi(object)]
pub struct VideoEncoderChoice {
    /// The encoder an export would use, or `None` when none opens.
    pub encoder: Option<String>,
    /// Whether it is a GPU or media-engine encoder rather than the CPU's.
    pub hardware: bool,
    /// Every candidate in preference order, and whether it opens here.
    pub candidates: Vec<VideoEncoderCandidate>,
}

#[napi(object)]
pub struct VideoEncoderCandidate {
    pub name: String,
    pub works: bool,
}

#[napi]
impl Renderer {
    /// A renderer `width`×`height` px on the shared native device.
    #[napi(factory)]
    pub fn create(width: u32, height: u32) -> Result<Renderer> {
        let inner = ms_renderer::native::block_on(ms_renderer::native::NativeRenderer::new(width, height)).map_err(err)?;
        Ok(Renderer { inner: Some(inner), export: None })
    }

    /// Names of the built-in effects, in `OP_EFFECTS` index order.
    #[napi]
    pub fn effect_names() -> Vec<String> {
        ms_renderer::native::NativeRenderer::effect_names().into_iter().map(String::from).collect()
    }

    /// Drops the shared device. Call once every renderer is gone.
    #[napi]
    pub fn release_device() {
        ms_renderer::native::release_device();
    }

    /// Clusters that came with a model file, by the key of the mesh they are of, or that they are gone with it.
    #[napi(js_name = "keepClusters3D")]
    pub fn keep_clusters3d(&mut self, key: String, list: Option<Uint32Array>) -> Result<()> {
        self.r_mut()?.keep_clusters3d(&key, list.map(|l| std::rc::Rc::new(l) as _));
        Ok(())
    }

    #[napi]
    pub fn adapter_info(&self) -> Result<String> {
        Ok(self.r()?.adapter_info().to_string())
    }

    #[napi]
    pub fn apply(&mut self, words: &[u32]) -> Result<()> {
        self.r_mut()?.apply(words).map_err(err)
    }

    #[napi]
    pub fn resize(&mut self, width: u32, height: u32) -> Result<()> {
        self.r_mut()?.resize(width, height);
        Ok(())
    }

    #[napi]
    pub fn register_font(&mut self, bytes: &[u8], family: String) -> Result<i32> {
        Ok(self.r_mut()?.register_font(bytes, &family))
    }

    /// Image `id` from premultiplied, sRGB-encoded RGBA8 rows.
    #[napi]
    pub fn upload_rgba(&mut self, id: u32, width: u32, height: u32, rgba: &[u8], mipmaps: bool) -> Result<()> {
        self.r_mut()?.upload_rgba(id, width, height, rgba, mipmaps).map_err(err)
    }

    #[napi]
    pub fn set_scene3d(&mut self, id: u32, width: u32, height: u32, words: &[u32]) -> Result<()> {
        self.r_mut()?.set_scene3d(id, width, height, words).map_err(err)
    }

    #[napi]
    pub fn prepare3d(&mut self, words: &[u32]) -> Result<()> {
        self.r_mut()?.prepare3d(words).map_err(err)
    }

    /// Compiles what `prepare3d` was told of, ahead of the frames that draw it.
    #[napi]
    pub fn compile3d(&self) -> Result<()> {
        self.r()?.compile3d();
        Ok(())
    }

    #[napi]
    pub fn set_surface(&mut self, id: u32, root: u32, width: u32, height: u32) -> Result<()> {
        self.r_mut()?.set_surface(id, root, width, height);
        Ok(())
    }

    #[napi]
    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) -> Result<()> {
        self.r_mut()?.scene3d_bind(scene, tex, image, kind);
        Ok(())
    }

    #[napi]
    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, kind: u32) -> Result<()> {
        self.r_mut()?.scene3d_pixels(scene, tex, rgba, width, height, kind);
        Ok(())
    }

    #[napi]
    pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], width: u32, height: u32) -> Result<()> {
        self.r_mut()?.scene3d_env(scene, id, half, width, height);
        Ok(())
    }

    /// What 3D scene `id` draws as this subframe: a shift in texels, a lens point, a light point and how much of a light's width the subframe stands for. `of`: 0 for none, 2 for the soft boxes alone.
    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn scene3d_sample(&mut self, id: u32, of: u32, jx: f64, jy: f64, lx: f64, ly: f64, gx: f64, gy: f64, part: f64) -> Result<()> {
        let f = |v: f64| v as f32;
        self.r_mut()?.scene3d_sample(id, of, [f(jx), f(jy)], [f(lx), f(ly)], [f(gx), f(gy)], f(part));
        Ok(())
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn scene3d_mark(&mut self, id: u32, made: Uint32Array, entry: u32, r: f64, g: f64, b: f64, a: f64) -> Result<()> {
        self.r_mut()?.scene3d_mark(id, &made, entry, [r, g, b, a].map(|v| v as f32));
        Ok(())
    }

    #[napi]
    pub fn scene3d_outline(&mut self, id: u32, made: Uint32Array, counts: Uint32Array, styles: Float32Array) -> Result<()> {
        self.r_mut()?.scene3d_outline(id, &made, &counts, &styles);
        Ok(())
    }

    /// As the WASM `scene3d_at`, at once.
    #[napi]
    pub fn scene3d_at(&mut self, id: u32, u: f64, v: f64, reach: u32) -> Result<Option<Uint32Array>> {
        Ok(self.r_mut()?.scene3d_at(id, u as f32, v as f32, reach).map_err(err)?.map(|f| Uint32Array::new(f.to_vec())))
    }

    /// Starts averaging a frame's samples; false when this size's sum does not fit in one GPU buffer.
    #[napi]
    pub fn accum_begin(&mut self) -> Result<bool> {
        Ok(self.r_mut()?.accum_begin())
    }

    /// Adds the scene as synced to the average, which this sample moved `x` right and `y` down.
    #[napi]
    pub fn accum_add(&mut self, x: f64, y: f64) -> Result<()> {
        self.r_mut()?.accum_add([x as f32, y as f32]);
        Ok(())
    }

    /// What is drawn (and read back) from now until `accum_begin` or `accum_clear` is the average.
    #[napi]
    pub fn accum_end(&mut self) -> Result<()> {
        self.r_mut()?.accum_end();
        Ok(())
    }

    #[napi]
    pub fn accum_clear(&mut self) -> Result<()> {
        self.r_mut()?.accum_clear();
        Ok(())
    }

    #[napi]
    pub fn scene3d_skipped(&self, id: u32) -> Result<Vec<String>> {
        Ok(self.r()?.scene3d_skipped(id))
    }

    #[napi]
    pub fn free_image(&mut self, id: u32) -> Result<()> {
        self.r_mut()?.free_image(id);
        Ok(())
    }

    #[napi]
    pub fn measure_text(&mut self, text: String, size: f64, family: String, weight: f64, letter_spacing: f64, slant: u32) -> Result<Vec<f64>> {
        Ok(to_f64(self.r_mut()?.measure_text(&text, size as f32, &family, weight as f32, letter_spacing as f32, slant)))
    }

    #[napi]
    pub fn text_block_layout(&mut self, id: u32) -> Result<Vec<f64>> {
        Ok(to_f64(self.r_mut()?.text_block_layout(id)))
    }

    #[napi]
    pub fn set_options(&mut self, linear: bool, dither: bool) -> Result<()> {
        self.r_mut()?.set_options(linear, dither);
        Ok(())
    }

    #[napi]
    pub fn set_oversample(&mut self, n: u32) -> Result<()> {
        self.r_mut()?.set_oversample(n);
        Ok(())
    }

    /// Validates and adds user program `id`; the report `validateShader` returns, as JSON.
    #[napi]
    pub fn shader_add(&mut self, id: u32, kind: u32, source: String) -> Result<String> {
        Ok(self.r_mut()?.shader_add_report(id, kind, &source))
    }

    #[napi]
    pub fn shader_build(&mut self, id: u32) -> Result<()> {
        self.r_mut()?.shader_build(id).map_err(err)
    }

    #[napi]
    pub fn shader_remove(&mut self, id: u32) -> Result<()> {
        self.r_mut()?.shader_remove(id);
        Ok(())
    }

    #[napi]
    pub fn scene3d_issues(&mut self) -> Result<Vec<String>> {
        Ok(self.r_mut()?.scene3d_issues())
    }

    /// Where the GPU time of 3D scene `id`'s last draw went (`MS_GPU_TIMERS=1`); empty where it can't be timed.
    #[napi(js_name = "scene3DTimes")]
    pub fn scene3d_times(&self, id: u32) -> Result<Vec<PassTime>> {
        let times = self.r()?.scene3d_times(id).map_err(err)?;
        Ok(times.into_iter().map(|t| PassTime { pass: t.label, start_ms: t.start, end_ms: t.end }).collect())
    }

    #[napi]
    pub fn shader_formats(&self, kind: u32) -> Result<Vec<String>> {
        Ok(self.r()?.shader_formats(kind))
    }

    #[napi]
    pub fn invalidate(&mut self) -> Result<()> {
        self.r_mut()?.invalidate();
        Ok(())
    }

    /// The current scene as RGBA8 rows, as the WASM `read_pixels` resolves
    /// them, blocking until the GPU has drawn it.
    #[napi]
    pub fn read_pixels(&mut self) -> Result<Buffer> {
        Ok(self.r_mut()?.read_pixels().map_err(err)?.into())
    }

    /// Starts a video export of this renderer's frames (see `export/mod.rs`); the renderer's size must be a whole
    /// multiple of the output's. Returns the encoder chosen. An error starting `[no-encoder]` means this ffmpeg has
    /// none for the codec that runs here.
    #[napi]
    pub fn export_begin(&mut self, options: VideoExportOptions) -> Result<String> {
        if let Some(previous) = self.export.take() {
            previous.abort();
        }
        let codec = export::encode::Codec::from_name(&options.codec).map_err(err)?;
        let fps_milli = (options.fps * 1000.0).round() as u32;
        let opts = export::Options {
            width: options.width,
            height: options.height,
            fps_milli,
            codec,
            container: export::encode::Container::from_name(&options.container).map_err(err)?,
            bitrate: options.bitrate,
            gop: (options.fps * options.key_frame_interval).round().max(1.0) as u32,
            ffmpeg: PathBuf::from(options.ffmpeg),
            encoder: options.encoder,
            prefer_software: options.prefer_software.unwrap_or(false),
            transparent: options.transparent.unwrap_or(false),
            lanes: options.lanes.map(|n| n.max(1) as usize),
            direct: options.direct.unwrap_or(true),
            out: PathBuf::from(options.out),
        };
        let started = export::VideoExport::begin(self.r()?, opts).map_err(err)?;
        let name = started.encoder_name.clone();
        self.export = Some(started);
        Ok(name)
    }

    /// Draws the current scene into the export and queues it for the encoder.
    #[napi]
    pub fn export_frame(&mut self) -> Result<()> {
        let r = self.inner.as_mut().ok_or_else(|| err("the renderer was freed"))?;
        let export = self.export.as_mut().ok_or_else(|| err("export_frame before export_begin"))?;
        export.frame(r).map_err(err)
    }

    /// Waits for the encoder and writes the file, muxing `audio` when given.
    #[napi]
    pub fn export_finish(&mut self, audio: Option<VideoExportAudio>) -> Result<()> {
        let export = self.export.take().ok_or_else(|| err("export_finish before export_begin"))?;
        let bitrate = audio.as_ref().map_or(0, |a| a.bitrate);
        let pcm = audio.as_ref().map(|a| (a.sample_rate, a.channels, a.pcm.as_ref()));
        export.finish(pcm, bitrate).map_err(err)
    }

    /// Stops an export in progress and removes what it wrote.
    #[napi]
    pub fn export_abort(&mut self) {
        if let Some(export) = self.export.take() {
            export.abort();
        }
    }

    /// The encoder a video export of `codec` would use with this ffmpeg on this renderer's GPU, and every candidate
    /// it tried; probed once per process.
    #[napi]
    pub fn video_encoder(&self, ffmpeg: String, codec: String, prefer_software: Option<bool>) -> Result<VideoEncoderChoice> {
        let codec = export::encode::Codec::from_name(&codec).map_err(err)?;
        let tried = export::encode::probe(&PathBuf::from(ffmpeg), self.r()?.adapter_vendor(), codec, prefer_software.unwrap_or(false));
        let encoder = tried.iter().find(|(_, ok)| *ok).map(|(n, _)| n.clone());
        let hardware = encoder.as_deref().is_some_and(|e| export::encode::Family::of(e) != export::encode::Family::Software);
        Ok(VideoEncoderChoice {
            encoder,
            hardware,
            candidates: tried.into_iter().map(|(name, works)| VideoEncoderCandidate { name, works }).collect(),
        })
    }

    /// Blocks until the GPU has finished all submitted work.
    #[napi]
    pub fn wait_gpu(&self) -> Result<()> {
        self.r()?.wait_gpu().map_err(err)
    }

    #[napi]
    pub fn stats(&self) -> Result<Vec<f64>> {
        Ok(self.r()?.stats())
    }
    /// Drops the renderer's GPU resources now; any later call throws.
    #[napi]
    pub fn free(&mut self) {
        if let Some(export) = self.export.take() {
            export.abort();
        }
        self.inner = None;
    }

    fn r(&self) -> Result<&ms_renderer::native::NativeRenderer> {
        self.inner.as_ref().ok_or_else(|| err("the renderer was freed"))
    }

    fn r_mut(&mut self) -> Result<&mut ms_renderer::native::NativeRenderer> {
        self.inner.as_mut().ok_or_else(|| err("the renderer was freed"))
    }
}

fn to_f64(v: Vec<f32>) -> Vec<f64> {
    v.into_iter().map(f64::from).collect()
}

/// The page's `MsText`, with the same arguments and flat results.
#[napi(js_name = "MsText")]
pub struct Text {
    inner: ms_text::flat::FlatText,
}

#[napi]
impl Text {
    #[napi(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Text {
        Text { inner: ms_text::flat::FlatText::new() }
    }

    #[napi]
    pub fn register_font(&mut self, bytes: &[u8], family: String) -> i32 {
        self.inner.register_font(bytes, &family)
    }

    #[napi]
    pub fn set_family_fallbacks(&mut self, family: String, ids: &[u32]) {
        self.inner.set_family_fallbacks(&family, ids);
    }

    #[napi]
    pub fn set_default_fallbacks(&mut self, ids: &[u32]) {
        self.inner.set_default_fallbacks(ids);
    }

    #[napi]
    pub fn measure_text(&mut self, text: String, size: f64, family: String, weight: f64, letter_spacing: f64, slant: u32) -> Vec<f64> {
        to_f64(self.inner.measure_text(&text, size as f32, &family, weight as f32, letter_spacing as f32, slant))
    }

    #[napi]
    pub fn layout(&mut self, text: String, runs: &[f32], families: String, line_height: f64, align: u32, max_width: f64, box_width: f64) -> Vec<f64> {
        to_f64(self.inner.layout(&text, runs, &families, line_height as f32, align, max_width as f32, box_width as f32))
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn text_block(
        &mut self,
        text: String,
        runs: &[f32],
        families: String,
        font_size: f64,
        min_font_size: f64,
        line_height: f64,
        align: u32,
        valign: u32,
        wrap: bool,
        width: f64,
        height: f64,
    ) -> Vec<f64> {
        to_f64(self.inner.text_block(
            &text,
            runs,
            &families,
            font_size as f32,
            min_font_size as f32,
            line_height as f32,
            align,
            valign,
            wrap,
            width as f32,
            height as f32,
        ))
    }

    #[napi]
    pub fn glyph_path(&mut self, font: u32, glyph: u32, size: f64, weight: f64) -> Vec<f64> {
        to_f64(self.inner.glyph_path(font, glyph, size as f32, weight as f32))
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn text_outlines(
        &mut self,
        text: String,
        runs: &[f32],
        families: String,
        font_size: f64,
        min_font_size: f64,
        line_height: f64,
        align: u32,
        valign: u32,
        wrap: bool,
        width: f64,
        height: f64,
        decorations: &[u8],
        path: &[f32],
        letters: &[f32],
    ) -> Vec<f64> {
        to_f64(self.inner.text_outlines(
            &text, runs, &families, font_size as f32, min_font_size as f32, line_height as f32, align, valign, wrap, width as f32, height as f32, decorations, path, letters,
        ))
    }

    #[napi]
    pub fn text_on_path(&mut self, text: String, runs: &[f32], families: String, line_height: f64, align: u32, points: &[f32]) -> Vec<f64> {
        to_f64(self.inner.text_on_path(&text, runs, &families, line_height as f32, align, points))
    }
}

/// The WASM `merge_rings`.
#[napi]
pub fn merge_rings(points: &[f32], counts: &[u32]) -> Vec<f64> {
    to_f64(ms_renderer::merged_rings(points, counts))
}

/// What the modeler made of a recipe: no buffers where `told` has issues.
#[napi(object)]
pub struct Solid {
    pub positions: Float32Array,
    pub normals: Float32Array,
    pub uvs: Float32Array,
    pub indices: Uint32Array,
    /// Start, count and part of each run of indices.
    pub groups: Uint32Array,
    /// JSON, as the modeler's WASM file says it.
    pub told: String,
}

#[napi]
pub fn build_solid(recipe: String) -> Solid {
    let built = ms_model::build_kept(&recipe);
    let told = ms_model::told(&built);
    let mesh = built.map(|b| b.mesh).unwrap_or_default();
    Solid {
        positions: Float32Array::new(mesh.positions.into_flattened()),
        normals: Float32Array::new(mesh.normals.into_flattened()),
        uvs: Float32Array::new(mesh.uvs.into_flattened()),
        indices: Uint32Array::new(mesh.indices),
        groups: Uint32Array::new(mesh.groups.iter().flat_map(|g| [g.start, g.count, g.part]).collect()),
        told,
    }
}

/// How a mesh's UVs lie on it, four numbers a vertex: metres in a unit of u and of v, and how far each goes around once
/// where it closes (0 where it doesn't). `unit`: how long a unit along each of its axes is.
#[napi]
pub fn measure_uvs(positions: &[f32], normals: &[f32], uvs: &[f32], indices: &[u32], unit: Vec<f64>) -> Float32Array {
    let mut m = ms_render3d::geometry::MeshData {
        positions: positions.as_chunks().0.to_vec(),
        normals: normals.as_chunks().0.to_vec(),
        uvs: uvs.as_chunks().0.to_vec(),
        indices: Some(indices.to_vec()),
        ..Default::default()
    };
    m.sound();
    let axis = |i: usize| unit.get(i).map_or(1.0, |v| *v as f32);
    let laid = ms_render3d::charts::measure(&m, [axis(0), axis(1), axis(2)].into());
    Float32Array::new(laid.verts.iter().flat_map(|v| [v.scale[0], v.scale[1], v.turn[0], v.turn[1]]).collect())
}

/// Validates a user shader without a device (`kind` 0 = fill, 1 = effect, 11 = brush); the WASM `validate_shader`'s JSON.
#[napi]
pub fn validate_shader(kind: u32, source: String) -> String {
    ms_renderer::user_shader::report_json(ms_renderer::user_shader::compile(kind, &source).as_ref())
}

/// Decoded pixels: premultiplied, sRGB-encoded RGBA8 rows, as `NativeRenderer.uploadRgba` takes them.
#[napi(object)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub data: Buffer,
}

/// Straight → premultiplied alpha on sRGB-encoded bytes, as the browser's image copy does.
fn premultiply(px: &mut [u8]) {
    for p in px.chunks_exact_mut(4) {
        let a = p[3] as u32;
        if a == 255 {
            continue;
        }
        for c in &mut p[..3] {
            *c = ((*c as u32 * a + 127) / 255) as u8;
        }
    }
}

/// A PNG, JPEG, WebP or GIF (its first frame), with EXIF orientation applied.
#[napi]
pub fn decode_image(bytes: &[u8]) -> Result<Pixels> {
    use image::ImageDecoder;
    let reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(err)?;
    let mut decoder = reader.into_decoder().map_err(err)?;
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(decoder).map_err(err)?;
    img.apply_orientation(orientation);
    let rgba = img.into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut data = rgba.into_raw();
    premultiply(&mut data);
    Ok(Pixels { width, height, data: data.into() })
}

/// An SVG drawn at `width`×`height` px (stretched, as `drawImage` does), or
/// at its own size rounded up when either is missing. Text in the SVG is not
/// drawn: the addon carries no fonts of its own.
#[napi]
pub fn rasterize_svg(bytes: &[u8], width: Option<u32>, height: Option<u32>) -> Result<Pixels> {
    let tree = resvg::usvg::Tree::from_data(bytes, &resvg::usvg::Options::default()).map_err(err)?;
    let size = tree.size();
    let (w, h) = match (width, height) {
        (Some(w), Some(h)) => (w.max(1), h.max(1)),
        _ => (size.width().ceil().max(1.0) as u32, size.height().ceil().max(1.0) as u32),
    };
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h).ok_or_else(|| err("rasterize_svg: size too large"))?;
    let transform = resvg::tiny_skia::Transform::from_scale(w as f32 / size.width(), h as f32 / size.height());
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    Ok(Pixels { width: w, height: h, data: pixmap.take().into() })
}

fn rgba_image(rgba: &[u8], width: u32, height: u32) -> Result<image::RgbaImage> {
    image::RgbaImage::from_raw(width, height, rgba.to_vec()).ok_or_else(|| err(format!("{} bytes for {width}x{height}", rgba.len())))
}

/// Straight-alpha RGBA8 rows as a PNG.
#[napi]
pub fn encode_png(rgba: &[u8], width: u32, height: u32) -> Result<Buffer> {
    let mut out = Vec::new();
    rgba_image(rgba, width, height)?.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).map_err(err)?;
    Ok(out.into())
}

/// RGBA8 rows as a JPEG (alpha dropped), `quality` 1–100.
#[napi]
pub fn encode_jpeg(rgba: &[u8], width: u32, height: u32, quality: u8) -> Result<Buffer> {
    let rgb = image::DynamicImage::ImageRgba8(rgba_image(rgba, width, height)?).into_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality.clamp(1, 100)).encode_image(&rgb).map_err(err)?;
    Ok(out.into())
}

/// Premultiplied RGBA8 rows resized to `width`×`height` (Lanczos3), as the
/// browser's high-quality `createImageBitmap` resize does for an oversized image.
#[napi]
pub fn resize_image(rgba: &[u8], from_width: u32, from_height: u32, width: u32, height: u32) -> Result<Pixels> {
    let src = rgba_image(rgba, from_width, from_height)?;
    let out = image::imageops::resize(&src, width.max(1), height.max(1), image::imageops::FilterType::Lanczos3);
    Ok(Pixels { width: out.width(), height: out.height(), data: out.into_raw().into() })
}

/// What a model file keeps of one large mesh.
#[napi(object)]
pub struct MeshClusters {
    pub key: String,
    pub list: Uint32Array,
}

/// The clusters of a buffer geometry as the scene stream has it; nothing for one that is always drawn whole, or whose key is among `had`.
#[napi(js_name = "meshClusters3D")]
pub fn mesh_clusters3d(words: &[u32], had: Option<Vec<String>>) -> Option<MeshClusters> {
    let of = ms_render3d::WantedClusters::of(words)?;
    let key = format!("{:016x}", of.key);
    (!had.unwrap_or_default().contains(&key)).then(|| MeshClusters { key, list: Uint32Array::new(of.build()) })
}
