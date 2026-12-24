//! `bend`, `twist` and `taper`: a map of space along an axis through the origin. Outside of its range it goes on as it
//! was at the range's end. The surface is first cut across the axis, finely enough for the curve.

use super::refine::{heights, slice};
use super::surface::{Corner, Corners, Surface};
use super::{Detail, Job};
use crate::math::*;

/// A slice for as many degrees.
const STEP: f64 = 5.0;
const TAPER_SLICES: usize = 16;

pub fn deform(how: &Detail, s: Surface, job: &mut Job) -> Result<Surface, String> {
    let (axis, span) = match how {
        Detail::Bend { axis, span, .. } | Detail::Twist { axis, span, .. } | Detail::Taper { axis, span, .. } => (*axis, *span),
        _ => unreachable!(),
    };
    let (from, to) = (span[0].unwrap_or(job.scope.bounds.lo[axis]), span[1].unwrap_or(job.scope.bounds.hi[axis]));
    let long = to - from;
    let eps = 4.0 * job.scope.unit;
    if long < 4.0 * eps {
        return Err(format!("from {from} to {to} there is nothing to work on; `from` and `to` are along `axis`, and without them it is the whole"));
    }
    let pieces = match how {
        Detail::Bend { angle, .. } | Detail::Twist { angle, .. } => ((angle.abs() / STEP).ceil() as usize).max(1),
        _ => TAPER_SLICES,
    };
    let own = Bounds::of(&s.body.points);
    let at = (0..=pieces).map(|i| from + long * i as f64 / pieces as f64).filter(|h| *h > own.lo[axis] + eps && *h < own.hi[axis] - eps);
    let s = slice(&s, axis, &heights(at.collect(), eps), eps, job)?;
    let e = |i: usize| -> D3 { std::array::from_fn(|k| (k == i) as u8 as f64) };
    // Where a point goes, and what its surroundings turn into.
    let map: Box<dyn Fn(D3) -> (D3, Affine)> = match *how {
        Detail::Bend { towards, angle, .. } => {
            let third = 3 - axis - towards;
            let k = angle / 360.0 * TAU / long;
            let near = if angle > 0.0 { job.scope.bounds.hi[towards] } else { job.scope.bounds.lo[towards] };
            if k * near > 0.98 {
                let most = 0.98 / near * long / TAU * 360.0;
                return Err(format!("the inside of the bend would turn over: at {near} along `{}` it is too far from the axis for {angle} degrees; at most {:.0} go, or move it nearer to the axis", ["x", "y", "z"][towards], most.abs()));
            }
            Box::new(move |p| {
                let h = (p[axis] - from).clamp(0.0, long);
                let (sin, cos) = sin_cos(k * h);
                let (along, across) = (add(mul(e(axis), cos), mul(e(towards), sin)), add(mul(e(axis), -sin), mul(e(towards), cos)));
                let on = if k == 0.0 { mul(e(axis), h) } else { add(mul(e(axis), sin / k), mul(e(towards), (1.0 - cos) / k)) };
                let past = p[axis] - from - h;
                let to = add(add(on, mul(e(axis), from)), add(mul(across, p[towards]), add(mul(along, past), mul(e(third), p[third]))));
                let mut c = [[0.0; 3]; 3];
                c[axis] = if past == 0.0 { mul(along, 1.0 - k * p[towards]) } else { along };
                (c[towards], c[third]) = (across, e(third));
                (to, Affine::columns(c[0], c[1], c[2], [0.0; 3]))
            })
        }
        Detail::Twist { angle, .. } => {
            let k = angle / 360.0 * TAU / long;
            Box::new(move |p| {
                let h = (p[axis] - from).clamp(0.0, long);
                let turn = |v: D3| turn_about(v, e(axis), k * h);
                let mut c = [0, 1, 2].map(|i| turn(e(i)));
                let to = turn(p);
                if p[axis] - from == h {
                    c[axis] = add(c[axis], mul(cross(e(axis), to), k));
                }
                (to, Affine::columns(c[0], c[1], c[2], [0.0; 3]))
            })
        }
        Detail::Taper { factor, .. } => {
            let mut end = [1.0; 3];
            (end[(axis == 0) as usize], end[2 - (axis == 2) as usize]) = (factor[0], factor[1]);
            Box::new(move |p| {
                let h = (p[axis] - from).clamp(0.0, long);
                let by: D3 = std::array::from_fn(|i| 1.0 + (end[i] - 1.0) * h / long);
                let mut m = Affine::scaled(by);
                if p[axis] - from == h {
                    (0..3).filter(|i| *i != axis).for_each(|i| m.m[i][axis] = p[i] * (end[i] - 1.0) / long);
                }
                (std::array::from_fn(|i| p[i] * by[i]), m)
            })
        }
        _ => unreachable!(),
    };
    let points: Vec<D3> = s.body.points.iter().map(|p| map(*p).0).collect();
    let mut corners = Corners::new(points.len());
    let mut style = Vec::with_capacity(s.body.tris.len());
    let ids = (0..s.body.tris.len())
        .map(|t| {
            style.push(s.body.faces[s.body.facets[t] as usize]);
            s.body.tris[t].map(|v| {
                let c = s.look(t, s.body.points[v as usize]);
                corners.id(v, Corner { at: points[v as usize], normal: unit(map(c.at).1.normals().dir(c.normal)), uv: c.uv })
            })
        })
        .collect();
    let mut out = Surface::of_corners(points, s.body.tris, corners.list, ids, &style, s.styles);
    out.open = s.open;
    Ok(out)
}
