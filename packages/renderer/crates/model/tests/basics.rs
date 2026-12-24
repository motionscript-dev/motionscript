use ms_model::shapes::{Place, cuboid, cylinder, sphere};
use ms_model::{Expr, Solid, evaluate};

fn cube(at: [f64; 3], size: f64) -> Expr {
    Expr::Solid(cuboid([size; 3], &Place::at(at[0], at[1], at[2])))
}

fn run(e: Expr) -> Solid {
    let (s, stats) = evaluate(&e).unwrap();
    let c = s.check();
    println!("{} tris, {} verts, {c:?} {stats:?}", s.tris.len(), s.verts.len());
    assert_eq!(c.open_edges, 0);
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
    let wall = Expr::Solid(cuboid([8000.0, 3000.0, 300.0], &Place::HOME));
    let hole = Expr::Solid(cuboid([1000.0, 1600.0, 1000.0], &Place::HOME));
    let s = run(Expr::Subtract(vec![wall, hole]));
    assert_eq!(s.volume(), 8000.0 * 3000.0 * 300.0 - 1000.0 * 1600.0 * 300.0);
    assert_eq!((s.verts.len(), s.tris.len()), (16, 32));
}

#[test]
fn a_ball_with_a_bore() {
    let ball = Expr::Solid(sphere(100_000.0, 64, 32, &Place::HOME));
    let bore = Expr::Solid(cylinder(30_000.0, 300_000.0, 48, &Place::HOME.turned([0.4, 0.0, 0.9])));
    run(Expr::Subtract(vec![ball, bore]));
}
