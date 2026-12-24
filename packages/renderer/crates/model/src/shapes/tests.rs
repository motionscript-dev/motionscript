use super::*;

#[allow(dead_code, clippy::all)]
#[path = "../../tests/fixtures/before.rs"]
mod before;

fn every_solid() -> Vec<(&'static str, Shape)> {
    let half = Turn { start: 30.0, sweep: 200.0 };
    let rect = |w: f64, h: f64, r: f64| Outline::Rect { size: [w, h], corner_radius: r, segments: 4 };
    let circle = |r: f64| Outline::Circle { radius: [r, r], segments: 24 };
    let points = |points: Vec<D2>| Outline::Points { points, smooth: false, segments: 1 };
    let sweep = |outline: Vec<Outline>, path: Vec<D3>, smooth: bool, closed: bool| Shape::Sweep {
        outline, path, smooth, closed, segments: 30, twist: 0.0, end_scale: 1.0, upright: false, capped: true,
    };
    let bend = vec![[0.0, 0.0, 0.0], [0.0, 2.0, 0.0], [1.5, 2.0, 0.5], [2.0, 0.0, 2.0]];
    let at = |z: f64, outline: Outline| Section { outline, place: Affine::at([0.0, 0.0, z]) };
    vec![
        ("box", Shape::Box { size: [1.0, 2.0, 3.0], corner_radius: 0.0, segments: [1, 2, 3] }),
        ("rounded box", Shape::Box { size: [1.0, 2.0, 3.0], corner_radius: 0.2, segments: [1, 2, 3] }),
        ("very rounded box", Shape::Box { size: [1.0, 2.0, 3.0], corner_radius: 5.0, segments: [1, 1, 1] }),
        ("sphere", Shape::Sphere { radius: [1.0, 2.0, 0.5], segments: [32, 16], turn: Turn::FULL, latitude: Turn { start: 0.0, sweep: 180.0 }, capped: true }),
        ("wedge of a ball", Shape::Sphere { radius: [1.0; 3], segments: [32, 16], turn: half, latitude: Turn { start: 0.0, sweep: 180.0 }, capped: true }),
        ("band of a ball", Shape::Sphere { radius: [1.0; 3], segments: [32, 16], turn: Turn::FULL, latitude: Turn { start: 40.0, sweep: 80.0 }, capped: true }),
        ("piece of a ball", Shape::Sphere { radius: [1.0; 3], segments: [12, 6], turn: half, latitude: Turn { start: 0.0, sweep: 80.0 }, capped: true }),
        ("cylinder", Shape::Cylinder { top: 1.0, bottom: 1.0, height: 2.0, segments: [32, 3], turn: Turn::FULL, capped: true }),
        ("cone", Shape::Cylinder { top: 0.0, bottom: 1.0, height: 2.0, segments: [32, 1], turn: Turn::FULL, capped: true }),
        ("slice of a cone", Shape::Cylinder { top: 0.0, bottom: 1.0, height: 2.0, segments: [9, 2], turn: half, capped: true }),
        ("slice of a cylinder", Shape::Cylinder { top: 0.7, bottom: 1.0, height: 2.0, segments: [9, 2], turn: half, capped: true }),
        ("torus", Shape::Torus { radius: 1.0, thickness: 0.4, segments: [16, 48], turn: Turn::FULL, capped: true }),
        ("bent pipe", Shape::Torus { radius: 1.0, thickness: 0.4, segments: [16, 20], turn: half, capped: true }),
        ("torus knot", Shape::TorusKnot { radius: 1.0, thickness: 0.2, segments: [64, 8], windings: [2.0, 3.0] }),
        ("capsule", Shape::Capsule { radius: 0.5, height: 1.0, segments: [16, 8] }),
        ("tetrahedron", Shape::Polyhedron { shape: 0, radius: 1.0, detail: 0 }),
        ("octahedron", Shape::Polyhedron { shape: 1, radius: 1.0, detail: 2 }),
        ("icosahedron", Shape::Polyhedron { shape: 2, radius: 1.0, detail: 3 }),
        ("dodecahedron", Shape::Polyhedron { shape: 3, radius: 1.0, detail: 0 }),
        ("vase", Shape::Lathe { points: vec![[0.0, 0.0], [1.0, 0.0], [1.4, 1.0], [0.8, 2.0], [0.7, 2.0], [1.2, 1.0], [0.8, 0.2], [0.0, 0.2]], smooth: false, steps: 1, segments: 40, turn: Turn::FULL, capped: true }),
        ("vase drawn from the top", Shape::Lathe { points: vec![[0.8, 2.0], [1.4, 1.0], [1.0, 0.0]], smooth: false, steps: 1, segments: 12, turn: Turn::FULL, capped: true }),
        ("half a vase", Shape::Lathe { points: vec![[1.0, 0.0], [1.4, 1.0], [0.8, 2.0]], smooth: false, steps: 1, segments: 12, turn: half, capped: true }),
        ("turned square", Shape::Lathe { points: vec![[1.0, 0.0], [2.0, 0.0], [2.0, 1.0], [1.0, 1.0], [1.0, 0.0]], smooth: false, steps: 1, segments: 12, turn: half, capped: true }),
        ("tube", Shape::Tube { points: bend.clone(), closed: false, radius: 0.2, segments: [64, 8], even: true, capped: true }),
        ("loop of tube", Shape::Tube { points: bend.clone(), closed: true, radius: 0.2, segments: [64, 8], even: true, capped: true }),
        ("extrusion with holes", Shape::Extrude { outline: vec![rect(4.0, 2.0, 0.3), circle(0.5), points(vec![[1.0, 0.0], [1.5, 0.4], [1.5, -0.4]])], depth: 1.0, bevel: None }),
        ("beveled extrusion", Shape::Extrude { outline: vec![rect(4.0, 2.0, 0.0), circle(0.5)], depth: 1.0, bevel: Some(Bevel { size: 0.1, thickness: 0.2, offset: 0.0, segments: 3 }) }),
        ("pipe", sweep(vec![circle(0.3), circle(0.2)], bend.clone(), true, false)),
        ("rail with corners", sweep(vec![rect(0.2, 0.4, 0.0)], bend.clone(), false, false)),
        ("picture frame", sweep(vec![rect(0.2, 0.1, 0.0)], vec![[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 2.0, 0.0], [0.0, 2.0, 0.0]], false, true)),
        ("smooth loop", sweep(vec![rect(0.2, 0.1, 0.02)], vec![[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 2.0, 1.0], [0.0, 2.0, 0.0]], true, true)),
        ("square to round", Shape::Loft { sections: vec![at(0.0, rect(2.0, 2.0, 0.0)), at(2.0, circle(0.8)), at(3.0, circle(0.3))], smooth: false, segments: 8, capped: true }),
        ("smooth loft, drawn backwards", Shape::Loft { sections: vec![at(3.0, rect(2.0, 1.0, 0.1)), at(1.0, circle(0.8)), at(0.0, circle(0.3))], smooth: true, segments: 8, capped: true }),
    ]
}

