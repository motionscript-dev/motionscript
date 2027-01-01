//! A text block as vector outlines: every glyph's path placed where the
//! renderer's frame builder draws it, merged per source run, plus each run's
//! underline or line-through bar. What a vector export writes for text, so it
//! must agree with `crates/renderer/src/frame` (`text_layout` in `measure.rs`, `push_glyphs` in `glyphs.rs`).

use crate::block::{block_shift, TextBlockState};
use crate::layout::Align;
use crate::letters::{pose_glyphs, project, shifted, LetterPose};
use crate::on_path::{place_on_path, Polyline};
use crate::outline::{GlyphPath, VERB_CLOSE, VERB_LINE, VERB_MOVE};
use crate::TextEngine;

/// One laid-out line, block-local: what a `<text>` element needs.
#[derive(Clone, Debug, PartialEq)]
pub struct OutlineLine {
    pub start: u32,
    pub end: u32,
    pub left: f32,
    pub baseline: f32,
    pub width: f32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TextOutlines {
    /// The size a single-run block draws at (autofit resolved).
    pub size: f32,
    pub lines: Vec<OutlineLine>,
    /// Per source run (index into the state's runs), its glyphs and bars.
    pub runs: Vec<(u32, GlyphPath)>,
}

/// `[a, b, c, d, e, f]` applied to every point of `src`, appended to `dst`.
/// `src` under `m` (affine plus a perspective row): a tilted letter's control
/// points are projected, near enough for a glyph-sized curve.
fn append(dst: &mut GlyphPath, src: &GlyphPath, m: [f32; 9]) {
    dst.verbs.extend_from_slice(&src.verbs);
    dst.points.extend(src.points.iter().map(|&p| project(&m, p)));
}

fn lift([a, b, c, d, e, f]: [f32; 6]) -> [f32; 9] {
    [a, b, c, d, e, f, 0.0, 0.0, 1.0]
}

fn piece(pieces: &mut Vec<(u32, GlyphPath)>, src: u32) -> usize {
    match pieces.iter().position(|(r, _)| *r == src) {
        Some(i) => i,
        None => {
            pieces.push((src, GlyphPath::default()));
            pieces.len() - 1
        }
    }
}

fn append_rect(dst: &mut GlyphPath, l: f32, t: f32, r: f32, b: f32) {
    dst.verbs.extend_from_slice(&[VERB_MOVE, VERB_LINE, VERB_LINE, VERB_LINE, VERB_CLOSE]);
    dst.points.extend_from_slice(&[[l, t], [r, t], [r, b], [l, b]]);
}

impl TextEngine {
    /// `decorations[run]`: 0 none, 1 underline, 2 line-through. `path`: text
    /// on a path when it has a contour (path space = block space). `letters`
    /// move, turn and scale their glyphs as the frame builder does; a letter
    /// faded out is left out, and fades and blurs in between are not paths.
    pub fn text_outlines(&mut self, state: &TextBlockState, decorations: &[u8], path: Option<&[Vec<[f32; 2]>]>, letters: &[LetterPose]) -> TextOutlines {
        let mut out = TextOutlines::default();
        if state.runs.is_empty() {
            return out;
        }
        let (para, layout, shift, placed) = match path {
            Some(contours) => {
                let mut para = self.paragraph(state, state.runs.first().map(|r| r.style.size).unwrap_or(16.0), f32::INFINITY);
                for r in &mut para.runs {
                    r.text = r.text.replace('\n', " ");
                }
                para.align = Align::Left;
                para.max_width = 0.0;
                para.box_width = 0.0;
                let layout = self.layout(&para);
                let placed = place_on_path(&layout, &Polyline::new(contours), state.align);
                (para, layout, (0.0, 0.0), Some(placed))
            }
            None => {
                let para = self.resolved_paragraph(state);
                let layout = self.layout(&para);
                let shift = block_shift(&layout, state.height, state.vertical_align);
                (para, layout, shift, None)
            }
        };
        let (sx, sy) = shift;
        out.size = para.runs.first().map(|r| r.style.size).unwrap_or(0.0);
        if placed.is_none() {
            out.lines = layout
                .lines
                .iter()
                .map(|l| OutlineLine { start: l.start, end: l.end, left: l.left + sx, baseline: l.baseline + sy, width: l.width })
                .collect();
        }
        let weight_of = |ri: usize| {
            let run = &layout.runs[ri];
            run.wght.unwrap_or_else(|| para.runs.get(run.run as usize).map(|r| r.style.weight).unwrap_or(400.0))
        };
        let mut pieces: Vec<(u32, GlyphPath)> = Vec::new();
        let mut items: Vec<(usize, u32, [f32; 9])> = Vec::new();
        match &placed {
            Some(placed) => items.extend(placed.iter().map(|g| (g.run as usize, g.id, lift(g.matrix())))),
            None => {
                let posed = pose_glyphs(&para, &layout, letters);
                let mut k = 0;
                for (ri, run) in layout.runs.iter().enumerate() {
                    for g in &run.glyphs {
                        let (ox, oy) = (sx + g.x, sy + g.y);
                        match posed.get(k).copied().flatten() {
                            Some(p) if letters[p.pose as usize].opacity <= 0.0 => {}
                            Some(p) => {
                                // Paragraph space shifted into block space, then the glyph's own placement.
                                let [a, b, c, d, e, f, gg, h, i] = shifted(p.matrix, [sx, sy]);
                                items.push((ri, g.id, [a, b, c, d, a * ox + c * oy + e, b * ox + d * oy + f, gg, h, gg * ox + h * oy + i]));
                            }
                            None => items.push((ri, g.id, [1.0, 0.0, 0.0, 1.0, ox, oy, 0.0, 0.0, 1.0])),
                        }
                        k += 1;
                    }
                }
            }
        }
        for (ri, glyph, m) in items {
            let run = &layout.runs[ri];
            let Some(gp) = self.fonts.glyph_path(run.font, glyph, run.size, weight_of(ri)) else { continue };
            if gp.is_empty() {
                continue;
            }
            let i = piece(&mut pieces, run.run);
            append(&mut pieces[i].1, &gp, m);
        }
        if placed.is_none() {
            let utf16: Vec<u16> = para.text().encode_utf16().collect();
            for (ri, run) in layout.runs.iter().enumerate() {
                let kind = decorations.get(run.run as usize).copied().unwrap_or(0);
                if kind == 0 || run.glyphs.is_empty() {
                    continue;
                }
                let mut count = run.glyphs.len();
                while count > 0 {
                    let c = run.glyphs[count - 1].cluster as usize;
                    let ch = utf16.get(c).copied().unwrap_or(0);
                    if char::from_u32(ch as u32).is_some_and(|c| c.is_whitespace()) {
                        count -= 1;
                    } else {
                        break;
                    }
                }
                if count == 0 {
                    continue;
                }
                let style = &para.runs[run.run as usize].style;
                let (first, last) = (run.glyphs[0], run.glyphs[count - 1]);
                let left = sx + first.x;
                let right = sx + last.x + (last.advance - style.letter_spacing).max(0.0);
                let baseline = sy + first.y;
                let fm = self.fonts.metrics(run.font, weight_of(ri));
                let k = run.size / fm.upem.max(1.0);
                let positive = |v: f32| (v > 0.0).then_some(v);
                let (top, bottom) = if kind == 1 {
                    let th = positive(fm.underline_thickness * k).unwrap_or(run.size / 14.0);
                    let top = baseline + positive(fm.underline_position * k).unwrap_or(th);
                    (top, top + th)
                } else {
                    let th = positive(fm.strikeout_thickness * k).unwrap_or(run.size / 14.0);
                    let centre = baseline + if fm.strikeout_position < 0.0 { fm.strikeout_position * k } else { -run.size * 0.26 };
                    (centre - th / 2.0, centre + th / 2.0)
                };
                let i = piece(&mut pieces, run.run);
                append_rect(&mut pieces[i].1, left, top, right, bottom);
            }
        }
        pieces.sort_by_key(|(r, _)| *r);
        out.runs = pieces;
        out
    }
}
