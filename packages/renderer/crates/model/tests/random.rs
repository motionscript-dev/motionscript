//! Many seeded booleans, each checked against point samples that share no code with them.
//! `CASES` sets how many per family and `SEED` the first; the default keeps `cargo test` short.

use ms_model::boolean::{Expr, evaluate};
use ms_model::cases::{Case, FAMILIES, Rng, case, run};
use ms_model::solid::Solid;

fn dist(p: [f64; 3], s: &Solid) -> f64 {
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let mut best = f64::MAX;
    for t in 0..s.tris.len() {
        let [a, b, c] = s.corners(t).map(|v| v.map(|v| v as f64));
        // The closest point of a triangle, by regions (Ericson).
        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
        let (d1, d2) = (dot(ab, ap), dot(ac, ap));
        let bp = sub(p, b);
        let (d3, d4) = (dot(ab, bp), dot(ac, bp));
        let cp = sub(p, c);
        let (d5, d6) = (dot(ab, cp), dot(ac, cp));
        let (va, vb, vc) = (d3 * d6 - d5 * d4, d5 * d2 - d1 * d6, d1 * d4 - d3 * d2);
        let at = |v: f64, w: f64| [0, 1, 2].map(|i| a[i] + ab[i] * v + ac[i] * w);
        let q = if d1 <= 0.0 && d2 <= 0.0 {
            a
        } else if d3 >= 0.0 && d4 <= d3 {
            b
        } else if d6 >= 0.0 && d5 <= d6 {
            c
        } else if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
            at(d1 / (d1 - d3), 0.0)
        } else if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
            at(0.0, d2 / (d2 - d6))
        } else if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
            let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
            at(1.0 - w, w)
        } else {
            let n = va + vb + vc;
            at(vb / n, vc / n)
        };
        let d = sub(p, q);
        best = best.min(dot(d, d));
    }
    best.sqrt()
}

fn holds(e: &Expr, p: [f64; 3]) -> bool {
    match e {
        Expr::Solid(s) => s.winding(p) > 0.5,
        Expr::Union(c) => c.iter().any(|c| holds(c, p)),
        Expr::Subtract(c) => holds(&c[0], p) && !c[1..].iter().any(|c| holds(c, p)),
        Expr::Intersect(c) => c.iter().all(|c| holds(c, p)),
    }
}

fn solids<'a>(e: &'a Expr, out: &mut Vec<&'a Solid>) {
    match e {
        Expr::Solid(s) => out.push(s),
        Expr::Union(c) | Expr::Subtract(c) | Expr::Intersect(c) => c.iter().for_each(|c| solids(c, out)),
    }
}

/// The whole recipe as one expression, whichever way it is evaluated.
fn whole(c: Case) -> Expr {
    match c {
        Case::Once(e) => e,
        Case::Steps(first, steps) => steps.into_iter().fold(Expr::Solid(first), |x, (op, s)| ms_model::cases::combine(op, x, Expr::Solid(s))),
    }
}

#[derive(Default, Debug)]
struct Row {
    cases: usize,
    empty: usize,
    // Failures.
    refused: usize,
    resolved: usize,
    open: usize,
    bad_volume: usize,
    bad_samples: usize,
    bad_identity: usize,
    // Blemishes a boolean survives.
    crowded: usize,
    flat: usize,
    turned: usize,
    turned_tris: usize,
    near_misses: usize,
    tris: usize,
}

