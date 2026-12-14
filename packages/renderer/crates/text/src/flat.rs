//! The text engine behind flat arguments and results, for a host across a
//! language boundary: `wasm.rs` (wasm-bindgen) and the Node addon wrap it.
//! Results are flat `f32` vectors so a call is one copy; each method's
//! arguments and result layout are documented on `MsText` in `wasm.rs`, which
//! the page's `.d.ts` carries.
//!
//! Runs are passed as the joined text plus a `Float32Array` of 6 numbers per
//! run: `[utf16Length, size, weight, slant (0 normal, 1 italic, 2 oblique),
//! letterSpacing, familyIndex]`, with the family names joined by `\n`.

use crate::block::{FontSize, TextBlockState, VerticalAlign};
use crate::font::{FontId, Slant};
use crate::layout::{Align, Paragraph, ParagraphLayout, RunStyle, TextRun};
use crate::letters::LetterPose;
use crate::on_path::{place_on_path, Polyline};
use crate::TextEngine;

pub struct FlatText {
    engine: TextEngine,
}

fn runs_from(text: &str, runs: &[f32], families: &str) -> Vec<TextRun> {
    let fams: Vec<&str> = families.split('\n').collect();
    let mut out = Vec::new();
    let mut chars = text.char_indices().peekable();
    let mut byte = 0usize;
    for r in runs.chunks_exact(6) {
        let mut want = r[0] as u32;
        let start = byte;
        while want > 0 {
            let Some((b, c)) = chars.next() else { break };
            byte = b + c.len_utf8();
            want = want.saturating_sub(c.len_utf16() as u32);
        }
        out.push(TextRun {
            text: text[start..byte].to_string(),
            style: RunStyle {
                family: fams.get(r[5] as usize).copied().unwrap_or("").to_string(),
                size: r[1],
                weight: r[2],
                slant: Slant::from_index(r[3] as u32),
                letter_spacing: r[4],
            },
        });
    }
    out
}

/// `[layoutWidth, width, height, maxIntrinsic, lineCount, glyphCount,
///   per line: start, end, top, bottom, baseline, left, width, caretCount, carets…,
///   per glyph: line, id, x, y, advance, cluster, font, size, wght (NaN = static), run]`
fn encode(l: &ParagraphLayout) -> Vec<f32> {
    let glyphs: usize = l.runs.iter().map(|r| r.glyphs.len()).sum();
    let mut v = vec![l.layout_width, l.width, l.height, l.max_intrinsic, l.lines.len() as f32, glyphs as f32];
    for ln in &l.lines {
        v.extend([ln.start as f32, ln.end as f32, ln.top, ln.bottom, ln.baseline, ln.left, ln.width, ln.carets.len() as f32]);
        v.extend(&ln.carets);
    }
    for r in &l.runs {
        for g in &r.glyphs {
            v.extend([
                r.line as f32,
                g.id as f32,
                g.x,
                g.y,
                g.advance,
                g.cluster as f32,
                r.font.0 as f32,
                r.size,
                r.wght.unwrap_or(f32::NAN),
                r.run as f32,
            ]);
        }
    }
    v
}

impl FlatText {
    pub fn new() -> FlatText {
        FlatText { engine: TextEngine::new() }
    }

    pub fn register_font(&mut self, bytes: &[u8], family: &str) -> i32 {
        self.engine.register_font(bytes.to_vec(), family).map(|id| id.0 as i32).unwrap_or(-1)
    }

    pub fn set_family_fallbacks(&mut self, family: &str, ids: &[u32]) {
        let ids: Vec<FontId> = ids.iter().map(|i| FontId(*i)).collect();
        self.engine.fonts.set_family_fallbacks(family, &ids);
    }

    pub fn set_default_fallbacks(&mut self, ids: &[u32]) {
        let ids: Vec<FontId> = ids.iter().map(|i| FontId(*i)).collect();
        self.engine.fonts.set_default_fallbacks(&ids);
    }

    pub fn measure_text(&mut self, text: &str, size: f32, family: &str, weight: f32, letter_spacing: f32, slant: u32) -> Vec<f32> {
        let (w, h) = self.engine.measure_text(text, size, family, weight, letter_spacing, Slant::from_index(slant));
        vec![w, h]
    }

