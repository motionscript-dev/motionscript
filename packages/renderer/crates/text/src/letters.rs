//! Letters drawn away from where layout set them: core's `PosedLetter`. One
//! place for the maths, so the frame builder and the vector outlines move a
//! letter the same way.

use crate::layout::{Paragraph, ParagraphLayout};

/// One letter's pose (block-local, y down): the glyphs whose cluster starts
/// in `[start, end)` (UTF-16) move by `x`, `y` and blur by `blur` (all in ems
/// of their run's size), scale and turn clockwise by `rotation` degrees about
/// the letter's centre, and fade to `opacity`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LetterPose {
    pub start: u32,
    pub end: u32,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub rotation: f32,
    pub opacity: f32,
    pub blur: f32,
}

/// Where a letter turns and scales about, above its baseline, in ems: about
/// the middle of a capital or a lowercase letter with an ascender.
const CENTRE_HEIGHT: f32 = 0.35;

/// A glyph of a posed letter: the pose (index into the letters) and the
/// matrix `[a, b, c, d, e, f]`, paragraph space to paragraph space, to apply
/// before the glyph's own placement. `size` is its run's size, for the
/// pose's ems.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PosedGlyph {
    pub pose: u32,
    pub matrix: [f32; 6],
    pub size: f32,
}

/// The letter `cluster` belongs to; `letters` are in string order.
fn letter_at(letters: &[LetterPose], cluster: u32) -> Option<usize> {
    let k = letters.partition_point(|l| l.end <= cluster);
    letters.get(k).filter(|l| l.start <= cluster).map(|_| k)
}

/// Per glyph of `layout`, runs in order and glyphs in order: its letter's
/// pose, or `None` for a glyph left where layout set it. A letter's glyphs
/// (a base and its marks) share one centre, so they turn together.
pub fn pose_glyphs(para: &Paragraph, layout: &ParagraphLayout, letters: &[LetterPose]) -> Vec<Option<PosedGlyph>> {
    if letters.is_empty() {
        return Vec::new();
    }
    // Each letter's extent: left, right, baseline, size.
    let mut extent = vec![[f32::MAX, f32::MIN, 0.0, 0.0]; letters.len()];
    let mut which: Vec<Option<usize>> = Vec::new();
    for run in &layout.runs {
        let spacing = para.runs.get(run.run as usize).map(|r| r.style.letter_spacing).unwrap_or(0.0);
        for g in &run.glyphs {
            let k = letter_at(letters, g.cluster);
            if let Some(k) = k {
                let e = &mut extent[k];
                e[0] = e[0].min(g.x);
                e[1] = e[1].max(g.x + (g.advance - spacing).max(0.0));
                e[2] = g.y;
                e[3] = e[3].max(run.size);
            }
            which.push(k);
        }
    }
    let mut i = 0;
    let mut out = Vec::with_capacity(which.len());
    for run in &layout.runs {
        for _ in &run.glyphs {
            out.push(which[i].map(|k| {
                let (l, e) = (&letters[k], extent[k]);
                let size = e[3];
                let (px, py) = ((e[0] + e[1]) / 2.0, e[2] - CENTRE_HEIGHT * size);
                let (s, c) = l.rotation.to_radians().sin_cos();
                let (a, b, cc, d) = (c * l.scale, s * l.scale, -s * l.scale, c * l.scale);
                // T(pivot + offset) · R · S · T(-pivot)
                let (tx, ty) = (px + l.x * size, py + l.y * size);
                PosedGlyph { pose: k as u32, matrix: [a, b, cc, d, tx - (a * px + cc * py), ty - (b * px + d * py)], size: run.size }
            }));
            i += 1;
        }
    }
    out
}

/// How far `letters` may carry a glyph past the block, in ems of the
/// largest size: what a bounds check pads by.
pub fn letters_reach(letters: &[LetterPose]) -> f32 {
    letters
        .iter()
        .map(|l| {
            let turned = if l.rotation != 0.0 { 0.5 } else { 0.0 };
            l.x.abs().max(l.y.abs()) + (l.scale.abs() - 1.0).max(0.0) + turned + 3.0 * l.blur.max(0.0) / 2.0
        })
        .fold(0.0, f32::max)
}