fn family(f: u32) {
    let per: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(12);
    let samples = 1000;
    let mut failed = Vec::new();
    let first: u64 = std::env::var("SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    {
        let mut row = Row::default();
        for seed in first..first + per {
            row.cases += 1;
            let expr = whole(case(f, seed));
            let mut parts = Vec::new();
            solids(&expr, &mut parts);
            let (s, stats) = match run(case(f, seed)) {
                Ok(r) => r,
                Err(e) => {
                    row.refused += 1;
                    failed.push(format!("{} #{seed}: {e}", FAMILIES[f as usize]));
                    continue;
                }
            };
            row.tris += s.tris.len();
            row.resolved += stats.resolved.is_some() as usize;
            row.empty += s.tris.is_empty() as usize;
            let c = s.check();
            row.crowded += (c.crowded_edges > 0) as usize;
            row.flat += (c.flat_tris > 0) as usize;
            row.turned += (stats.turned > 0) as usize;
            row.turned_tris += stats.turned;
            if c.open_edges > 0 {
                row.open += 1;
                failed.push(format!("{} #{seed}: {} open edges", FAMILIES[f as usize], c.open_edges));
            }

            // Around the inputs for anything lost, and close around the result to measure it.
            let span = |points: &mut dyn Iterator<Item = [i32; 3]>| {
                let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
                for v in points {
                    for i in 0..3 {
                        lo[i] = lo[i].min(v[i] as f64 - 1.0);
                        hi[i] = hi[i].max(v[i] as f64 + 1.0);
                    }
                }
                (lo, hi)
            };
            let around = span(&mut parts[0].verts.iter().chain(&parts[parts.len() - 1].verts).copied());
            let mut boxes = vec![(around, samples / 2)];
            if !s.tris.is_empty() {
                boxes.push((span(&mut s.verts.iter().copied()), samples));
            }
            let mut r = Rng::new(seed ^ 0x77);
            let (mut wrong, mut inside, mut bound) = (0, 0, 0.0);
            for ((lo, hi), count) in boxes {
                bound = (0..3).map(|i| hi[i] - lo[i]).product::<f64>();
                inside = 0;
                for _ in 0..count {
                    let p = [0, 1, 2].map(|i| r.range(lo[i], hi[i]));
                    let want = holds(&expr, p);
                    inside += want as usize;
                    let w = s.winding(p);
                    if want != (w > 0.5) || (w - w.round()).abs() > 1e-3 || !(-0.5..1.5).contains(&w) {
                        // Rounding may move the surface by a unit per step.
                        if parts.iter().map(|q| dist(p, q)).fold(f64::MAX, f64::min) < 3.0 {
                            row.near_misses += 1;
                        } else {
                            wrong += 1;
                        }
                    }
                }
            }
            if wrong > 0 {
                row.bad_samples += 1;
                failed.push(format!("{} #{seed}: {wrong} samples wrong", FAMILIES[f as usize]));
            }
            if !s.tris.is_empty() {
                let (n, share) = (samples as f64, s.volume() / bound);
                let sigma = (share.clamp(0.0, 1.0) * (1.0 - share.clamp(0.0, 1.0)) / n + 1.0 / (n * n)).sqrt();
                let slack = parts.iter().map(|p| p.area()).sum::<f64>() * 2.0 / bound;
                if (share - inside as f64 / n).abs() > 5.0 * sigma + slack {
                    row.bad_volume += 1;
                    failed.push(format!("{} #{seed}: volume {:e} against {:e}", FAMILIES[f as usize], s.volume(), inside as f64 / n * bound));
                }
            }

            // |A or B| + |A and B| = |A| + |B|, and |A - B| + |A and B| = |A|, up to rounding.
            let (a, b) = (parts[0].clone(), parts[parts.len() - 1].clone());
            let (va, vb) = (a.volume(), b.volume());
            let v = |f: fn(Vec<Expr>) -> Expr| evaluate(&f(vec![Expr::Solid(a.clone()), Expr::Solid(b.clone())])).map(|r| r.0.volume()).unwrap_or(f64::NAN);
            let (u, d, i) = (v(Expr::Union), v(Expr::Subtract), v(Expr::Intersect));
            // Corners off the grid move by up to 0.87, and only those on the seam are off it.
            let slack = (a.area() + b.area()) * 0.9 + 1.0;
            let worst = (u + i - va - vb).abs().max((d + i - va).abs());
            if worst.is_nan() || worst > slack {
                row.bad_identity += 1;
                failed.push(format!("{} #{seed}: volumes disagree by {worst}", FAMILIES[f as usize]));
            }
        }
        println!(
            "{} | {} | {} | {} | {} | {} | {} | {} || {} | {} | {} ({}) | {} | {} | {}",
            FAMILIES[f as usize], row.cases, row.empty, row.refused, row.open, row.bad_volume, row.bad_samples, row.bad_identity,
            row.crowded, row.flat, row.turned, row.turned_tris, row.near_misses, row.resolved, row.tris / row.cases
        );
        // A change that sends more cases to the slower method still gives right results, so only this shows it.
        assert!(row.resolved <= 1 + row.cases / 1000, "{} of {} cases needed the fallback", row.resolved, row.cases);
    }
    failed.iter().take(60).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty());
}

/// One test per family, so they run side by side. Columns: cases | empty |
/// refused | open | volume | samples | identity || crowded | flat | turned (tris) | near | fallback | avg tris
macro_rules! families {
    ($($name:ident $f:literal)*) => { $(#[test] fn $name() { family($f) })* };
}
families! {
    random_pairs 0
    chain_in_one_pass 1
    chain_rounded_each_step 2
    flush_boxes 3
    shared_edges 4
    shared_corners 5
    identical_solids 6
    thin_walls 7
    flush_after_a_turn 8
    almost_identical 9
    coaxial_and_tangent 10
    tiny_solids 11
    edge_of_the_grid 12
    curved_chain_rounded_each_step 13
}
