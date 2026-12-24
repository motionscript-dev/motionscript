//! The recipes the measurements use, built by hand until a recipe is data.

use crate::boolean::{Expr, Stats, evaluate};
use crate::shapes::{Place, cuboid, cylinder, sphere};
use crate::solid::Solid;

/// Grid steps in a metre, for buildings up to eight kilometres.
pub const METRE: f64 = 8192.0;

fn block(size: [f64; 3], at: [f64; 3]) -> Solid {
    cuboid(size.map(|v| v * METRE), &Place { at: at.map(|v| v * METRE), ..Place::HOME })
}

fn windows(floors: u32, bays: u32, mut each: impl FnMut(f64, f64)) {
    for f in 0..floors {
        for b in 0..bays {
            each((b as f64 - (bays as f64 - 1.0) / 2.0) * 2.5, f as f64 * 3.0 + 1.75);
        }
    }
}

/// One side of a block: a wall, its openings, a frame, a pane and a sill in each.
fn side(floors: u32, bays: u32, out: f64, turn: bool, holes: &mut Vec<Expr>, parts: &mut Vec<Solid>) {
    let put = |size: [f64; 3], x: f64, y: f64, z: f64| {
        if turn { block([size[2], size[1], size[0]], [z, y, x]) } else { block(size, [x, y, z]) }
    };
    let s = out.signum();
    windows(floors, bays, |x, y| {
        holes.push(Expr::Solid(put([1.5, 1.8, 1.0], x, y, out)));
        // The frame fills the opening to its edges, so its faces lie on the wall's.
        parts.push(put([1.5, 1.8, 0.125], x, y, out - s * 0.15));
        parts.push(put([1.25, 1.55, 0.5], x, y, out - s * 0.15));
        parts.push(put([1.75, 0.125, 0.5], x, y - 0.9 - 0.0625, out + s * 0.1));
    });
}

/// `whole`: every wall, opening, frame and sill in one boolean. Otherwise the
/// walls are really cut and the windows, which are all alike, are modelled once.
pub fn building(floors: u32, bays: u32, whole: bool) -> (Solid, Stats) {
    let (w, h) = (bays as f64 * 2.5 + 1.0, floors as f64 * 3.0 + 0.5);
    let walls = Expr::Subtract(vec![
        Expr::Solid(block([w, h, w], [0.0, h / 2.0, 0.0])),
        Expr::Solid(block([w - 0.6, h, w - 0.6], [0.0, h / 2.0 + 0.3, 0.0])),
    ]);
    let (mut holes, mut parts) = (Vec::new(), Vec::new());
    for (out, turn) in [(w / 2.0 - 0.15, false), (0.15 - w / 2.0, false), (w / 2.0 - 0.15, true), (0.15 - w / 2.0, true)] {
        side(floors, bays, out, turn, &mut holes, &mut parts);
    }
    let mut cut = vec![walls];
    cut.append(&mut holes);
    let shell = Expr::Subtract(cut);
    if whole {
        let mut all = vec![shell];
        for p in parts.chunks(3) {
            all.push(Expr::Subtract(vec![Expr::Solid(p[0].clone()), Expr::Solid(p[1].clone())]));
            all.push(Expr::Solid(p[2].clone()));
        }
        return evaluate(&Expr::Union(all)).unwrap();
    }
    let (mut s, stats) = evaluate(&shell).unwrap();
    let per = (floors * bays) as usize;
    for chunk in parts.chunks(3 * per) {
        let one = Expr::Subtract(vec![Expr::Solid(chunk[0].clone()), Expr::Solid(chunk[1].clone())]);
        let mut one = evaluate(&one).unwrap().0;
        one.append(&chunk[2]);
        let home = chunk[0].verts[0];
        for p in chunk.chunks(3) {
            s.append(&one.moved([0, 1, 2].map(|i| p[0].verts[0][i] - home[i])));
        }
    }
    (s, stats)
}

/// A wall with five windows.
pub fn small() -> (Solid, Stats) {
    let mut all = vec![Expr::Solid(block([14.0, 3.0, 0.3], [0.0, 1.75, 0.0]))];
    windows(1, 5, |x, y| all.push(Expr::Solid(block([1.5, 1.8, 1.0], [x, y, 0.0]))));
    evaluate(&Expr::Subtract(all)).unwrap()
}

/// A machined part: a round body, a flange, a bore, a ring of twelve bolt holes and a dished end.
pub fn medium(turn: f64) -> (Solid, Stats) {
    let u = 1_000_000.0;
    let y = |r: f64, h: f64, n: u32, x: f64, y: f64, z: f64| Expr::Solid(cylinder(r * u, h * u, n, &Place::at(x * u, y * u, z * u)));
    let mut all = vec![
        Expr::Union(vec![y(1.0, 2.0, 96, 0.0, 0.0, 0.0), y(1.8, 0.4, 96, 0.0, -0.9, 0.0)]),
        y(0.5, 6.0, 64, 0.0, 0.0, 0.0),
        Expr::Solid(sphere(1.1 * u, 64, 32, &Place::at(0.0, 1.8 * u, 0.0))),
        Expr::Solid(cylinder(0.25 * u, 6.0 * u, 48, &Place::at(0.0, 0.1 * u, 0.0).turned([1.5, 0.0, turn]))),
    ];
    for i in 0..12 {
        let (s, c) = crate::shapes::sin_cos(turn + i as f64 / 12.0 * std::f64::consts::TAU);
        all.push(y(0.12, 2.0, 32, 1.4 * s, -0.9, 1.4 * c));
    }
    evaluate(&Expr::Subtract(all)).unwrap()
}
