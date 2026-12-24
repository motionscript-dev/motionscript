//! Small vectors, placement, and the crate's only door to trigonometry: `libm`, so that WASM and native agree on
//! every bit. The standard library's `sin` and friends differ between platforms.

pub type D2 = [f64; 2];
pub type D3 = [f64; 3];

pub use std::f64::consts::{FRAC_PI_2, PI, TAU};

/// Exact where it all but is, at the quarters: so a full turn ends where it began.
pub fn sin_cos(a: f64) -> (f64, f64) {
    let (s, c) = (libm::sin(a), libm::cos(a));
    match (s.abs() < 1e-14, c.abs() < 1e-14) {
        (true, _) => (0.0, c.signum()),
        (_, true) => (s.signum(), 0.0),
        _ => (s, c),
    }
}
pub fn acos(v: f64) -> f64 {
    libm::acos(v)
}
pub fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}
pub fn cos_deg(d: f64) -> f64 {
    sin_cos_deg(d).1
}

/// Exact at every quarter turn, so a part turned by one stays on the grid.
pub fn sin_cos_deg(d: f64) -> (f64, f64) {
    let quarters = d / 90.0;
    if quarters == quarters.floor() && quarters.abs() < 1e9 {
        return [(0.0, 1.0), (1.0, 0.0), (0.0, -1.0), (-1.0, 0.0)][(quarters as i64).rem_euclid(4) as usize];
    }
    sin_cos(d * (PI / 180.0))
}

pub fn add(a: D3, b: D3) -> D3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn sub(a: D3, b: D3) -> D3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn mul(a: D3, s: f64) -> D3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub fn dot(a: D3, b: D3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: D3, b: D3) -> D3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
pub fn len(a: D3) -> f64 {
    dot(a, a).sqrt()
}
/// Zero stays zero.
pub fn unit(a: D3) -> D3 {
    let l = len(a);
    if l > 0.0 { mul(a, 1.0 / l) } else { [0.0; 3] }
}
/// To about three digits, for people.
pub fn rough(v: f64) -> f64 {
    let mut by = 1.0;
    while v.abs() * by < 100.0 && by < 1e12 {
        by *= 10.0;
    }
    (v * by).round() / by + 0.0
}
/// `a` with a length of one, or `or`, or up, if it has no direction: a normal has to point somewhere.
pub fn unit_or(a: D3, or: D3) -> D3 {
    [unit(a), unit(or), [0.0, 1.0, 0.0]].into_iter().find(|n| *n != [0.0; 3]).unwrap()
}
pub fn lerp(a: D3, b: D3, t: f64) -> D3 {
    [0, 1, 2].map(|i| a[i] + (b[i] - a[i]) * t)
}
pub fn dist2(a: D2, b: D2) -> f64 {
    ((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])).sqrt()
}

/// Turns `v` about the unit vector `axis`.
pub fn turn_about(v: D3, axis: D3, angle: f64) -> D3 {
    let (s, c) = sin_cos(angle);
    let along = mul(axis, dot(axis, v) * (1.0 - c));
    add(add(mul(v, c), mul(cross(axis, v), s)), along)
}

/// `m` holds rows: `p -> m p + at`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub m: [D3; 3],
    pub at: D3,
}

impl Affine {
    pub const HOME: Affine = Affine { m: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], at: [0.0; 3] };

    pub fn at(at: D3) -> Affine {
        Affine { at, ..Affine::HOME }
    }

    pub fn scaled(s: D3) -> Affine {
        Affine { m: [[s[0], 0.0, 0.0], [0.0, s[1], 0.0], [0.0, 0.0, s[2]]], at: [0.0; 3] }
    }

    /// Degrees, in the engine's order: `Rx Ry Rz`, so z turns first.
    pub fn turned(r: D3) -> Affine {
        let [(sx, cx), (sy, cy), (sz, cz)] = r.map(sin_cos_deg);
        let m = [
            [cy * cz, -cy * sz, sy],
            [cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy],
            [sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy],
        ];
        Affine { m, at: [0.0; 3] }
    }

    /// From the images of the axes.
    pub fn columns(x: D3, y: D3, z: D3, at: D3) -> Affine {
        Affine { m: [0, 1, 2].map(|i| [x[i], y[i], z[i]]), at }
    }

    pub fn column(&self, i: usize) -> D3 {
        [self.m[0][i], self.m[1][i], self.m[2][i]]
    }

    pub fn dir(&self, p: D3) -> D3 {
        self.m.map(|r| dot(r, p))
    }

    pub fn point(&self, p: D3) -> D3 {
        add(self.dir(p), self.at)
    }

    /// `o` first, then this.
    pub fn after(&self, o: &Affine) -> Affine {
        let c = [0, 1, 2].map(|i| self.dir(o.column(i)));
        Affine::columns(c[0], c[1], c[2], self.point(o.at))
    }

    pub fn det(&self) -> f64 {
        dot(self.m[0], cross(self.m[1], self.m[2]))
    }

    pub fn inverse(&self) -> Affine {
        let d = 1.0 / self.det();
        let c = [cross(self.m[1], self.m[2]), cross(self.m[2], self.m[0]), cross(self.m[0], self.m[1])].map(|c| mul(c, d));
        let home = Affine::columns(c[0], c[1], c[2], [0.0; 3]);
        Affine { at: mul(home.dir(self.at), -1.0), ..home }
    }

    /// Takes a surface's normals along, through uneven scales and mirrors.
    pub fn normals(&self) -> Affine {
        let i = self.inverse();
        Affine { m: [i.column(0), i.column(1), i.column(2)], at: [0.0; 3] }
    }

    /// The turn in it, with the first axis kept and the first two axes' plane kept.
    pub fn frame(&self) -> Affine {
        let x = unit(self.column(0));
        let y = self.column(1);
        let y = unit(sub(y, mul(x, dot(x, y))));
        Affine::columns(x, y, cross(x, y), self.at)
    }

    /// If it keeps every length.
    pub fn is_rigid(&self) -> bool {
        let c = [0, 1, 2].map(|i| self.column(i));
        (0..3).all(|i| (dot(c[i], c[i]) - 1.0).abs() < 1e-9 && dot(c[i], c[(i + 1) % 3]).abs() < 1e-9)
    }

    /// If it only turns by quarters, mirrors and moves: that turn, exactly.
    pub fn quarter(&self) -> Option<[[i32; 3]; 3]> {
        let mut out = [[0; 3]; 3];
        for i in 0..3 {
            for j in 0..3 {
                let r = (self.m[i][j] + 0.5).floor();
                if (self.m[i][j] - r).abs() > 1e-11 || r.abs() > 1.0 {
                    return None;
                }
                out[i][j] = r as i32;
            }
        }
        Some(out)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub lo: D3,
    pub hi: D3,
}

