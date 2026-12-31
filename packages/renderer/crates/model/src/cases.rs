//! Seeded recipes that native tests and the WASM build both run, so their
//! results can be compared. Each family aims at one way booleans break.

use crate::boolean::{Expr, Stats, evaluate};
use crate::math::{Affine, D3};
use crate::shapes::{Shape, Turn};
use crate::solid::Solid;
use std::fmt::Write;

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

/// Booleans made by hand, on a grid of whole numbers.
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

fn on_grid(shape: Shape, place: &Affine) -> Solid {
    Solid::of(&shape.source().unwrap().body(), place, 1.0, 0)
}

fn cuboid(size: D3, place: &Affine) -> Solid {
    on_grid(Shape::Box { size, corner_radius: 0.0, segments: [1; 3] }, place)
}

fn cylinder(radius: f64, height: f64, segments: u32, place: &Affine) -> Solid {
    on_grid(Shape::Cylinder { top: radius, bottom: radius, height, segments: [segments, 1], turn: Turn::FULL, capped: true }, place)
}

fn sphere(radius: f64, segments: u32, rings: u32, place: &Affine) -> Solid {
    let latitude = Turn { start: 0.0, sweep: 180.0 };
    on_grid(Shape::Sphere { radius: [radius; 3], segments: [segments, rings], turn: Turn::FULL, latitude, capped: true }, place)
}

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
    [r.range(-183.0, 183.0), r.range(-183.0, 183.0), r.range(-183.0, 183.0)]
}

