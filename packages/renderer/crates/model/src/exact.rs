//! Planes with integer coefficients and the points where three of them meet.
//!
//! Input vertices are integers below `LIMIT` = 2^26 in size. A cut creates
//! points that are not on the grid, so a point is kept as the exact rational
//! `(x, y, z) / w`, never rounded while a boolean runs. Sizes, worst case:
//!
//! | value | bits |
//! |---|---|
//! | plane normal, a cross product of differences | 55 |
//! | plane offset | 83 |
//! | point `w`, a determinant of three normals | 168 |
//! | point `x`, `y`, `z` | 196 |
//! | side test `n . p + d w` | 253 |
//!
//! so every side test fits 256 bits. Comparing two points needs 364 bits and
//! the orientation of three 565, both only when floating point can't tell.

use crate::int::{I256, Int, mul_i128};
use std::cmp::Ordering;

pub const LIMIT: i32 = 1 << 26;
pub type V3 = [i32; 3];

/// A sum of a few products of correctly rounded inputs is off by less than this share of the terms' sizes.
const EPS: f64 = 2e-15;
/// Two approximations of one point differ by less than this, in grid units.
pub const APPROX: f64 = 1e-6;

#[derive(Clone, Debug)]
pub struct Plane {
    pub n: [i64; 3],
    pub d: i128,
    nf: [f64; 3],
    df: f64,
    /// Everything about it at a grid point fits 64 bits.
    small: bool,
}

/// The nearest number, quickly for the ones that fit 64 bits.
fn float(v: i128) -> f64 {
    if let Ok(v) = i64::try_from(v) { v as f64 } else { v as f64 }
}

fn gcd(mut a: u64, mut b: u64) -> u64 {
    if a == 0 || b == 0 {
        return a | b;
    }
    let shift = (a | b).trailing_zeros();
    a >>= a.trailing_zeros();
    while b != 0 {
        b >>= b.trailing_zeros();
        if a > b {
            std::mem::swap(&mut a, &mut b);
        }
        b -= a;
    }
    a << shift
}

impl Plane {
    fn new(n: [i64; 3], p: V3) -> Plane {
        // Below 2^34 times 2^26, four times.
        let small = n.iter().all(|v| v.unsigned_abs() < 1 << 34);
        let d = if small { -(0..3).map(|i| n[i] * p[i] as i64).sum::<i64>() as i128 } else { -(0..3).map(|i| n[i] as i128 * p[i] as i128).sum::<i128>() };
        Plane { n, d, nf: n.map(|v| v as f64), df: float(d), small }
    }

    /// The plane of a counter-clockwise triangle, in lowest terms, or `None` for one without area.
    pub fn of(v: &[V3; 3]) -> Option<Plane> {
        let e = |a: usize, i: usize| v[a][i] as i64 - v[0][i] as i64;
        let c = |i: usize, j: usize| e(1, i) * e(2, j) - e(1, j) * e(2, i);
        let n = [c(1, 2), c(2, 0), c(0, 1)];
        let g = gcd(gcd(n[0].unsigned_abs(), n[1].unsigned_abs()), n[2].unsigned_abs()) as i64;
        if g == 0 {
            return None;
        }
        Some(Plane::new(n.map(|v| v / g), v[0]))
    }

    /// The plane through edge `a -> b` along axis `k`, positive on the inside of
    /// a counter-clockwise polygon whose normal has sign `up` on `k`.
    pub fn edge(a: V3, b: V3, k: usize, up: i32) -> Plane {
        let (i, j) = ((k + 1) % 3, (k + 2) % 3);
        let mut n = [0i64; 3];
        n[i] = -(b[j] as i64 - a[j] as i64) * up as i64;
        n[j] = (b[i] as i64 - a[i] as i64) * up as i64;
        Plane::new(n, a)
    }

