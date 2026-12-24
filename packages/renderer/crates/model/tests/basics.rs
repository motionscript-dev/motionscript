use ms_model::boolean::{Expr, evaluate};
use ms_model::model::make;
use ms_model::{Recipe, build};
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

/// Bays with a hole each, a third wide, so that no step is on the grid.
fn thirds(count: u32, more: &str) -> ms_model::Built {
    build(&format!(
        r#"{{"v":1,"root":"row","nodes":{{
        "wall":{{"op":"box","width":0.3333333333333333,"height":1,"depth":0.3}},
        "hole":{{"op":"box","width":0.1,"height":0.5,"depth":1}},
        "bay":{{"op":"subtract","from":"wall","cut":["hole"]}},
        "row":{{"op":"array","of":"bay","count":{count},"step":[0.3333333333333333,0,0]{more}}}}}}}"#
    ))
    .unwrap()
}

#[test]
fn a_long_row_of_cut_bays_ends_where_it_should() {
    for count in [100, 1000, 3000] {
        for more in ["", r#","scale":[-1,1,1]"#, r#","rotation":[0,0,90]"#] {
            let b = thirds(count, more);
            let size = b.mesh.positions.iter().flat_map(|p| [p[0], p[1]]).fold(0.0f32, |m, v| m.max(v.abs())) as f64;
            assert!((size - (count as f64 / 3.0 - 1.0 / 6.0)).abs() < 1e-4, "{count}{more}: {size}");
            // Nothing is left between the bays, as it would be with a gap: 28 each, and the row's two ends.
            assert_eq!(b.mesh.indices.len() / 3, count as usize * 28 + 4, "{count}{more}");
        }
    }
}

#[test]
fn what_is_drawn_far_from_its_origin_is_cut() {
    let cut = r#"
        "a":{"op":"extrude","path":[[1000,0],[1001,0],[1001,1],[1000,1]],"depth":1,"position":[-1000,0,0]},
        "h":{"op":"box","width":0.5,"height":0.5,"depth":5,"position":[0.5,0.5,0]},
        "cut":{"op":"subtract","from":"a","cut":["h"]}"#;
    for rest in [
        r#""row":{"op":"array","of":"cut","count":900,"step":[1,0,0]},"r":{"op":"union","of":["row"]}"#,
        r#""big":{"op":"copy","of":"cut","scale":10},"o":{"op":"box","width":5,"height":5,"depth":5,"position":[10,5,5]},"r":{"op":"union","of":["big","o"]}"#,
    ] {
        assert!(build(&format!(r#"{{"v":1,"root":"r","nodes":{{{cut},{rest}}}}}"#)).is_ok());
    }
}

#[test]
fn a_step_has_another_key_on_another_grid() {
    let key = |more: &str, of: &str| {
        let text = format!(
            r#"{{"v":1,"root":"g","nodes":{{"a":{{"op":"box","width":1,"height":1,"depth":1}},"h":{{"op":"cylinder","radius":0.01,"height":2,"segments":16}},
            "c":{{"op":"subtract","from":"a","cut":["h"]}}{more},"g":{{"op":"group","of":[{of}]}}}}}}"#
        );
        let recipe = Recipe::read(&text).unwrap();
        let step = recipe.steps.iter().find(|s| s.name == "c").unwrap();
        (step.hash, make(&recipe).unwrap().key(step))
    };
    let far = r#","x":{"op":"box","width":9000,"height":1,"depth":1},"y":{"op":"box","width":1,"height":3,"depth":1},"u":{"op":"union","of":["x","y"],"position":[0,5,0]}"#;
    let (near, far) = (key("", r#""c""#), key(far, r#""c","u""#));
    assert_eq!(near.0, far.0);
    assert_ne!(near.1, far.1);
    assert_eq!(near, key(r#","d":{"op":"sphere","radius":1}"#, r#""c","d""#));
}
