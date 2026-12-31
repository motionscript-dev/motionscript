use super::place::{Laying, place, usual};
use super::{Kept, Sculpted, Start, sculpt};
use crate::boolean::Limits;
use crate::cases::{Rng, SCULPTED, sculpted};
use crate::math::*;
use crate::recipe::{Op, Recipe};
use ms_solid::sculpt::field::*;
use ms_solid::sculpt::form::{Form, Line};
use ms_solid::sculpt::stitch::Placed;

fn placed(text: &str) -> Option<Placed> {
    let r = Recipe::read(text).unwrap();
    let Op::Sculpt(s) = &r.steps[0].op else { panic!() };
    let cell = s.detail.unwrap_or_else(|| usual(s, &[]));
    place(s, &Start::default(), cell, &mut Laying::new(cell, u64::MAX), &mut Kept::default()).ok()
}

/// What is left out near a place may not change a bit of what is seen there.
#[test]
fn a_short_list_says_the_same_as_all_edits() {
    let cases: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(150);
    let (mut inside, mut left, mut all) = (0, 0, 0);
    for kind in 0..SCULPTED.len() {
        for seed in 0..cases {
            let text = sculpted(kind, seed + 1000, 2 + (seed % 9) as u32, 0.03);
            let Some(p) = placed(&text) else { continue };
            let acts = Acts(&p.acts);
            let everything = List::everything(&p.acts);
            let mut r = Rng::new(seed);
            let mut stages = Stages::default();
            for _ in 0..12 {
                let c: D3 = std::array::from_fn(|k| r.range(p.bounds.lo[k], p.bounds.hi[k]));
                let wide = r.range(0.01, 0.2);
                let need = [r.range(0.0, 0.1), r.range(0.0, 0.1)];
                let (outer, _) = acts.near(None, c, wide * 2.0, need, &mut 0);
                let (list, span) = acts.near(Some(&outer), c, wide, need, &mut 0);
                left += list.live.len();
                all += p.acts.len();
                for _ in 0..12 {
                    let q = loop {
                        let d: D3 = std::array::from_fn(|_| r.range(-1.0, 1.0));
                        if len(d) < 1.0 {
                            break add(c, mul(d, wide));
                        }
                    };
                    let (a, b) = (acts.at(&everything, q, &mut stages), acts.at(&list, q, &mut stages));
                    let what = || format!("{} {seed} at {q:?} within {wide} of {c:?}, needs {need:?}: {a:?} against {b:?}, span {span:?}\n{text}", SCULPTED[kind]);
                    if a.d >= -need[0] && a.d <= need[1] {
                        inside += 1;
                        assert!(a.d == b.d && a.g == b.g && (a.part == b.part || a.d.abs() > 1e-3), "{}", what());
                        assert!(span.0 <= a.d && a.d <= span.1, "{}", what());
                    } else {
                        assert!((a.d < 0.0) == (b.d < 0.0) && (if a.d < 0.0 { b.d <= -need[0] } else { b.d >= need[1] }), "{}", what());
                    }
                }
            }
        }
    }
    println!("{inside} points near a surface, {left} edits looked at of {all}");
    assert!(inside as u64 > 25 * cases);
}

/// Counts what is inside, point by point, with all edits.
#[test]
fn a_mesh_is_where_the_field_says() {
    let cases: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
    let (mut most, mut sum, mut count) = (0.0f64, 0.0, 0);
    for kind in 0..SCULPTED.len() {
        for seed in 0..cases {
            let detail = if kind == 5 { 0.01 } else { 0.02 };
            let text = sculpted(kind, seed + 5000, 2 + (seed % 6) as u32, detail);
            let Some(p) = placed(&text) else { continue };
            let Op::Sculpt(s) = &Recipe::read(&text).unwrap().steps[0].op.clone() else { panic!() };
            let m = sculpt(s, &mut Kept::default(), &mut Limits::default());
            let Ok(Sculpted { source: m, .. }) = m else { continue };
            let at = |i: usize| m.positions[m.indices[i] as usize];
            let (mut volume, mut area) = (0.0, 0.0);
            for t in (0..m.indices.len()).step_by(3) {
                let (a, b, c) = (at(t), at(t + 1), at(t + 2));
                volume += dot(a, cross(b, c)) / 6.0;
                area += len(cross(sub(b, a), sub(c, a))) / 2.0;
            }
            let (acts, everything, mut stages) = (Acts(&p.acts), List::everything(&p.acts), Stages::default());
            let n = 60;
            let step: D3 = std::array::from_fn(|k| (p.bounds.hi[k] - p.bounds.lo[k]) / n as f64);
            let mut inside = 0;
            for i in 0..n * n * n {
                let c = [i % n, i / n % n, i / n / n];
                let q = std::array::from_fn(|k| p.bounds.lo[k] + (c[k] as f64 + 0.5) * step[k]);
                inside += (acts.at(&everything, q, &mut stages).d < 0.0) as usize;
            }
            // Over the whole surface, the mesh is off by a part of a triangle.
            let off = (volume - inside as f64 * step[0] * step[1] * step[2]) / area.max(100.0 * detail * detail) / detail;
            most = most.max(off.abs());
            sum += off;
            count += 1;
            assert!(off.abs() < 0.12, "{} {seed}: {off} of a triangle, volume {volume}, area {area}\n{text}", SCULPTED[kind]);
        }
    }
    println!("{count} sculptures, off by {most} of a triangle at most and by {} in the middle", sum / count as f64);
}

