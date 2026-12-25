//! Detail steps on random models: what comes out is closed, about the size it should be, and has nothing sticking out.
//! `CASES` sets how many per family and `SEED` the first.

mod common;

use common::{breaks, distance, open_edges, winding};
use ms_model::cases::{DETAILS, RECIPES, Rng, detail, recipe};
use ms_model::math::*;
use ms_model::{Built, Mesh, build};
use std::collections::HashMap;

fn get(k: &str, or: u64) -> u64 {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(or)
}

struct Tris {
    at: Vec<[D3; 3]>,
    /// How each corner is lit.
    lit: Vec<[D3; 3]>,
    bounds: Bounds,
}

impl Tris {
    fn of(m: &Mesh) -> Tris {
        let p = |i: u32| m.positions[i as usize].map(|v| v as f64);
        let at: Vec<[D3; 3]> = m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]).collect();
        let bounds = Bounds::of(at.iter().flatten());
        let lit = m.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(|i| m.normals[i as usize].map(|v| v as f64))).collect();
        Tris { at, lit, bounds }
    }

    fn volume(&self) -> f64 {
        self.at.iter().map(|[a, b, c]| dot(*a, cross(*b, *c)) / 6.0).sum()
    }

    fn middle(&self) -> D3 {
        let sum = self.at.iter().fold([0.0; 3], |s, [a, b, c]| add(s, mul(add(add(*a, *b), *c), dot(*a, cross(*b, *c)) / 24.0)));
        mul(sum, 1.0 / self.volume())
    }

    /// What hangs together, each on its own.
    fn bodies(&self) -> Vec<Tris> {
        let key = |p: D3| p.map(|v| (v as f32 + 0.0).to_bits());
        let mut root: HashMap<_, _> = HashMap::new();
        fn find(root: &mut HashMap<[u32; 3], [u32; 3]>, mut k: [u32; 3]) -> [u32; 3] {
            while *root.entry(k).or_insert(k) != k {
                k = root[&k];
            }
            k
        }
        for t in &self.at {
            let [a, b, c] = t.map(|p| find(&mut root, key(p)));
            root.insert(b, a);
            let c = find(&mut root, c);
            root.insert(c, a);
        }
        let mut out: HashMap<[u32; 3], usize> = HashMap::new();
        let mut bodies: Vec<Tris> = Vec::new();
        for (t, lit) in self.at.iter().zip(&self.lit) {
            let i = *out.entry(find(&mut root, key(t[0]))).or_insert_with(|| {
                bodies.push(Tris { at: vec![], lit: vec![], bounds: self.bounds });
                bodies.len() - 1
            });
            bodies[i].at.push(*t);
            bodies[i].lit.push(*lit);
        }
        bodies
    }

    fn area(&self) -> f64 {
        self.at.iter().map(|t| len(normal(t)) / 2.0).sum()
    }

    /// Edges where the surface turns by more than `angle`.
    fn sharp(&self, angle: f64) -> Vec<[D3; 2]> {
        let key = |p: D3| p.map(|v| (v as f32 + 0.0).to_bits());
        let mut sides: HashMap<_, Vec<usize>> = HashMap::new();
        for (t, c) in self.at.iter().enumerate() {
            (0..3).for_each(|k| sides.entry((key(c[k]), key(c[(k + 1) % 3]))).or_default().push(t));
        }
        let mut out = Vec::new();
        for (t, c) in self.at.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (c[k], c[(k + 1) % 3]);
                let n = unit(normal(c));
                if n != [0.0; 3] && sides.get(&(key(b), key(a))).is_some_and(|o| o.iter().any(|o| *o != t && dot(n, unit(normal(&self.at[*o]))) < cos_deg(angle))) {
                    out.push([a, b]);
                }
            }
        }
        out
    }
}

fn normal([a, b, c]: &[D3; 3]) -> D3 {
    cross(sub(*b, *a), sub(*c, *a))
}

fn to_edge(p: D3, [a, b]: [D3; 2]) -> f64 {
    let ab = sub(b, a);
    let t = (dot(sub(p, a), ab) / dot(ab, ab).max(1e-300)).clamp(0.0, 1.0);
    len(sub(p, add(a, mul(ab, t))))
}

/// The same recipe with one more step at its end.
fn then(text: &str, step: &str) -> String {
    let (head, tail) = text.split_once(r#""nodes":{"#).unwrap();
    format!(r#"{}"nodes":{{"last":{{{step},"of":"root"}},{tail}"#, head.replace(r#""root":"root""#, r#""root":"last""#))
}

/// What must hold for any mesh.
fn sound(m: &Mesh) -> Result<(), String> {
    let open = open_edges(&m.positions, &m.indices);
    if open > 0 {
        return Err(format!("{open} open edges"));
    }
    if m.normals.iter().any(|n| !((n.iter().map(|v| v * v).sum::<f32>() - 1.0).abs() <= 1e-3)) || m.uvs.iter().flatten().any(|v| !v.is_finite()) {
        let i = m.normals.iter().position(|n| !((n.iter().map(|v| v * v).sum::<f32>() - 1.0).abs() <= 1e-3));
        return Err(format!("a bad normal or uv, {:?}", i.map(|i| (m.normals[i], m.positions[i]))));
    }
    Ok(())
}

fn made(text: &str) -> Result<Built, String> {
    build(text).map_err(|e| format!("refused: {}", e[0]))
}

/// Points on sharp edges with nothing but the two flat faces beside them within `room`, and how far a round bevel of one
/// unit takes the surface from there. Edges that turn out, or in below 0.
fn plain_edges(before: &Tris, room: f64, r: &mut Rng) -> Vec<(D3, f64)> {
    let key = |p: D3| p.map(|v| (v as f32 + 0.0).to_bits());
    let mut sides: HashMap<_, usize> = HashMap::new();
    let ways: Vec<D3> = before.at.iter().map(|t| unit(normal(t))).collect();
    for (t, c) in before.at.iter().enumerate() {
        for k in 0..3 {
            sides.insert((key(c[k]), key(c[(k + 1) % 3])), t);
        }
    }
    let mut out = Vec::new();
    for (t, c) in before.at.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (c[k], c[(k + 1) % 3]);
            let Some(o) = sides.get(&(key(b), key(a))).copied().filter(|o| *o > t) else { continue };
            let (n, m) = (ways[t], ways[o]);
            let turn = dot(n, m);
            if !(-0.8..0.7).contains(&turn) || len(sub(b, a)) < room {
                continue;
            }
            // Lit as flat, or it is a coarse curve and no edge.
            if before.lit[t].iter().any(|l| dot(*l, n) < 0.999) || before.lit[o].iter().any(|l| dot(*l, m) < 0.999) {
                continue;
            }
            let p = add(a, mul(sub(b, a), r.range(0.0, 1.0)));
            let ball = [p.map(|v| v - room), p.map(|v| v + room)];
            let plain = before.at.iter().zip(&ways).all(|(t, w)| {
                let q = Bounds::of(t);
                (0..3).any(|i| q.lo[i] > ball[1][i] || q.hi[i] < ball[0][i]) || [n, m].iter().any(|n| dot(*w, *n) > 0.9999 && dot(sub(t[0], p), *n).abs() < 0.01 * room) || distance(std::slice::from_ref(t), p) > room
            });
            if plain {
                let half = ((1.0 - turn) / (1.0 + turn)).sqrt();
                let deep = ((1.0 + half * half).sqrt() - 1.0) / half;
                let convex = dot(sub(before.at[o].iter().fold(a, |x, q| if len(sub(*q, a)).min(len(sub(*q, b))) > len(sub(x, a)).min(len(sub(x, b))) { *q } else { x }), a), n) < 0.0;
                out.push((p, if convex { deep } else { -deep }));
            }
        }
    }
    out
}

/// Where a bevel of `width` did nothing though there is nothing else within `room`.
fn unbeveled(before: &Tris, after: &Tris, room: f64, width: f64, turns: &str, r: &mut Rng) -> Vec<D3> {
    let asked = |deep: f64| turns == "all" || (turns == "convex") == (deep > 0.0);
    let edges = plain_edges(before, room, r);
    edges.into_iter().filter(|(p, deep)| asked(*deep) && distance(&after.at, *p) < 0.6 * deep.abs() * width).map(|e| e.0).collect()
}

thread_local! {
    /// Edges with all the room that got no bevel, and all of them.
    static BARE: std::cell::Cell<[usize; 2]> = const { std::cell::Cell::new([0; 2]) };
}