#[test]
fn every_shape_is_closed_and_faces_out() {
    for (name, shape) in every_solid() {
        let s = shape.source().unwrap();
        let b = s.body();
        assert_eq!(shape.faces(), s.faces.iter().map(|f| f.1 as u8).collect::<Vec<_>>(), "{name}");
        assert!(b.is_closed(), "{name} is open");
        assert!(b.volume() > 0.0, "{name} faces in: {}", b.volume());
        // The normals a shape gives must agree with the way its triangles face.
        for t in 0..s.indices.len() as u32 / 3 {
            let c = s.corners(t).map(|v| v as usize);
            let p = c.map(|v| s.positions[v]);
            let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
            if len(n) < 1e-9 {
                continue;
            }
            let mean = c.iter().fold([0.0; 3], |a, v| add(a, s.normals[*v]));
            assert!(dot(n, mean) > 0.0, "{name}: triangle {t} against its normals");
            assert!(c.iter().all(|v| (len(s.normals[*v]) - 1.0).abs() < 1e-9), "{name}: a normal is not of length 1");
        }
    }
}

#[test]
fn flat_faces_are_one_facet() {
    let count = |s: Shape| s.source().unwrap().body().refs.len();
    assert_eq!(count(Shape::Box { size: [1.0, 2.0, 3.0], corner_radius: 0.0, segments: [3, 2, 1] }), 6);
    assert_eq!(count(Shape::Cylinder { top: 1.0, bottom: 1.0, height: 1.0, segments: [32, 1], turn: Turn::FULL, capped: true }), 34);
}