    /// The axis its normal leans to most.
    pub fn axis(&self) -> usize {
        let a = self.n.map(|v| v.abs());
        if a[0] >= a[1] && a[0] >= a[2] {
            0
        } else if a[1] >= a[2] {
            1
        } else {
            2
        }
    }

    pub fn unit_normal(&self) -> [f64; 3] {
        let l = self.nf.iter().map(|v| v * v).sum::<f64>().sqrt();
        self.nf.map(|v| v / l)
    }

    pub fn side_v(&self, p: V3) -> i32 {
        let t = [self.nf[0] * p[0] as f64, self.nf[1] * p[1] as f64, self.nf[2] * p[2] as f64, self.df];
        if let Some(s) = certain(&t) {
            return s;
        }
        if self.small {
            return (self.d as i64 + (0..3).map(|i| self.n[i] * p[i] as i64).sum::<i64>()).signum() as i32;
        }
        let s = self.d + (0..3).map(|i| self.n[i] as i128 * p[i] as i128).sum::<i128>();
        s.signum() as i32
    }

    /// Which side of the plane a point is on: 1, 0 or -1, always right.
    pub fn side(&self, p: &Point) -> i32 {
        let big = match &p.exact {
            Exact::Grid(v) => return self.side_v(*v),
            Exact::Ratio(big) => big,
        };
        let t = [self.nf[0] * p.f[0], self.nf[1] * p.f[1], self.nf[2] * p.f[2], self.df * p.f[3]];
        if let Some(s) = certain(&t) {
            return s;
        }
        let mut s = I256::from_i128(self.d).mul(big[3]);
        for i in 0..3 {
            s = s.add(I256::from_i128(self.n[i] as i128).mul(big[i]));
        }
        s.sign()
    }

    /// The sign of the normal against a direction.
    pub fn along(&self, dir: &Dir) -> i32 {
        let t = [self.nf[0] * dir.f[0], self.nf[1] * dir.f[1], self.nf[2] * dir.f[2], 0.0];
        if let Some(s) = certain(&t) {
            return s;
        }
        let mut s = I256::ZERO;
        for i in 0..3 {
            s = s.add(mul_i128(self.n[i] as i128, dir.v[i]));
        }
        s.sign()
    }
}

#[inline]
fn certain(t: &[f64; 4]) -> Option<i32> {
    let sum = t[0] + t[1] + t[2] + t[3];
    let size = t[0].abs() + t[1].abs() + t[2].abs() + t[3].abs();
    if sum.abs() > size * EPS { Some(if sum > 0.0 { 1 } else { -1 }) } else { None }
}

/// The direction of the line two planes share.
pub struct Dir {
    v: [i128; 3],
    f: [f64; 3],
}

impl Dir {
    /// `a.n x b.n`, times `sign`.
    pub fn cross(a: &Plane, b: &Plane, sign: i128) -> Dir {
        let c = |i: usize, j: usize| sign * (a.n[i] as i128 * b.n[j] as i128 - a.n[j] as i128 * b.n[i] as i128);
        let v = [c(1, 2), c(2, 0), c(0, 1)];
        Dir { v, f: v.map(float) }
    }
}

#[derive(Clone, Debug)]
pub enum Exact {
    Grid(V3),
    /// Numerators and a positive denominator.
    Ratio(Box<[I256; 4]>),
}

#[derive(Clone, Debug)]
pub struct Point {
    pub exact: Exact,
    f: [f64; 4],
    /// Cartesian, within `APPROX / 2`.
    pub c: [f64; 3],
}

impl Point {
    pub fn grid(v: V3) -> Point {
        let c = v.map(|v| v as f64);
        Point { exact: Exact::Grid(v), f: [c[0], c[1], c[2], 1.0], c }
    }

