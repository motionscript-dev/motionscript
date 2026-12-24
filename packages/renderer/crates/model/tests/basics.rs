use ms_model::boolean::{Expr, evaluate};
use ms_model::math::Affine;
use ms_model::shapes::{Shape, Turn};
use ms_model::solid::Solid;

fn cuboid(size: [f64; 3], at: [f64; 3]) -> Expr {
    let shape = Shape::Box { size, corner_radius: 0.0, segments: [1; 3] };
    Expr::Solid(Solid::of(&shape.source().unwrap().body(), &Affine::at(at), 1.0, 0))
}

fn cube(at: [f64; 3], size: f64) -> Expr {
    cuboid([size; 3], at)
}

fn run(e: Expr) -> Solid {
    let (s, _) = evaluate(&e).unwrap();
    assert_eq!(s.check().open_edges, 0);
    s
}

#[test]
fn two_cubes() {
    let (a, b) = (|| cube([0.0; 3], 100.0), || cube([50.0, 50.0, 50.0], 100.0));
    assert_eq!(run(Expr::Union(vec![a(), b()])).volume(), 1_875_000.0);
    assert_eq!(run(Expr::Subtract(vec![a(), b()])).volume(), 875_000.0);
    assert_eq!(run(Expr::Intersect(vec![a(), b()])).volume(), 125_000.0);
}

#[test]
fn touching_cubes_join_into_twelve_triangles() {
    let s = run(Expr::Union(vec![cube([0.0; 3], 100.0), cube([100.0, 0.0, 0.0], 100.0)]));
    assert_eq!((s.volume(), s.tris.len(), s.verts.len()), (2_000_000.0, 12, 8));
}

#[test]
fn identical_solids() {
    let a = || cube([0.0; 3], 100.0);
    assert_eq!(run(Expr::Union(vec![a(), a()])).tris.len(), 12);
    assert_eq!(run(Expr::Intersect(vec![a(), a()])).tris.len(), 12);
    assert_eq!(run(Expr::Subtract(vec![a(), a()])).tris.len(), 0);
}

#[test]
fn a_hole_through_a_wall() {
    let s = run(Expr::Subtract(vec![cuboid([8000.0, 3000.0, 300.0], [0.0; 3]), cuboid([1000.0, 1600.0, 1000.0], [0.0; 3])]));
    assert_eq!(s.volume(), 8000.0 * 3000.0 * 300.0 - 1000.0 * 1600.0 * 300.0);
    assert_eq!((s.verts.len(), s.tris.len()), (16, 32));
}

#[test]
fn too_much_in_one_place_is_an_error_and_not_a_hang() {
    let shape = Shape::Cylinder { top: 1e6, bottom: 1e6, height: 1e6, segments: [512, 1], turn: Turn::FULL, capped: true };
    let body = shape.source().unwrap().body();
    let all = (0..200).map(|i| Expr::Solid(Solid::of(&body, &Affine::at([i as f64, i as f64 * 3.0, 0.0]), 1.0, 0))).collect();
    assert!(evaluate(&Expr::Union(all)).unwrap_err().starts_with("too many surfaces"));
}