fn same(name: &str, ours: &Shape, t: &before::MeshData) {
    let s = ours.source().unwrap();
    assert!(s.positions.len() >= t.positions.len(), "{name}: {} corners, before {}", s.positions.len(), t.positions.len());
    // The old knot takes its tangents from differences in 32 bits.
    let slack = if name == "knot" { 1e-4 } else { 2e-6 };
    let near = |a: f64, b: f32| (a - b as f64).abs() < slack;
    for i in 0..t.positions.len() {
        assert!((0..3).all(|k| near(s.positions[i][k], t.positions[i][k])), "{name}: corner {i} at {:?}, before {:?}", s.positions[i], t.positions[i]);
        assert!((0..2).all(|k| near(s.uvs[i][k], t.uvs[i][k])), "{name}: uv {i} is {:?}, before {:?}", s.uvs[i], t.uvs[i]);
        assert!((0..3).all(|k| (s.normals[i][k] - t.normals[i][k] as f64).abs() < slack * 5.0), "{name}: normal {i} is {:?}, before {:?}", s.normals[i], t.normals[i]);
    }
    let indices = t.indices.clone().unwrap_or_else(|| (0..t.positions.len() as u32).collect());
    assert_eq!(s.indices[..indices.len()], indices[..], "{name}");
}

#[test]
fn vertices_are_as_before() {
    let tau = std::f32::consts::TAU;
    let pi = std::f32::consts::PI;
    let part = Turn { start: 30.0, sweep: 200.0 };
    let (a, b) = (30f32.to_radians(), 200f32.to_radians());
    let all = Turn { start: 0.0, sweep: 180.0 };
    same("box", &Shape::Box { size: [1.0, 2.0, 3.0], corner_radius: 0.0, segments: [2, 3, 1] }, &before::box_geometry(1.0, 2.0, 3.0, 2.0, 3.0, 1.0));
    same("sphere", &Shape::Sphere { radius: [1.5; 3], segments: [12, 7], turn: Turn::FULL, latitude: all, capped: true }, &before::sphere(1.5, 12.0, 7.0, 0.0, tau, 0.0, pi));
    same("wedge", &Shape::Sphere { radius: [1.5; 3], segments: [12, 7], turn: part, latitude: Turn { start: 20.0, sweep: 90.0 }, capped: true }, &before::sphere(1.5, 12.0, 7.0, a, b, 20f32.to_radians(), 90f32.to_radians()));
    same("cylinder", &Shape::Cylinder { top: 0.5, bottom: 1.0, height: 2.0, segments: [9, 2], turn: part, capped: true }, &before::cylinder(0.5, 1.0, 2.0, 9.0, 2.0, false, a, b));
    same("cone", &Shape::Cylinder { top: 0.0, bottom: 1.0, height: 2.0, segments: [9, 2], turn: Turn::FULL, capped: true }, &before::cylinder(0.0, 1.0, 2.0, 9.0, 2.0, false, 0.0, tau));
    same("torus", &Shape::Torus { radius: 1.0, thickness: 0.4, segments: [6, 11], turn: Turn { start: 0.0, sweep: 200.0 }, capped: true }, &before::torus(1.0, 0.4, 6.0, 11.0, b, 0.0, tau));
    same("knot", &Shape::TorusKnot { radius: 1.0, thickness: 0.4, segments: [32, 6], windings: [2.0, 3.0] }, &before::torus_knot(1.0, 0.4, 32.0, 6.0, 2.0, 3.0));
    same("circle", &Shape::Circle { radius: 1.3, segments: 9, turn: part }, &before::circle(1.3, 9.0, a, b));
    same("ring", &Shape::Ring { radius: 1.3, inner: 0.4, segments: [9, 2], turn: part }, &before::ring(0.4, 1.3, 9.0, 2.0, a, b));
    same("plane", &Shape::Plane { size: [2.0, 3.0], segments: [3, 2] }, &before::plane(2.0, 3.0, 3.0, 2.0));
    same("capsule", &Shape::Capsule { radius: 0.5, height: 1.2, segments: [10, 4] }, &before::capsule(0.5, 1.2, 4.0, 10.0));
    for shape in 0..4 {
        for detail in 0..3 {
            same("polyhedron", &Shape::Polyhedron { shape, radius: 1.2, detail }, &before::polyhedron(shape, 1.2, detail as f32));
        }
    }
    let path = [[0.0f32, 0.0, 0.0], [0.0, 2.0, 0.0], [1.5, 2.0, 0.5], [2.0, 0.0, 2.0]];
    let points: Vec<D3> = path.iter().map(|p| p.map(|v| v as f64)).collect();
    for closed in [false, true] {
        same("tube", &Shape::Tube { points: points.clone(), closed, radius: 0.2, segments: [20, 6], even: true, capped: true }, &before::tube(&path, closed, 20.0, 0.2, 6.0));
    }
}

