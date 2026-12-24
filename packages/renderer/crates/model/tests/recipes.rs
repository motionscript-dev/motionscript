//! Whole recipes against an evaluation that shares only the shapes with the modeler: point by point, by winding
//! numbers. `CASES` sets how many per family and `SEED` the first.

mod common;

use common::{distance, open_edges, winding};
use ms_model::cases::{RECIPES, Rng, recipe};
use ms_model::math::*;
use ms_model::model::{Piece, make};
use ms_model::recipe::{Op, Recipe};
use ms_model::shapes::Shape;
use std::collections::HashMap;

struct Surface {
    corners: Vec<[D3; 3]>,
    bounds: Bounds,
}

impl Surface {
    fn of(shape: &Shape) -> Surface {
        let s = shape.source().unwrap();
        assert!(s.faces.iter().all(|f| shape.faces().contains(&(f.1 as u8))) && shape.faces().iter().all(|f| s.faces.iter().any(|g| g.1 == *f as u16)));
        let corners = s.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(|i| s.positions[i as usize])).collect();
        Surface { corners, bounds: Bounds::of(&s.positions) }
    }

    fn holds(&self, p: D3) -> bool {
        (0..3).all(|k| p[k] >= self.bounds.lo[k] && p[k] <= self.bounds.hi[k]) && winding(&self.corners, p) > 0.5
    }
}

struct Oracle<'a> {
    recipe: &'a Recipe,
    shapes: HashMap<usize, Surface>,
}

impl Oracle<'_> {
    fn holds(&self, step: usize, p: D3) -> bool {
        let s = &self.recipe.steps[step];
        let p = s.place.inverse().point(p);
        match &s.op {
            Op::Shape(_) => self.shapes[&step].holds(p),
            Op::Union(of) | Op::Group(of) => of.iter().any(|c| self.holds(*c, p)),
            Op::Subtract(of) => self.holds(of[0], p) && !of[1..].iter().any(|c| self.holds(*c, p)),
            Op::Intersect(of) => of.iter().all(|c| self.holds(*c, p)),
            Op::Detail { .. } | Op::Sculpt(_) => unreachable!("no family has one"),
            Op::Copies { of, at, .. } => at.list().iter().any(|c| self.holds(*of, c.place.inverse().point(p))),
        }
    }
}

fn family(f: u32) {
    let get = |k: &str, or: u64| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(or);
    let (per, first) = (get("CASES", 25), get("SEED", 0));
    let (mut failed, mut fallbacks, mut booleans, mut tris, mut empty, mut near_misses) = (Vec::new(), 0, 0, 0, 0, 0);
    for seed in first..first + per {
        let text = recipe(f, seed);
        let mut fail = |what: String| failed.push(format!("{} #{seed}: {what}", RECIPES[f as usize]));
        let read = match Recipe::read(&text) {
            Ok(r) => r,
            Err(e) => {
                fail(format!("not read: {}\n{text}", e[0]));
                continue;
            }
        };
        let model = match make(&read) {
            Ok(m) => m,
            Err(e) => {
                fail(format!("refused: {e}\n{text}"));
                continue;
            }
        };
        fallbacks += model.report.fallbacks;
        if let Some(why) = model.report.because {
            println!("fallback: {} #{seed}: {why}", RECIPES[f as usize]);
        }
        booleans += model.report.booleans;
        for p in &model.pieces {
            if let Piece::Cut(s) = p
                && !s.solid.closed()
            {
                fail("a piece is open".into());
            }
        }
        let mesh = ms_model::mesh::mesh(&model);
        tris += mesh.indices.len() / 3;
        let open = open_edges(&mesh.positions, &mesh.indices);
        if open > 0 {
            fail(format!("{open} open edges in the mesh\n{text}"));
        }
        if mesh.normals.iter().any(|n| !((n.iter().map(|v| v * v).sum::<f32>() - 1.0).abs() <= 1e-3)) || mesh.uvs.iter().flatten().any(|v| !v.is_finite()) {
            fail("a bad normal or uv".into());
        }
        if mesh.indices.is_empty() {
            empty += 1;
            continue;
        }

        let shapes = read.steps.iter().enumerate().filter_map(|(i, s)| if let Op::Shape(s) = &s.op { Some((i, Surface::of(s))) } else { None }).collect();
        let oracle = Oracle { recipe: &read, shapes };
        let at = |i: u32| mesh.positions[i as usize].map(|v| v as f64);
        let corners: Vec<[D3; 3]> = mesh.indices.chunks_exact(3).map(|t| [at(t[0]), at(t[1]), at(t[2])]).collect();
        let bounds = Bounds::of(corners.iter().flatten());
        let mut r = Rng::new(seed ^ 0x77);
        let mut wrong = 0;
        for i in 0..240 {
            // A third all around, to notice what is missing.
            let grow = if i % 3 == 0 { 0.6 } else { 0.02 };
            let p = std::array::from_fn(|k| {
                let d = (bounds.hi[k] - bounds.lo[k]) * grow + 0.01;
                r.range(bounds.lo[k] - d, bounds.hi[k] + d)
            });
            if oracle.holds(read.steps.len() - 1, p) != (winding(&corners, p) > 0.5) {
                if distance(&corners, p) < 1e-5 { near_misses += 1 } else { wrong += 1 }
            }
        }
        if wrong > 0 {
            fail(format!("{wrong} samples wrong\n{text}"));
        }
    }
    println!("{} | {per} | {empty} empty | {} failed | {fallbacks} fallbacks in {booleans} booleans | {near_misses} near | {} tris", RECIPES[f as usize], failed.len(), tris / per as usize);
    failed.iter().take(6).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty());
    assert!(fallbacks <= 1 + booleans / 500, "{fallbacks} of {booleans} booleans needed the fallback");
}

macro_rules! families {
    ($($name:ident $f:literal)*) => { $(#[test] fn $name() { family($f) })* };
}
families! {
    every_shape_any_scale 0
    flush_arrays 1
    touching_rings 2
    mirrored_halves 3
    copies_along_a_curve 4
    steps_used_twice 5
    looks 6
}