/// Held against a search: lines through three to eight points with sharp bends, tapers and any radius.
#[test]
fn the_nearest_place_on_a_line_is_found() {
    let mut r = Rng::new(5);
    let (mut lost, mut far, mut n) = (0, 0.0f64, 0);
    let mut worst = String::new();
    for k in 0..1500 {
        let count = 3 + k % 6;
        let closed = k % 3 == 0;
        let one = 1.0 / (1 << r.range(1.0, 8.0) as u32) as f64;
        let points: Vec<[f64; 5]> = (0..count)
            .map(|_| {
                let radius = if k % 2 == 0 { one } else { one * r.range(0.0, 1.0) };
                [r.range(-1.0, 1.0), r.range(-1.0, 1.0), if k % 5 == 0 { 0.0 } else { r.range(-1.0, 1.0) }, radius, radius]
            })
            .collect();
        let line = Line::through(&points, closed, None);
        for _ in 0..60 {
            let piece = &line.pieces[r.range(0.0, line.pieces.len() as f64) as usize];
            let t = r.range(0.0, 1.0);
            let on = |t: f64, k: usize| piece.a[k] + t * (piece.b[k] + t * piece.c[k]);
            // Mostly in it and close to it, and some farther out.
            let wide = on(t, 3).max(0.0) * r.range(0.0, 1.5) + if r.range(0.0, 1.0) < 0.1 { 0.3 } else { 0.0 };
            let way: D3 = unit_or(std::array::from_fn(|_| r.range(-1.0, 1.0)), [1.0, 0.0, 0.0]);
            let p: D3 = std::array::from_fn(|k| on(t, k) + way[k] * wide);
            let mut best = f64::MAX;
            for q in &line.pieces {
                for i in 0..=400 {
                    let t = i as f64 / 400.0;
                    let on = |k: usize| q.a[k] + t * (q.b[k] + t * q.c[k]);
                    best = best.min(len(sub([on(0), on(1), on(2)], p)) - on(3).max(0.0));
                }
            }
            let near = line.nearest(p, line.all(), 0);
            let found = near.long - near.radius;
            n += 1;
            lost += (found >= 0.0 && best < -0.02 * one) as u32;
            let off = (found - best) / one.max(1e-2);
            if off > far {
                (far, worst) = (off, format!("{found} against {best} at {p:?}, closed {closed}: {points:?}"));
            }
        }
    }
    println!("{lost} of {n} inside but called outside, off by {far} radii at most: {worst}");
    assert!(lost == 0 && far < 0.1);
}

/// What was only worked out for a corner once came to a hair from 0 and so to the wrong side: a pit a triangle deep.
#[test]
fn every_vert_is_on_the_surface() {
    for detail in [0.02, 0.04, 0.05] {
        let text = format!(
            r#"{{"v":1,"root":"h","nodes":{{"h":{{"op":"sculpt","detail":{detail},"edits":[{{"op":"sphere","radius":[0.25,0.36,0.26],"position":[0,-0.12,0.1]}},
            {{"op":"tube","points":[[0,-0.2,-0.1],[0,-0.75,-0.14]],"radius":[0.2,0.24],"blend":0.12}}]}}}}}}"#
        );
        let p = placed(&text).unwrap();
        let (acts, all, mut stages) = (Acts(&p.acts), List::everything(&p.acts), Stages::default());
        let Op::Sculpt(s) = &Recipe::read(&text).unwrap().steps[0].op else { panic!() };
        for v in sculpt(s, &mut Kept::default(), &mut Limits::default()).unwrap().source.positions {
            let d = acts.at(&all, v, &mut stages).d;
            assert!(d.abs() < 0.1 * detail, "{detail}: {d} at {v:?}");
        }
    }
}