/// The old lathe was smooth over every corner. Where a profile turns by less than a right angle they agree: here a gentle
/// one, a bottle's shoulder and a candle's rim, which bend by up to 72 degrees at a point.
#[test]
fn a_rounded_lathe_is_as_before() {
    rounded(&[[0.5, 0.0], [0.6, 0.5], [0.65, 1.0], [0.6, 1.5]]);
    rounded(&[[0.55, 0.0], [0.6, 0.06], [0.6, 1.6], [0.52, 1.95], [0.2, 2.3], [0.18, 2.85], [0.22, 2.9]]);
    rounded(&[[0.58, 0.0], [0.6, 0.05], [0.57, 1.7], [0.55, 1.82], [0.5, 1.86], [0.44, 1.82], [0.3, 1.73]]);
}

/// How many normals the vertices at a height have, on a lathe of 9 segments.
fn normals_at(points: &[D2], smooth: bool, y: f32) -> usize {
    let shape = Shape::Lathe { points: points.to_vec(), smooth, steps: if smooth { 8 } else { 1 }, segments: 9, turn: Turn::FULL, capped: false };
    shape.source().unwrap().positions.iter().filter(|p| (p[1] as f32 - y).abs() < 1e-6).count() / 10
}

#[test]
fn a_lathe_is_sharp_at_a_right_angle_and_at_a_point_given_twice() {
    let shoulder = [[0.6, 1.0], [0.6, 1.6], [0.2, 2.0], [0.2, 2.8]];
    assert_eq!(normals_at(&shoulder, false, 1.6), 1);
    assert_eq!(normals_at(&[[0.6, 1.0], [0.6, 1.6], [0.2, 1.6]], false, 1.0), 1);
    assert_eq!(normals_at(&[[0.6, 1.0], [0.6, 1.6], [0.2, 1.6], [0.2, 2.0]], false, 1.6), 4);
    for smooth in [false, true] {
        let twice = [shoulder[0], shoulder[1], shoulder[1], shoulder[2], shoulder[3]];
        assert_eq!(normals_at(&twice, smooth, 1.6), 2, "smooth: {smooth}");
    }
}

fn rounded(points: &[[f32; 2]]) {
    let shape = Shape::Lathe { points: points.iter().map(|p| p.map(|v| v as f64)).collect(), smooth: false, steps: 1, segments: 9, turn: Turn::FULL, capped: false };
    let mut t = before::lathe(points, 9.0, 0.0, std::f32::consts::TAU);
    t.normals.iter_mut().for_each(|n| *n = glam::Vec3::from(*n).normalize().to_array());
    // It counted points for v, and not how far apart they are.
    let far = |j: usize| points[..=j].windows(2).map(|p| glam::Vec2::from(p[0]).distance(p[1].into())).sum::<f32>();
    t.uvs.iter_mut().enumerate().for_each(|(i, uv)| uv[1] = far(i % points.len()) / far(points.len() - 1));
    same("lathe", &shape, &t);
}