    #[allow(clippy::too_many_arguments)]
    pub fn layout(&mut self, text: &str, runs: &[f32], families: &str, line_height: f32, align: u32, max_width: f32, box_width: f32) -> Vec<f32> {
        let para = Paragraph {
            runs: runs_from(text, runs, families),
            line_height,
            align: Align::from_index(align),
            max_width,
            box_width,
        };
        encode(&self.engine.layout(&para))
    }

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
        let state = TextBlockState {
            runs: runs_from(text, runs, families),
            font_size: if font_size.is_nan() { FontSize::Autofit } else { FontSize::Px(font_size) },
            min_font_size,
            line_height,
            align: Align::from_index(align),
            vertical_align: VerticalAlign::from_index(valign),
            wrap,
            width,
            height,
        };
        let Some(b) = self.engine.text_block_layout(&state) else { return Vec::new() };
        let mut v = vec![b.width, b.height, b.lines.len() as f32];
        for l in &b.lines {
            v.extend([l.start as f32, l.end as f32, l.top, l.bottom, l.carets.len() as f32]);
            v.extend(&l.carets);
        }
        v
    }

    pub fn glyph_path(&mut self, font: u32, glyph: u32, size: f32, weight: f32) -> Vec<f32> {
        let Some(p) = self.engine.fonts.glyph_path(FontId(font), glyph, size, weight) else { return Vec::new() };
        let mut v = Vec::with_capacity(1 + p.verbs.len() + p.points.len() * 2);
        v.push(p.verbs.len() as f32);
        v.extend(p.verbs.iter().map(|&b| b as f32));
        for pt in &p.points {
            v.extend(pt);
        }
        v
    }

    /// Arguments as [`Self::text_block`], plus each run's decoration and, for
    /// text on a path, its polyline (`[x, y, …]`, contours split by a NaN
    /// pair), and the posed letters (8 numbers each: start, end, x, y, scale,
    /// rotation, opacity, blur; see `LetterPose`). Result: `[size, lineCount, per line: start, end, left, baseline,
    /// width, runCount, per run: runIndex, verbCount, pointCount, verbs…,
    /// x0, y0, …]`, block-local, y down.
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
        let state = TextBlockState {
            runs: runs_from(text, runs, families),
            font_size: if font_size.is_nan() { FontSize::Autofit } else { FontSize::Px(font_size) },
            min_font_size,
            line_height,
            align: Align::from_index(align),
            vertical_align: VerticalAlign::from_index(valign),
            wrap,
            width,
            height,
        };
        let mut contours: Vec<Vec<[f32; 2]>> = Vec::new();
        let mut open = false;
        for p in path.chunks_exact(2) {
            if p[0].is_nan() || p[1].is_nan() {
                open = false;
                continue;
            }
            if !open {
                contours.push(Vec::new());
                open = true;
            }
            contours.last_mut().unwrap().push([p[0], p[1]]);
        }
        let letters: Vec<LetterPose> = letters
            .chunks_exact(8)
            .map(|l| LetterPose { start: l[0] as u32, end: l[1] as u32, x: l[2], y: l[3], scale: l[4], rotation: l[5], opacity: l[6], blur: l[7] })
            .collect();
        let o = self.engine.text_outlines(&state, decorations, (!contours.is_empty()).then_some(contours.as_slice()), &letters);
        let mut v = vec![o.size, o.lines.len() as f32];
        for l in &o.lines {
            v.extend([l.start as f32, l.end as f32, l.left, l.baseline, l.width]);
        }
        v.push(o.runs.len() as f32);
        for (run, gp) in &o.runs {
            v.extend([*run as f32, gp.verbs.len() as f32, gp.points.len() as f32]);
            v.extend(gp.verbs.iter().map(|&b| b as f32));
            for pt in &gp.points {
                v.extend(pt);
            }
        }
        v
    }

    #[allow(clippy::too_many_arguments)]
    pub fn text_on_path(&mut self, text: &str, runs: &[f32], families: &str, line_height: f32, align: u32, points: &[f32]) -> Vec<f32> {
        let flat: String = text.chars().map(|c| if c == '\n' { ' ' } else { c }).collect();
        let para = Paragraph { runs: runs_from(&flat, runs, families), line_height, align: Align::Left, max_width: 0.0, box_width: 0.0 };
        let layout = self.engine.layout(&para);
        let poly = Polyline::new(&[points.chunks_exact(2).map(|p| [p[0], p[1]]).collect()]);
        let mut v = Vec::new();
        for g in place_on_path(&layout, &poly, Align::from_index(align)) {
            v.push(g.id as f32);
            v.extend(g.matrix());
        }
        v
    }
}

impl Default for FlatText {
    fn default() -> Self {
        Self::new()
    }
}