/// How far the value leaps at most from inside to outside, in so many tries near the surface, and where.
fn leap(text: &str, seed: u64, tries: u32) -> Option<(f64, D3)> {
    let p = placed(text)?;
    let (acts, all, mut stages) = (Acts(&p.acts), List::everything(&p.acts), Stages::default());
    let mut r = Rng::new(seed);
    let mut worst = (0.0, [0.0; 3]);
    let mut found = 0;
    for _ in 0..2_000_000 {
        let c: D3 = std::array::from_fn(|k| r.range(p.bounds.lo[k], p.bounds.hi[k]));
        if found == tries || acts.at(&all, c, &mut stages).d.abs() > 0.02 {
            continue;
        }
        found += 1;
        let way: D3 = std::array::from_fn(|_| r.range(-0.03, 0.03));
        let mut at = |t: f64| acts.at(&all, add(c, mul(way, t)), &mut stages).d;
        let mut last = at(0.0);
        for i in 1..=20 {
            let (mut lo, mut hi) = ((i - 1) as f64 / 20.0, i as f64 / 20.0);
            let (mut x, mut y) = (last, at(hi));
            last = y;
            // Into the half that has more of it.
            for _ in 0..25 {
                let t = (lo + hi) / 2.0;
                let m = at(t);
                if (m - x).abs() > (y - m).abs() { (hi, y) = (t, m) } else { (lo, x) = (t, m) }
            }
            if (x < 0.0) != (y < 0.0) && (y - x).abs() > worst.0 {
                worst = ((y - x).abs(), add(c, mul(way, lo)));
            }
        }
    }
    Some(worst)
}

/// Where it does, the surface is torn. How wide a blend is depends on how two forms face, which must not leap where a
/// crease, a seam or a bend turns.
#[test]
fn blends_are_never_torn() {
    let of = |edits: &str| format!(r#"{{"v":1,"root":"h","nodes":{{"h":{{"op":"sculpt","detail":0.02,"edits":[{edits}]}}}}}}"#);
    let ball = r#"{"op":"sphere","radius":0.3}"#;
    let arm = r#"{"op":"sphere","radius":0.15,"position":[0.3,0.1,0],"blend":0.15}"#;
    for (name, edits) in [
        ("plain", format!("{ball},{arm}")),
        ("crease", format!(r#"{ball},{{"op":"crease","points":[[0.1,0.2,0],[0.12,-0.1,0]],"onto":"front","radius":0.05,"depth":0.02}},{arm}"#)),
        ("seam", format!(r#"{ball},{{"op":"sphere","radius":0.2,"position":[0.1,0.1,0.2]}},{arm}"#)),
        ("cut", format!(r#"{ball},{{"op":"box","width":0.2,"height":0.2,"depth":0.2,"position":[0.15,0.05,0.3],"mode":"carve"}},{arm}"#)),
        ("box", format!(r#"{{"op":"box","width":0.4,"height":0.4,"depth":0.4}},{arm}"#)),
        ("tube", format!(r#"{{"op":"tube","points":[[-0.2,0,0],[0.1,0.3,0],[0.2,0,0]],"radius":0.1}},{arm}"#)),
    ] {
        let (by, at) = leap(&of(&edits), 1, 4000).unwrap();
        assert!(by < 1e-3, "{name}: by {by} at {at:?}");
    }
    let cases: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
    for kind in ["blends", "mirrored and grouped", "laid on"].map(|k| SCULPTED.iter().position(|s| *s == k).unwrap()) {
        for seed in 0..cases {
            let text = sculpted(kind, seed + 300, 2 + (seed % 9) as u32, 0.03);
            let Some((by, at)) = leap(&text, seed, 1500) else { continue };
            assert!(by < 3e-3, "{} {seed}: by {by} at {at:?}\n{text}", SCULPTED[kind]);
        }
    }
}

/// Two forms flow into each other by how they face, so a leap in that tears the blend.
#[test]
fn no_form_leaps_in_how_it_faces() {
    let mut r = Rng::new(3);
    let dent = vec![[-0.2, -0.2], [0.3, -0.1], [0.05, 0.02], [0.0, 0.3]];
    let flat = |round| Form::Flat { rings: vec![dent.clone()], half: 0.1, round };
    for (name, f) in [
        ("box", Form::Box([0.2, 0.1, 0.15], 0.0)),
        ("round box", Form::Box([0.2, 0.1, 0.15], 0.03)),
        ("torus", Form::Torus(0.2, 0.05)),
        ("flat", flat([0.0; 2])),
        ("flat and round", flat([0.03; 2])),
        ("flat and rounder than its half", flat([0.0975, 0.09])),
        ("turned", Form::Turned(vec![[0.0, -0.2], [0.2, -0.2], [0.1, 0.0], [0.2, 0.2], [0.0, 0.2]], 0.0)),
    ] {
        for _ in 0..50_000 {
            let mut a: D3 = std::array::from_fn(|_| r.range(-0.35, 0.35));
            let mut b = add(a, std::array::from_fn(|_| r.range(-0.02, 0.02)));
            let at = |p: D3| {
                let (far, outline) = f.ringed(p, 0.0);
                f.faces(p, 0.0, 0.02, far.1, outline)
            };
            for _ in 0..25 {
                let m = lerp(a, b, 0.5);
                if len(sub(at(m), at(a))) > len(sub(at(b), at(m))) { b = m } else { a = m }
            }
            // A sharp edge itself is where all ways meet.
            assert!(len(sub(at(a), at(b))) < 1e-3 || f.far(a).0.abs() < 1e-6, "{name} at {a:?}: {:?} and {:?}", at(a), at(b));
        }
    }
}
