//! A closed surface on the integer grid, and the checks a solid must pass.

use crate::exact::{LIMIT, Plane, V3};
use crate::fast::{FastMap, Fnv};
use crate::math::{Affine, D3, atan2, cross, dot, len};

/// Set in a triangle's surface when a cut left it facing against the shape it came from.
pub const FLIPPED: u32 = 1 << 31;

/// Closed: every triangle edge is matched by as many running the other way.
/// Edges may be shared by more than two triangles where parts touch, and a
/// triangle may have no area; neither harms a boolean.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Solid {
    pub verts: Vec<V3>,
    /// Counter-clockwise from outside.
    pub tris: Vec<[u32; 3]>,
    /// One per triangle: which facet of which shape it came from, and `FLIPPED`.
    pub surface: Vec<u32>,
}

/// Whether every edge is matched by as many running the other way.
pub fn balanced(tris: &[[u32; 3]]) -> bool {
    let mut edges: FastMap<(u32, u32), i32> = FastMap::default();
    for t in tris {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
        }
    }
    edges.values().all(|n| *n == 0)
}

/// The nearest point of the grid.
pub fn snap(p: D3, unit: f64) -> V3 {
    p.map(|v| round(v / unit) as i32)
}

/// What is written with few digits often lies halfway, where two ways to compute it could end up on two sides. So the
/// limit is a little beside that.
pub fn round(v: f64) -> f64 {
    (v + 0.50037).floor()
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
    /// A shape on the grid, its facet n as surface `base + n`. Corners are shared, so it stays closed wherever they snap.
    pub fn of(body: &Body, place: &Affine, unit: f64, base: u32) -> Solid {
        let turned = (body.volume() < 0.0) != (place.det() < 0.0);
        Solid {
            verts: body.points.iter().map(|p| snap(place.point(*p), unit)).collect(),
            tris: body.tris.iter().map(|&[a, b, c]| if turned { [a, c, b] } else { [a, b, c] }).collect(),
            surface: body.facets.iter().map(|f| f + base).collect(),
        }
    }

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
        balanced(&self.tris)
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
                len([c(1, 2), c(2, 0), c(0, 1)]) / 2.0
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
            sum += 2.0 * atan2(det, den);
        }
        sum / (4.0 * std::f64::consts::PI)
    }

    /// Of the vertices and indices, as bytes, so it is the same on every machine or not at all.
    pub fn hash(&self) -> u128 {
        let mut h = Fnv::default();
        self.verts.iter().flatten().for_each(|v| h.word(*v as u32));
        self.tris.iter().flatten().for_each(|v| h.word(*v));
        self.surface.iter().for_each(|v| h.word(*v));
        h.0
    }

    pub fn in_range(&self) -> bool {
        self.verts.iter().flatten().all(|v| (-LIMIT + 1..LIMIT).contains(v))
    }
}

/// A shape's surface with shared corners. A facet is flat, and one of its triangles tells its normals and UVs.
#[derive(Clone, Debug, Default)]
pub struct Body {
    pub points: Vec<D3>,
    pub tris: Vec<[u32; 3]>,
    /// Per triangle.
    pub facets: Vec<u32>,
    /// Per facet, its largest triangle in the `Source`, its plane's normal and its face. What a detail step made has a
    /// number into its styles in place of a face.
    pub refs: Vec<u32>,
    pub normals: Vec<D3>,
    pub faces: Vec<u16>,
    /// Whether it is one triangle only, so no point of it can have a normal from outside that.
    pub lone: Vec<bool>,
}

impl Body {
    pub fn is_closed(&self) -> bool {
        balanced(&self.tris)
    }

    pub fn volume(&self) -> f64 {
        self.tris.iter().map(|t| t.map(|v| self.points[v as usize])).map(|[a, b, c]| dot(a, cross(b, c)) / 6.0).sum()
    }
}