/// How a bevel turned out: its fins, and what else is wrong.
fn bevel(text: &str, before: &Tris, width: f64, seed: u64, how: &str, turns: &str) -> Result<usize, String> {
    let b = made(&then(text, &format!(r#""op":"bevel","width":{width}{how},"edges":"{turns}""#)))?;
    sound(&b.mesh)?;
    let after = Tris::of(&b.mesh);
    if after.at.is_empty() {
        return if before.volume() < 1e-3 * before.bounds.size().powi(3) { Ok(0) } else { Err("nothing left".into()) };
    }
    let edges = before.sharp(29.0);
    let length = edges.iter().map(|[a, b]| len(sub(*a, *b))).sum::<f64>() / 2.0;
    let most = length * width * width * 1.5 + before.area() * width * 0.02 + 1e-9;
    let change = after.volume() - before.volume();
    if change.abs() > most || turns == "convex" && change > most * 0.05 || turns == "concave" && change < -most * 0.05 {
        return Err(format!("the volume changed by {change}, and {most} is the most it could"));
    }
    let mut r = Rng::new(seed ^ 0x99);
    // Nothing of a convex bevel lies outside what was there, and nothing of a fillet inside it.
    let near = width * 0.03 + before.bounds.size() * 1e-6;
    let mut out: f64 = 0.0;
    if turns != "all" {
        for _ in 0..150 {
            let t = after.at[r.below(after.at.len() as u32) as usize];
            let (mut u, mut v) = (r.unit(), r.unit());
            if u + v > 1.0 {
                (u, v) = (1.0 - u, 1.0 - v);
            }
            let p = add(t[0], add(mul(sub(t[1], t[0]), u), mul(sub(t[2], t[0]), v)));
            // In a group one body can lie in another, and its fillets with it.
            let above = add(p, mul(unit(cross(sub(t[1], t[0]), sub(t[2], t[0]))), near));
            let hidden = turns == "concave" && winding(&after.at, above) > 0.5;
            if !hidden && (winding(&before.at, p) > 0.5) != (turns == "convex") {
                out = out.max(distance(&before.at, p));
            }
        }
    }
    if out > near {
        return Err(format!("a point sticks out by {:.3} of the width", out / width));
    }
    // Away from the edges nothing changes.
    let mut wrong = 0;
    for _ in 0..100 {
        let p = std::array::from_fn(|k| r.range(before.bounds.lo[k], before.bounds.hi[k]));
        if edges.iter().all(|e| to_edge(p, *e) > 4.5 * width) && (winding(&before.at, p) > 0.5) != (winding(&after.at, p) > 0.5) && distance(&before.at, p) > near {
            wrong += 1;
        }
    }
    if wrong > 0 {
        return Err(format!("{wrong} samples far from any edge changed"));
    }
    // What it can't do it must say.
    let bare = unbeveled(before, &after, 6.0 * width, width, turns, &mut r);
    if let Some(p) = bare.first()
        && !b.notes.iter().any(|n| n.message.contains("at all") || n.message.contains("to nothing"))
    {
        return Err(format!("{} edges with all the room have no bevel, the first at {p:?}", bare.len()));
    }
    BARE.with(|b| b.set([b.get()[0] + bare.len(), b.get()[1] + plain_edges(before, 6.0 * width, &mut r).len()]));
    Ok(b.report.fins)
}

fn bevels(f: u32) {
    let (per, first) = (get("CASES", 12), get("SEED", 0));
    let (mut failed, mut fins, mut finned) = (Vec::new(), 0, 0);
    for seed in first..first + per {
        let text = recipe(f, seed);
        let before = Tris::of(&build(&text).unwrap().mesh);
        if before.at.is_empty() {
            continue;
        }
        let mut r = Rng::new(seed ^ 0xbe7e1);
        let width = before.bounds.size() * [0.004, 0.01, 0.03][r.below(3) as usize];
        let how = format!(r#","segments":{},"profile":{}"#, 1 + r.below(4), [0.0, 0.6, 1.0, 1.0][r.below(4) as usize]);
        let turns = ["convex", "concave", "all"][r.below(3) as usize];
        if let Ok(to) = std::env::var("DUMP") {
            std::fs::write(format!("{to}/{f}-{seed}.json"), then(&text, &format!(r#""op":"bevel","width":{width}{how},"edges":"{turns}""#))).unwrap();
        }
        match bevel(&text, &before, width, seed, &how, turns) {
            Ok(n) => {
                fins += n;
                finned += (n > 0) as usize;
                if n > 0 {
                    println!("  fins {} #{seed}: {n} width {width:.4}{how} {turns}", RECIPES[f as usize]);
                }
            }
            Err(e) => failed.push(format!("{} #{seed}: {e}\n  width {width}{how} {turns}", RECIPES[f as usize])),
        }
    }
    let [bare, plain] = BARE.with(|b| b.get());
    println!("{} | {per} | {} failed | {fins} fins in {finned} | {bare} of {plain} plain edges bare", RECIPES[f as usize], failed.len());
    failed.iter().take(12).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty() && fins == 0 && bare * 50 <= plain + 50);
}

macro_rules! families {
    ($($name:ident $f:literal)*) => { mod bevels { $(#[test] fn $name() { super::bevels($f) })* } };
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

/// Something small beside a long straight edge, by the recipes a person would write.
#[test]
fn a_part_near_an_edge_narrows_the_bevel_only_there() {
    let block = |w: f64, h: f64, d: f64, at: D3| format!(r#"{{"op":"box","width":{w},"height":{h},"depth":{d},"position":{at:?}}}"#);
    let post = |r: f64, at: D3| format!(r#"{{"op":"cylinder","radius":{r},"height":1,"segments":48,"position":{at:?}}}"#);
    let mut cases = vec![
        ("drawer front", block(0.6, 0.2, 0.02, [0.0; 3]), "union", block(0.2, 0.015, 0.03, [0.0, 0.085, 0.02]), 0.006),
        ("block", block(1.0, 0.1, 1.0, [0.0; 3]), "union", block(0.1, 0.1, 0.3, [0.438, 0.1, 0.0]), 0.01),
        ("post", block(1.0, 0.2, 1.0, [0.0; 3]), "union", post(0.1, [0.39, 0.5, 0.0]), 0.01),
        ("askew", block(1.0, 0.1, 1.0, [0.0; 3]), "union", format!(r#"{{"op":"box","width":0.1,"height":0.1,"depth":0.3,"position":[0.4,0.1,0.1],"rotation":[0,14,0]}}"#), 0.01),
        ("hole", block(1.0, 0.1, 1.0, [0.0; 3]), "subtract", post(0.03, [0.46, 0.2, 0.17]), 0.01),
        ("slot", block(1.0, 0.1, 1.0, [0.0; 3]), "subtract", block(0.02, 0.2, 0.4, [0.483, 0.0, 0.0]), 0.01),
    ];
    // At each distance, from touching to out of the way.
    for off in [0.0, 0.002, 0.005, 0.011, 0.014, 0.019, 0.022] {
        cases.push(("near", block(1.0, 0.1, 1.0, [0.0; 3]), "union", block(0.1, 0.1, 0.3, [0.45 - off, 0.1, 0.05]), 0.01));
    }
    for (name, a, op, b, width) in cases {
        for how in [r#","segments":3"#, r#","segments":1,"profile":0"#] {
            let of = if op == "union" { r#""of":["a","b"]"# } else { r#""from":"a","cut":["b"]"# };
            let text = format!(r#"{{"v":1,"root":"root","nodes":{{"root":{{"op":"{op}",{of}}},"a":{a},"b":{b}}}}}"#);
            let before = Tris::of(&made(&text).unwrap().mesh);
            let edges = plain_edges(&before, 3.0 * width, &mut Rng::new(1));
            assert!(edges.len() > 4, "{name}: {} edges to look at", edges.len());
            let fins = bevel(&text, &before, width, 1, how, "all");
            assert_eq!(fins, Ok(0), "{name} {b} {how}");
            let after = Tris::of(&made(&then(&text, &format!(r#""op":"bevel","width":{width}{how}"#))).unwrap().mesh);
            for seed in 0..5 {
                assert_eq!(unbeveled(&before, &after, 3.0 * width, width, "all", &mut Rng::new(seed)), Vec::<D3>::new(), "{name} {b} {how}");
            }
        }
    }
}

/// A point on a triangle.
fn on(t: &[D3; 3], r: &mut Rng) -> D3 {
    let (mut u, mut v) = (r.unit(), r.unit());
    if u + v > 1.0 {
        (u, v) = (1.0 - u, 1.0 - v);
    }
    add(t[0], add(mul(sub(t[1], t[0]), u), mul(sub(t[2], t[0]), v)))
}

/// How far two surfaces are apart at most, both ways, by so many points on each.
fn apart(a: &Tris, b: &Tris, points: usize, r: &mut Rng) -> f64 {
    let mut far = 0.0f64;
    for (x, y) in [(a, b), (b, a)] {
        // More on what is larger.
        let sizes: Vec<f64> = x.at.iter().map(|t| len(cross(sub(t[1], t[0]), sub(t[2], t[0])))).collect();
        let (all, mut at, mut t) = (sizes.iter().sum::<f64>(), sizes[0], 0);
        for i in 0..points {
            while at < (i as f64 + 0.5) / points as f64 * all && t + 1 < sizes.len() {
                t += 1;
                at += sizes[t];
            }
            far = far.max(distance(&y.at, on(&x.at[t], r)));
        }
    }
    far
}

/// A shell's outside is what it was: all of it is there, with nothing on it and no holes in it.
fn whole_skin(before: &Tris, after: &Tris, r: &mut Rng) -> Result<(), String> {
    let near = before.bounds.size() * 3e-7;
    let step = before.at.len().div_ceil(400);
    for t in before.at.iter().step_by(step) {
        let p = on(t, r);
        let far = distance(&after.at, p);
        if far > near {
            return Err(format!("{p:?} on the outside is {far} from the shell"));
        }
    }
    Ok(())
}

/// A detail step on its own, on a random model, held against what it says it does.
fn step(kind: u32, f: u32, seed: u64) -> Result<(), String> {
    let text = recipe(f, seed);
    let before = Tris::of(&made(&text)?.mesh);
    let (volume, size) = (before.volume(), before.bounds.size());
    if before.at.is_empty() || volume < 1e-3 * size.powi(3) {
        return Ok(());
    }
    let mut r = Rng::new(seed ^ 0x57e9);
    let how = detail(&mut r, kind, size);
    if let Ok(to) = std::env::var("DUMP") {
        std::fs::write(format!("{to}/{kind}-{f}-{seed}.json"), then(&text, &how)).unwrap();
    }
    let b = match made(&then(&text, &how)) {
        Ok(b) => b,
        // Said to be impossible, with what to do about it.
        Err(e) if e.contains("the inside of the bend") || e.contains("walls this thick") => return Ok(()),
        Err(e) => return Err(e + "\n  " + &how),
    };
    let after = Tris::of(&b.mesh);
    let field = |k: &str| how.split(&format!("\"{k}\":")).nth(1).and_then(|v| v.split(',').next()).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let change = after.volume() - volume;
    let area = before.area();
    let (low, high) = match kind {
        0 => (-area * field("width"), area * field("width")),
        1 if field("depth") > 0.0 => (-area * field("depth") * 1.01, 1e-6 * volume),
        1 => (-1e-6 * volume, -area * field("depth") * 1.01),
        2 => (-volume, 1e-6 * volume),
        3 => (-volume, 0.5 * volume),
        4 => (-1e-4 * volume, 1e-4 * volume),
        // The middle's way gets longer or shorter by how far it is from the axis.
        5 => {
            let axis = |k: &str, or: usize| ["x", "y", "z"].iter().position(|a| how.contains(&format!("\"{k}\":\"{a}\""))).unwrap_or(or);
            let along = axis("axis", 1);
            let towards = axis("towards", (along == 0) as usize);
            let long = before.bounds.hi[along] - before.bounds.lo[along];
            let turn = field("angle").to_radians() / long;
            let by = -turn * before.middle()[towards] * volume;
            // Between its corners a flat triangle is off from the curve, by how far it runs along the bend and across it.
            let slice = long / (field("angle").abs() / 5.0).ceil().max(1.0);
            let chords: f64 = before
                .at
                .iter()
                .map(|t| {
                    let b = Bounds::of(t);
                    let (h, w) = ((b.hi[along] - b.lo[along]).min(slice), b.hi[towards] - b.lo[towards]);
                    let far = 1.0 + turn.abs() * b.lo[towards].abs().max(b.hi[towards].abs());
                    len(normal(t)) / 2.0 * far * turn.abs() * (far * h * h / 6.0 + h * w / 3.0)
                })
                .sum();
            let off = chords + 1e-3 * (volume + by.abs());
            (by - off, by + off)
        }
        // A flat side is turned in slices of 5 degrees, each two triangles. Per side that is off by a twelfth of its area
        // times its width times the angle.
        6 => (-area * size * 0.0873 / 12.0, area * size * 0.0873 / 12.0),
        7 => (-0.9 * volume, 1.3 * volume),
        8 => (-1.7 * area * field("amount"), 1.7 * area * field("amount")),
        _ => (-area * field("error"), area * field("error")),
    };
    let say = |what: String| Err(format!("{what}\n  {how}"));
    sound(&b.mesh).or_else(&say)?;
    if !(low - 1e-4 * volume..=high + 1e-4 * volume).contains(&change) {
        return say(format!("the volume changed by {change}, and from {low} to {high} is right"));
    }
    if b.report.fins > 0 {
        return say(format!("{} fins", b.report.fins));
    }
    let mut r = Rng::new(seed ^ 0x99);
    if kind == 2 {
        whole_skin(&before, &after, &mut r).or_else(&say)?;
    }
    if kind == 9 {
        let far = apart(&before, &after, 300, &mut r);
        let said: f64 = b.notes.iter().filter_map(|n| n.message.split("by up to ").nth(1)?.parse().ok()).fold(0.0, f64::max);
        if far > field("error") + size * 1e-5 || far > said * 1.1 + size * 1e-5 {
            return say(format!("it moved by {far}, and says {said}"));
        }
    }
    // Things side by side may lie in each other: then each has a wall of its own.
    let apart = if text.contains(r#""root":{"op":"group""#) { before.bodies() } else { vec![] };
    let inside = |t: &Tris, p: D3| winding(&t.at, p) > 0.5;
    for _ in 0..80 {
        let p = std::array::from_fn(|k| r.range(before.bounds.lo[k], before.bounds.hi[k]));
        let (was, is, far) = (inside(&before, p), inside(&after, p), distance(&before.at, p));
        let tiny = size * 1e-5;
                let own = apart.iter().filter(|b| kind == 2 && was && b.volume() > 0.0 && inside(b, p)).map(|b| distance(&b.at, p)).fold(f64::MAX, f64::min);
        let wall = if apart.is_empty() { far } else { own };
        let wrong = match kind {
            1 => is != was && (far > field("depth").abs() * 1.01 + tiny || is == (field("depth") > 0.0) && far > tiny),
            // Within the wall and nowhere else.
            2 => far > tiny && (is && !was || was && !is && wall < 0.8 * field("thickness") - tiny),
            4 => is != was && far > tiny,
            8 => is != was && far > 1.8 * field("amount"),
            9 => is != was && far > 1.1 * field("error") + tiny,
            _ => false,
        };
        if wrong {
            return say(format!("{p:?} was {was} and is {is}, {far} from the surface"));
        }
    }
    Ok(())
}

fn steps(kind: u32) {
    let (per, first) = (get("CASES", 12), get("SEED", 0));
    let failed: Vec<String> = (first..first + per).flat_map(|s| (0..7).map(move |f| (f, s))).filter_map(|(f, s)| step(kind, f, s).err().map(|e| format!("{kind}-{f}-{s}: {e}"))).collect();
    println!("step {kind} | {} | {} failed", per * 7, failed.len());
    failed.iter().take(12).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty());
}

fn mixed(f: u32) {
    let (per, first) = (6 * get("CASES", 12), get("SEED", 0));
    let mut failed = Vec::new();
    for seed in first..first + per {
        let text = recipe(f, seed);
        if let Ok(to) = std::env::var("DUMP") {
            std::fs::write(format!("{to}/{f}-{seed}.json"), &text).unwrap();
        }
        match made(&text) {
            Ok(b) => {
                let fins = b.report.fins;
                if let Err(e) = sound(&b.mesh).and(if fins > 0 { Err(format!("{fins} fins")) } else { Ok(()) }) {
                    failed.push(format!("{f}-{seed}: {e}"));
                }
            }
            Err(e) if e.contains("the inside of the bend") => {}
            Err(e) => failed.push(format!("{f}-{seed}: {e}")),
        }
    }
    println!("{} | {per} | {} failed", RECIPES[f as usize], failed.len());
    failed.iter().take(12).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty());
}

macro_rules! steps {
    ($($name:ident $k:literal)*) => { mod one { $(#[test] fn $name() { super::steps($k) })* } };
}
steps! { bevel 0 inset 1 shell 2 subdivide_smooth 3 subdivide_flat 4 bend 5 twist 6 taper 7 displace 8 simplify 9 }

#[test]
fn one_after_another() {
    assert_eq!(DETAILS, 10);
    mixed(7);
}

#[test]
fn inside_of_cuts() {
    mixed(8);
}

/// Along a line over a box's top, how much each corner near it wears.
fn worn(segments: u32, radius: f64) -> Vec<(f64, [f32; 2])> {
    let text = format!(r#"{{"v":1,"root":"a","wear":{radius},"nodes":{{"a":{{"op":"box","width":2,"height":1,"depth":2,"segments":{segments}}}}}}}"#);
    let m = made(&text).unwrap().mesh;
    sound(&m).unwrap();
    assert_eq!(m.wear.len(), m.positions.len());
    let on = |p: &[f32; 3], n: &[f32; 3]| n[1] > 0.9 && p[2].abs() < 0.5;
    (0..m.wear.len()).filter(|i| on(&m.positions[*i], &m.normals[*i])).map(|i| (1.0 - m.positions[i][0].abs() as f64, m.wear[i])).collect()
}

#[test]
fn wear_is_the_same_however_fine_the_triangles_are() {
    let mean = |of: &[(f64, [f32; 2])], from: f64, to: f64| {
        let v: Vec<f64> = of.iter().filter(|w| (from..to).contains(&w.0)).map(|w| w.1[0] as f64).collect();
        assert!(!v.is_empty(), "no corners from {from} to {to}");
        v.iter().sum::<f64>() / v.len() as f64
    };
    for radius in [0.1, 0.2] {
        let all: Vec<_> = [1, 7, 60].map(|s| worn(s, radius)).into();
        let edges: Vec<f64> = all.iter().map(|w| mean(w, -1e-9, 1e-6)).collect();
        println!("radius {radius}: edges {edges:?}");
        assert!(edges.iter().all(|e| (0.68..0.82).contains(e) && (e - edges[2]).abs() < 0.05));
        assert!(all.iter().all(|w| w.iter().all(|(far, w)| w[1] < 0.02 && (*far < radius || w[0] == 0.0))));
    }
}

#[test]
fn wear_tells_edges_from_creases() {
    let l = r#"{"v":1,"root":"a","wear":0.1,"nodes":{"a":{"op":"union","of":["b","c"]},"b":{"op":"box","width":2,"height":1,"depth":1},"c":{"op":"box","width":1,"height":2,"depth":1,"position":[-0.5,0.5,0]}}}"#;
    let m = made(l).unwrap().mesh;
    let near = |x: f32, y: f32| m.positions.iter().zip(&m.wear).filter(|(p, _)| (p[0] - x).abs() < 1e-3 && (p[1] - y).abs() < 1e-3 && p[2].abs() < 0.3).map(|w| *w.1).collect::<Vec<_>>();
    let (edge, crease) = (near(1.0, 0.5), near(0.0, 0.5));
    println!("edge {:?} crease {:?}", edge[0], crease[0]);
    assert!(!edge.is_empty() && edge.iter().all(|w| w[0] > 0.65 && w[1] < 0.02), "{edge:?}");
    assert!(!crease.is_empty() && crease.iter().all(|w| w[1] > 0.65 && w[0] < 0.02), "{crease:?}");
}

#[test]
fn levels_get_simpler_and_say_how_far_they_are_off() {
    let mut text = include_str!("../examples/recipes/flange-bevel.json").to_string();
    text.insert_str(text.find("\"nodes\"").unwrap(), "\"levels\":[0.5,0.25],");
    let m = made(&text).unwrap().mesh;
    let full = Tris::of(&m);
    assert_eq!(m.levels.len(), 2);
    // A mesh is known by all of it.
    let mut other = m.clone();
    other.levels[0].groups[0].count -= 3;
    assert_ne!(other.hash(), m.hash());
    let mut last = m.indices.len();
    for l in &m.levels {
        assert!(l.indices.len() * 100 <= last * 51 && l.error > 0.0);
        last = l.indices.len();
        assert_eq!(l.groups.iter().map(|g| g.count as usize).sum::<usize>(), last);
        let mut simple = m.clone();
        (simple.indices, simple.groups) = (l.indices.clone(), l.groups.clone());
        simple.levels.clear();
        sound(&simple).unwrap();
        let level = Tris::of(&simple);
        let parts = |m: &ms_model::Mesh| m.groups.iter().map(|g| g.part).collect::<Vec<_>>();
        assert_eq!(parts(&simple), parts(&m));
        let farthest = apart(&full, &level, 1500, &mut Rng::new(7));
        assert!(farthest <= l.error as f64 * 1.05 + 1e-6, "{farthest} but it says {}", l.error);
        assert!((level.volume() - full.volume()).abs() < 0.03 * full.volume());
    }
}

/// Highlights run on over the seams: next to no edge that is nearly flat has normals that differ much on its two sides.
/// What is left is where flat cuts really meet at an angle.
/// Shapes that go through themselves when their faces move in, from a review.
#[test]
fn a_shell_keeps_its_outside() {
    let balls = r#""a":{"op":"sphere","radius":0.5,"segments":[48,24]},"b":{"op":"sphere","radius":0.3,"position":[0.5,0.5,0],"segments":[48,24]},"u":{"op":"union","of":["a","b"]}"#;
    let car = r#""b":{"op":"box","width":4,"height":0.6,"depth":1.8,"position":[0,0.6,0]},"c":{"op":"extrude","path":[[-1.2,0],[1.3,0],[0.7,0.6],[-0.8,0.6]],"depth":1.4,"position":[0,0.85,-0.7]},"w":{"op":"union","of":["b","c"]},
        "wa":{"op":"cylinder","radius":0.4,"height":2.4,"rotation":[90,0,0],"position":[1.2,0.35,0],"segments":48},"wb":{"op":"cylinder","radius":0.4,"height":2.4,"rotation":[90,0,0],"position":[-1.2,0.35,0],"segments":48},
        "x":{"op":"subtract","from":"w","cut":["wa","wb"]},"u":{"op":"bevel","of":"x","width":0.08,"segments":4}"#;
    let neck = r#""a":{"op":"box","width":1,"height":1,"depth":1},"b":{"op":"box","width":1,"height":0.12,"depth":0.12,"position":[0.9,0,0]},"c":{"op":"sphere","radius":0.4,"position":[1.6,0,0]},"u":{"op":"union","of":["a","b","c"]}"#;
    let star = r#""u":{"op":"extrude","path":[[0,1],[0.2,0.28],[0.95,0.3],[0.33,-0.1],[0.58,-0.8],[0,-0.35],[-0.58,-0.8],[-0.33,-0.1],[-0.95,0.3],[-0.2,0.28]],"depth":0.5}"#;
    for (name, nodes, sizes) in [("balls", balls, [0.05, 0.02, 0.12]), ("car", car, [0.05, 0.03, 0.12]), ("neck", neck, [0.05, 0.07, 0.15]), ("star", star, [0.05, 0.1, 0.2])] {
        for thickness in sizes {
            let of = |root: &str| made(&format!(r#"{{"v":1,"root":"{root}","nodes":{{{nodes},"s":{{"op":"shell","of":"u","thickness":{thickness}}}}}}}"#)).unwrap_or_else(|e| panic!("{name} {thickness}: {e}"));
            let (before, after) = (Tris::of(&of("u").mesh), Tris::of(&of("s").mesh));
            sound(&of("s").mesh).unwrap();
            let mut r = Rng::new(7);
            whole_skin(&before, &after, &mut r).unwrap_or_else(|e| panic!("{name} {thickness}: {e}"));
            let (mut hollow, mut thin, mut thick) = (0, 0, 0);
            for _ in 0..600 {
                let p = std::array::from_fn(|k| r.range(before.bounds.lo[k], before.bounds.hi[k]));
                let (was, is, far) = (winding(&before.at, p) > 0.5, winding(&after.at, p) > 0.5, distance(&before.at, p));
                hollow += (was && !is) as usize;
                assert!(was || !is, "{name} {thickness}: {p:?} is outside");
                thin += (was && !is && far < 0.9 * thickness) as usize;
                thick += (is && far > 1.6 * thickness) as usize;
            }
            println!("{name} {thickness}: {hollow} hollow {thin} thin {thick} thick, volume {:.4} of {:.4}", after.volume(), before.volume());
            assert!(hollow > 0 && thin == 0 && thick * 100 <= 3 * hollow + 100, "{name} {thickness}: {hollow} hollow {thin} thin {thick} thick");
        }
    }
}

/// The wall around a hollow that was there before touches no other wall.
#[test]
fn a_shell_around_a_hollow_has_two_walls() {
    let text = r#"{"v":1,"root":"s","nodes":{"a":{"op":"box","width":1,"height":1,"depth":1},"h":{"op":"box","width":0.2,"height":0.2,"depth":0.2},"u":{"op":"subtract","from":"a","cut":["h"]},"s":{"op":"shell","of":"u","thickness":0.05}}}"#;
    let b = made(text).unwrap();
    sound(&b.mesh).unwrap();
    let after = Tris::of(&b.mesh);
    for (x, there) in [(0.05, false), (0.12, true), (0.2, false), (0.4, false), (0.47, true)] {
        assert_eq!(winding(&after.at, [x, 0.013, 0.021]) > 0.5, there, "{x}");
    }
    assert!((after.volume() - (1.0 - 0.9f64.powi(3) + 0.3f64.powi(3) - 0.2f64.powi(3))).abs() < 1e-5);
}

#[test]
fn a_chip_too_small_to_be_hollow_stays_whole() {
    for size in [0.3, 0.19, 0.05] {
        let of = |how: &str| made(&format!(r#"{{"v":1,"root":"a","nodes":{{"b":{{"op":"box","width":{size},"height":{size},"depth":{size}}},"a":{{{how},"of":"b"}}}}}}"#)).unwrap();
        let b = of(r#""op":"shell","thickness":0.1"#);
        let hollow = (size - 0.2f64).max(0.0).powi(3);
        let volume = Tris::of(&b.mesh).volume();
        assert!((volume - size.powi(3) + hollow).abs() < 1e-6, "{size}: {volume}");
        assert_eq!(b.notes.iter().any(|n| n.message.contains("thick enough")), hollow == 0.0);
    }
}

#[test]
fn a_new_hollow_that_meets_an_old_one() {
    let of = |thickness: f64| {
        let b = made(&format!(
            r#"{{"v":1,"root":"a","nodes":{{"b":{{"op":"box","width":2,"height":2,"depth":0.3}},"c":{{"op":"box","width":0.2,"height":0.2,"depth":0.1}},
            "d":{{"op":"subtract","from":"b","cut":["c"]}},"a":{{"op":"shell","of":"d","thickness":{thickness}}}}}}}"#
        ));
        Tris::of(&b.unwrap().mesh).volume()
    };
    // The plate, its hollow, and the block of wall around the old one, which stands in the new one.
    let right = |t: f64| 1.2 - (2.0 - 2.0 * t).powi(2) * (0.3 - 2.0 * t) + (0.2 + 2.0 * t).powi(2) * (0.3 - 2.0 * t) - 0.004;
    for t in [0.06, 0.1, 0.14] {
        assert!((of(t) - right(t)).abs() < 1e-5, "{t}: {} and not {}", of(t), right(t));
    }
}

/// A sliver of a shell, all folds, whose strips the exact solver gives up on.
#[test]
fn strips_that_cant_be_cut_are_left_out() {
    let b = made(r#"{"v":1,"root":"root",
        "nodes":{"a":{"op":"sphere","radius":[1.1,0.68,0.81],"segments":[12,6],"startAngle":20,"sweep":126,"latitudeSweep":78,"part":"a"},"b":{"op":"torus","radius":0.83,"thickness":0.33,"segments":[6,3],"position":[-0.76,0.61,0.74],"rotation":[270, 180, 180]},"both":{"op":"union","of":["a","b"]},
        "d0":{"op":"shell","thickness":0.07907958358010722,"of":"both"},"c0":{"op":"box","width":0.39,"height":0.71,"depth":0.61,"position":[-0.5,0.37,0.62],"rotation":[135, 349, 168]},"e0":{"op":"intersect","of":["d0","c0"]},
        "d1":{"op":"bevel","width":0.03673746028141139,"segments":3,"profile":0.67,"edges":"convex","of":"e0"},
        "c1":{"op":"capsule","radius":0.14,"height":0.57,"segments":[8,3],"position":[0.32,0.77,-0.64],"scale":0.64},"e1":{"op":"subtract","from":"d1","cut":["c1"]},"root":{"op":"union","of":["e1"]}}}"#).unwrap();
    sound(&b.mesh).unwrap();
    assert_eq!(b.report.fins, 0);
}

#[test]
fn a_triangle_without_area_has_a_uv() {
    let b = made(r#"{"v":1,"root":"last",
        "nodes":{"last":{"op":"subdivide","levels":1,"sharp":40,"of":"root"},
        "half":{"op":"box","width":1.3,"height":0.89,"depth":0.66,"cornerRadius":0.1,"position":[-0.25,-0.42,-0.07],"rotation":[180, 0, 90],"scale":0.85},
        "bite":{"op":"lathe","points":[[0,-0.56],[0.6,-0.56],[0.24,0],[0.61,0.56],[0,0.56]],"segments":7,"position":[-0.52,0.22,-0.05],"rotation":[0, 90, 0]},
        "cut":{"op":"subtract","from":"half","cut":["bite"]},
        "both":{"op":"mirror","of":"cut","axis":"z","offset":-0.52,"position":[0.14,0.05,0.17],"rotation":[47, 58, 276],"mirror":"x"},"again":{"op":"mirror","of":"both","axis":"x","join":false},"root":{"op":"union","of":["again"]}}}"#).unwrap();
    sound(&b.mesh).unwrap();
}

#[test]
fn light_runs_on() {
    for (name, most) in [("mug", 0.01), ("window", 0.01), ("column", 0.01), ("facade-bevel", 0.01), ("flange-bevel", 0.1), ("machine-part", 0.5)] {
        let text = std::fs::read_to_string(format!("{}/examples/recipes/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let m = made(&text).unwrap().mesh;
        let found = breaks(&m.positions, &m.normals, &m.indices, 6.0, 15.0);
        let long = found.iter().map(|b| b.1).sum::<f64>();
        println!("light | {name} | {long:.3} of broken edges");
        assert!(long <= most, "{name}: {long} of broken edges, such as {:?}", found.first());
    }
}

/// The cross in a round screw head, whose edges get flatter and flatter towards its ends.
#[test]
fn a_slot_that_runs_out_ends_cleanly() {
    let b = made(r#"{"v":1,"root":"q","nodes":{"h":{"op":"sphere","radius":0.5,"latitudeSweep":90,"segments":[64,24],"scale":[1,0.6,1]},
        "s":{"op":"box","width":0.7,"height":0.4,"depth":0.1,"position":[0,0.3,0]},"x":{"op":"box","width":0.1,"height":0.4,"depth":0.7,"position":[0,0.3,0]},
        "c":{"op":"subtract","from":"h","cut":["s","x"]},"q":{"op":"bevel","of":"c","width":0.02}}}"#).unwrap();
    sound(&b.mesh).unwrap();
    let found = breaks(&b.mesh.positions, &b.mesh.normals, &b.mesh.indices, 6.0, 15.0);
    let long = found.iter().map(|b| b.1).sum::<f64>();
    println!("slot | {long:.4} of broken edges, {} of them, fins {}", found.len(), b.report.fins);
    assert!(long < 0.02, "{long} of broken edges, such as {:?}", found.first());
}

#[test]
fn a_note_says_where_and_how_much() {
    let b = made(r#"{"v":1,"root":"q","nodes":{"f":{"op":"box","width":0.5,"height":0.2,"depth":0.02,"part":"front"},
        "h":{"op":"box","width":0.2,"height":0.015,"depth":0.03,"position":[0,0.085,0.02]},"u":{"op":"union","of":["f","h"]},"q":{"op":"bevel","of":"u","width":0.006}}}"#).unwrap();
    let note = &b.notes.iter().find(|n| n.message.contains("narrower")).unwrap().message;
    println!("note | {note}");
    // The point it names is beside the handle, and the width it tells is one that can be.
    let at: Vec<f64> = note.split("near [").nth(1).unwrap().split(']').next().unwrap().split(',').map(|v| v.trim().parse().unwrap()).collect();
    assert!(at[0].abs() < 0.12 && at[1] > 0.06, "{note}");
    let to: f64 = note.split("down to ").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    assert!(to > 0.0 && to < 0.006 && note.contains("of 0.006"), "{note}");
}

/// A step does the same to a thing far from the origin as near it.
#[test]
fn distance_changes_nothing() {
    for how in [
        r#""op":"inset","width":0.03,"depth":0.02,"facing":[0,0,1]"#,
        r#""op":"inset","width":0.03,"depth":-0.02"#,
        r#""op":"bevel","width":0.02"#,
        r#""op":"shell","thickness":0.05"#,
        r#""op":"twist","angle":40"#,
        r#""op":"displace","size":0.4,"amount":0.02"#,
    ] {
        let at = |y: f64| {
            let text = format!(r#"{{"v":1,"root":"last","nodes":{{"root":{{"op":"box","width":1.6,"height":2,"depth":0.2,"position":[0,{y},0]}},"last":{{{how},"of":"root"}}}}}}"#);
            let b = made(&text).unwrap();
            assert!(b.notes.is_empty(), "{how}: {:?}", b.notes);
            sound(&b.mesh).unwrap();
            let t = Tris::of(&b.mesh);
            (t.volume(), t.at.iter().flatten().fold(0.0f64, |m, p| m.max((p[1] - y).abs())))
        };
        let (near, far) = (at(0.0), at(-300.0));
        assert!((near.0 - far.0).abs() < 0.02 * near.0 && (near.1 - far.1).abs() < 0.03, "{how}: {near:?} and {far:?}");
    }
}

/// UVs of a unit box are metres, so on what is made of unit boxes a picture must be as big and as square on the bevels.
#[test]
fn a_bevel_carries_its_side_s_uvs_on_unbent() {
    let boxes = [
        r#""a":{"op":"box","width":1,"height":1,"depth":1},"r":{"op":"bevel","of":"a","width":0.1,"segments":3}"#,
        // Level tops, a step in front: strips that meet beside a facet that isn't theirs.
        r#""a":{"op":"box","width":1,"height":1,"depth":1},"b":{"op":"box","width":1,"height":1,"depth":1,"position":[0.8,0,0.3]},"u":{"op":"union","of":["a","b"]},"r":{"op":"bevel","of":"u","width":0.05,"segments":3}"#,
    ];
    for nodes in boxes {
        let m = ms_model::build_kept(&format!(r#"{{"v":1,"root":"r","nodes":{{{nodes}}}}}"#)).unwrap().mesh;
        let (mut all, mut off) = (0.0, 0.0);
        for t in m.indices.as_chunks::<3>().0 {
            let p = t.map(|i| m.positions[i as usize].map(|v| v as f64));
            let q = t.map(|i| m.uvs[i as usize].map(|v| v as f64));
            let (e, f) = (sub(p[1], p[0]), sub(p[2], p[0]));
            let ([a, b], [c, d]) = ([q[1][0] - q[0][0], q[1][1] - q[0][1]], [q[2][0] - q[0][0], q[2][1] - q[0][1]]);
            let det = a * d - b * c;
            let u = mul(sub(mul(e, d), mul(f, b)), 1.0 / det);
            let v = mul(sub(mul(f, a), mul(e, c)), 1.0 / det);
            let area = len(cross(e, f)) / 2.0;
            all += area;
            if !((len(u) - 1.0).abs() < 0.2 && (len(v) - 1.0).abs() < 0.2 && dot(u, v).abs() < 0.2) {
                off += area;
            }
        }
        assert!(off / all < 0.01, "{:.1}% of it is out of shape: {nodes}", off / all * 100.0);
    }
}

/// The same on sides that are one triangle each, or are no longer flat: as big and as square as the side beside it is,
/// before the bevel.
#[test]
fn a_bevel_carries_the_uvs_of_a_side_that_is_one_triangle() {
    // How long a step of 1 in u and in v is, the cosine between them, the area and the middle.
    fn laid(m: &Mesh) -> Vec<([f64; 2], f64, f64, D3, [D3; 3])> {
        m.indices.as_chunks::<3>().0.iter().map(|t| {
            let p = t.map(|i| m.positions[i as usize].map(|v| v as f64));
            let q = t.map(|i| m.uvs[i as usize].map(|v| v as f64));
            let (e, f) = (sub(p[1], p[0]), sub(p[2], p[0]));
            let ([a, b], [c, d]) = ([q[1][0] - q[0][0], q[1][1] - q[0][1]], [q[2][0] - q[0][0], q[2][1] - q[0][1]]);
            let det = a * d - b * c;
            let (u, v) = (mul(sub(mul(e, d), mul(f, b)), 1.0 / det), mul(sub(mul(f, a), mul(e, c)), 1.0 / det));
            ([len(u), len(v)], dot(u, v) / len(u) / len(v), len(cross(e, f)) / 2.0, mul(add(p[0], add(p[1], p[2])), 1.0 / 3.0), p)
        }).collect()
    }
    let tall = r#""a":{"op":"box","width":1,"height":2,"depth":1}"#;
    let rows = [
        ("creased", r#""a":{"op":"cylinder","radius":1,"height":0.7,"segments":6,"crease":30}"#.to_string()),
        ("tapered", format!(r#"{tall},"b":{{"op":"taper","of":"a","factor":0.5}}"#)),
        ("tapered a little", format!(r#"{tall},"b":{{"op":"taper","of":"a","factor":0.9}}"#)),
        ("bent", r#""a":{"op":"box","width":0.5,"height":3,"depth":0.3},"b":{"op":"bend","of":"a","angle":90}"#.into()),
        ("twisted", r#""a":{"op":"box","width":0.5,"height":2,"depth":0.5},"b":{"op":"twist","of":"a","angle":10}"#.into()),
        ("three-sided", r#""a":{"op":"extrude","path":{"points":[[0,0],[2,0],[0,0.6]]},"depth":1}"#.into()),
        ("faceted", r#""a":{"op":"polyhedron","shape":"icosahedron","radius":1,"crease":5}"#.into()),
        ("round", r#""a":{"op":"cylinder","radius":0.5,"height":1,"segments":48}"#.into()),
        ("scaled", r#""a":{"op":"box","width":1,"height":1,"depth":1},"b":{"op":"copy","of":"a","scale":[3,1,1],"rotation":[10,20,30]}"#.into()),
    ];
    let width = 0.03;
    for (name, nodes) in rows {
        let root = if nodes.contains(r#""b":"#) { "b" } else { "a" };
        let side = ms_model::build_kept(&format!(r#"{{"v":1,"root":"{root}","nodes":{{{nodes}}}}}"#)).unwrap().mesh;
        let m = ms_model::build_kept(&format!(r#"{{"v":1,"root":"r","nodes":{{{nodes},"r":{{"op":"bevel","of":"{root}","width":{width}}}}}}}"#)).unwrap().mesh;
        let (sides, all) = (laid(&side), laid(&m));
        let near = |at: D3, t: &[D3; 3]| {
            let n = unit(cross(sub(t[1], t[0]), sub(t[2], t[0])));
            dot(sub(at, t[0]), n).abs() < width * 1.5
        };
        let (mut area, mut off) = (0.0, 0.0);
        for (long, lean, a, at, _) in all {
            area += a;
            let fits = |s: &([f64; 2], f64, f64, D3, [D3; 3])| near(at, &s.4) && (0..2).all(|i| (0.5..2.0).contains(&(long[i] / s.0[i]))) && (lean - s.1).abs() < 0.5;
            if a > 1e-10 && !sides.iter().any(fits) {
                off += a;
            }
        }
        println!("{name}: {:.2}% off", off / area * 100.0);
        assert!(off / area < 0.01, "{name}: {:.1}% of it is out of shape", off / area * 100.0);
    }
}

/// Where a round side closes, its UVs start again. A bevel's must run up to that place from both sides.
#[test]
fn a_bevel_runs_up_to_a_seam() {
    let mut told = Vec::new();
    for n in [8, 12, 24, 33, 48, 96, 256, 1024] {
        let shapes = [
            ("cylinder", format!(r#"{{"op":"cylinder","radius":0.21,"height":0.26,"segments":[{n},1],"faces":{{"side":"wall"}}}}"#), ""),
            ("rows", format!(r#"{{"op":"cylinder","radius":0.21,"height":0.26,"segments":[{n},9],"faces":{{"side":"wall"}}}}"#), ""),
            ("cone", format!(r#"{{"op":"cylinder","radius":[0.12,0.21],"height":0.26,"segments":{n},"faces":{{"side":"wall"}}}}"#), ""),
            ("tube", format!(r#"{{"op":"tube","points":[[0,0,0],[0,0.3,0],[0.3,0.5,0]],"radius":0.1,"segments":[12,{}],"faces":{{"side":"wall"}}}}"#, n.min(256)), ""),
            ("turned", format!(r#"{{"op":"lathe","points":[[0,0],[0.2,0],[0.2,0.1],[0.12,0.3],[0,0.3]],"segments":{n},"part":"wall"}}"#), ""),
            ("hole", format!(r#"{{"op":"cylinder","radius":0.21,"height":1,"segments":{n},"faces":{{"side":"wall"}}}}"#), r#""w":{"op":"box","width":1,"height":0.3,"depth":1},"c":{"op":"subtract","from":"w","cut":["a"]},"#),
        ];
        for (name, a, more) in shapes {
            for how in [r#""width":0.02,"segments":1,"profile":0"#, r#""width":0.02,"segments":1"#, r#""width":0.02"#, r#""width":0.05,"segments":4"#] {
                let of = if more.is_empty() { "a" } else { "c" };
                let m = ms_model::build(&format!(r#"{{"v":1,"root":"r","nodes":{{"a":{a},{more}"r":{{"op":"bevel","of":"{of}",{how},"faces":{{"bevel":"rim"}}}}}}}}"#)).unwrap().mesh;
                let who = format!("{name} of {n}, {how}");
                assert_eq!(open_edges(&m.positions, &m.indices), 0, "{who}: open");
                let wide = |v: [f32; 3]| v.map(|v| v as f64);
                assert!(m.normals.iter().all(|v| (len(wide(*v)) - 1.0).abs() < 1e-3), "{who}: a normal of no length");
                for g in &m.groups {
                    for t in m.indices[g.start as usize..(g.start + g.count) as usize].as_chunks::<3>().0 {
                        let p = t.map(|i| wide(m.positions[i as usize]));
                        let plane = cross(sub(p[1], p[0]), sub(p[2], p[0]));
                        // Too thin to be seen, and which way it faces is only rounding.
                        if len(plane) < 1e-6 * (0..3).map(|k| len(sub(p[(k + 1) % 3], p[k]))).fold(0.0, f64::max) {
                            continue;
                        }
                        if t.iter().any(|i| dot(plane, wide(m.normals[*i as usize])) <= 0.0) {
                            told.push(format!("{who}: turned at {:?}", p[0]));
                        }
                        let u = t.map(|i| m.uvs[i as usize][0]);
                        let across = u.iter().copied().fold(f32::MIN, f32::max) - u.iter().copied().fold(f32::MAX, f32::min);
                        // Not the edges of the box round the hole. One step on a small lid is up to 0.46 of it.
                        if m.parts[g.part as usize] != "" && p[0][0].hypot(p[0][2]) < 0.45 && across > 0.5 {
                            told.push(format!("{who}: its picture runs back over {across} at {:?}", p[0]));
                        }
                    }
                }
            }
        }
    }
    assert!(told.is_empty(), "{} wrong, such as {:#?}", told.len(), &told[..told.len().min(12)]);
}

/// The walls of an inset are the size and the way round of the face they belong to, sunk or raised.
#[test]
fn an_inset_s_walls_carry_the_uvs_of_its_face() {
    // A bevel in the hollow at the foot of a wall is laid by one side of it, up to 0.7 as long.
    for (depth, more, most) in [(0.2, "", 0.1), (-0.2, "", 0.1), (-0.2, r#","z":{"op":"bevel","of":"r","width":0.03}"#, 0.5)] {
        let root = if more.is_empty() { "r" } else { "z" };
        let m = ms_model::build_kept(&format!(r#"{{"v":1,"root":"{root}","nodes":{{"a":{{"op":"box","width":1,"height":1,"depth":1}},"r":{{"op":"inset","of":"a","width":0.2,"depth":{depth}}}{more}}}}}"#)).unwrap().mesh;
        let (mut all, mut off, mut turned) = (0.0, 0.0, 0.0);
        for t in m.indices.as_chunks::<3>().0 {
            let p = t.map(|i| m.positions[i as usize].map(|v| v as f64));
            let q = t.map(|i| m.uvs[i as usize].map(|v| v as f64));
            let area = len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2.0;
            let laid = ((q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0])) / 2.0;
            all += area;
            // In metres on a unit box, and the right way round.
            off += if (laid.abs() / area - 1.0).abs() > most { area } else { 0.0 };
            turned += if laid < 0.0 { area } else { 0.0 };
        }
        println!("depth {depth}: {:.2}% off, {:.2}% turned", off / all * 100.0, turned / all * 100.0);
        assert!(off / all < 0.01 && turned / all < 0.001, "{depth}: {off} off and {turned} turned, of {all}");
    }
}

/// This has an edge whose faces turn back onto each other, where a bevel's arc has no middle.
#[test]
fn looks_are_numbers() {
    let text = r#"{"v":1,"root":"last","nodes":{"last":{"op":"bevel","width":0.0765231140238385,"segments":2,"profile":0.16,"edges":"convex","of":"root"},"s0":{"op":"torus","radius":0.75,"thickness":0.3,"segments":[6,16],"position":[0.24,0.37,-0.31],"scale":1.3},
        "s1":{"op":"lathe","points":[[0,-0.45],[0.5,-0.45],[0.2,0],[0.71,0.45],[0,0.45]],"segments":13,"position":[-0.25,0,-0.56],"rotation":[84,250,90]},"s2":{"op":"box","width":0.7,"height":0.88,"depth":0.79,"cornerRadius":0.08,"position":[0.12,-0.52,-0.29]},
        "j0":{"op":"copy","of":"s2","position":[-0.48,-0.25,0.23],"scale":1.31},"j1":{"op":"union","of":["s0","s1"],"position":[-0.18,0.08,0.15],"rotation":[90,90,270]},"j2":{"op":"subtract","from":"s2","cut":["j0"],"position":[0.08,-0.35,0.41],"rotation":[275,275,165],"mirror":"x"},"j3":{"op":"subtract","from":"j0","cut":["j2"],"position":[-0.44,0.36,0.31]},"root":{"op":"union","of":["j2","j3"]}}}"#;
    let m = made(text).unwrap().mesh;
    let far = m.uvs.iter().flatten().map(|v| if v.is_finite() { v.abs() } else { f32::MAX }).fold(0.0, f32::max);
    assert!(far < 100.0, "{far}");
    assert!(m.normals.iter().all(|n| (len(n.map(|v| v as f64)) - 1.0).abs() < 1e-4));
}

/// A name that only something with a size or count of 0 has is no mistake, and one that nothing has still is.
#[test]
fn a_slider_at_its_end_keeps_its_name() {
    let of = |nodes: &str| made(&format!(r#"{{"v":1,"root":"q","nodes":{{"a":{{"op":"box","width":1,"height":1,"depth":1,"part":"plate","faces":{{"top":"lid"}}}},{nodes}}}}}"#));
    let knob = |knob: &str, last: &str| format!(r#""p":{{{knob},"position":[0,0.6,0]}},"n":{{"op":"radial","of":"p","count":3}},"u":{{"op":"union","of":["a","n"]}},"q":{{{last}}}"#);
    let gone = [
        knob(r#""op":"box","width":0.2,"height":0,"depth":0.2,"part":"knob""#, r#""op":"bevel","of":"u","width":0.02,"on":["knob"]"#),
        knob(r#""op":"box","width":0.2,"height":0,"depth":0.2,"faces":{"top":"knob"}"#, r#""op":"displace","of":"u","amount":0.02,"size":0.3,"on":["knob"]"#),
        knob(r#""op":"cylinder","radius":0.1,"height":0.4,"scale":0,"part":"knob""#, r#""op":"bevel","of":"u","width":0.02,"between":["plate","knob"]"#),
        r#""r":{"op":"array","of":"a","count":0,"step":[2,0,0],"part":"knob"},"b":{"op":"box","width":1,"height":1,"depth":1},"u":{"op":"union","of":["b","r"]},"q":{"op":"shell","of":"u","thickness":0.1,"open":["knob"]}"#.into(),
        r#""i":{"op":"bevel","of":"a","width":0,"faces":{"bevel":"knob"}},"q":{"op":"displace","of":"i","amount":0.01,"size":0.2,"on":["knob"]}"#.into(),
        r#""i":{"op":"inset","of":"a","width":0.1,"depth":0,"on":["lid"],"faces":{"inset":"knob"}},"q":{"op":"bevel","of":"i","width":0.01,"on":["knob"]}"#.into(),
        r#""i":{"op":"subdivide","of":"a","levels":0,"part":"knob"},"q":{"op":"inset","of":"i","width":0.1,"depth":0.1,"on":["lid"]}"#.into(),
    ];
    for nodes in &gone[..6] {
        let b = of(nodes).unwrap();
        assert!(!b.mesh.indices.is_empty());
        assert!(b.notes.iter().any(|n| n.message.contains("names the part \"knob\", and nothing is left of it here")), "{nodes}: {:?}", b.notes);
    }
    assert!(of(&gone[6]).is_ok());
    assert!(of(&gone[0].replace(r#"["knob"]"#, r#"["knobs"]"#)).err().unwrap().contains("nothing inside has it"));
}

/// Triangles that lie the other way than they are lit, as a share of the area.
fn folded(m: &ms_model::Mesh) -> f64 {
    let (mut over, mut all) = (0.0, 0.0);
    let t = Tris::of(m);
    for ([a, b, c], lit) in t.at.iter().zip(&t.lit) {
        let n = cross(sub(*b, *a), sub(*c, *a));
        all += len(n);
        over += if dot(n, lit.iter().fold([0.0; 3], |s, v| add(s, *v))) < 0.0 { len(n) } else { 0.0 };
    }
    over / all
}

#[test]
fn noise_reaches_a_rim_without_flaps() {
    let shapes = [r#""op":"box","width":2,"height":1,"depth":2"#, r#""op":"cylinder","radius":1,"height":1,"segments":48"#, r#""op":"cone","radius":1,"height":1,"segments":48"#];
    for shape in shapes {
        for (kind, amount, size) in [("ridged", 0.05, 0.4), ("value", 0.1, 0.4), ("cellular", 0.12, 0.6)] {
            let b = made(&format!(r#"{{"v":1,"root":"t","nodes":{{"g":{{{shape}}},"t":{{"op":"displace","of":"g","noise":"{kind}","size":{size},"amount":{amount},"detail":0.05,"seed":3}}}}}}"#)).unwrap();
            assert!(folded(&b.mesh) < 5e-4, "{kind} on {shape}: {}", folded(&b.mesh));
        }
    }
}

/// Only the top moves, so its rim moves up and down in the planes of the sides, as smoothly as the top.
#[test]
fn a_slope_mask_ends_at_an_edge() {
    let b = made(r#"{"v":1,"root":"t","nodes":{"g":{"op":"box","width":10,"height":1,"depth":10},"t":{"op":"displace","of":"g","noise":"ridged","size":3,"amount":0.6,"slope":[0,40],"detail":0.2,"seed":3}}}"#).unwrap();
    let mut rim: Vec<(f64, f64)> = Vec::new();
    let mut moved = 0.0f64;
    for p in b.mesh.positions.iter().map(|p| p.map(|v| v as f64)) {
        assert!(p[0].abs() < 5.0 + 1e-6 && p[2].abs() < 5.0 + 1e-6, "{p:?} left its side");
        if (p[2] - 5.0).abs() < 1e-6 {
            rim.push((p[0], p[1]));
        }
        moved = moved.max((p[1] - 0.5).abs() * (p[1] > 0.0) as u8 as f64);
    }
    // The highest in each stretch of the front.
    let tops: Vec<f64> = (0..40).map(|i| rim.iter().filter(|p| (p.0 + 5.0 - 0.25 * (i as f64 + 0.5)).abs() < 0.2).map(|p| p.1).fold(f64::MIN, f64::max)).collect();
    assert!(moved > 0.2 && tops.iter().any(|t| (t - 0.5).abs() > 0.1), "{tops:?}");
    let rough = tops.windows(3).map(|w| (w[0] + w[2] - 2.0 * w[1]).abs()).fold(0.0, f64::max);
    assert!(rough < 0.3, "{rough}: {tops:?}");
}

/// Small recipes that took up to two minutes. In work and not in seconds, they end the same everywhere.
#[test]
fn many_edges_take_no_longer_than_the_budget() {
    let plate = |n: usize, last: &str| {
        let (wide, first) = (0.12 * n as f64 + 0.2, -0.06 * (n - 1) as f64);
        format!(
            r#"{{"v":1,"root":"q","nodes":{{"p":{{"op":"box","width":{wide},"height":0.05,"depth":{wide}}},"h":{{"op":"cylinder","radius":0.04,"height":1,"segments":24}},
            "r":{{"op":"array","of":"h","count":{n},"step":[0.12,0,0],"position":[{first},0,0]}},"g":{{"op":"array","of":"r","count":{n},"step":[0,0,0.12],"position":[0,0,{first}]}},{last}}}"#
        )
    };
    let cut = r#""op":"subtract","from":"p","cut":["g"]"#;
    let after = |how: &str| format!(r#""c":{{{cut}}},"q":{{{how},"of":"c"}}}}"#);
    let wear = |r: f64| format!(r#""q":{{{cut}}}}},"wear":{r}"#);
    let rock = r#"{"v":1,"root":"q","nodes":{"b":{"op":"sphere","radius":1,"segments":[96,64]},"a":{"op":"displace","of":"b","noise":"ridged","size":0.15,"amount":0.1,"detail":0.03},"q":{"op":"shell","of":"a","thickness":0.08}}}"#;
    let cases = [
        (true, plate(15, &after(r#""op":"inset","width":0.004,"depth":0.01,"facing":[0,1,0]"#))),
        (false, plate(30, &after(r#""op":"inset","width":0.004,"depth":0.01,"facing":[0,1,0]"#))),
        (false, plate(45, &after(r#""op":"shell","thickness":0.01"#))),
        (true, plate(30, &wear(0.0001))),
        (true, plate(45, &wear(0.02))),
        (false, rock.into()),
    ];
    for (i, (fits, text)) in cases.iter().enumerate() {
        let start = std::time::Instant::now();
        let said = made(text).map(|b| b.mesh.indices.len() / 3);
        let took = start.elapsed().as_secs_f64();
        println!("{i}: {took:.1} s, {}", said.as_ref().map_or_else(|e| e.clone(), |n| n.to_string()));
        assert!(said.is_ok() == *fits && said.err().is_none_or(|e| e.contains("counting the steps")), "{i}");
        // Of a slow machine, and without optimizing.
        assert!(took < 45.0, "{i} took {took} s");
    }
}

#[test]
fn a_smooth_lathe_has_its_flat_ends() {
    let of = |points: &str, more: &str| made(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{"op":"lathe","smooth":true,"points":{points},"segments":[32,6]{more}}}}}}}"#));
    let area = |b: &ms_model::Built, part: &str| {
        let t = Tris::of(&b.mesh);
        let at = b.mesh.parts.iter().position(|p| p == part).unwrap() as u32;
        let own: Vec<[D3; 3]> = b.mesh.groups.iter().filter(|g| g.part == at).flat_map(|g| t.at[g.start as usize / 3..(g.start + g.count) as usize / 3].to_vec()).collect();
        assert!(!own.is_empty());
        own.iter().map(|[a, b, c]| len(cross(sub(*b, *a), sub(*c, *a))) / 2.0).sum::<f64>()
    };
    let disc = |r: f64| 16.0 * r * r * (std::f64::consts::TAU / 32.0).sin();
    let bottle = "[[0,0],[0.35,0],[0.35,0],[0.4,0.08],[0.4,1.1],[0.15,1.45],[0.14,1.8],[0.14,1.8],[0,1.8]]";
    let b = of(bottle, r#","faces":{"top":"mouth","bottom":"foot","side":"glass"}"#).unwrap();
    assert!((area(&b, "mouth") - disc(0.14)).abs() < 1e-4 && (area(&b, "foot") - disc(0.35)).abs() < 1e-4);
    // Drawn from the top down.
    let b = of("[[0,1.8],[0.14,1.8],[0.14,1.8],[0.4,1.1],[0.35,0],[0.35,0],[0,0]]", r#","faces":{"top":"mouth","bottom":"foot"}"#).unwrap();
    assert!((area(&b, "mouth") - disc(0.14)).abs() < 1e-4 && (area(&b, "foot") - disc(0.35)).abs() < 1e-4);
    // One that rounds over to the axis has none there.
    let e = of("[[0,0],[0.35,0],[0.35,0],[0.4,1],[0,1.4]]", r#","faces":{"top":"mouth"}"#).err().unwrap();
    assert!(e.contains("no face \"top\"") && e.contains("bottom"), "{e}");
}

/// The length is that of what is left, and not of what was cut.
#[test]
fn a_bend_goes_from_end_to_end() {
    let m = made(
        r#"{"v":1,"root":"q","nodes":{"b":{"op":"box","width":0.2,"height":4,"depth":0.2},"k":{"op":"box","width":1,"height":2,"depth":1,"position":[0,1,0]},
        "c":{"op":"subtract","from":"b","cut":["k"]},"q":{"op":"bend","of":"c","angle":90}}}"#,
    )
    .unwrap()
    .mesh;
    let r = 2.0 / (std::f64::consts::PI / 2.0);
    let far = m.positions.iter().map(|p| p[0] as f64).fold(0.0, f64::max);
    assert!((far - r).abs() < 1e-3, "{far} and not {r}");
}
