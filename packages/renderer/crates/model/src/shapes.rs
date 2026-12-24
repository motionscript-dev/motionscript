//! Box, cylinder and sphere, placed in floating point and snapped to the grid once.
//! Vertices are shared, so a snapped shape is closed whatever the snap does to it.

use crate::exact::V3;
use crate::solid::Solid;

#[cfg(feature = "libm")]
pub fn sin_cos(a: f64) -> (f64, f64) {
    (libm::sin(a), libm::cos(a))
}
#[cfg(not(feature = "libm"))]
pub fn sin_cos(a: f64) -> (f64, f64) {
    a.sin_cos()
}

/// Rows of a rotation, and an offset, both in grid units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub m: [[f64; 3]; 3],
    pub at: [f64; 3],
}

impl Place {
    pub const HOME: Place = Place { m: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], at: [0.0; 3] };

    pub fn at(x: f64, y: f64, z: f64) -> Place {
        Place { at: [x, y, z], ..Place::HOME }
    }

    /// Turns about x, then y, then z, in radians.
    pub fn turned(self, r: [f64; 3]) -> Place {
        let (sx, cx) = sin_cos(r[0]);
        let (sy, cy) = sin_cos(r[1]);
        let (sz, cz) = sin_cos(r[2]);
        let m = [
            [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
            [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
            [-sy, cy * sx, cy * cx],
        ];
        Place { m, ..self }
    }

    pub fn snap(&self, p: [f64; 3]) -> V3 {
        [0, 1, 2].map(|i| {
            let r = &self.m[i];
            (r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + self.at[i] + 0.5).floor() as i32
        })
    }
}

/// `size` is the whole extent, in grid units. Surfaces 0 to 5.
pub fn cuboid(size: [f64; 3], place: &Place) -> Solid {
    let mut s = Solid::default();
    for i in 0..8 {
        let c = |k: usize| if i >> k & 1 == 1 { size[k] / 2.0 } else { -size[k] / 2.0 };
        s.verts.push(place.snap([c(0), c(1), c(2)]));
    }
    for (f, q) in [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]].iter().enumerate() {
        s.tris.push([q[0], q[1], q[2]]);
        s.tris.push([q[0], q[2], q[3]]);
        s.surface.extend([f as u32; 2]);
    }
    s
}

/// Along y. Surfaces: 0 the side, 1 the top, 2 the bottom.
pub fn cylinder(radius: f64, height: f64, segments: u32, place: &Place) -> Solid {
    let n = segments.max(3);
    let mut s = Solid::default();
    for i in 0..n {
        let (sin, cos) = sin_cos(i as f64 / n as f64 * std::f64::consts::TAU);
        s.verts.push(place.snap([radius * sin, height / 2.0, radius * cos]));
        s.verts.push(place.snap([radius * sin, -height / 2.0, radius * cos]));
    }
    for i in 0..n {
        let j = (i + 1) % n;
        s.tris.push([i * 2, i * 2 + 1, j * 2 + 1]);
        s.tris.push([i * 2, j * 2 + 1, j * 2]);
        s.surface.extend([0; 2]);
    }
    for i in 1..n - 1 {
        s.tris.push([0, i * 2, i * 2 + 2]);
        s.tris.push([1, i * 2 + 3, i * 2 + 1]);
        s.surface.extend([1, 2]);
    }
    s
}

pub fn sphere(radius: f64, segments: u32, rings: u32, place: &Place) -> Solid {
    let (n, m) = (segments.max(3), rings.max(2));
    let mut s = Solid::default();
    s.verts.push(place.snap([0.0, radius, 0.0]));
    for r in 1..m {
        let (sr, cr) = sin_cos(r as f64 / m as f64 * std::f64::consts::PI);
        for i in 0..n {
            let (sin, cos) = sin_cos(i as f64 / n as f64 * std::f64::consts::TAU);
            s.verts.push(place.snap([radius * sr * sin, radius * cr, radius * sr * cos]));
        }
    }
    s.verts.push(place.snap([0.0, -radius, 0.0]));
    let last = s.verts.len() as u32 - 1;
    let at = |r: u32, i: u32| 1 + (r - 1) * n + i % n;
    for i in 0..n {
        s.tris.push([0, at(1, i), at(1, i + 1)]);
        for r in 1..m - 1 {
            s.tris.push([at(r, i), at(r + 1, i), at(r + 1, i + 1)]);
            s.tris.push([at(r, i), at(r + 1, i + 1), at(r, i + 1)]);
        }
        s.tris.push([last, at(m - 1, i + 1), at(m - 1, i)]);
    }
    s.surface = vec![0; s.tris.len()];
    s
}

/// For comparing builds: trigonometry's raw bits, or the corners it leads to.
pub fn round_hash(seed: u64, snapped: bool) -> u64 {
    let mut h = crate::fast::Fnv::default();
    let radius = 1000.0 * (1.0 + (seed * 7919 % 60_000) as f64) + 0.123;
    let n = 3 + (seed % 253) as u32;
    if snapped {
        let place = Place::HOME.turned([seed as f64 * 0.37, seed as f64 * 0.73, seed as f64 * 0.11]);
        for s in [sphere(radius, n, n / 2, &place), cylinder(radius, radius * 1.5, n, &place)] {
            s.verts.iter().flatten().for_each(|v| h.word(*v as u32));
        }
    } else {
        for i in 0..n {
            let (s, c) = sin_cos(i as f64 / n as f64 * std::f64::consts::TAU + seed as f64 * 0.37);
            for b in [s.to_bits(), c.to_bits()] {
                h.word(b as u32);
                h.word((b >> 32) as u32);
            }
        }
    }
    h.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shapes_are_closed_and_face_out() {
        let p = Place::at(50.0, -20.0, 9.0).turned([0.3, 1.1, -0.4]);
        let ball = 4.0 / 3.0 * std::f64::consts::PI * 1e12;
        for (s, v) in [
            (cuboid([1000.0, 2000.0, 3000.0], &p), 6e9),
            (cylinder(1000.0, 5000.0, 256, &p), std::f64::consts::PI * 5e9),
            (sphere(10000.0, 128, 64, &p), ball),
        ] {
            let c = s.check();
            assert_eq!((c.open_edges, c.crowded_edges, c.flat_tris), (0, 0, 0));
            assert!((s.volume() / v - 1.0).abs() < 0.01, "{} against {v}", s.volume());
        }
    }
}
