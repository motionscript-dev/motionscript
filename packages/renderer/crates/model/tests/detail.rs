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
    bounds: Bounds,
}

impl Tris {
    fn of(m: &Mesh) -> Tris {
        let p = |i: u32| m.positions[i as usize].map(|v| v as f64);
        let at: Vec<[D3; 3]> = m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]).collect();
        let bounds = Bounds::of(at.iter().flatten());
        Tris { at, bounds }
    }

    fn volume(&self) -> f64 {
        self.at.iter().map(|[a, b, c]| dot(*a, cross(*b, *c)) / 6.0).sum()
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
    println!("{} | {per} | {} failed | {fins} fins in {finned}", RECIPES[f as usize], failed.len());
    failed.iter().take(12).for_each(|f| println!("  {f}"));
    assert!(failed.is_empty() && fins == 0);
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
        // Of what is far from the axis more changes.
        5 => {
            let (lo, hi) = (before.bounds.lo, before.bounds.hi);
            let far = (0..3).map(|k| lo[k].abs().max(hi[k].abs())).fold(0.0, f64::max);
            let short = (0..3).map(|k| hi[k] - lo[k]).fold(f64::MAX, f64::min);
            (-volume, volume * f64::max(1.5, field("angle").abs().to_radians() * far / short))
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
    // A wall much thinner than asked is said to be, and how thin.
    let thin = b.notes.iter().find_map(|n| n.message.split("down to ").nth(1)?.split(':').next()?.parse::<f64>().ok());
    let wall = thin.map_or(0.9 * field("thickness"), |t| t - 1e-3).min(0.9 * field("thickness")) - size * 1e-5;
    // Things side by side may lie in each other, and then `far` can be from the wrong one.
    let loose = text.contains(r#""root":{"op":"group""#);
    let inside = |t: &Tris, p: D3| winding(&t.at, p) > 0.5;
    for _ in 0..80 {
        let p = std::array::from_fn(|k| r.range(before.bounds.lo[k], before.bounds.hi[k]));
        let (was, is, far) = (inside(&before, p), inside(&after, p), distance(&before.at, p));
        let tiny = size * 1e-5;
        let wrong = match kind {
            1 => is != was && (far > field("depth").abs() * 1.01 + tiny || is == (field("depth") > 0.0) && far > tiny),
            // Within the wall and nowhere else.
            2 => far > tiny && (is && !was || was && !is && far < wall && !loose),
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
        let farthest = m.positions.iter().step_by(97).map(|p| distance(&level.at, p.map(|v| v as f64))).fold(0.0, f64::max);
        assert!(farthest <= l.error as f64 * 1.001 + 1e-6, "{farthest} but it says {}", l.error);
        assert!((level.volume() - full.volume()).abs() < 0.03 * full.volume());
    }
}

/// Highlights run on over the seams: next to no edge that is nearly flat has normals that differ much on its two sides.
/// What is left is where flat cuts really meet at an angle.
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