/// `tests/fixtures/core-shapes.txt` holds what core's extrusion gave, to five places.
#[test]
fn extrusions_are_cores() {
    let text = include_str!("../../tests/fixtures/core-shapes.txt");
    for case in text.split("# ").skip(1) {
        let mut lines = case.lines();
        let name = lines.next().unwrap();
        let (mut outline, mut want) = (Vec::new(), Vec::new());
        for l in lines {
            let (kind, rest) = l.split_once(' ').unwrap();
            let v: Vec<f64> = rest.split(' ').map(|v| v.parse().unwrap()).collect();
            if kind == "ring" {
                outline.push(Outline::Points { points: v.chunks(2).map(|p| [p[0], p[1]]).collect(), smooth: false, segments: 1 });
            } else {
                want.push(v);
            }
        }
        let shape = match name {
            "frame" => Shape::Extrude { outline, depth: 2.0, bevel: None },
            "round" => Shape::Extrude { outline, depth: 0.5, bevel: Some(Bevel { size: 0.1, thickness: 0.2, offset: 0.0, segments: 3 }) },
            _ => unreachable!("{name}"),
        };
        let s = shape.source().unwrap();
        for (what, got, want) in [
            ("positions", s.positions.concat(), &want[0]),
            ("normals", s.normals.concat(), &want[1]),
            ("uvs", s.uvs.concat(), &want[2]),
        ] {
            assert_eq!(got.len(), want.len(), "{name}: {what}");
            let off = got.iter().zip(want).position(|(a, b)| (a - b).abs() > 2e-5);
            assert!(off.is_none(), "{name}: {what} {off:?}: {:?}, core {:?}", got[off.unwrap()], want[off.unwrap()]);
        }
        assert_eq!(s.indices.len(), want[3][0] as usize, "{name}");
    }
}

/// The area an extrusion's front covers, and whether its walls and ends close.
fn front(outline: Vec<Outline>) -> (f64, bool) {
    let s = Shape::Extrude { outline, depth: 1.0, bevel: None }.source().unwrap();
    let at = |i: u32| s.positions[i as usize];
    let mut open = std::collections::HashMap::new();
    let mut area = 0.0;
    for t in s.indices.chunks(3) {
        let [a, b, c] = [at(t[0]), at(t[1]), at(t[2])];
        if a[2] == 1.0 && b[2] == 1.0 && c[2] == 1.0 {
            area += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2.0;
        }
        for (p, q) in [(a, b), (b, c), (c, a)].map(|(p, q)| (p.map(f64::to_bits), q.map(f64::to_bits))) {
            *open.entry((p, q)).or_insert(0) += 1;
            *open.entry((q, p)).or_insert(0) -= 1;
        }
    }
    (area, open.values().all(|n| *n == 0))
}

fn line(points: &[D2]) -> Outline {
    Outline::Points { points: points.to_vec(), smooth: false, segments: 1 }
}

