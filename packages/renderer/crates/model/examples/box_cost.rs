//! A plain box through the modeler's grid next to the renderer's own box geometry.
use ms_model::{mesh::mesh, shapes};
use std::{hint::black_box, time::Instant};

#[allow(dead_code)]
#[path = "../../render3d/src/geometry.rs"]
mod geometry;

fn time(name: &str, mut f: impl FnMut(u32) -> usize) {
    let mut best = f64::MAX;
    for _ in 0..7 {
        let t = Instant::now();
        (0..50_000).for_each(|i| _ = black_box(f(black_box(i))));
        best = best.min(t.elapsed().as_secs_f64() / 50_000.0 * 1e9);
    }
    println!("{name}: {best:.0} ns");
}

fn main() {
    time("today's box", |i| geometry::box_geometry(1.0 + i as f32, 2.0, 3.0, 1.0, 1.0, 1.0).positions.len());
    let cuboid = |i: u32| shapes::cuboid([1e5 + i as f64, 2e5, 3e5], &shapes::Place::HOME);
    time("modeler box, solid only", |i| cuboid(i).verts.len());
    time("modeler box, with its mesh", |i| mesh(&cuboid(i), 1e-5, 0.85).positions.len());
}
