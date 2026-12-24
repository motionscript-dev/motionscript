//! Seeded recipes that native tests and the WASM build both run, so their
//! results can be compared. Each family aims at one way booleans break.

use crate::boolean::{Expr, Stats, evaluate};
use crate::shapes::{Place, cuboid, cylinder, sphere};
use crate::solid::Solid;

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E3779B97F4A7C15) ^ 0x5851F42D4C957F2D)
    }
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: u32) -> u32 {
        (self.next() >> 32) as u32 % n
    }
    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + self.unit() * (hi - lo)
    }
}

pub const FAMILIES: [&str; 14] = [
    "random pairs",
    "chain, one pass",
    "chain, rounded each step",
    "flush boxes",
    "shared edges",
    "shared corners",
    "identical solids",
    "thin walls",
    "flush after a turn",
    "almost identical",
    "coaxial and tangent",
    "tiny solids",
    "edge of the grid",
    "curved chain, rounded each step",
];

pub enum Case {
    Once(Expr),
    /// Each step combines the rounded result so far with one more solid.
    Steps(Solid, Vec<(u32, Solid)>),
}

pub fn combine(op: u32, a: Expr, b: Expr) -> Expr {
    match op {
        0 => Expr::Union(vec![a, b]),
        1 => Expr::Subtract(vec![a, b]),
        _ => Expr::Intersect(vec![a, b]),
    }
}

/// Intersections shrink a chain to nothing, so they are drawn less often.
const MOSTLY: [u32; 5] = [0, 0, 1, 1, 2];

fn turn(r: &mut Rng) -> [f64; 3] {
    [r.range(-3.2, 3.2), r.range(-3.2, 3.2), r.range(-3.2, 3.2)]
}

fn shape(r: &mut Rng, size: f64, spread: f64) -> Solid {
    let mut c = || r.range(-spread, spread);
    let p = Place::at(c(), c(), c());
    let p = if r.below(3) == 0 { p } else { p.turned(turn(r)) };
    match r.below(3) {
        0 => cuboid([size * r.range(0.3, 1.5), size * r.range(0.3, 1.5), size * r.range(0.3, 1.5)], &p),
        1 => cylinder(size * r.range(0.2, 0.7), size * r.range(0.4, 2.0), 3 + r.below(30), &p),
        _ => sphere(size * r.range(0.3, 0.8), 3 + r.below(20), 2 + r.below(12), &p),
    }
}

/// A box on a coarse lattice, so faces, edges and corners often coincide.
fn block(r: &mut Rng, cells: u32, unit: f64) -> Solid {
    let mut lo = [0.0; 3];
    let mut size = [0.0; 3];
    for i in 0..3 {
        lo[i] = r.below(cells) as f64;
        size[i] = 1.0 + r.below(cells - lo[i] as u32) as f64;
    }
    let mid = [0, 1, 2].map(|i| (lo[i] + size[i] / 2.0) * unit);
    cuboid(size.map(|s| s * unit), &Place::at(mid[0], mid[1], mid[2]))
}

