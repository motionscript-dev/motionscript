//! Letters drawn away from where layout set them: core's `PosedLetter`. One
//! place for the maths, so the frame builder and the vector outlines move a
//! letter the same way.

use crate::layout::{Paragraph, ParagraphLayout};

/// One letter's pose (block-local, y down): the glyphs whose cluster starts
/// in `[start, end)` (UTF-16) move by `x`, `y` and blur by `blur` (all in ems
/// of their run's size); about the letter's centre they scale by `scale`
/// times `scale_x`/`scale_y`, lean by `skew_x` (top to the right) and
/// `skew_y` (right side up) and turn clockwise by `rotation`, then tilt by
/// `rotation_x`/`rotation_y` (as a node's own, seen from
/// [`LETTER_PERSPECTIVE`] ems away), all degrees; and they fade to `opacity`.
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
    pub scale_x: f32,
    pub scale_y: f32,
    pub skew_x: f32,
    pub skew_y: f32,
    pub rotation_x: f32,
    pub rotation_y: f32,
}

impl LetterPose {
    /// A letter left where layout set it, over `[start, end)`.
    pub const fn rest(start: u32, end: u32) -> Self {
        LetterPose {
            start,
            end,
            x: 0.0,
            y: 0.0,
            scale: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            blur: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            skew_x: 0.0,
            skew_y: 0.0,
            rotation_x: 0.0,
            rotation_y: 0.0,
        }
    }

    /// How many numbers one pose takes on the wire, start and end included.
    pub const WIRE_LEN: usize = 14;

    /// A pose read from its wire numbers: start, end, x, y, scale, rotation,
    /// opacity, blur, scale_x, scale_y, skew_x, skew_y, rotation_x, rotation_y.
    pub fn from_wire(l: &[f32]) -> Self {
        LetterPose {
            start: l[0] as u32,
            end: l[1] as u32,
            x: l[2],
            y: l[3],
            scale: l[4],
            rotation: l[5],
            opacity: l[6],
            blur: l[7],
            scale_x: l[8],
            scale_y: l[9],
            skew_x: l[10],
            skew_y: l[11],
            rotation_x: l[12],
            rotation_y: l[13],
        }
    }
}

/// Where a letter turns and scales about, above its baseline, in ems: about
/// the middle of a capital or a lowercase letter with an ascender.
const CENTRE_HEIGHT: f32 = 0.35;

/// How far the eye sits from a tilted letter, in ems of its size: in ems so a
/// heading and a caption turn alike.
pub const LETTER_PERSPECTIVE: f32 = 5.0;

/// A glyph of a posed letter: the pose (index into the letters) and the
/// matrix `[a, b, c, d, e, f, g, h, i]` (affine plus a perspective row, as the
/// renderer's `Xf`), paragraph space to paragraph space, to apply before the
/// glyph's own placement. `size` is its run's size, for the
/// pose's ems.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PosedGlyph {
    pub pose: u32,
    pub matrix: [f32; 9],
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
                let (sx, sy) = (l.scale * l.scale_x, l.scale * l.scale_y);
                // Y down: a top leaning right moves up-going points right, a right side rising moves them up.
                let (kc, kb) = (-l.skew_x.to_radians().tan(), -l.skew_y.to_radians().tan());
                // S · K, then R over it.
                let (a0, b0, c0, d0) = (sx, sy * kb, sx * kc, sy);
                let (a, b, cc, d) = (c * a0 - s * b0, s * a0 + c * b0, c * c0 - s * d0, s * c0 + c * d0);
                let (tx, ty) = (px + l.x * size, py + l.y * size);
                PosedGlyph { pose: k as u32, matrix: tilted(l, [a, b, cc, d], [px, py], [tx, ty], size), size: run.size }
            }));
            i += 1;
        }
    }
    out
}

/// `T(to) · Tilt · L · T(-pivot)`: the in-plane pose `l2 = [a, b, c, d]` about
/// `pivot`, tilted by the pose's `rotation_x`/`rotation_y` (the columns of
/// Rx · Ry a z = 0 point reaches, and the perspective row its z leaves, as
/// core's `nodeProjectedMatrix`), then carried to `to`. Affine when untilted.
fn tilted(l: &LetterPose, l2: [f32; 4], pivot: [f32; 2], to: [f32; 2], size: f32) -> [f32; 9] {
    let [a, b, c, d] = l2;
    let (sa, ca) = l.rotation_x.to_radians().sin_cos();
    let (sb, cb) = l.rotation_y.to_radians().sin_cos();
    let inv = if l.rotation_x == 0.0 && l.rotation_y == 0.0 { 0.0 } else { 1.0 / (LETTER_PERSPECTIVE * size.max(1e-3)) };
    let (g0, h0) = (ca * sb * inv, -sa * inv);
    // Rows of Tilt · L, pivot-relative.
    let r0 = [cb * a, cb * c];
    let r1 = [sa * sb * a + ca * b, sa * sb * c + ca * d];
    let r2 = [g0 * a + h0 * b, g0 * c + h0 * d];
    let [px, py] = pivot;
    let w = 1.0 - (r2[0] * px + r2[1] * py);
    let [tx, ty] = to;
    [
        r0[0] + tx * r2[0],
        r1[0] + ty * r2[0],
        r0[1] + tx * r2[1],
        r1[1] + ty * r2[1],
        -(r0[0] * px + r0[1] * py) + tx * w,
        -(r1[0] * px + r1[1] * py) + ty * w,
        r2[0],
        r2[1],
        w,
    ]
}

/// `m` (as [`PosedGlyph::matrix`]) carried from paragraph space into a space
/// `shift` away: `T(shift) · m · T(-shift)`.
pub fn shifted(m: [f32; 9], [sx, sy]: [f32; 2]) -> [f32; 9] {
    let [a, b, c, d, e, f, g, h, i] = m;
    let i2 = i - (g * sx + h * sy);
    [
        a + sx * g,
        b + sy * g,
        c + sx * h,
        d + sy * h,
        e - (a * sx + c * sy) + sx * i2,
        f - (b * sx + d * sy) + sy * i2,
        g,
        h,
        i2,
    ]
}

/// `p` under `m` (as [`PosedGlyph::matrix`]), divided through.
pub fn project(m: &[f32; 9], p: [f32; 2]) -> [f32; 2] {
    let w = m[6] * p[0] + m[7] * p[1] + m[8];
    let w = if w.abs() < 1e-6 { 1e-6f32.copysign(w) } else { w };
    [(m[0] * p[0] + m[2] * p[1] + m[4]) / w, (m[1] * p[0] + m[3] * p[1] + m[5]) / w]
}

/// How far `letters` may carry a glyph past the block, in ems of the
/// largest size: what a bounds check pads by.
pub fn letters_reach(letters: &[LetterPose]) -> f32 {
    letters
        .iter()
        .map(|l| {
            let turned = if l.rotation != 0.0 || l.rotation_x != 0.0 || l.rotation_y != 0.0 { 0.5 } else { 0.0 };
            let stretch = (l.scale.abs() * l.scale_x.abs().max(l.scale_y.abs()) - 1.0).max(0.0);
            let lean = l.skew_x.to_radians().tan().abs().max(l.skew_y.to_radians().tan().abs());
            l.x.abs().max(l.y.abs()) + stretch + turned + lean + 3.0 * l.blur.max(0.0) / 2.0
        })
        .fold(0.0, f32::max)
}
