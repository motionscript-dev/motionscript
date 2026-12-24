//! A closed surface on the integer grid, and the checks a solid must pass.

use crate::exact::{LIMIT, Plane, V3};
use crate::fast::{FastMap, Fnv};

/// Closed: every triangle edge is matched by as many running the other way.
/// Edges may be shared by more than two triangles where parts touch, and a
/// triangle may have no area; neither harms a boolean.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Solid {
    pub verts: Vec<V3>,
    /// Counter-clockwise from outside.
    pub tris: Vec<[u32; 3]>,
    /// One per triangle: which face of which shape it came from.
    pub surface: Vec<u32>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Check {
    /// Directed edges without a partner.
    pub open_edges: usize,
    /// Undirected edges with more than two triangles.
    pub crowded_edges: usize,
    pub flat_tris: usize,
}

impl Solid {
    pub fn corners(&self, t: usize) -> [V3; 3] {
        self.tris[t].map(|v| self.verts[v as usize])
    }

    pub fn check(&self) -> Check {
        let mut edges: FastMap<(u32, u32), (i32, i32)> = FastMap::default();
        let mut c = Check::default();
        for (i, t) in self.tris.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                let e = edges.entry((a.min(b), a.max(b))).or_default();
                e.0 += if a < b { 1 } else { -1 };
                e.1 += 1;
            }
            c.flat_tris += Plane::of(&self.corners(i)).is_none() as usize;
        }
        for (balance, count) in edges.values() {
            c.open_edges += balance.unsigned_abs() as usize;
            c.crowded_edges += (*count > 2) as usize;
        }
        c
    }

    pub fn closed(&self) -> bool {
        let mut edges: FastMap<(u32, u32), i32> = FastMap::default();
        for t in &self.tris {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
        edges.values().all(|n| *n == 0)
    }

    /// Six times the volume, exactly.
    pub fn volume6(&self) -> i128 {
        (0..self.tris.len())
            .map(|t| {
                let [a, b, c] = self.corners(t).map(|p| p.map(|v| v as i128));
                a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
            })
            .sum()
    }

    pub fn volume(&self) -> f64 {
        self.volume6() as f64 / 6.0
    }

    pub fn area(&self) -> f64 {
        (0..self.tris.len())
            .map(|t| {
                let v = self.corners(t);
                let e = |a: usize, i: usize| v[a][i] as f64 - v[0][i] as f64;
                let c = |i: usize, j: usize| e(1, i) * e(2, j) - e(1, j) * e(2, i);
                (c(1, 2).powi(2) + c(2, 0).powi(2) + c(0, 1).powi(2)).sqrt() / 2.0
            })
            .sum()
    }

    /// Turns around `p`, from solid angles in floating point: shares nothing with the exact code it checks.
    pub fn winding(&self, p: [f64; 3]) -> f64 {
        let mut sum = 0.0;
        for t in 0..self.tris.len() {
            let v = self.corners(t).map(|c| [c[0] as f64 - p[0], c[1] as f64 - p[1], c[2] as f64 - p[2]]);
            let dot = |a: &[f64; 3], b: &[f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            let l = [0, 1, 2].map(|i| dot(&v[i], &v[i]).sqrt());
            let [a, b, c] = &v;
            let det = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
            let den = l[0] * l[1] * l[2] + dot(a, b) * l[2] + dot(b, c) * l[0] + dot(c, a) * l[1];
            sum += 2.0 * det.atan2(den);
        }
        sum / (4.0 * std::f64::consts::PI)
    }

    /// Of the vertices and indices, as bytes, so it is the same on every machine or not at all.
    pub fn hash(&self) -> u64 {
        let mut h = Fnv::default();
        self.verts.iter().flatten().for_each(|v| h.word(*v as u32));
        self.tris.iter().flatten().for_each(|v| h.word(*v));
        self.surface.iter().for_each(|v| h.word(*v));
        h.0
    }

    pub fn moved(&self, by: V3) -> Solid {
        let mut s = self.clone();
        for v in &mut s.verts {
            for i in 0..3 {
                v[i] += by[i];
            }
        }
        s
    }

    /// Side by side, without a boolean: for parts known to be apart.
    pub fn append(&mut self, o: &Solid) {
        let base = self.verts.len() as u32;
        self.verts.extend_from_slice(&o.verts);
        self.tris.extend(o.tris.iter().map(|t| t.map(|v| v + base)));
        self.surface.extend_from_slice(&o.surface);
    }

    pub fn in_range(&self) -> bool {
        self.verts.iter().flatten().all(|v| v.abs() < LIMIT)
    }
}