pub fn case(family: u32, seed: u64) -> Case {
    let r = &mut Rng::new(seed * 64 + family as u64);
    let e = Expr::Solid;
    let op = r.below(3);
    let once = |a: Solid, b: Solid| Case::Once(combine(op, e(a), e(b)));
    match family {
        0 => {
            let a = shape(r, 40_000.0, 5_000.0);
            once(a, shape(r, 40_000.0, 25_000.0))
        }
        1 => {
            let mut x = e(shape(r, 60_000.0, 5_000.0));
            for _ in 0..3 + r.below(8) {
                let op = MOSTLY[r.below(5) as usize];
                let b = e(shape(r, if op == 2 { 90_000.0 } else { 30_000.0 }, 30_000.0));
                x = combine(op, x, b);
            }
            Case::Once(x)
        }
        2 => {
            let first = cuboid([80_000.0, 60_000.0, 70_000.0], &Place::HOME.turned(turn(r)));
            let steps = (0..4 + r.below(8)).map(|_| (r.below(2), shape(r, 30_000.0, 35_000.0))).collect();
            Case::Steps(first, steps)
        }
        3 => {
            let mut x = e(block(r, 4, 1000.0));
            for _ in 0..1 + r.below(7) {
                x = combine(MOSTLY[r.below(5) as usize], x, e(block(r, 4, 1000.0)));
            }
            Case::Once(x)
        }
        4 => {
            // Two boxes that meet along one edge, and sometimes a third over the same edge.
            let s = 1000.0 + r.below(5000) as f64 * 2.0;
            let a = cuboid([s; 3], &Place::HOME);
            let b = cuboid([s, s, s], &Place::at(s, s, if r.below(2) == 0 { 0.0 } else { (s / 4.0).floor() }));
            let x = combine(op, e(a), e(b));
            Case::Once(match r.below(2) {
                0 => x,
                _ => combine(r.below(3), x, e(shape(r, s, s / 2.0))),
            })
        }
        5 => {
            let s = 1000.0 + r.below(5000) as f64 * 2.0;
            let a = cuboid([s; 3], &Place::HOME);
            let b = cuboid([s; 3], &Place::at(s, s, s));
            let x = combine(op, e(a), e(b));
            Case::Once(match r.below(2) {
                0 => x,
                _ => combine(r.below(3), x, e(shape(r, s, s / 2.0))),
            })
        }
        6 => {
            let a = shape(r, 40_000.0, 10_000.0);
            let same = combine(op, e(a.clone()), e(a.clone()));
            Case::Once(match r.below(3) {
                0 => same,
                1 => Expr::Subtract(vec![e(a.clone()), e(shape(r, 30_000.0, 20_000.0)), e(a)]),
                _ => combine(r.below(3), same, e(shape(r, 30_000.0, 20_000.0))),
            })
        }
        7 => {
            // Walls of one to nine grid units.
            let t = 1.0 + r.below(9) as f64;
            match r.below(3) {
                0 => {
                    let a = cuboid([20_000.0, 10_000.0, 2.0 * t], &Place::HOME);
                    once(a, shape(r, 8_000.0, 4_000.0))
                }
                1 => {
                    let (seg, rings) = (8 + r.below(24), 4 + r.below(12));
                    let shell = Expr::Subtract(vec![e(sphere(20_000.0, seg, rings, &Place::HOME)), e(sphere(20_000.0 - t, seg, rings, &Place::HOME))]);
                    Case::Once(combine(1, shell, e(shape(r, 15_000.0, 15_000.0))))
                }
                _ => {
                    let s = 10_000.0;
                    let room = Expr::Subtract(vec![e(cuboid([s; 3], &Place::HOME)), e(cuboid([s - 2.0 * t, s - 2.0 * t, s], &Place::at(0.0, 0.0, 2.0 * t)))]);
                    Case::Once(combine(r.below(2), room, e(shape(r, 6_000.0, 6_000.0))))
                }
            }
        }
        8 => {
            // Neighbours that share a face before the turn, but not exactly once snapped.
            let s = [r.range(5e3, 3e4), r.range(5e3, 3e4), r.range(5e3, 3e4)];
            let p = Place::at(r.range(-1e4, 1e4), r.range(-1e4, 1e4), 0.0).turned(turn(r));
            let k = r.below(3) as usize;
            let q = Place { at: [0, 1, 2].map(|i| p.at[i] + p.m[i][k] * s[k]), ..p };
            let mut t = s;
            for i in 0..3 {
                if i != k && r.below(2) == 0 {
                    t[i] *= r.range(0.3, 0.9);
                }
            }
            once(cuboid(s, &p), cuboid(t, &q))
        }
        9 => {
            let (size, segs, rings, kind) = (r.range(5e3, 4e4), 3 + r.below(24), 2 + r.below(12), r.below(3));
            let by = [1e-4, 1e-5, 1e-6, 1e-7][r.below(4) as usize];
            let t = turn(r);
            let mk = |t: [f64; 3], at: f64| {
                let p = Place::at(at, 0.0, 0.0).turned(t);
                match kind {
                    0 => cuboid([size, size * 0.7, size * 1.2], &p),
                    1 => cylinder(size * 0.5, size, segs, &p),
                    _ => sphere(size * 0.6, segs, rings, &p),
                }
            };
            once(mk(t, 0.0), mk([t[0] + by, t[1] - by, t[2] + by], r.below(2) as f64))
        }
        10 => {
            let (rad, n) = (r.range(3e3, 2e4).floor(), 4 * (1 + r.below(12)));
            let a = cylinder(rad, 20_000.0, n, &Place::HOME);
            let b = match r.below(5) {
                0 => cylinder(rad, 10_000.0, n, &Place::at(0.0, 15_000.0, 0.0)),
                1 => cylinder((rad * 0.8).floor(), 20_000.0, n, &Place::HOME),
                2 => cuboid([2.0 * rad, 10_000.0, 2.0 * rad], &Place::at(0.0, 15_000.0, 0.0)),
                3 => cylinder(rad, 20_000.0, n, &Place::at(2.0 * rad, 0.0, 0.0)),
                _ => sphere(rad, n, 2 * (1 + r.below(6)), &Place::at(0.0, 10_000.0, 0.0)),
            };
            once(a, b)
        }
        11 => {
            let size = r.range(2.0, 24.0);
            let mut x = e(shape(r, size, size * 0.3));
            for _ in 0..1 + r.below(4) {
                x = combine(r.below(3), x, e(shape(r, size, size * 0.6)));
            }
            Case::Once(x)
        }
        12 => {
            let far = 6.0e7;
            let mut place = |s: Solid| {
                let by = [0, 1, 2].map(|_| if r.below(2) == 0 { far as i32 } else { -(far as i32) });
                (s, by)
            };
            let r2 = &mut Rng::new(seed ^ 0xABCDEF);
            match seed % 2 {
                0 => {
                    let (a, by) = place(shape(r2, 1e6, 2e5));
                    once(a.moved(by), shape(r2, 1e6, 8e5).moved(by))
                }
                _ => once(shape(r2, 3.5e7, 5e6), shape(r2, 3.5e7, 1e7)),
            }
        }
        _ => {
            let first = sphere(50_000.0, 24, 12, &Place::HOME);
            let steps = (0..3 + r.below(5))
                .map(|_| {
                    let c = [r.range(-4e4, 4e4), r.range(-4e4, 4e4), r.range(-4e4, 4e4)];
                    let p = Place::at(c[0], c[1], c[2]).turned(turn(r));
                    let s = if r.below(2) == 0 { sphere(r.range(1e4, 2.5e4), 16, 8, &p) } else { cylinder(r.range(5e3, 1.5e4), 1.2e5, 20, &p) };
                    (r.below(2), s)
                })
                .collect();
            Case::Steps(first, steps)
        }
    }
}

pub fn run(case: Case) -> Result<(Solid, Stats), &'static str> {
    match case {
        Case::Once(e) => evaluate(&e),
        Case::Steps(first, steps) => {
            let mut at = (first, Stats::default());
            for (op, s) in steps {
                let next = evaluate(&combine(op, Expr::Solid(at.0), Expr::Solid(s)))?;
                let turned = at.1.turned + next.1.turned;
                let resolved = at.1.resolved;
                at = next;
                at.1.turned = turned;
                at.1.resolved = at.1.resolved.or(resolved);
            }
            Ok(at)
        }
    }
}