impl Bounds {
    pub const EMPTY: Bounds = Bounds { lo: [f64::INFINITY; 3], hi: [f64::NEG_INFINITY; 3] };

    pub fn of<'a>(points: impl IntoIterator<Item = &'a D3>) -> Bounds {
        let mut b = Bounds::EMPTY;
        points.into_iter().for_each(|p| b.add(*p));
        b
    }

    pub fn is_empty(&self) -> bool {
        (0..3).any(|i| self.lo[i] > self.hi[i])
    }

    pub fn add(&mut self, p: D3) {
        for i in 0..3 {
            self.lo[i] = if p[i] < self.lo[i] { p[i] } else { self.lo[i] };
            self.hi[i] = if p[i] > self.hi[i] { p[i] } else { self.hi[i] };
        }
    }

    pub fn join(&mut self, o: &Bounds) {
        if !o.is_empty() {
            self.add(o.lo);
            self.add(o.hi);
        }
    }

    pub fn meet(&self, o: &Bounds) -> Bounds {
        Bounds { lo: [0, 1, 2].map(|i| self.lo[i].max(o.lo[i])), hi: [0, 1, 2].map(|i| self.hi[i].min(o.hi[i])) }
    }

    /// Around the box `a` takes this one to.
    pub fn through(&self, a: &Affine) -> Bounds {
        let mut b = Bounds::EMPTY;
        if !self.is_empty() {
            for i in 0..8 {
                b.add(a.point([0, 1, 2].map(|k| if i >> k & 1 == 1 { self.hi[k] } else { self.lo[k] })));
            }
        }
        b
    }

    pub fn touches(&self, o: &Bounds, slack: f64) -> bool {
        (0..3).all(|i| self.lo[i] <= o.hi[i] + slack && o.lo[i] <= self.hi[i] + slack)
    }

    /// The axis it is widest along.
    pub fn widest(&self) -> usize {
        let wide = |k: usize| self.hi[k] - self.lo[k];
        (0..3).fold(0, |a, b| if wide(b) > wide(a) { b } else { a })
    }

    pub fn grow(&mut self, by: f64) {
        self.lo = self.lo.map(|v| v - by);
        self.hi = self.hi.map(|v| v + by);
    }

    /// Around it, as its middle and radius.
    pub fn ball(&self) -> (D3, f64) {
        (lerp(self.lo, self.hi, 0.5), len(sub(self.hi, self.lo)) / 2.0)
    }

    pub fn size(&self) -> f64 {
        if self.is_empty() { 0.0 } else { len(sub(self.hi, self.lo)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quarter_turns_are_exact() {
        assert_eq!(sin_cos_deg(-90.0), (-1.0, 0.0));
        assert_eq!(sin_cos_deg(540.0), (0.0, -1.0));
        let t = Affine::turned([90.0, 0.0, 180.0]);
        assert!(t.quarter().is_some());
        assert!(Affine::turned([90.0, 1.0, 0.0]).quarter().is_none());
    }

    #[test]
    fn inverse_and_frame() {
        let a = Affine::at([1.0, -2.0, 3.0]).after(&Affine::turned([20.0, 30.0, 40.0])).after(&Affine::scaled([2.0, 3.0, -1.0]));
        let p = [0.3, 0.7, -0.2];
        let q = a.inverse().point(a.point(p));
        assert!((0..3).all(|i| (p[i] - q[i]).abs() < 1e-12));
        let f = a.frame();
        let want = Affine::turned([20.0, 30.0, 40.0]);
        assert!((0..9).all(|i| (f.m[i / 3][i % 3] - want.m[i / 3][i % 3]).abs() < 1e-12));
    }

    /// This crate and the modeler keep to the door above.
    #[test]
    fn no_platform_trigonometry() {
        fn walk(dir: &std::path::Path, bad: &mut Vec<String>) {
            for f in std::fs::read_dir(dir).unwrap().map(|f| f.unwrap().path()) {
                if f.is_dir() {
                    walk(&f, bad);
                    continue;
                }
                for (n, line) in std::fs::read_to_string(&f).unwrap().lines().enumerate() {
                    let names = ["sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sin_cos", "exp", "ln", "powf", "powi", "cbrt", "hypot", "mul_add"];
                    if names.iter().any(|w| line.contains(&format!(".{w}{}", '('))) {
                        bad.push(format!("{}:{}", f.display(), n + 1));
                    }
                }
            }
        }
        let mut bad = Vec::new();
        for name in ["solid", "model"] {
            walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(name).join("src"), &mut bad);
        }
        assert!(bad.is_empty(), "these differ between WASM and native: {bad:?}");
    }
}