#[test]
fn what_crosses_is_filled_by_the_non_zero_rule() {
    let square = |x: f64, y: f64, r: f64| line(&[[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]]);
    let star: Vec<D2> = (0..5).map(|i| sin_cos(i as f64 * 2.0 * TAU / 5.0)).map(|(s, c)| [s, c]).collect();
    // The five points and the middle: 10 triangles from the centre to a tip and a notch.
    let notch = sin_cos(PI / 10.0).0 / sin_cos(3.0 * PI / 10.0).0;
    let whole = 5.0 * notch * sin_cos(PI / 5.0).0;
    for (what, outline, want) in [
        ("a star in one line", vec![line(&star)], whole),
        ("the same the other way", vec![line(&star.iter().rev().copied().collect::<Vec<_>>())], whole),
        ("a bow of two equal halves", vec![line(&[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 2.0]])], 2.0),
        ("a bow of two unequal ones", vec![line(&[[0.0, 0.0], [2.0, 2.0], [2.0, 0.0], [0.0, 1.0]])], 1.0 / 3.0 + 4.0 / 3.0),
        ("two squares that overlap", vec![square(0.0, 0.0, 1.0), square(1.0, 1.0, 1.0)], 7.0),
        ("the same the other way around", vec![square(1.0, 1.0, 1.0), square(0.0, 0.0, 1.0)], 7.0),
        ("one corner in, given last", vec![square(0.0, 0.0, 1.0), square(-1.0, -1.0, 1.0)], 7.0),
        ("a square in a hole", vec![square(0.0, 0.0, 3.0), square(0.0, 0.0, 2.0), square(0.0, 0.0, 1.0)], 24.0),
        ("two squares side by side", vec![square(0.0, 0.0, 1.0), square(2.0, 1.0, 1.0)], 8.0),
        ("a hole that crosses itself", vec![square(0.0, 0.0, 2.0), line(&star)], 16.0 - whole),
        ("a hole that crosses the edge joins it", vec![square(0.0, 0.0, 1.0), square(1.0, 0.0, 0.5)], 4.5),
        ("a line gone twice", vec![line(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0], [0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]])], 1.0),
        ("a spike there and back", vec![line(&[[0.0, 0.0], [1.0, 0.0], [3.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]])], 1.0),
    ] {
        let (area, closed) = front(outline);
        assert!((area - want).abs() < 1e-6, "{what}: {area}, not {want}");
        assert!(closed, "{what} is open");
    }
}

#[test]
fn any_scribble_can_be_filled() {
    let mut seed = 7u32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f64 / (1 << 24) as f64
    };
    for n in 0..300 {
        let of = |next: &mut dyn FnMut() -> f64| line(&(0..3 + n % 20).map(|_| [next(), next()]).collect::<Vec<_>>());
        let (area, closed) = front((0..1 + n % 3).map(|_| of(&mut next)).collect());
        assert!(area > 0.0 && area <= 3.0, "{n}: {area}");
        assert!(closed, "{n} is open");
    }
}

#[test]
fn a_turned_profile_may_cross_itself() {
    let points = vec![[0.5, 0.0], [1.5, 1.0], [0.5, 1.0], [1.5, 0.0]];
    let shape = |sweep| Shape::Lathe { points: points.clone(), smooth: false, steps: 1, segments: 12, turn: Turn { start: 0.0, sweep }, capped: true };
    assert!(shape(90.0).source().is_ok() && shape(360.0).source().is_ok());
}

/// A picture lies on a box the same way with its edges rounded, and no triangle is stretched between two sides.
#[test]
fn a_rounded_box_has_the_uvs_of_a_sharp_one() {
    let size = [2.0, 1.0, 3.0];
    let source = |corner_radius: f64| Shape::Box { size, corner_radius, segments: [1; 3] }.source().unwrap();
    let (sharp, round) = (source(0.0), source(0.1));
    for t in round.indices.chunks(3) {
        let out = t.iter().fold([0.0; 3], |a, i| add(a, round.normals[*i as usize]));
        let axis = (0..3).max_by(|a, b| out[*a].abs().total_cmp(&out[*b].abs())).unwrap();
        let side = |i: &usize| sharp.normals[*i][axis] * out[axis] > 0.5;
        let corners: Vec<usize> = (0..sharp.positions.len()).filter(side).collect();
        for i in t.iter().map(|i| *i as usize) {
            // The sharp side's uvs are straight in the position, so three of its corners say them all.
            let from = |c: usize| (0..3).filter(|k| *k != axis).map(|k| (sharp.positions[c][k] - round.positions[i][k]) / size[k]).collect::<Vec<_>>();
            for c in &corners {
                let (away, uv) = (from(*c), [0, 1].map(|k| sharp.uvs[*c][k] - round.uvs[i][k]));
                let mut a = away.iter().map(|v| v.abs()).collect::<Vec<_>>();
                let mut b = uv.map(f64::abs).to_vec();
                a.sort_by(f64::total_cmp);
                b.sort_by(f64::total_cmp);
                assert!(a.iter().zip(&b).all(|(a, b)| (a - b).abs() < 1e-9), "{:?}: {away:?} {uv:?}", round.positions[i]);
            }
        }
    }
}