    /// Where three planes meet. The caller knows that they do.
    pub fn meet(a: &Plane, b: &Plane, c: &Plane) -> Point {
        // Architecture mostly cuts at grid points: guess one, and see whether it is on all three.
        if let Some(v) = Self::guess(a, b, c)
            && [a, b, c].iter().all(|p| p.side_v(v) == 0)
        {
            return Point::grid(v);
        }
        let cross = |p: &Plane, q: &Plane| {
            let c = |i: usize, j: usize| p.n[i] as i128 * q.n[j] as i128 - p.n[j] as i128 * q.n[i] as i128;
            [c(1, 2), c(2, 0), c(0, 1)]
        };
        let (bc, ca, ab) = (cross(b, c), cross(c, a), cross(a, b));
        let mut w = I256::ZERO;
        for i in 0..3 {
            w = w.add(mul_i128(a.n[i] as i128, bc[i]));
        }
        debug_assert!(!w.is_zero());
        let flip = w.is_neg();
        let mut h = [w; 4];
        for i in 0..3 {
            h[i] = mul_i128(a.d, bc[i]).add(mul_i128(b.d, ca[i])).add(mul_i128(c.d, ab[i]));
            if !flip {
                h[i] = h[i].neg();
            }
        }
        if flip {
            h[3] = w.neg();
        }
        let f = h.map(|v| v.to_f64());
        let c = [f[0] / f[3], f[1] / f[3], f[2] / f[3]];
        // The guess may have been too rough.
        let r = c.map(|v| (v + 0.5).floor());
        if (0..3).all(|i| (c[i] - r[i]).abs() < APPROX) {
            let on = (0..3).all(|i| h[3].mul(I256::from_i128(r[i] as i128)) == h[i]);
            if on {
                return Point::grid(r.map(|v| v as i32));
            }
        }
        Point { exact: Exact::Ratio(Box::new(h)), f, c }
    }

