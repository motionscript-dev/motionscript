use super::place::{place, usual};
use super::{Kept, Sculpted, sculpt};
use crate::boolean::Limits;
use crate::cases::{Rng, SCULPTED, sculpted};
use crate::math::*;
use crate::recipe::{Op, Recipe};
use ms_solid::sculpt::field::*;
use ms_solid::sculpt::stitch::Placed;

fn placed(text: &str) -> Option<Placed> {
    let r = Recipe::read(text).unwrap();
    let Op::Sculpt(s) = &r.steps[0].op else { panic!() };
    place(s, s.detail.unwrap_or_else(|| usual(s)), &mut Kept::default()).ok()
}

/// What is left out near a place may not change a bit of what is seen there.
#[test]
fn a_short_list_says_the_same_as_all_edits() {
    let cases: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(40);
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
