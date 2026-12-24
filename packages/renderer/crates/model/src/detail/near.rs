//! Triangles by where they are.

use crate::math::*;
use crate::solid::snap;
use ms_solid::bvh::{Aabb, Bvh};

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

    /// The work its questions took since this was last asked, as `Limits` counts it.
    pub fn work(&mut self) -> u64 {
        3 * self.tree.looks.take()
    }

    /// Whether `is` holds for a triangle whose box comes within `r` of the box around these points.
    pub fn any(&mut self, points: &[D3], r: f64, mut is: impl FnMut(u32) -> bool) -> bool {
        self.ask(points, r, &mut is)
    }

    /// One function for all, as each kind of it is 3 KB.
    fn ask(&mut self, points: &[D3], r: f64, is: &mut dyn FnMut(u32) -> bool) -> bool {
        let b = Bounds::of(points);
        let edge = |v: D3, by: f64| v.map(|v| ((v + by) / self.unit).clamp(-1e9, 1e9) as i32);
        let q = Aabb { lo: edge(b.lo, -r).map(|v| v - 1), hi: edge(b.hi, r).map(|v| v + 1) };
        self.tree.any(|b| b.meets(&q), &mut self.stack, is)
    }
}
