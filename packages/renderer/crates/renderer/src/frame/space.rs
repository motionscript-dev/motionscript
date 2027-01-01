//! Rectangles, and what a transform does to them: a projective one too.

use super::*;

pub(super) type Rect = [f32; 4];

pub(super) fn empty_rect() -> Rect {
    [f32::MAX, f32::MAX, f32::MIN, f32::MIN]
}

pub(super) fn is_empty(r: &Rect) -> bool {
    r[0] >= r[2] || r[1] >= r[3]
}

pub(super) fn union(a: Rect, b: Rect) -> Rect {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

pub(super) fn intersect(a: Rect, b: Rect) -> Rect {
    [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])]
}

pub(super) fn outset(a: Rect, d: f32) -> Rect {
    [a[0] - d, a[1] - d, a[2] + d, a[3] + d]
}

pub(super) fn is_affine(m: &[f32]) -> bool {
    m.len() < 9 || (m[6] == 0.0 && m[7] == 0.0 && m[8] == 1.0)
}

/// `p · c` (apply `c` first).
pub(super) fn mul(p: &Xf, c: &Xf) -> Xf {
    if is_affine(c) && is_affine(p) {
        return [
            p[0] * c[0] + p[2] * c[1],
            p[1] * c[0] + p[3] * c[1],
            p[0] * c[2] + p[2] * c[3],
            p[1] * c[2] + p[3] * c[3],
            p[0] * c[4] + p[2] * c[5] + p[4],
            p[1] * c[4] + p[3] * c[5] + p[5],
            0.0,
            0.0,
            1.0,
        ];
    }
    // Rows of [a c e / b d f / g h i].
    let row = |m: &Xf, r: usize| -> [f32; 3] {
        match r {
            0 => [m[0], m[2], m[4]],
            1 => [m[1], m[3], m[5]],
            _ => [m[6], m[7], m[8]],
        }
    };
    let col = |m: &Xf, k: usize| -> [f32; 3] {
        match k {
            0 => [m[0], m[1], m[6]],
            1 => [m[2], m[3], m[7]],
            _ => [m[4], m[5], m[8]],
        }
    };
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let (r0, r1, r2) = (row(p, 0), row(p, 1), row(p, 2));
    let (c0, c1, c2) = (col(c, 0), col(c, 1), col(c, 2));
    [dot(r0, c0), dot(r1, c0), dot(r0, c1), dot(r1, c1), dot(r0, c2), dot(r1, c2), dot(r2, c0), dot(r2, c1), dot(r2, c2)]
}

/// An affine 2×3 (a member's transform) as an `Xf`.
pub(super) fn lift(m: &[f32; 6]) -> Xf {
    [m[0], m[1], m[2], m[3], m[4], m[5], 0.0, 0.0, 1.0]
}

/// Below this `w` a point counts as at or behind the eye: projective
/// geometry is cut there (the GPU clips quads at w = 0 too).
pub(super) const NEAR_W: f32 = 1e-3;

/// `r`'s corners as a polygon cut to w ≥ NEAR_W under `m`, in local units.
pub(super) fn front_polygon(m: &[f32], r: Rect) -> ([[f32; 2]; 8], usize) {
    let w = |x: f32, y: f32| m[6] * x + m[7] * y + m[8] - NEAR_W;
    let sq = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    let mut out = [[0.0f32; 2]; 8];
    let mut n = 0;
    for k in 0..4 {
        let (a, b) = (sq[k], sq[(k + 1) % 4]);
        let (wa, wb) = (w(a[0], a[1]), w(b[0], b[1]));
        if wa >= 0.0 {
            out[n] = a;
            n += 1;
        }
        if (wa >= 0.0) != (wb >= 0.0) {
            let t = wa / (wa - wb);
            out[n] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            n += 1;
        }
    }
    (out, n)
}

/// Device bounds of local rect `r` under `m` (the part in front of the eye).
pub(super) fn map_rect(m: &[f32], r: Rect) -> Rect {
    let mut out = empty_rect();
    if is_affine(m) {
        for (x, y) in [(r[0], r[1]), (r[2], r[1]), (r[0], r[3]), (r[2], r[3])] {
            let px = m[0] * x + m[2] * y + m[4];
            let py = m[1] * x + m[3] * y + m[5];
            out = union(out, [px, py, px, py]);
        }
        return out;
    }
    let (poly, n) = front_polygon(m, r);
    for &[x, y] in &poly[..n] {
        let w = (m[6] * x + m[7] * y + m[8]).max(NEAR_W);
        let px = (m[0] * x + m[2] * y + m[4]) / w;
        let py = (m[1] * x + m[3] * y + m[5]) / w;
        out = union(out, [px, py, px, py]);
    }
    out
}