    fn guess(a: &Plane, b: &Plane, c: &Plane) -> Option<V3> {
        let cross = |p: &[f64; 3], q: &[f64; 3]| [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
        let (bc, ca, ab) = (cross(&b.nf, &c.nf), cross(&c.nf, &a.nf), cross(&a.nf, &b.nf));
        let w = a.nf[0] * bc[0] + a.nf[1] * bc[1] + a.nf[2] * bc[2];
        let at = [0, 1, 2].map(|i| -(a.df * bc[i] + b.df * ca[i] + c.df * ab[i]) / w);
        let on = at.map(|v| (v + 0.5).floor());
        (0..3).all(|i| (at[i] - on[i]).abs() < 1e-3 && on[i].abs() < LIMIT as f64).then(|| on.map(|v| v as i32))
    }

    pub fn round(&self) -> V3 {
        match self.exact {
            Exact::Grid(v) => v,
            Exact::Ratio(_) => self.c.map(|v| (v + 0.5).floor() as i32),
        }
    }

    fn wide<const N: usize>(&self) -> [Int<N>; 4] {
        match &self.exact {
            Exact::Grid(v) => {
                let g = |v: i32| Int::<N>::from_i128(v as i128);
                [g(v[0]), g(v[1]), g(v[2]), g(1)]
            }
            Exact::Ratio(h) => [h[0].widen(), h[1].widen(), h[2].widen(), h[3].widen()],
        }
    }

    pub fn cmp_axis(&self, o: &Point, i: usize) -> Ordering {
        if let (Exact::Grid(a), Exact::Grid(b)) = (&self.exact, &o.exact) {
            return a[i].cmp(&b[i]);
        }
        let d = self.c[i] - o.c[i];
        if d.abs() > APPROX {
            return if d < 0.0 { Ordering::Less } else { Ordering::Greater };
        }
        let (a, b) = (self.wide::<6>(), o.wide::<6>());
        a[i].mul(b[3]).sub(b[i].mul(a[3])).sign().cmp(&0)
    }

    pub fn same(&self, o: &Point) -> bool {
        match (&self.exact, &o.exact) {
            (Exact::Grid(a), Exact::Grid(b)) => a == b,
            (Exact::Ratio(_), Exact::Ratio(_)) => (0..3).all(|i| self.cmp_axis(o, i) == Ordering::Equal),
            _ => false,
        }
    }
}

/// The turn of `a -> b -> c` seen on axes `i`, `j`: 1 counter-clockwise, 0 straight, -1 clockwise.
pub fn turn(a: &Point, b: &Point, c: &Point, i: usize, j: usize) -> i32 {
    if let (Exact::Grid(a), Exact::Grid(b), Exact::Grid(c)) = (&a.exact, &b.exact, &c.exact) {
        let d = |p: &V3, k: usize| p[k] as i64 - a[k] as i64;
        return (d(b, i) * d(c, j) - d(b, j) * d(c, i)).signum() as i32;
    }
    // Coordinates are good to APPROX / 2, so differences are to APPROX.
    let (bx, by, cx, cy) = (b.c[i] - a.c[i], b.c[j] - a.c[j], c.c[i] - a.c[i], c.c[j] - a.c[j]);
    let det = bx * cy - by * cx;
    let err = APPROX * (bx.abs() + by.abs() + cx.abs() + cy.abs() + 1.0) + det.abs() * 1e-14;
    if det.abs() > err {
        return if det > 0.0 { 1 } else { -1 };
    }
    let (a, b, c) = (a.wide::<10>(), b.wide::<10>(), c.wide::<10>());
    let m = |p: &[Int<10>; 4], q: &[Int<10>; 4]| p[i].mul(q[j]).sub(p[j].mul(q[i]));
    a[3].mul(m(&b, &c)).add(b[3].mul(m(&c, &a))).add(c[3].mul(m(&a, &b))).sign()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worst_case_sizes_fit() {
        let m = LIMIT - 1;
        let tris = [
            [[-m, -m, -m], [m, -m, m], [-m, m, m - 1]],
            [[m, m, -m], [-m, m - 3, m], [m - 7, -m, m]],
            [[m, -m, m], [m - 1, m, -m], [-m, -m + 5, -m]],
        ];
        let p: Vec<Plane> = tris.iter().map(|t| Plane::of(t).unwrap()).collect();
        let x = Point::meet(&p[0], &p[1], &p[2]);
        for q in &p {
            assert_eq!(q.side(&x), 0);
            assert_eq!(q.side(&Point::meet(&p[2], &p[0], &p[1])), 0);
        }
        assert!(x.same(&Point::meet(&p[1], &p[0], &p[2])));
    }

    #[test]
    fn meets_on_the_grid_become_grid_points() {
        let a = Plane::of(&[[5, 0, 0], [5, 9, 0], [5, 0, 7]]).unwrap();
        let b = Plane::of(&[[0, -3, 0], [1, -3, 0], [0, -3, 4]]).unwrap();
        let c = Plane::of(&[[0, 0, 8], [1, 0, 8], [0, 1, 8]]).unwrap();
        assert!(matches!(Point::meet(&a, &b, &c).exact, Exact::Grid([5, -3, 8])));
    }

    #[test]
    fn turn_sees_a_straight_line_through_ratios() {
        let k = Plane::of(&[[0, 0, 0], [1, 0, 0], [0, 1, 0]]).unwrap();
        let line = Plane::edge([0, 0, 0], [3, 7, 0], 2, 1);
        let at = |x: i32, dx: i32| Point::meet(&k, &line, &Plane::edge([x, 0, 0], [x + dx, 11, 0], 2, 1));
        let (a, b, c) = (at(1, 2), at(5, 3), at(9, 1));
        assert_eq!(turn(&a, &b, &c, 0, 1), 0);
        assert_eq!(turn(&a, &b, &Point::grid([9, 22, 0]), 0, 1), 1);
        assert_eq!(turn(&a, &b, &Point::grid([9, 20, 0]), 0, 1), -1);
    }
}
