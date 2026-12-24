//! Triangles by where they are.

use crate::bvh::{Aabb, Bvh};
use crate::math::*;
use crate::solid::snap;

pub struct Near {
    tree: Bvh,
    unit: f64,
    stack: Vec<(u32, u32)>,
}

impl Near {
    pub fn new(tris: Vec<[D3; 3]>) -> Near {
        let b = Bounds::of(tris.iter().flatten());
        let most = (0..3).map(|k| b.lo[k].abs().max(b.hi[k].abs())).fold(1e-300, f64::max);
        let unit = most / (1 << 24) as f64;
        let boxes: Vec<Aabb> = tris.iter().map(|t| Aabb::of(&t.map(|p| snap(p, unit)))).collect();
        Near { tree: Bvh::new(&boxes), unit, stack: Vec::new() }
    }

    /// Whether `is` holds for a triangle whose box comes within `r` of the box around these points.
    pub fn any(&mut self, points: &[D3], r: f64, is: impl FnMut(u32) -> bool) -> bool {
        let b = Bounds::of(points);
        let edge = |v: D3, by: f64| v.map(|v| ((v + by) / self.unit).clamp(-1e9, 1e9) as i32);
        let q = Aabb { lo: edge(b.lo, -r).map(|v| v - 1), hi: edge(b.hi, r).map(|v| v + 1) };
        self.tree.any(|b| b.meets(&q), &mut self.stack, is)
    }

    /// Those whose box comes within `r` of `p`: far fewer than around a box, where `r` is how far away most are.
    pub fn around(&mut self, p: D3, r: f64, mut hit: impl FnMut(u32)) {
        let (p, r) = (p.map(|v| v / self.unit), r / self.unit + 2.0);
        let meets = |b: &Aabb| {
            let off: D3 = std::array::from_fn(|k| (b.lo[k] as f64 - p[k]).max(p[k] - b.hi[k] as f64).max(0.0));
            dot(off, off) <= r * r
        };
        self.tree.any(meets, &mut self.stack, |t| {
            hit(t);
            false
        });
    }
}