fn shape(r: &mut Rng, size: f64, spread: f64) -> Solid {
    let mut c = || r.range(-spread, spread);
    let p = Affine::at([c(), c(), c()]);
    let p = if r.below(3) == 0 { p } else { p.after(&Affine::turned(turn(r))) };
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
    cuboid(size.map(|s| s * unit), &Affine::at(mid))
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
            let first = cuboid([80_000.0, 60_000.0, 70_000.0], &Affine::turned(turn(r)));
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
            let a = cuboid([s; 3], &Affine::HOME);
            let b = cuboid([s, s, s], &Affine::at([s, s, if r.below(2) == 0 { 0.0 } else { (s / 4.0).floor() }]));
            let x = combine(op, e(a), e(b));
            Case::Once(match r.below(2) {
                0 => x,
                _ => combine(r.below(3), x, e(shape(r, s, s / 2.0))),
            })
        }
        5 => {
            let s = 1000.0 + r.below(5000) as f64 * 2.0;
            let a = cuboid([s; 3], &Affine::HOME);
            let b = cuboid([s; 3], &Affine::at([s, s, s]));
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
                    let a = cuboid([20_000.0, 10_000.0, 2.0 * t], &Affine::HOME);
                    once(a, shape(r, 8_000.0, 4_000.0))
                }
                1 => {
                    let (seg, rings) = (8 + r.below(24), 4 + r.below(12));
                    let shell = Expr::Subtract(vec![e(sphere(20_000.0, seg, rings, &Affine::HOME)), e(sphere(20_000.0 - t, seg, rings, &Affine::HOME))]);
                    Case::Once(combine(1, shell, e(shape(r, 15_000.0, 15_000.0))))
                }
                _ => {
                    let s = 10_000.0;
                    let room = Expr::Subtract(vec![e(cuboid([s; 3], &Affine::HOME)), e(cuboid([s - 2.0 * t, s - 2.0 * t, s], &Affine::at([0.0, 0.0, 2.0 * t])))]);
                    Case::Once(combine(r.below(2), room, e(shape(r, 6_000.0, 6_000.0))))
                }
            }
        }
        8 => {
            // Neighbours that share a face before the turn, but not exactly once snapped.
            let s = [r.range(5e3, 3e4), r.range(5e3, 3e4), r.range(5e3, 3e4)];
            let p = Affine::at([r.range(-1e4, 1e4), r.range(-1e4, 1e4), 0.0]).after(&Affine::turned(turn(r)));
            let k = r.below(3) as usize;
            let q = Affine { at: [0, 1, 2].map(|i| p.at[i] + p.column(k)[i] * s[k]), ..p };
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
            let by = [1e-4, 1e-5, 1e-6, 1e-7][r.below(4) as usize] * 57.3;
            let t = turn(r);
            let mk = |t: [f64; 3], at: f64| {
                let p = Affine::at([at, 0.0, 0.0]).after(&Affine::turned(t));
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
            let a = cylinder(rad, 20_000.0, n, &Affine::HOME);
            let b = match r.below(5) {
                0 => cylinder(rad, 10_000.0, n, &Affine::at([0.0, 15_000.0, 0.0])),
                1 => cylinder((rad * 0.8).floor(), 20_000.0, n, &Affine::HOME),
                2 => cuboid([2.0 * rad, 10_000.0, 2.0 * rad], &Affine::at([0.0, 15_000.0, 0.0])),
                3 => cylinder(rad, 20_000.0, n, &Affine::at([2.0 * rad, 0.0, 0.0])),
                _ => sphere(rad, n, 2 * (1 + r.below(6)), &Affine::at([0.0, 10_000.0, 0.0])),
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
                    once(moved(a, by), moved(shape(r2, 1e6, 8e5), by))
                }
                _ => once(shape(r2, 3.5e7, 5e6), shape(r2, 3.5e7, 1e7)),
            }
        }
        _ => {
            let first = sphere(50_000.0, 24, 12, &Affine::HOME);
            let steps = (0..3 + r.below(5))
                .map(|_| {
                    let c = [r.range(-4e4, 4e4), r.range(-4e4, 4e4), r.range(-4e4, 4e4)];
                    let p = Affine::at([c[0], c[1], c[2]]).after(&Affine::turned(turn(r)));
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

fn moved(mut s: Solid, by: [i32; 3]) -> Solid {
    s.verts.iter_mut().for_each(|v| (0..3).for_each(|k| v[k] += by[k]));
    s
}

/// Whole recipes, one family for each thing the hand-made cases don't reach.
pub const RECIPES: [&str; 9] = [
    "every shape, any scale",
    "flush arrays",
    "touching rings",
    "mirrored halves",
    "copies along a curve",
    "steps used twice",
    "looks",
    "details one after another",
    "details inside of cuts",
];

/// Two decimals, as people write: so numbers often agree.
fn n(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn point(r: &mut Rng, spread: f64) -> String {
    format!("[{},{},{}]", n(r.range(-spread, spread)), n(r.range(-spread, spread)), n(r.range(-spread, spread)))
}

fn outline(r: &mut Rng, size: f64, holes: bool) -> String {
    let s = n(size);
    match r.below(5 + holes as u32) {
        0 => format!(r#"{{"circle":{s},"segments":{}}}"#, 3 + r.below(16)),
        1 => format!(r#"{{"circle":[{s},{}],"segments":12}}"#, n(size * 0.6)),
        2 => format!(r#"{{"rect":[{s},{}],"cornerRadius":{},"segments":3}}"#, n(size * 1.4), n(size * 0.2)),
        3 => format!("[[0,0],[{s},0],[{s},{0}],[{0},{0}],[{0},{s}],[0,{s}]]", n(size * 0.4)),
        4 => format!(r#"{{"points":[[-{s},0],[0,-{s}],[{s},0],[0,{s}]],"smooth":true,"segments":4}}"#),
        _ => format!(r#"[{{"rect":[{0},{0}]}},{{"circle":{1},"segments":10}}]"#, n(size * 2.0), n(size * 0.6)),
    }
}

fn any_shape(r: &mut Rng, s: f64) -> String {
    let mut v = |lo: f64, hi: f64| n(s * r.range(lo, hi)).max(0.01);
    let (a, b, c) = (v(0.4, 1.4), v(0.4, 1.4), v(0.4, 1.4));
    let seg = 3 + r.below(18);
    match r.below(16) {
        0 | 1 => format!(r#""op":"box","width":{a},"height":{b},"depth":{c}"#),
        2 => format!(r#""op":"box","width":{a},"height":{b},"depth":{c},"cornerRadius":{}"#, n(s * 0.1)),
        3 => format!(r#""op":"sphere","radius":{a},"segments":[{seg},{}]"#, 3 + r.below(8)),
        4 => format!(r#""op":"sphere","radius":[{a},{b},{c}],"segments":[12,6],"startAngle":20,"sweep":{},"latitudeSweep":{}"#, 90 + r.below(200), 60 + r.below(100)),
        5 => format!(r#""op":"cylinder","radius":{a},"height":{b},"segments":{seg}"#),
        6 => format!(r#""op":"cylinder","radius":[{a},{c}],"height":{b},"segments":{seg},"sweep":{}"#, 45 + r.below(300)),
        7 => format!(r#""op":"cone","radius":{a},"height":{b},"segments":{seg}"#),
        8 => format!(r#""op":"torus","radius":{a},"thickness":{},"segments":[6,{seg}]"#, n(a * 0.4)),
        9 => format!(r#""op":"capsule","radius":{},"height":{b},"segments":[8,3]"#, n(a * 0.5)),
        10 => format!(r#""op":"polyhedron","shape":"{}","radius":{a}"#, ["tetrahedron", "octahedron", "icosahedron", "dodecahedron"][r.below(4) as usize]),
        11 => format!(r#""op":"lathe","points":[[0,-{b}],[{a},-{b}],[{0},0],[{c},{b}],[0,{b}]],"segments":{seg}"#, n(a * 0.4)),
        12 => format!(r#""op":"extrude","path":{},"depth":{b}"#, outline(r, a, true)),
        13 => format!(r#""op":"tube","points":[[0,0,0],[{a},0,{b}],[{a},{b},0]],"radius":{},"closed":{},"segments":[4,{seg}]"#, n(s * 0.15), r.below(2) == 0),
        14 => format!(
            r#""op":"sweep","path":{},"points":[[0,0,0],[{a},0,{b}],[{a},{b},{}]],"smooth":{},"segments":6,"twist":{}"#,
            [r#"{"circle":0.15,"segments":6}"#, r#"{"rect":[0.2,0.3]}"#][r.below(2) as usize],
            n(b + c),
            r.below(2) == 0,
            r.below(90)
        ),
        _ => format!(
            r#""op":"loft","sections":[{{"path":{}}},{{"path":{{"circle":{b},"segments":9}},"position":[0,0,{a}]}},{{"path":{{"rect":[{c},{b}]}},"position":[0.1,0,{}],"rotation":[10,0,20]}}],"smooth":{},"segments":3"#,
            outline(r, a, false),
            n(a * 2.2),
            r.below(2) == 0
        ),
    }
}

fn placed(r: &mut Rng, spread: f64) -> String {
    let mut out = format!(r#","position":{}"#, point(r, spread));
    if r.below(2) == 0 {
        let turn = if r.below(2) == 0 { [r.below(4) * 90, r.below(4) * 90, r.below(4) * 90] } else { [r.below(360), r.below(360), r.below(360)] };
        write!(out, r#","rotation":{turn:?}"#).unwrap();
    }
    match r.below(5) {
        0 => write!(out, r#","scale":[{},{},{}]"#, n(r.range(0.3, 2.0)), n(r.range(0.3, 2.0)), -n(r.range(0.3, 2.0))).unwrap(),
        1 => write!(out, r#","scale":{}"#, n(r.range(0.5, 1.5))).unwrap(),
        2 => out.push_str(r#","mirror":"x""#),
        _ => {}
    }
    out
}

const OPS: [&str; 5] = ["union", "union", "subtract", "subtract", "intersect"];

fn joined(op: &str, of: &[String]) -> String {
    let quoted: Vec<String> = of.iter().map(|n| format!("\"{n}\"")).collect();
    match op {
        "subtract" => format!(r#""op":"subtract","from":{},"cut":[{}]"#, quoted[0], quoted[1..].join(",")),
        _ => format!(r#""op":"{op}","of":[{}]"#, quoted.join(",")),
    }
}

/// A detail step for a model about as large as `size`.
pub fn detail(r: &mut Rng, kind: u32, size: f64) -> String {
    let mut v = |lo: f64, hi: f64| size * r.range(lo, hi);
    let (a, b) = (v(0.005, 0.04), v(0.01, 0.08));
    let axis = ["x", "y", "z"][r.below(3) as usize];
    match kind {
        0 => {
            let edges = ["all", "convex", "concave"][r.below(3) as usize];
            format!(r#""op":"bevel","width":{a},"segments":{},"profile":{},"edges":"{edges}""#, 1 + r.below(4), n(r.unit()))
        }
        1 => format!(r#""op":"inset","width":{b},"depth":{}{}"#, if r.below(2) == 0 { a } else { -a }, ["", r#","facing":[0,1,0]"#][r.below(2) as usize]),
        2 => format!(r#""op":"shell","thickness":{a}"#),
        3 => format!(r#""op":"subdivide","levels":{},"sharp":{}"#, 1 + r.below(2), [180, 40][r.below(2) as usize]),
        4 => format!(r#""op":"subdivide","levels":{},"smooth":false"#, 1 + r.below(2)),
        5 => format!(r#""op":"bend","axis":"{axis}","angle":{}"#, r.below(60) as i32 - 30),
        6 => format!(r#""op":"twist","axis":"{axis}","angle":{}"#, r.below(300) as i32 - 150),
        7 => format!(r#""op":"taper","axis":"{axis}","factor":[{},{}]"#, n(r.range(0.3, 1.5)), n(r.range(0.3, 1.5))),
        8 => {
            let kind = ["value", "ridged", "cellular"][r.below(3) as usize];
            let mask = ["", r#","above":0,"fade":0.1"#, r#","slope":[0,60]"#][r.below(3) as usize];
            format!(r#""op":"displace","noise":"{kind}","size":{},"amount":{a},"detail":{},"seed":{}{mask}"#, 8.0 * b, size * 0.05, r.below(99))
        }
        _ => format!(r#""op":"simplify","error":{}"#, a * 0.1),
    }
}
pub const DETAILS: u32 = 10;

pub fn recipe(family: u32, seed: u64) -> String {
    let r = &mut Rng::new(seed * 64 + 32 + family as u64);
    let mut nodes: Vec<(String, String)> = Vec::new();
    let mut put = |name: &str, body: String| {
        nodes.push((name.into(), body));
        name.to_string()
    };
    match family {
        0 => {
            let count = 2 + r.below(4);
            let of: Vec<String> = (0..count).map(|i| put(&format!("s{i}"), any_shape(r, 1.0) + &placed(r, 0.8))).collect();
            let inner = put("inner", joined(OPS[r.below(5) as usize], &of[..2]) + &placed(r, 0.3));
            let mut all = vec![inner];
            all.extend_from_slice(&of[2..]);
            put("root", if all.len() > 1 { joined(OPS[r.below(5) as usize], &all) } else { joined("union", &all) });
        }
        1 => {
            // Bays as wide as their step, which is often a number the grid doesn't have.
            let (w, h) = (r.range(1.0, 3.0) / [1.0, 3.0, 7.0][r.below(3) as usize], n(r.range(0.5, 2.0)));
            put("wall", format!(r#""op":"box","width":{w},"height":{h},"depth":0.3"#));
            put("hole", any_shape(r, w * 0.5) + &format!(r#","position":[{},0,0]"#, if r.below(3) == 0 { w / 2.0 } else { 0.0 }));
            put("bay", joined("subtract", &["wall".into(), "hole".into()]));
            put("row", format!(r#""op":"array","of":"bay","count":{},"step":[{w},0,0]"#, 2 + r.below(4)));
            let turn = if r.below(2) == 0 { r#","rotation":[0,37,11]"# } else { "" };
            put("floors", format!(r#""op":"array","of":"row","count":{},"step":[0,{h},0]{turn}"#, 1 + r.below(3)));
            put("extra", any_shape(r, 0.7) + &placed(r, 1.0));
            put("root", joined(["union", "subtract"][r.below(2) as usize], &["floors".into(), "extra".into()]));
        }
        2 => {
            let count = 3 + r.below(8);
            put("tooth", any_shape(r, 0.5) + &format!(r#","position":[{},0,0]"#, n(r.range(0.2, 1.5))));
            put("cut", any_shape(r, 0.3) + &format!(r#","position":[{},0.1,0]"#, n(r.range(0.2, 1.5))));
            put("one", joined("subtract", &["tooth".into(), "cut".into()]));
            let part = [r#""#, r#","sweep":200"#, r#","sweep":200,"ends":true"#, r#","rise":0.2,"sweep":540"#][r.below(4) as usize];
            put("ring", format!(r#""op":"radial","of":"one","count":{count}{part}"#));
            put("hub", format!(r#""op":"cylinder","radius":{},"height":0.6,"segments":{count}"#, n(r.range(0.3, 1.0))));
            put("root", joined(OPS[r.below(4) as usize], &["hub".into(), "ring".into()]));
        }
        3 => {
            let axis = ["x", "y", "z"][r.below(3) as usize];
            put("half", any_shape(r, 1.0) + &placed(r, 0.5));
            put("bite", any_shape(r, 0.6) + &placed(r, 0.8));
            put("cut", joined("subtract", &["half".into(), "bite".into()]));
            put("both", format!(r#""op":"mirror","of":"cut","axis":"{axis}","offset":{}"#, n(r.range(-0.6, 0.6))) + &placed(r, 0.2));
            put("again", format!(r#""op":"mirror","of":"both","axis":"{}","join":{}"#, ["x", "y"][r.below(2) as usize], r.below(3) > 0));
            put("root", joined("union", &["again".into()]));
        }
        4 => {
            put("bead", any_shape(r, 0.4));
            put("hole", any_shape(r, 0.25) + &placed(r, 0.2));
            put("cut", joined("subtract", &["bead".into(), "hole".into()]));
            let path: Vec<String> = (0..3 + r.below(3)).map(|_| point(r, 1.5)).collect();
            let (smooth, closed) = (r.below(2) == 0, r.below(2) == 0);
            let align = [r#""upright""#, r#""path""#, "null"][r.below(3) as usize];
            put("chain", format!(r#""op":"along","of":"cut","points":[{}],"count":{},"smooth":{smooth},"closed":{closed},"align":{align}"#, path.join(","), 2 + r.below(8)));
            put("extra", any_shape(r, 1.0));
            put("root", joined(OPS[r.below(4) as usize], &["extra".into(), "chain".into()]));
        }
        5 => {
            // Each step uses any two before it, so parts are copied into themselves over and over.
            let mut names: Vec<String> = (0..3).map(|i| put(&format!("s{i}"), any_shape(r, 0.8) + &placed(r, 0.6))).collect();
            for i in 0..2 + r.below(3) {
                let pick = [0, 1].map(|_| names[r.below(names.len() as u32) as usize].clone());
                let body = match r.below(4) {
                    0 => format!(r#""op":"copy","of":"{}""#, pick[0]),
                    1 => joined("group", &pick),
                    _ => joined(OPS[r.below(5) as usize], &pick),
                };
                names.push(put(&format!("j{i}"), body + &placed(r, 0.5)));
            }
            put("root", joined("union", &names[names.len() - 2..]));
        }
        7 | 8 => {
            put("a", any_shape(r, 1.0) + r#","part":"a""#);
            put("b", any_shape(r, 0.7) + &placed(r, 0.8));
            let mut last = put("both", joined(OPS[r.below(4) as usize], &["a".into(), "b".into()]));
            for i in 0..2 {
                let kind = r.below(DETAILS);
                last = put(&format!("d{i}"), detail(r, kind, 2.0) + &format!(r#","of":"{last}""#));
                if family == 8 {
                    put(&format!("c{i}"), any_shape(r, 0.6) + &placed(r, 0.8));
                    last = put(&format!("e{i}"), joined(OPS[r.below(5) as usize], &[last, format!("c{i}")]));
                }
            }
            put("root", joined("union", &[last]));
        }
        _ => {
            let looks = ["", r#","uv":"box""#, r#","uv":{"map":"cylinder","size":[1,0.5]}"#, r#","uv":{"map":"plane","axis":"y","size":2}"#, r#","crease":40"#, r#","crease":180,"uv":"box""#];
            let look = |r: &mut Rng| format!(r#"{},"part":"p{}""#, looks[r.below(6) as usize], r.below(4));
            put("a", any_shape(r, 1.0) + &look(r));
            put("b", any_shape(r, 0.6) + &placed(r, 0.8) + &look(r));
            put("c", any_shape(r, 0.6) + &placed(r, 1.6) + &look(r));
            let l = look(r);
            put("cut", joined(OPS[r.below(4) as usize], &["a".into(), "b".into()]) + &l);
            put("root", joined(["union", "group"][r.below(2) as usize], &["cut".into(), "c".into()]));
        }
    }
    let body: Vec<String> = nodes.iter().map(|(n, b)| format!(r#""{n}":{{{b}}}"#)).collect();
    let extra = match (family, seed % 3) {
        (7, 2) => r#""levels":[0.5,0.2],"#,
        _ => "",
    };
    format!(r#"{{"v":1,"root":"root",{extra}"nodes":{{{}}}}}"#, body.join(","))
}

/// A step of each kind with only what it needs, and then once more with each field it may have: what stands behind
/// `VERSION`. `tests/same.rs` asks for a field that is missing here.
type Kind = (&'static str, &'static str, &'static [&'static str]);
const KINDS: [Kind; 36] = [
    (
        "box",
        r#""width":1,"height":2,"depth":0.7"#,
        &[
            r#""cornerRadius":0.2"#,
            r#""cornerRadius":0.2,"segments":3"#,
            r#""segments":[2,3,1]"#,
            r#""faces":{"top":"lid","left":"side"}"#,
            r#""position":[0.1,0.2,0.3]"#,
            r#""rotation":[10,20,30]"#,
            r#""scale":[1,0.5,-2]"#,
            r#""mirror":"x","position":[1,0,0]"#,
            r#""part":"p""#,
            r#""uv":"box""#,
            r#""uv":{"map":"plane","axis":"y","size":[2,0.5]}"#,
            r#""uv":"plane""#,
            r#""uv":"cylinder""#,
            r#""uv":{"map":"cylinder","axis":"x","size":2}"#,
            r#""crease":100"#,
        ],
    ),
    (
        "sphere",
        r#""radius":1"#,
        &[
            r#""radius":[1,2,0.5]"#,
            r#""segments":12"#,
            r#""segments":[9,5]"#,
            r#""startAngle":20,"sweep":200"#,
            r#""startLatitude":40"#,
            r#""latitudeSweep":100"#,
            r#""latitudeSweep":100,"capped":false"#,
            r#""crease":0"#,
        ],
    ),
    (
        "cylinder",
        r#""radius":0.5,"height":2"#,
        &[
            r#""radius":[0.2,1]"#,
            r#""segments":7"#,
            r#""segments":[7,3]"#,
            r#""startAngle":20"#,
            r#""sweep":200"#,
            r#""capped":false"#,
            r#""faces":{"top":"lid","bottom":"foot"}"#,
        ],
    ),
    ("cone", r#""radius":0.5,"height":2"#, &[r#""segments":7"#, r#""startAngle":20"#, r#""sweep":200"#, r#""capped":false"#]),
    ("torus", r#""radius":1,"thickness":0.3"#, &[r#""segments":9"#, r#""segments":[5,11]"#, r#""startAngle":20"#, r#""sweep":200"#, r#""sweep":200,"capped":false"#]),
    ("torusKnot", r#""radius":1,"thickness":0.2"#, &[r#""windings":[3,4]"#, r#""segments":[30,5]"#]),
    ("capsule", r#""radius":0.5,"height":1"#, &[r#""segments":7"#, r#""segments":[7,3]"#]),
    ("polyhedron", r#""shape":"icosahedron","radius":1"#, &[r#""shape":"tetrahedron""#, r#""shape":"octahedron""#, r#""shape":"dodecahedron""#, r#""segments":2"#]),
    ("plane", r#""width":2,"height":1"#, &[r#""segments":[3,2]"#]),
    ("circle", r#""radius":1"#, &[r#""segments":9"#, r#""startAngle":20"#, r#""sweep":200"#]),
    ("ring", r#""radius":1,"innerRadius":0.4"#, &[r#""segments":9"#, r#""segments":[9,2]"#, r#""startAngle":20"#, r#""sweep":200"#]),
    (
        "lathe",
        r#""points":[[0,0],[1,0],[0.6,1],[0.9,2]]"#,
        &[r#""smooth":true"#, r#""smooth":true,"segments":[9,3]"#, r#""segments":[9,2]"#, r#""startAngle":20"#, r#""sweep":200"#, r#""capped":false"#],
    ),
    ("tube", r#""points":[[0,0,0],[1,0,0],[1,1,0.5]],"radius":0.1"#, &[r#""closed":true"#, r#""segments":[4,5]"#, r#""capped":false"#]),
    (
        "extrude",
        r#""path":[[0,0],[2,0],[1,1.5]],"depth":0.5"#,
        &[
            r#""path":{"points":[[0,0],[2,0],[1,1.5]],"smooth":true}"#,
            r#""path":{"points":[[0,0],[2,0],[1,1.5]],"smooth":true,"segments":3}"#,
            r#""path":{"circle":1}"#,
            r#""path":{"circle":[1,0.5],"segments":9}"#,
            r#""path":{"rect":[2,1]}"#,
            r#""path":{"rect":[2,1],"cornerRadius":0.2}"#,
            r#""path":{"rect":[2,1],"cornerRadius":0.2,"segments":2}"#,
            r#""path":[{"rect":[3,2]},{"circle":0.5}]"#,
            r#""bevel":{"size":0.1,"thickness":0.05}"#,
            r#""bevel":{"size":0.1,"thickness":0.2,"offset":-0.1,"segments":2}"#,
        ],
    ),
    (
        "sweep",
        r#""path":{"rect":[0.3,0.1]},"points":[[0,0,0],[1,0,0],[1,1,0.5]]"#,
        &[
            r#""smooth":true"#,
            r#""smooth":true,"segments":3"#,
            r#""closed":true"#,
            r#""segments":4"#,
            r#""twist":90"#,
            r#""endScale":0.3"#,
            r#""endScale":0"#,
            r#""upright":true"#,
            r#""capped":false"#,
        ],
    ),
    (
        "loft",
        r#""sections":[{"path":{"rect":[2,1]}},{"path":{"circle":0.4},"position":[0,0,1]},{"path":{"circle":0.6},"position":[0.5,0,2]}]"#,
        &[
            r#""sections":[{"path":{"rect":[2,1]}},{"path":{"rect":[1,1]},"position":[0,0,1],"rotation":[0,30,10],"scale":0.7}]"#,
            r#""smooth":true"#,
            r#""smooth":true,"segments":3"#,
            r#""capped":false"#,
        ],
    ),
    ("union", r#""of":["a","b"]"#, &[r#""part":"p""#]),
    ("subtract", r#""from":"a","cut":["b"]"#, &[r#""from":"b","cut":["bar"],"part":"p""#, r#""uv":"box""#, r#""crease":180"#, r#""from":"ab","cut":["bar"]"#]),
    ("intersect", r#""of":["a","b"]"#, &[]),
    ("group", r#""of":["a","b"]"#, &[]),
    ("copy", r#""of":"ab","position":[1,0,0]"#, &[r#""part":"p","uv":"box","crease":180"#]),
    ("mirror", r#""of":"ab","axis":"x""#, &[r#""offset":0.7"#, r#""join":false"#]),
    ("array", r#""of":"ab","count":3,"step":[1.2,0.1,0]"#, &[r#""join":false"#]),
    (
        "radial",
        r#""of":"ab","count":5"#,
        &[r#""axis":"z""#, r#""startAngle":20"#, r#""sweep":200"#, r#""sweep":200,"ends":true"#, r#""rise":0.3"#, r#""join":false"#],
    ),
    (
        "along",
        r#""of":"ab","points":[[0,0,0],[4,0,0],[4,3,1]],"count":7"#,
        &[r#""smooth":true"#, r#""closed":true"#, r#""align":"path""#, r#""align":null"#, r#""join":false"#],
    ),
    (
        "bevel",
        r#""of":"two","width":0.05"#,
        &[
            r#""segments":1"#,
            r#""profile":0"#,
            r#""angle":60"#,
            r#""edges":"concave""#,
            r#""edges":"convex""#,
            r#""on":["ball"],"angle":100"#,
            r#""between":["wall","ball"],"width":0.04"#,
            r#""faces":{"bevel":"edge"}"#,
        ],
    ),
    (
        "inset",
        r#""of":"a","width":0.1,"depth":0.05"#,
        &[
            r#""depth":-0.05"#,
            r#""of":"two","on":["wall"]"#,
            r#""facing":[0,1,0]"#,
            r#""faces":{"inset":"panel","rim":"side"}"#,
        ],
    ),
    (
        "shell",
        r#""of":"two","thickness":0.05"#,
        &[
            r#""open":["ball"]"#,
            r#""faces":{"inside":"lining"}"#,
        ],
    ),
    (
        "solidify",
        r#""of":"flat","thickness":0.1"#,
        &[
            r#""side":"front""#,
            r#""side":"back""#,
            r#""faces":{"back":"lining","rim":"edge"}"#,
        ],
    ),
    (
        "subdivide",
        r#""of":"a""#,
        &[
            r#""levels":2"#,
            r#""smooth":false"#,
            r#""sharp":40"#,
        ],
    ),
    (
        "bend",
        r#""of":"bar","axis":"x","angle":60"#,
        &[
            r#""towards":"z""#,
            r#""from":0"#,
            r#""to":1"#,
        ],
    ),
    (
        "twist",
        r#""of":"bar","axis":"x","angle":90"#,
        &[
            r#""from":0"#,
            r#""to":1"#,
        ],
    ),
    (
        "taper",
        r#""of":"bar","axis":"x","factor":0.5"#,
        &[
            r#""factor":[0.5,2]"#,
            r#""from":0"#,
            r#""to":1"#,
        ],
    ),
    (
        "displace",
        r#""of":"two","size":0.5,"amount":0.05"#,
        &[
            r#""noise":"ridged""#,
            r#""noise":"cellular""#,
            r#""seed":3"#,
            r#""octaves":1"#,
            r#""detail":0.2"#,
            r#""on":["ball"]"#,
            r#""above":0.3"#,
            r#""below":0.3"#,
            r#""below":0.3,"fade":0"#,
            r#""slope":[0,40]"#,
        ],
    ),
    (
        "simplify",
        r#""of":"b","triangles":60"#,
        &[
            r#""error":0.01"#,
        ],
    ),
    (
        "sculpt",
        r#""detail":0.1,"edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.3,"position":[0.5,0.4,0.1]}]"#,
        &[
            r#""symmetry":"x","edits":[{"op":"sphere","radius":0.3,"position":[0.4,0.1,0]}]"#,
            r#""symmetry":"y""#,
            r#""symmetry":"z""#,
            r#""blend":0.3"#,
            r#""detail":0.05"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":[0.3,0.5,0.4],"position":[0.4,0.3,0.1],"rotation":[10,20,30],"scale":1.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.3,"position":[0.5,0.4,0],"mode":"carve","blend":0.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.6,"mode":"keep"}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.3,"position":[0.5,0.4,0],"mirror":"x","part":"ball"}]"#,
            r#""symmetry":"x","edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.2,"position":[0.5,0.4,0],"once":true}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"sphere","radius":0.2,"position":[0.5,0.4,0],"detail":0.03}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.3,"height":0.2,"depth":0.4,"cornerRadius":0.05,"position":[0.1,0.05,0.2],"onto":"top"}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.3,"height":0.2,"depth":0.4,"position":[0.5,0.1,0.2],"onto":"right","align":true}]"#,
            r#""edits":[{"op":"sphere","radius":[0.5,0.3,0.4]},{"op":"tube","points":[[0,0,0.5],[0.4,0,0.4],[0.6,0,0]],"radius":0.04,"onto":"nearest"}]"#,
            r#""edits":[{"op":"sphere","radius":0.5},{"op":"inflate","points":[[-0.3,0.2,0],[0,0,0],[0.3,0.1,0]],"radius":[0.15,0.1,0],"amount":0.05,"onto":"front"}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"capsule","radius":[0.1,0.2],"height":0.5,"position":[0.4,0.4,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"cylinder","radius":0.2,"height":1.4,"cornerRadius":0.04}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"cylinder","radius":[0.1,0.3],"height":1.4}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"torus","radius":0.6,"thickness":0.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"lathe","points":[[0,-0.6],[0.3,-0.5],[0.1,0.2],[0.2,0.7],[0,0.7]]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"lathe","points":[[0,-0.6],[0.3,-0.5],[0.1,0.2],[0.2,0.7],[0,0.7]],"smooth":true}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"tube","points":[[0,0.3,0],[0.3,0.7,0],[0.8,0.6,0.2]],"radius":[0.2,0.1,0.05],"blend":[0.2,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"tube","points":[[0,0.3,0],[0.3,0.7,0],[0.8,0.6,0.2]],"radius":0.2,"thickness":[0.1,0.08,0.05],"facing":[0,0,1]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"tube","points":[[0.7,0,0],[0,0.7,0],[-0.7,0,0],[0,-0.7,0]],"radius":0.08,"closed":true}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"extrude","path":{"rect":[0.4,0.6]},"depth":1.2,"cornerRadius":0.1,"rotation":[0,0,20]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"extrude","path":{"circle":0.3},"depth":1.2}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"group","position":[0.5,0.4,0],"symmetry":"z","blend":0.05,"edits":[{"op":"sphere","radius":0.2,"position":[0,0,0.2]},{"op":"sphere","radius":0.15,"position":[0,0.2,0.1]}]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"pull","position":[0.5,0.4,0],"radius":0.4,"by":[0.2,0.1,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"pull","points":[[0.5,0.4,-0.4],[0.5,0.4,0.4]],"radius":[0.2,0.4],"soft":0.5,"by":[0.2,0.1,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"pull","points":[[0.5,0,0.3],[0.5,0.3,0],[0.5,0,-0.3]],"radius":0.15,"closed":true,"by":[0.1,0,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"inflate","amount":0.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"inflate","position":[0,0.4,0],"radius":0.3,"soft":0.6,"amount":0.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"inflate","points":[[-0.4,0.4,0],[0.4,0.4,0]],"radius":0.2,"closed":false,"amount":0.05}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"flatten","position":[0.45,0.3,0],"radius":0.4,"facing":[1,1,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"flatten","position":[0.45,0.3,0],"radius":0.4,"soft":0.4,"facing":[1,1,0],"blend":0.1}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"flatten","points":[[0.45,0.3,-0.4],[0.45,0.3,0.4]],"radius":0.2,"closed":false,"facing":[1,0.4,0]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"pinch","position":[0.5,0.4,0],"radius":0.4,"amount":0.5}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"pinch","points":[[0.5,0.4,-0.4],[0.5,0.4,0.4]],"radius":0.2,"soft":0.7,"closed":false,"amount":-0.5}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"groove","points":[[-0.4,0.4,0],[0.4,0.4,0]],"radius":0.1,"depth":0.05}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"groove","points":[[-0.4,0,-0.3],[0.4,0,-0.3],[0,0,0.3]],"radius":0.1,"depth":-0.05,"closed":true,"onto":"top"}]"#,
            r#""edits":[{"op":"sphere","name":"belly","radius":0.5},{"op":"box","width":0.4,"height":0.2,"depth":0.2,"position":[0.1,0,0.7]},{"op":"groove","points":[[-0.3,0,0],[0.3,0,0]],"radius":0.05,"depth":-0.03,"onto":"front","of":"belly"}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"crease","points":[[-0.4,0.4,0],[0.4,0.4,0]],"radius":0.1,"depth":0.05}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"crease","points":[[-0.3,0.4,-0.3],[0.3,0.4,-0.3],[0,0.4,0.3]],"radius":0.1,"depth":0.05,"closed":true}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.6,"height":0.6,"depth":0.5,"position":[0.5,0.4,0]},{"op":"smooth","amount":0.2,"position":[0.5,0.3,0.1],"radius":0.4}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.6,"height":0.6,"depth":0.5,"position":[0.5,0.4,0]},{"op":"smooth","amount":0.2,"points":[[0.5,0.4,-0.3],[0.5,0.4,0.3]],"radius":0.3,"soft":0.5,"closed":false}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","size":0.3,"amount":0.05}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","noise":"ridged","size":0.3,"amount":0.05,"seed":3,"octaves":2,"position":[0,0.4,0],"radius":0.4,"soft":0.5}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","noise":"cellular","size":0.3,"amount":0.05,"points":[[-0.4,0.4,0],[0.4,0.4,0]],"radius":0.3,"closed":false}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","size":[0.1,0.6,0.2],"amount":0.05,"rotation":[0,20,30]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","noise":"ridged","size":[0.1,0.8],"amount":0.05,"points":[[-0.4,0.4,0],[0,0.4,0.2],[0.4,0.4,0]],"radius":0.3}]"#,
            r#""symmetry":"x","edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","size":[0.1,0.8],"amount":0.05,"points":[[0,0.4,-0.3],[0.2,0.4,0],[0.4,0.4,0.3]],"radius":0.3}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"stamp","position":[0.1,0.1,0.45],"width":0.6,"height":0.5,"depth":0.1,"picture":["0290","9999","0590"]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"stamp","position":[0.1,0.1,0.45],"width":0.6,"height":0.5,"depth":-0.1,"soft":0.6,"align":false,"picture":[[0,0.5],[1,0.2]]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"stamp","places":[{"position":[-0.1,0.1,0]},{"position":[0.1,0.1,0],"rotation":[0,0,20]},{"position":[0,-0.1,0],"scale":0.7,"mirror":"x"}],"onto":"front","part":"scale","width":0.3,"height":0.3,"depth":0.06,"picture":["0290","9999","0590"]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"paint","part":"spot","position":[0,0.4,0],"radius":0.3}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"paint","part":"line","points":[[-0.4,0.4,0],[0.4,0.4,0]],"radius":0.1,"soft":0.5,"closed":false}]"#,
            r#""of":"two","edits":[{"op":"sphere","radius":0.3,"position":[-0.5,0.4,0.1],"mode":"carve"}]"#,
            r#""of":"two","edits":[{"op":"inflate","amount":-0.08,"mask":{"type":"edges","width":0.2}}]"#,
            r#""of":"two","symmetry":"x","edits":[{"op":"groove","points":[[0.1,0.1,0.5],[0.4,0.2,0.5]],"radius":0.05,"depth":0.03}]"#,
            r#""of":"two","edits":[{"op":"inflate","amount":0.08,"rotation":[180,0,0],"mask":{"type":"top","spread":0.4,"softness":0.5,"noise":null}}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"inflate","amount":-0.08,"mask":[{"type":"edges","width":0.2,"spread":0.5,"softness":0.7,"noise":{"scale":3,"seed":2}},{"type":"bottom","spread":0.8}]}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"noise","size":0.3,"amount":0.05,"mask":{"type":"noise","scale":2,"seed":4}}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.6,"height":0.6,"depth":0.5,"position":[0.5,0.4,0]},{"op":"smooth","amount":0.15,"mask":{"type":"creases","width":0.15}}]"#,
            r#""edits":[{"op":"box","width":1,"height":0.8,"depth":0.9},{"op":"box","width":0.6,"height":0.6,"depth":0.5,"position":[0.5,0.4,0]},{"op":"paint","part":"dirt","mask":{"type":"creases","width":0.15,"noise":null}}]"#,
        ],
    ),
];

/// Splits what stands between an object's braces.
fn fields(text: &str) -> Vec<&str> {
    let mut deep = 0;
    text.split(|c: char| {
        deep += "[{".contains(c) as i32 - "]}".contains(c) as i32;
        c == ',' && deep == 0
    })
    .filter(|f| !f.is_empty())
    .collect()
}

/// Each with its step `root`, and a name to find it by.
pub fn each() -> Vec<(String, String)> {
    let a = r#""op":"box","width":1,"height":1,"depth":1,"part":"wall""#;
    let b = r#""op":"sphere","radius":0.6,"segments":[12,8],"position":[0.5,0.4,0.3]"#;
    let bar = r#""op":"box","width":4,"height":0.2,"depth":0.3"#;
    let more = format!(r#""ball":{{{b},"part":"ball"}},"two":{{"op":"union","of":["a","ball"]}},"flat":{{"op":"plane","width":1,"height":2}}"#);
    let recipe = |whole: &str, root: &str| {
        format!(r#"{{"v":1,"root":"root",{whole}"nodes":{{"a":{{{a}}},"b":{{{b}}},"bar":{{{bar}}},"ab":{{"op":"union","of":["a","b"]}},{more},"root":{{{root}}}}}}}"#)
    };
    let mut out = Vec::new();
    for (op, needs, more) in KINDS {
        for m in std::iter::once(&"").chain(more) {
            let more = fields(m);
            let given = |f: &str| more.iter().any(|m| m.split(':').next() == f.split(':').next());
            let body: Vec<&str> = fields(needs).into_iter().filter(|f| !given(f)).chain(more.iter().copied()).collect();
            let body = body.join(",");
            out.push((format!("{op} {m}").trim_end().to_string(), recipe("", &format!(r#""op":"{op}",{body}"#))));
        }
    }
    for whole in [r#""levels":[0.5,0.2]"#] {
        out.push((whole.into(), recipe(&format!("{whole},"), r#""op":"union","of":["a","b"]"#)));
    }
    out
}

/// How many cases `hash` has of a family when asked for so many of each: the last one always goes through `each`.
pub fn count(family: u32, asked: u64) -> u64 {
    if family + 1 == families() { each().len() as u64 } else { asked }
}

pub fn families() -> u32 {
    (FAMILIES.len() + RECIPES.len() + SCULPTED.len()) as u32 + 1
}

/// Of what a case makes: the hand-made families first, then the recipes and the sculptures, then `each`.
pub fn hash(family: u32, seed: u64) -> u64 {
    let made = match family as usize {
        f if f < FAMILIES.len() => run(case(family, seed)).ok().map(|r| r.0.hash()),
        f => {
            let n = f - FAMILIES.len();
            let text = match n.checked_sub(RECIPES.len()) {
                None => recipe(n as u32, seed),
                Some(k) if k < SCULPTED.len() => sculpted(k, seed, 3 + seed as u32 % 9, 0.04),
                _ => each().swap_remove(seed as usize).1,
            };
            crate::build(&text).ok().map(|b| b.mesh.hash() ^ b.hash)
        }
    };
    made.unwrap_or(0) as u64
}

/// Kinds of random sculptures, each aimed at one way a mesh of a field breaks.
pub const SCULPTED: [&str; 9] = ["forms", "blends", "carved", "surface work", "mirrored and grouped", "small and thin", "laid on", "on the grid", "smoothed"];

/// A recipe with one `sculpt` of so many edits.
pub fn sculpted(kind: usize, seed: u64, count: u32, detail: f64) -> String {
    let mut r = Rng::new(seed.wrapping_mul(977).wrapping_add(kind as u64));
    let r = &mut r;
    let symmetry = if kind == 4 || r.below(4) == 0 { format!(r#""symmetry":"{}","#, ["x", "y", "z"][r.below(3) as usize]) } else { String::new() };
    let edits: Vec<String> = (0..count).map(|i| random_edit(r, kind, i, detail, 0)).collect();
    format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt",{symmetry}"detail":{detail},"edits":[{}]}}}}}}"#, edits.join(","))
}

fn v3(r: &mut Rng, by: f64) -> String {
    let mut n = || (r.range(-by, by) * 1e4).round() / 1e4;
    format!("[{},{},{}]", n(), n(), n())
}

fn random_edit(r: &mut Rng, kind: usize, i: u32, detail: f64, deep: u32) -> String {
    let first = i == 0;
    let grid = kind == 7;
    let mut o = String::new();
    let n = |r: &mut Rng, a: f64, b: f64| if grid { ((r.range(a, b) / detail).round().max(1.0)) * detail } else { (r.range(a, b) * 1e4).round() / 1e4 };
    let (small, large) = if kind == 5 && !first { (0.3 * detail, 0.15) } else { (0.08, 0.35) };
    let work = !first && (kind == 3 && r.below(5) > 0 || kind == 6 && r.below(2) == 0 || kind != 7 && r.below(8) == 0 || kind == 8 && r.below(2) == 0);
    let spread = if first { 0.05 } else { 0.4 };
    if (kind == 4 || kind == 8) && !first && deep < 2 && r.below(3) == 0 {
        let inner: Vec<String> = (0..2 + r.below(3)).map(|i| random_edit(r, kind, i, detail, deep + 1)).collect();
        write!(o, r#"{{"op":"group","edits":[{}]"#, inner.join(",")).unwrap();
        if r.below(2) == 0 {
            o += r#","symmetry":"x""#;
        }
        write!(o, r#","position":{},"scale":{}"#, v3(r, spread), n(r, 0.5, 1.2)).unwrap();
    } else if work {
        let spot = |r: &mut Rng, line: bool| {
            if line {
                let points: Vec<String> = (0..2 + r.below(3)).map(|_| v3(r, 0.35)).collect();
                format!(r#""points":[{}],"radius":{}"#, points.join(","), n(r, 0.05, 0.2))
            } else {
                format!(r#""position":{},"radius":{}"#, v3(r, 0.35), n(r, 0.1, 0.4))
            }
        };
        let line = r.below(3) == 0;
        let at = spot(r, line);
        let soft = n(r, 0.1, 1.0);
        match if kind == 8 && r.below(2) == 0 { 9 } else { r.below(9) } {
            9 if r.below(4) == 0 => write!(o, r#"{{"op":"smooth","amount":{}"#, n(r, 0.02, 0.2)),
            9 => write!(o, r#"{{"op":"smooth",{at},"soft":{soft},"amount":{}"#, n(r, 0.02, 0.2)),
            0 => write!(o, r#"{{"op":"pull",{at},"soft":{},"by":{}"#, soft.max(0.4), v3(r, 0.1)),
            1 => write!(o, r#"{{"op":"inflate",{at},"soft":{soft},"amount":{}"#, r.range(-0.06, 0.08)),
            2 => write!(o, r#"{{"op":"flatten",{at},"soft":{soft},"facing":{}"#, v3(r, 1.0)),
            3 => write!(o, r#"{{"op":"pinch",{at},"soft":{soft},"amount":{}"#, r.range(-0.4, 0.5)),
            4 => write!(o, r#"{{"op":"crease",{},"depth":{}"#, spot(r, true), r.range(-0.05, 0.06)),
            5 => write!(o, r#"{{"op":"groove",{},"depth":{}"#, spot(r, true), r.range(-0.05, 0.06)),
            6 => {
                let whole = r.below(3) == 0;
                let size: Vec<String> = (0..if line && !whole { 2 } else { 3 }).map(|_| r.range(0.06, 0.4).to_string()).collect();
                let size = if r.below(2) == 0 { size[0].clone() } else { format!("[{}]", size.join(",")) };
                let at = if whole { format!(r#""rotation":{}"#, v3(r, 180.0)) } else { format!(r#"{at},"soft":{soft}"#) };
                write!(o, r#"{{"op":"noise",{at},"noise":"{}","size":{size},"amount":{},"seed":{i}"#, ["value", "ridged", "cellular"][r.below(3) as usize], r.range(-0.04, 0.05))
            }
            7 => write!(o, r#"{{"op":"stamp","position":{},"width":0.3,"height":0.25,"depth":{},"align":{},"picture":["0290","9999","0590"]"#, v3(r, 0.4), r.range(-0.05, 0.06), r.below(2) == 0),
            _ => write!(o, r#"{{"op":"paint",{at},"part":"p{}""#, r.below(3)),
        }
        .unwrap();
        if kind == 6 && r.below(2) == 0 {
            write!(o, r#","onto":"{}""#, ["front", "left", "top", "nearest"][r.below(4) as usize]).unwrap();
            o += if r.below(3) == 0 { r#","of":"first""# } else { "" };
        }
    } else {
        match r.below(if grid { 3 } else { 8 }) {
            0 | 7 => write!(o, r#"{{"op":"box","width":{},"height":{},"depth":{},"cornerRadius":{}"#, n(r, small, large), n(r, small, large) * 2.0, n(r, small, large), if r.below(2) == 0 { 0.0 } else { 0.03 }),
            1 => write!(o, r#"{{"op":"cylinder","radius":{},"height":{}"#, n(r, small, large), n(r, small, large) * 2.0),
            2 => write!(o, r#"{{"op":"sphere","radius":{}"#, n(r, small, large)),
            3 => write!(o, r#"{{"op":"sphere","radius":[{},{},{}]"#, n(r, small, large), n(r, small, large), n(r, small, large)),
            4 => write!(o, r#"{{"op":"torus","radius":{},"thickness":{}"#, n(r, 0.1, large.max(0.2)), n(r, small, 0.1)),
            5 => write!(o, r#"{{"op":"extrude","path":[[-0.2,-0.2],[0.3,-0.1],[0.05,0.02],[0,0.3]],"depth":{},"cornerRadius":{}"#, n(r, small, 0.2), r.range(0.0, 0.1)),
            _ => {
                let k = 2 + r.below(4) as usize;
                let points: Vec<String> = (0..k).map(|_| v3(r, 0.4)).collect();
                let radius: Vec<String> = (0..k).map(|_| n(r, small * 0.5, 0.15).to_string()).collect();
                write!(o, r#"{{"op":"tube","points":[{}],"radius":[{}]"#, points.join(","), radius.join(",")).unwrap();
                if r.below(3) == 0 { write!(o, r#","thickness":{}"#, n(r, small * 0.5, 0.1)) } else { Ok(()) }
            }
        }
        .unwrap();
        let line = o.contains("tube");
        if grid {
            write!(o, r#","position":[{},{},{}]"#, n(r, 0.0, 0.3), n(r, 0.0, 0.3), n(r, 0.0, 0.3)).unwrap();
        } else if !line {
            write!(o, r#","position":{},"rotation":{}"#, v3(r, spread), v3(r, 180.0)).unwrap();
        }
        if r.below(5) == 0 && !line && !grid {
            write!(o, r#","scale":[{},{},{}]"#, n(r, 0.5, 1.5), n(r, 0.5, 1.5), n(r, 0.5, 1.5)).unwrap();
        }
        let blend = match kind {
            0 | 7 => 0.0,
            1 => r.range(0.0, 0.2),
            _ => [0.0, 0.05, 0.15][r.below(3) as usize],
        };
        write!(o, r#","blend":{blend}"#).unwrap();
        let mode = r.below(if kind == 2 { 3 } else { 8 });
        if !first && mode < 1 + (kind == 2) as u32 {
            write!(o, r#","mode":"{}""#, if r.below(6) == 0 { "keep" } else { "carve" }).unwrap();
        }
        if kind == 6 && !first && r.below(2) == 0 {
            write!(o, r#","onto":"{}""#, ["front", "left", "top", "nearest"][r.below(4) as usize]).unwrap();
            o += if r.below(3) == 0 { r#","of":"first""# } else { "" };
        }
        if r.below(4) == 0 {
            write!(o, r#","part":"p{}""#, r.below(3)).unwrap();
        }
    }
    if kind == 6 && first {
        o += r#","name":"first""#;
    }
    if r.below(6) == 0 {
        o += r#","once":true"#;
    }
    o + "}"
}