/// Device px per local unit along local x and y at local point (x, y): the
/// columns of `m`'s Jacobian there.
pub(super) fn jacobian(m: &[f32], x: f32, y: f32) -> ([f32; 2], [f32; 2]) {
    if is_affine(m) {
        return ([m[0], m[1]], [m[2], m[3]]);
    }
    let w = (m[6] * x + m[7] * y + m[8]).max(NEAR_W);
    let dx = (m[0] * x + m[2] * y + m[4]) / w;
    let dy = (m[1] * x + m[3] * y + m[5]) / w;
    ([(m[0] - dx * m[6]) / w, (m[1] - dy * m[6]) / w], [(m[2] - dx * m[7]) / w, (m[3] - dy * m[7]) / w])
}

pub(super) fn axis_scales(m: &[f32], x: f32, y: f32) -> (f32, f32) {
    let (jx, jy) = jacobian(m, x, y);
    ((jx[0] * jx[0] + jx[1] * jx[1]).sqrt(), (jy[0] * jy[0] + jy[1] * jy[1]).sqrt())
}

/// Largest axis scale of a transform (device px per local unit), at the
/// local origin when projective.
pub(super) fn max_scale(m: &[f32]) -> f32 {
    let (sx, sy) = axis_scales(m, 0.0, 0.0);
    sx.max(sy)
}

pub(super) fn min_scale(m: &[f32]) -> f32 {
    let (sx, sy) = axis_scales(m, 0.0, 0.0);
    sx.min(sy).max(1e-6)
}

/// Largest axis scale where the device-space centre of `dev` maps from:
/// the scale a projective group's device-space filters measure at.
pub(super) fn scale_near(m: &[f32], dev: Rect) -> f32 {
    let (jx, jy) = jacobian_near(m, dev);
    let (sx, sy) = ((jx[0] * jx[0] + jx[1] * jx[1]).sqrt(), (jy[0] * jy[0] + jy[1] * jy[1]).sqrt());
    if is_affine(m) { sx.max(sy) } else { sx.max(sy).min(1e3) }
}

/// `m`'s Jacobian where the device-space centre of `dev` maps from (at the
/// local origin when affine, empty or unmappable), so a projective node's
/// device-space filters measure their sigma and offset where they are seen.
pub(super) fn jacobian_near(m: &[f32], dev: Rect) -> ([f32; 2], [f32; 2]) {
    if is_affine(m) || is_empty(&dev) {
        return jacobian(m, 0.0, 0.0);
    }
    let (px, py) = ((dev[0] + dev[2]) * 0.5, (dev[1] + dev[3]) * 0.5);
    // Inverse homography by adjugate: rows of H are [a c e / b d f / g h i].
    let (a, b, c, d, e, f, g, h, k) = (m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    let x = (d * k - f * h) * px + (e * h - c * k) * py + (c * f - e * d);
    let y = (f * g - b * k) * px + (a * k - e * g) * py + (e * b - a * f);
    let w = (b * h - d * g) * px + (c * g - a * h) * py + (a * d - c * b);
    if w.abs() < 1e-12 {
        return jacobian(m, 0.0, 0.0);
    }
    jacobian(m, x / w, y / w)
}

/// (largest, smallest) axis scale over local rect `r`: under perspective the
/// scale varies across a shape, and flattening tolerance wants the largest
/// while the AA fringe (in local units) wants the smallest. Capped, since
/// geometry reaching the eye plane magnifies without bound.
pub(super) fn scale_range(m: &[f32], r: Rect) -> [f32; 2] {
    if is_affine(m) || is_empty(&r) {
        return [max_scale(m), min_scale(m)];
    }
    let (poly, n) = front_polygon(m, r);
    let (mut hi, mut lo) = (0.0f32, f32::MAX);
    for &[x, y] in &poly[..n] {
        let (sx, sy) = axis_scales(m, x, y);
        hi = hi.max(sx.max(sy));
        lo = lo.min(sx.min(sy));
    }
    if n == 0 {
        return [max_scale(m), min_scale(m)];
    }
    [hi.min(1e3), lo.clamp(1e-3, 1e3)]
}

pub(super) fn clamp_radii(r: [f32; 4], w: f32, h: f32) -> [f32; 4] {
    let lim = (w.min(h) * 0.5).max(0.0);
    [r[0].clamp(0.0, lim), r[1].clamp(0.0, lim), r[2].clamp(0.0, lim), r[3].clamp(0.0, lim)]
}
