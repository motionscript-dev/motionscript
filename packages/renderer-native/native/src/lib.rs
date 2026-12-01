//! The renderer as a Node addon. `NativeRenderer` is `ms-renderer`'s native
//! front end; `MsText` and `validateShader` are the calls the page gets from
//! the WASM build; the image functions stand in for the browser's decoders and
//! canvas encoders. `packages/renderer-native/index.js` adapts this to the WASM
//! `Renderer`'s surface. Every call runs on the JS thread: the GPU device is
//! held per thread.

use std::io::Cursor;

use napi::bindgen_prelude::*;
use napi_derive::napi;

fn err(e: impl std::fmt::Display) -> Error {
    Error::from_reason(e.to_string())
}

#[napi(js_name = "NativeRenderer")]
pub struct Renderer {
    inner: Option<ms_renderer::native::NativeRenderer>,
}

#[napi]
impl Renderer {
    /// A renderer `width`×`height` px on the shared native device.
    #[napi(factory)]
    pub fn create(width: u32, height: u32) -> Result<Renderer> {
        let inner = ms_renderer::native::block_on(ms_renderer::native::NativeRenderer::new(width, height)).map_err(err)?;
        Ok(Renderer { inner: Some(inner) })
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
    pub fn set_surface(&mut self, id: u32, root: u32, width: u32, height: u32) -> Result<()> {
        self.r_mut()?.set_surface(id, root, width, height);
        Ok(())
    }

    #[napi]
    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, srgb: bool) -> Result<()> {
        self.r_mut()?.scene3d_bind(scene, tex, image, srgb);
        Ok(())
    }

    #[napi]
    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], width: u32, height: u32, srgb: bool) -> Result<()> {
        self.r_mut()?.scene3d_pixels(scene, tex, rgba, width, height, srgb);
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

    /// Validates and adds user program `id`; the report `validateShader` returns, as JSON.
    #[napi]
    pub fn shader_add(&mut self, id: u32, kind: u32, source: String) -> Result<String> {
        Ok(self.r_mut()?.shader_add_report(id, kind, &source))
    }

    #[napi]
    pub fn shader_build(&mut self, id: u32) -> Result<()> {
        self.r_mut()?.shader_build(id);
        Ok(())
    }

    #[napi]
    pub fn shader_remove(&mut self, id: u32) -> Result<()> {
        self.r_mut()?.shader_remove(id);
        Ok(())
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
    /// them, blocking until the GPU has drawn it. `downsample` (default 1)
    /// averages each block of that many pixels square on the GPU first, so a
    /// supersampled frame comes back at its output size; the size must be a
    /// whole multiple of it.
    #[napi]
    pub fn read_pixels(&mut self, downsample: Option<u32>) -> Result<Buffer> {
        Ok(self.r_mut()?.read_pixels_scaled(downsample.unwrap_or(1)).map_err(err)?.into())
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
    pub fn text_on_path(&mut self, text: String, runs: &[f32], families: String, line_height: f64, align: u32, points: &[f32]) -> Vec<f64> {
        to_f64(self.inner.text_on_path(&text, runs, &families, line_height as f32, align, points))
    }
}

/// Validates a user shader without a device (`kind` 0 = fill, 1 = effect); the WASM `validate_shader`'s JSON.
#[napi]
pub fn validate_shader(kind: u32, source: String) -> String {
    ms_renderer::user_shader::report_json(&ms_renderer::user_shader::compile(kind, &source))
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
