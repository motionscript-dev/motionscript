//! The same as in `math`, put where they are used. A point of the field goes through some hundred of them, and this
//! crate is built for size.

use crate::math::{Affine, D3};

#[inline(always)]
pub fn add(a: D3, b: D3) -> D3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
#[inline(always)]
pub fn sub(a: D3, b: D3) -> D3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline(always)]
pub fn mul(a: D3, s: f64) -> D3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
#[inline(always)]
pub fn dot(a: D3, b: D3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline(always)]
pub fn len(a: D3) -> f64 {
    dot(a, a).sqrt()
}
#[inline(always)]
pub fn lerp(a: D3, b: D3, t: f64) -> D3 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}
#[inline(always)]
pub fn point(a: &Affine, p: D3) -> D3 {
    let m = &a.m;
    [dot(m[0], p) + a.at[0], dot(m[1], p) + a.at[1], dot(m[2], p) + a.at[2]]
}
/// Back through the rows: what a direction in there is out here.
#[inline(always)]
pub fn back(a: &Affine, n: D3) -> D3 {
    let m = &a.m;
    [m[0][0] * n[0] + m[1][0] * n[1] + m[2][0] * n[2], m[0][1] * n[0] + m[1][1] * n[1] + m[2][1] * n[2], m[0][2] * n[0] + m[1][2] * n[1] + m[2][2] * n[2]]
}
