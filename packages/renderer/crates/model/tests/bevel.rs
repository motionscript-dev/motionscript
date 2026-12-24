//! The bevel trial over every case family. `CASES` sets how many of each and `WIDTH` the bevel's share of the size.

use ms_model::bevel::{moved, trimmed};
use ms_model::cases::{FAMILIES, RECIPES, Rng, case, recipe, run};
use ms_model::math::*;
use ms_model::model::{Model, Piece, make};
use ms_model::recipe::Recipe;
use ms_model::solid::{FLIPPED, Solid};

fn plane(s: &Solid, t: usize) -> D3 {
    let [a, b, c] = s.corners(t).map(|v| v.map(|c| c as f64));
    unit(cross(sub(b, a), sub(c, a)))
}

/// From the shapes the triangles were cut from.
fn planes(m: &Model, s: &Solid, place: &Affine) -> Vec<D3> {
    let back = place.normals().inverse();
    s.surface
        .iter()
        .map(|f| {
            let (l, facet) = m.leaf_of(f & !FLIPPED);
            let leaf = &m.leaves[l];
            let n = leaf.place.normals().dir(m.shapes[leaf.shape].body().normals[facet as usize]);
            mul(unit(back.dir(n)), if f & FLIPPED != 0 { -1.0 } else { 1.0 })
        })
        .collect()
}

#[derive(Default)]
struct Row {
    solids: usize,
    open: usize,
    clean: usize,
    after_fill: usize,
    refused: usize,
    fell_back: usize,
    /// Points far from any sharp edge whose side changed.
    wrong: usize,
    asked: usize,
    /// Length of sharp edges, before and after.
    sharp: [f64; 2],
}

/// Sharp edges, as pairs of points.
fn sharp(s: &Solid, normals: &[D3], angle: f64) -> Vec<[D3; 2]> {
    let mut sides = std::collections::HashMap::new();
    for (t, tri) in s.tris.iter().enumerate() {
        (0..3).for_each(|k| _ = sides.insert((tri[k], tri[(k + 1) % 3]), t));
    }
    let limit = cos_deg(angle);
    let mut out: Vec<_> = sides
        .iter()
        .filter(|((a, b), t)| a < b && sides.get(&(*b, *a)).is_some_and(|o| dot(normals[**t], normals[*o]) < limit))
        .map(|((a, b), _)| [*a, *b].map(|v| s.verts[v as usize].map(|c| c as f64)))
        .collect();
    out.sort_by(|a, b| a.partial_cmp(b).unwrap());
    out
}

fn to_edge(p: D3, [a, b]: [D3; 2]) -> f64 {
    let ab = sub(b, a);
    let t = (dot(sub(p, a), ab) / dot(ab, ab)).clamp(0.0, 1.0);
    len(sub(p, add(a, mul(ab, t))))
}

impl Row {
    fn add(&mut self, s: &Solid, normals: &[D3], share: f64) {
        let b = Bounds::of(&s.verts.iter().map(|v| v.map(|c| c as f64)).collect::<Vec<_>>());
        let width = b.size() * share;
        let r = moved(s, normals, width, 30.0);
        self.solids += 1;
        self.clean += (r.turned == 0) as usize;
        self.after_fill += (r.still_turned == 0) as usize;
        let Ok((t, fell_back)) = trimmed(s, normals, width, 30.0, 0) else {
            self.refused += 1;
            return;
        };
        self.fell_back += fell_back as usize;
        self.open += !t.closed() as usize;
        let edges = sharp(s, normals, 30.0);
        let total = |e: &[[D3; 2]]| e.iter().map(|[a, b]| len(sub(*a, *b))).sum::<f64>();
        self.sharp[0] += total(&sharp(s, normals, 80.0));
        let planes: Vec<D3> = (0..t.tris.len()).map(|i| plane(&t, i)).collect();
        self.sharp[1] += total(&sharp(&t, &planes, 80.0));
        let mut r = Rng::new(self.solids as u64);
        for _ in 0..60 {
            let p = std::array::from_fn(|k| r.range(b.lo[k], b.hi[k]));
            if edges.iter().all(|e| to_edge(p, *e) > 5.0 * width) {
                self.asked += 1;
                self.wrong += ((s.winding(p) > 0.5) != (t.winding(p) > 0.5)) as usize;
            }
        }
    }

    fn show(&self, name: &str) {
        println!(
            "{name} | {} | moved: clean {}, filled {} | trimmed: open {} refused {} fallback {} wrong {}/{} sharp left {:.1}%",
            self.solids, self.clean, self.after_fill, self.open, self.refused, self.fell_back, self.wrong, self.asked, self.sharp[1] / self.sharp[0] * 100.0
        );
        assert_eq!((self.open, self.refused, self.wrong), (0, 0, 0));
    }
}

#[test]
fn every_family() {
    let per: u64 = std::env::var("CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(4);
    let share: f64 = std::env::var("WIDTH").ok().and_then(|v| v.parse().ok()).unwrap_or(0.005);
    for (f, name) in FAMILIES.iter().enumerate() {
        let mut row = Row::default();
        for seed in 0..per {
            let (s, _) = run(case(f as u32, seed)).unwrap();
            if !s.tris.is_empty() {
                let normals: Vec<D3> = (0..s.tris.len()).map(|t| plane(&s, t)).collect();
                row.add(&s, &normals, share);
            }
        }
        row.show(name);
    }
    for (f, name) in RECIPES.iter().enumerate() {
        let mut row = Row::default();
        for seed in 0..per {
            let m = make(&Recipe::read(&recipe(f as u32, seed)).unwrap()).unwrap();
            for p in &m.pieces {
                if let Piece::Cut(s) = p {
                    row.add(&s.solid, &planes(&m, &s.solid, &s.place), share);
                }
            }
        }
        row.show(name);
    }
}
