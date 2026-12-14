//! wasm-bindgen API (feature `wasm`) over [`FlatText`], used by the web
//! parity harness (`web/src/text-parity.ts`) and the renderer's page-side
//! text measurement. The argument and result layouts are documented there.

use crate::flat::FlatText;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct MsText {
    inner: FlatText,
}

#[wasm_bindgen]
impl MsText {
    #[wasm_bindgen(constructor)]
    pub fn new() -> MsText {
        MsText { inner: FlatText::new() }
    }

    /// Registers font bytes under `family`; returns the font id, or -1.
    pub fn register_font(&mut self, bytes: &[u8], family: &str) -> i32 {
        self.inner.register_font(bytes, family)
    }

    pub fn set_family_fallbacks(&mut self, family: &str, ids: &[u32]) {
        self.inner.set_family_fallbacks(family, ids);
    }

    pub fn set_default_fallbacks(&mut self, ids: &[u32]) {
        self.inner.set_default_fallbacks(ids);
    }

    /// `measureText` → `[width, height]`.
    pub fn measure_text(&mut self, text: &str, size: f32, family: &str, weight: f32, letter_spacing: f32, slant: u32) -> Vec<f32> {
        self.inner.measure_text(text, size, family, weight, letter_spacing, slant)
    }

    /// Paragraph layout in paragraph space; see [`encode`]. `align`: 0 left,
    /// 1 right, 2 center, 3 justify, 4 start, 5 end. `max_width <= 0` = no wrap.
    #[allow(clippy::too_many_arguments)]
    pub fn layout(&mut self, text: &str, runs: &[f32], families: &str, line_height: f32, align: u32, max_width: f32, box_width: f32) -> Vec<f32> {
        self.inner.layout(text, runs, families, line_height, align, max_width, box_width)
    }

    /// `layoutTextBlock` → `[width, height, lineCount, per line: start, end,
    /// top, bottom, caretCount, carets…]`, or empty for no layout.
    /// `font_size` NaN = autofit. `valign`: 0 top, 1 center, 2 bottom.
    #[allow(clippy::too_many_arguments)]
    pub fn text_block(
        &mut self,
        text: &str,
        runs: &[f32],
        families: &str,
        font_size: f32,
        min_font_size: f32,
        line_height: f32,
        align: u32,
        valign: u32,
        wrap: bool,
        width: f32,
        height: f32,
    ) -> Vec<f32> {
        self.inner.text_block(text, runs, families, font_size, min_font_size, line_height, align, valign, wrap, width, height)
    }

    /// Glyph outline → `[verbCount, verbs…, x0, y0, x1, y1, …]` in px, y down.
    pub fn glyph_path(&mut self, font: u32, glyph: u32, size: f32, weight: f32) -> Vec<f32> {
        self.inner.glyph_path(font, glyph, size, weight)
    }

    /// A text block as glyph outlines merged per run; see `FlatText::text_outlines`.
    #[allow(clippy::too_many_arguments)]
    pub fn text_outlines(
        &mut self,
        text: &str,
        runs: &[f32],
        families: &str,
        font_size: f32,
        min_font_size: f32,
        line_height: f32,
        align: u32,
        valign: u32,
        wrap: bool,
        width: f32,
        height: f32,
        decorations: &[u8],
        path: &[f32],
        letters: &[f32],
    ) -> Vec<f32> {
        self.inner.text_outlines(text, runs, families, font_size, min_font_size, line_height, align, valign, wrap, width, height, decorations, path, letters)
    }

    /// Text on a path: shapes one unwrapped left-aligned line and places it
    /// along `points` (a polyline, `[x0, y0, x1, y1, …]`) per `align`.
    /// Returns 7 numbers per glyph: the glyph id, then its affine matrix
    /// `[a, b, c, d, e, f]` (see `PlacedGlyph::matrix`). Newlines become
    /// spaces; the whitespace around them is collapsed by the caller, since it
    /// changes run lengths.
    #[allow(clippy::too_many_arguments)]
    pub fn text_on_path(&mut self, text: &str, runs: &[f32], families: &str, line_height: f32, align: u32, points: &[f32]) -> Vec<f32> {
        self.inner.text_on_path(text, runs, families, line_height, align, points)
    }
}

impl Default for MsText {
    fn default() -> Self {
        Self::new()
    }
}
