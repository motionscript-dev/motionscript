//! Sculptures against what they must be: closed, without crossings, where the field says, and the same whether made at
//! once or edit by edit. `CASES` sets how many random ones there are of each kind, and `SEED` the first.

use ms_model::boolean::Limits;
use ms_model::cases::{Rng, SCULPTED, sculpted};
use ms_model::recipe::{Op, Recipe};
use ms_model::sculpt::{Kept, Sculpt, Sculpted, sculpt};
use std::collections::HashMap;

type D3 = [f64; 3];

fn sub(a: D3, b: D3) -> D3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: D3, b: D3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: D3, b: D3) -> D3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn var(name: &str, or: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(or)
}

fn read(text: &str) -> Sculpt {
    let mut r = Recipe::read(text).unwrap_or_else(|e| panic!("{e:?}\n{text}"));
    match r.steps.remove(0).op {
        Op::Sculpt(s) => *s,
        _ => panic!(),
    }
}

fn made(text: &str) -> Result<Sculpted, String> {
    sculpt(&read(text), &mut Kept::default(), &mut Limits::default())
}

struct Welded {
    points: Vec<D3>,
    tris: Vec<[u32; 3]>,
}

fn weld(s: &Sculpted) -> Welded {
    let mut of: HashMap<[u64; 3], u32> = HashMap::new();
    let mut points = Vec::new();
    let ids: Vec<u32> = s
        .source
        .positions
        .iter()
        .map(|p| {
            *of.entry(p.map(|v| (v + 0.0).to_bits())).or_insert_with(|| {
                points.push(*p);
                points.len() as u32 - 1
            })
        })
        .collect();
    let tris = s.source.indices.chunks_exact(3).map(|t| [ids[t[0] as usize], ids[t[1] as usize], ids[t[2] as usize]]).collect();
    Welded { points, tris }
}

/// Edges without a partner, and edges with more than one.
fn edges(w: &Welded) -> (usize, usize) {
    let mut n: HashMap<(u32, u32), i32> = HashMap::new();
    for t in &w.tris {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *n.entry((a, b)).or_default() += 1;
        }
    }
    let open = n.iter().filter(|((a, b), k)| n.get(&(*b, *a)) != Some(k)).count();
    (open, n.values().filter(|k| **k > 1).count())
}

/// Pairs of triangles that go through each other.
fn crossings(w: &Welded, size: f64) -> Vec<(usize, usize)> {
    let mut cells: HashMap<[i32; 3], Vec<u32>> = HashMap::new();
    for (i, t) in w.tris.iter().enumerate() {
        let p = t.map(|v| w.points[v as usize]);
        let lo: [i32; 3] = std::array::from_fn(|k| (p.iter().map(|p| p[k]).fold(f64::MAX, f64::min) / size).floor() as i32);
        let hi: [i32; 3] = std::array::from_fn(|k| (p.iter().map(|p| p[k]).fold(f64::MIN, f64::max) / size).floor() as i32);
        for x in lo[0]..=hi[0] {
            for y in lo[1]..=hi[1] {
                for z in lo[2]..=hi[2] {
                    cells.entry([x, y, z]).or_default().push(i as u32);
                }
            }
        }
    }
    let side = |a: D3, b: D3, c: D3, p: D3| -> f64 {
        let n = cross(sub(b, a), sub(c, a));
        let v = dot(n, sub(p, a));
        let most = dot(n, n).sqrt() * dot(sub(p, a), sub(p, a)).sqrt();
        if v.abs() <= 1e-9 * most.max(size * size * size * 1e-9) { 0.0 } else { v.signum() }
    };
    let through = |p: D3, q: D3, t: [D3; 3]| -> bool {
        let (a, b) = (side(t[0], t[1], t[2], p), side(t[0], t[1], t[2], q));
        if a * b >= 0.0 {
            return false;
        }
        let s: [f64; 3] = std::array::from_fn(|k| side(p, q, t[k], t[(k + 1) % 3]));
        s[0] != 0.0 && s[0] == s[1] && s[1] == s[2]
    };
    let mut out = Vec::new();
    for list in cells.values() {
        for (n, &i) in list.iter().enumerate() {
            for &j in &list[..n] {
                let (a, b) = (w.tris[i as usize], w.tris[j as usize]);
                let shared = a.iter().filter(|v| b.contains(v)).count();
                if shared >= 2 {
                    continue;
                }
                let (p, q) = (a.map(|v| w.points[v as usize]), b.map(|v| w.points[v as usize]));
                let hit = (0..3).any(|k| {
                    let e = (a[k], a[(k + 1) % 3]);
                    !b.contains(&e.0) && !b.contains(&e.1) && through(p[k], p[(k + 1) % 3], q)
                }) || (0..3).any(|k| {
                    let e = (b[k], b[(k + 1) % 3]);
                    !a.contains(&e.0) && !a.contains(&e.1) && through(q[k], q[(k + 1) % 3], p)
                });
                if hit {
                    out.push((i as usize, j as usize));
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn volume(w: &Welded) -> f64 {
    w.tris.iter().map(|t| t.map(|v| w.points[v as usize])).map(|[a, b, c]| dot(a, cross(b, c)) / 6.0).sum()
}

/// How many triangles each of its pieces has, the largest first.
fn pieces(w: &Welded) -> Vec<usize> {
    let mut to: Vec<u32> = (0..w.points.len() as u32).collect();
    fn root(to: &mut [u32], mut v: u32) -> u32 {
        while to[v as usize] != v {
            to[v as usize] = to[to[v as usize] as usize];
            v = to[v as usize];
        }
        v
    }
    for t in &w.tris {
        let r = t.map(|v| root(&mut to, v));
        (to[r[1] as usize], to[r[2] as usize]) = (r[0], r[0]);
        let r = t.map(|v| root(&mut to, v));
        r.iter().for_each(|v| to[*v as usize] = r[0]);
    }
    let mut n: HashMap<u32, usize> = HashMap::new();
    w.tris.iter().for_each(|t| *n.entry(root(&mut to, t[0])).or_default() += 1);
    let mut n: Vec<usize> = n.into_values().collect();
    n.sort_by(|a, b| b.cmp(a));
    n
}

/// Kind and seed of those that found a mistake.
const ONCE_WRONG: [(usize, u64); 1] = [(0, 50034)];

#[test]
fn random_sculptures_are_closed_and_cross_nowhere() {
    let (cases, seed) = (var("CASES", 12), var("SEED", 1));
    let mut bad = 0;
    for (kind, name) in SCULPTED.iter().enumerate().filter(|k| var("KIND", k.0 as u64) == k.0 as u64) {
        let (mut refused, mut open, mut double, mut crossed, mut empty, mut tris) = (0, 0, 0, 0, 0, 0);
        for s in (seed..seed + cases).chain(ONCE_WRONG.iter().filter(|o| o.0 == kind).map(|o| o.1)) {
            let detail = [0.02, 0.03, 0.05][s as usize % 3];
            let text = sculpted(kind, s, 2 + (s % 9) as u32, detail);
            let m = match made(&text) {
                Ok(m) => m,
                Err(e) => {
                    refused += 1;
                    if var("SAY", 0) == 1 {
                        println!("{name} {s}: {e}");
                    }
                    continue;
                }
            };
            let w = weld(&m);
            tris += w.tris.len();
            empty += w.tris.is_empty() as usize;
            let (o, d) = edges(&w);
            let c = crossings(&w, detail * 2.0);
            open += (o > 0) as usize;
            double += (d > 0) as usize;
            crossed += (!c.is_empty()) as usize;
            if o > 0 || !c.is_empty() {
                bad += 1;
                if bad < 6 && var("SAY", 0) == 2 {
                    let mut n: HashMap<(u32, u32), i32> = HashMap::new();
                    w.tris.iter().flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]).for_each(|e| *n.entry(e).or_default() += 1);
                    for ((a, b), k) in n.iter().filter(|((a, b), k)| n.get(&(*b, *a)) != Some(k)).take(12) {
                        println!("  {:?} -> {:?} {k}", w.points[*a as usize].map(|v| v / detail - 0.5), w.points[*b as usize].map(|v| v / detail - 0.5));
                    }
                }
                if bad < 6 {
                    println!("{name} {s}: {o} open, {} crossings, first {:?}\n{text}", c.len(), c.first().map(|c| [c.0, c.1].map(|t| w.tris[t].map(|v| w.points[v as usize]))));
                }
            }
        }
        println!("{name}: {cases} made, {refused} refused, {empty} empty, {open} open, {crossed} crossed, {double} with an edge used twice, {} triangles each", tris / cases as usize);
    }
    assert_eq!(bad, 0);
}

fn same(a: &Sculpted, b: &Sculpted) -> bool {
    let bits = |s: &Sculpted| -> Vec<u64> {
        let s = &s.source;
        s.positions.iter().chain(&s.normals).flatten().chain(s.uvs.iter().flatten()).map(|v| v.to_bits()).collect()
    };
    a.source.indices == b.source.indices && a.source.faces == b.source.faces && bits(a) == bits(b)
}

#[test]
fn a_small_edit_gives_the_mesh_of_a_whole_build() {
    let (mut made_, mut used) = (0, 0);
    for seed in var("SEED", 1)..var("SEED", 1) + var("CASES", 12) {
        for kind in 0..SCULPTED.len() {
            let mut kept = Kept::new(1 << 30);
            // The same edits, one more each time, and then one less.
            for count in [3, 4, 5, 4, 5] {
                let s = read(&sculpted(kind, seed, count, 0.03));
                let near = sculpt(&s, &mut kept, &mut Limits::default());
                let whole = sculpt(&s, &mut Kept::default(), &mut Limits::default());
                match (near, whole) {
                    (Ok(a), Ok(b)) => assert!(same(&a, &b), "{} {seed} {count}", SCULPTED[kind]),
                    (Err(a), Err(b)) => assert_eq!(a, b),
                    _ => panic!("{} {seed} {count}: one of them fails", SCULPTED[kind]),
                }
                made_ += kept.made;
                used += kept.used;
            }
        }
    }
    println!("{made_} blocks made of {used}");
    assert!(made_ * 3 < used * 2);
}

#[test]
fn an_edit_gives_the_same_mesh_where_the_budget_ends_too() {
    let (mut coarser, mut all) = (0, 0);
    for seed in 1..1 + var("CASES", 6) {
        let mut r = Rng::new(seed);
        let mut near = || r.unit() - 0.5;
        let strokes: Vec<String> = (0..60)
            .map(|_| {
                let (x, y) = (near(), near());
                format!(r#"{{"op":"inflate","points":[[{x},{y},0],[{},{y},0],[{},{},0]],"radius":0.1,"amount":0.01,"onto":"front"}}"#, x - 0.2, x + 0.1, y + 0.1)
            })
            .collect();
        let text = |noises: u64| {
            let noises: String = (0..noises).map(|k| format!(r#",{{"op":"noise","seed":{k},"size":0.3,"octaves":4,"amount":0.003}}"#)).collect();
            format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt","edits":[{{"op":"sphere","radius":1}},{}{noises}]}}}}}}"#, strokes.join(","))
        };
        let mut kept = Kept::new(1 << 30);
        for noises in [0, 1, 2, 3, 2, 4, 5, 3, 6] {
            let s = read(&text(noises));
            // Enough for a coarse one.
            let few = || Limits { work: 50_000_000, ..Limits::default() };
            let (mut a, mut b) = (few(), few());
            all += 1;
            match (sculpt(&s, &mut kept, &mut a), sculpt(&s, &mut Kept::default(), &mut b)) {
                (Ok(near), Ok(whole)) => {
                    assert!(same(&near, &whole), "{seed} {noises}");
                    assert_eq!(near.notes, whole.notes);
                    coarser += near.notes.iter().any(|n| n.contains("too much work")) as usize;
                }
                (Err(near), Err(whole)) => assert_eq!(near, whole),
                _ => panic!("{seed} {noises}: one of them fails"),
            }
            assert_eq!((a.work, a.room), (b.work, b.room));
        }
    }
    println!("{coarser} of {all} are coarser");
    assert!(coarser * 5 > all && coarser * 5 < all * 4, "it says little about where it ends");
}

#[test]
fn an_edit_in_a_group_makes_only_what_is_near_again() {
    let head = |x: f64, group: bool| {
        let bumps: String = (0..30).map(|i| format!(r#"{{"op":"inflate","position":[{},{},0.2],"radius":0.3,"amount":0.05}},"#, (i as f64 * 0.7) % 1.8 - 0.9, (i as f64 * 0.37) % 1.8 - 0.9)).collect();
        let edits = format!(r#"{{"op":"sphere","radius":1}},{bumps}{{"op":"sphere","radius":0.03,"position":[{x},0,1]}}"#);
        read(&figure(0.03, &if group { format!(r#"{{"op":"group","edits":[{{"op":"group","position":[0,0.1,0],"edits":[{edits}]}}]}}"#) } else { edits }))
    };
    for group in [false, true] {
        let mut kept = Kept::new(1 << 30);
        sculpt(&head(0.0, group), &mut kept, &mut Limits::default()).unwrap();
        let near = sculpt(&head(0.01, group), &mut kept, &mut Limits::default()).unwrap();
        assert!(same(&near, &sculpt(&head(0.01, group), &mut Kept::default(), &mut Limits::default()).unwrap()));
        assert!(kept.made * 8 < kept.used, "{group}: {} of {} blocks", kept.made, kept.used);
    }
}

fn figure(detail: f64, edits: &str) -> String {
    format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt","detail":{detail},"edits":[{edits}]}}}}}}"#)
}

/// Closed, without crossings, and of that volume.
fn is_solid(text: &str, wanted: f64, within: f64) {
    let m = made(text).unwrap_or_else(|e| panic!("{e}\n{text}"));
    let w = weld(&m);
    let (open, _) = edges(&w);
    assert_eq!((open, crossings(&w, 0.1).len()), (0, 0), "{text}");
    let v = volume(&w);
    assert!((v - wanted).abs() <= within * wanted, "{v}, not {wanted}\n{text}");
}

#[test]
fn forms_have_their_volume() {
    let pi = std::f64::consts::PI;
    for (edits, wanted, within) in [
        (r#"{"op":"sphere","radius":0.5}"#, pi / 6.0, 0.005),
        (r#"{"op":"sphere","radius":[0.5,0.2,0.3]}"#, 4.0 / 3.0 * pi * 0.03, 0.01),
        (r#"{"op":"box","width":1,"height":0.8,"depth":0.6}"#, 0.48, 1e-3),
        (r#"{"op":"box","width":0.973,"height":0.817,"depth":0.611,"rotation":[11,23,37]}"#, 0.973 * 0.817 * 0.611, 1e-3),
        (r#"{"op":"cylinder","radius":0.4,"height":0.9}"#, pi * 0.16 * 0.9, 0.005),
        (r#"{"op":"cylinder","radius":[0,0.4],"height":0.9}"#, pi * 0.16 * 0.3, 0.005),
        (r#"{"op":"torus","radius":0.4,"thickness":0.1}"#, 2.0 * pi * pi * 0.4 * 0.01, 0.03),
        (r#"{"op":"capsule","radius":0.2,"height":0.6}"#, pi * 0.04 * 0.6 + 4.0 / 3.0 * pi * 0.008, 0.02),
        (r#"{"op":"extrude","path":{"rect":[0.5,0.7]},"depth":0.3}"#, 0.105, 1e-3),
        // A sheet of a tenth of a triangle, and forms that touch along a side, an edge and at a point.
        (r#"{"op":"box","width":1,"height":0.002,"depth":0.6}"#, 0.0012, 0.02),
        (r#"{"op":"box","width":0.4,"height":0.4,"depth":0.4},{"op":"box","width":0.4,"height":0.4,"depth":0.4,"position":[0.4,0,0],"blend":0}"#, 0.128, 1e-3),
        (r#"{"op":"box","width":0.4,"height":0.4,"depth":0.4},{"op":"box","width":0.4,"height":0.4,"depth":0.4,"position":[0.4,0.4,0],"blend":0}"#, 0.128, 0.01),
        (r#"{"op":"box","width":0.4,"height":0.4,"depth":0.4},{"op":"box","width":0.4,"height":0.4,"depth":0.4,"position":[0.4,0.4,0.4],"blend":0}"#, 0.128, 0.01),
        (r#"{"op":"box","width":0.4,"height":0.4,"depth":0.4},{"op":"box","width":0.4,"height":0.4,"depth":0.4}"#, 0.064, 1e-3),
        // Cut right through, and by what has the same side.
        (r#"{"op":"box","width":1,"height":1,"depth":1},{"op":"box","mode":"carve","width":0.5,"height":2,"depth":0.5}"#, 0.75, 1e-3),
        (r#"{"op":"box","width":1,"height":1,"depth":1},{"op":"box","mode":"carve","width":0.5,"height":0.5,"depth":0.5,"position":[0.25,0.25,0.25]}"#, 0.875, 1e-3),
        (r#"{"op":"box","width":1,"height":1,"depth":1},{"op":"box","mode":"keep","width":0.5,"height":0.5,"depth":3}"#, 0.25, 1e-3),
    ] {
        is_solid(&figure(0.04, edits), wanted, within);
    }
}

#[test]
fn a_blend_adds_no_more_than_its_fillet() {
    // Two lengths, as the ends have more to them.
    let of = |blend: f64, long: f64| {
        let text = figure(0.02, &format!(r#"{{"op":"box","width":2,"height":0.4,"depth":{long}}},{{"op":"box","width":0.4,"height":1,"depth":{long},"position":[0,0.5,0],"blend":{blend}}}"#));
        volume(&weld(&made(&text).unwrap()))
    };
    // A quarter circle takes (1 - pi / 4) of its square, on both sides.
    for r in [0.05, 0.1, 0.2] {
        let (more, wanted) = (of(r, 2.0) - of(r, 1.0) - of(0.0, 2.0) + of(0.0, 1.0), 2.0 * (1.0 - std::f64::consts::PI / 4.0) * r * r);
        assert!((more / wanted - 1.0).abs() < 0.2, "{more} for {r}, not {wanted}");
    }
    // Where one goes on straight from the other, there is no corner to fill.
    let rod = |blend: f64| {
        let text = figure(0.02, &format!(r#"{{"op":"capsule","radius":0.2,"height":0.6}},{{"op":"capsule","radius":0.2,"height":0.6,"position":[0,0.5,0],"blend":{blend}}}"#));
        volume(&weld(&made(&text).unwrap()))
    };
    assert!((rod(0.2) / rod(0.0) - 1.0).abs() < 0.01, "{} and {}", rod(0.2), rod(0.0));
}

#[test]
fn nothing_is_left_or_there_never_was_anything() {
    let empty = |edits: &str| assert!(made(&figure(0.05, edits)).unwrap().source.indices.is_empty(), "{edits}");
    empty("");
    empty(r#"{"op":"sphere","radius":0}"#);
    empty(r#"{"op":"box","width":1,"height":0,"depth":1}"#);
    empty(r#"{"op":"sphere","radius":0.3},{"op":"sphere","radius":0.5,"mode":"carve"}"#);
    empty(r#"{"op":"sphere","radius":0.3,"mode":"carve"}"#);
    empty(r#"{"op":"sphere","radius":0.3},{"op":"sphere","radius":0.3,"position":[2,0,0],"mode":"keep"}"#);
    empty(r#"{"op":"group","edits":[]}"#);
    let one = made(&figure(0.05, r#"{"op":"sphere","radius":0.3}"#)).unwrap();
    let two = made(&figure(0.05, r#"{"op":"sphere","radius":0.3},{"op":"tube","points":[[0,0,0],[1,0,0]],"radius":0}"#)).unwrap();
    assert!(same(&one, &two), "what has no size changes nothing");
}

#[test]
fn what_cannot_be_read_says_where() {
    for (edits, wanted) in [
        (r#"{"op":"sphere","radius":1e300}"#, "radius"),
        (r#"{"op":"sphere","radius":-1}"#, "radius"),
        (r#"{"op":"sphere","radius":null}"#, "radius"),
        (r#"{"op":"ball","radius":1}"#, "`sphere`"),
        (r#"{"op":"sphere","radius":1,"colour":"red"}"#, "colour"),
        (r#"{"op":"tube","points":[[0,0,0]],"radius":1}"#, "points"),
        (r#"{"op":"tube","points":[[0,0,0],[1,0,0]],"radius":[1,2,3]}"#, "radius"),
        (r#"{"op":"sphere","radius":1},{"op":"crease","name":"mouth","radius":0.1,"depth":0.1}"#, "edit 2 `mouth`"),
        (r#"{"op":"sphere","radius":1},{"op":"stamp","width":1,"height":1,"depth":0.1,"picture":["12","1"]}"#, "picture"),
        (r#"{"op":"group","name":"head","edits":[{"op":"sphere","name":"skull"}]}"#, "skull"),
        (r#"{"op":"paint","position":[0,0,0],"radius":1}"#, "part"),
    ] {
        let e = Recipe::read(&figure(0.05, edits)).err().unwrap_or_else(|| panic!("{edits} is fine"));
        println!("{}", e.iter().map(|i| i.message.clone()).collect::<Vec<_>>().join(" / "));
        assert!(e.iter().any(|i| i.message.contains(wanted)), "{edits}: {e:?}");
    }
    for (edits, wanted) in [
        (r#"{"op":"inflate","amount":0.1}"#, "nothing to work on"),
        (r#"{"op":"sphere","radius":1},{"op":"sphere","name":"nose","radius":0.1,"position":[3,0,0],"onto":"front"}"#, "`nose`"),
        (r#"{"op":"sphere","radius":1},{"op":"groove","name":"cut","points":[[8,0,0],[9,0,0]],"radius":0.1,"depth":0.1}"#, "`cut`"),
    ] {
        let e = made(&figure(0.05, edits)).err().unwrap_or_else(|| panic!("{edits} is fine"));
        assert!(e.contains(wanted), "{edits}: {e}");
    }
}

/// Whatever is asked ends soon, in a mesh or in words.
#[test]
fn too_much_is_told_in_time() {
    let from = std::time::Instant::now();
    let ball = r#"{"op":"sphere","radius":1}"#;
    let mut r = Rng::new(1);
    let mut lines = |n: u32| -> String {
        let mut line = |_| {
            let (x, y) = (r.unit() - 0.5, r.unit() - 0.5);
            format!(r#",{{"op":"crease","points":[[{x},{y},0],[{},{y},0],[{},{},0]],"radius":0.03,"depth":0.01,"onto":"front"}}"#, x + 0.1, x + 0.1, y + 0.1)
        };
        (0..n).map(&mut line).collect()
    };
    let mut r = Rng::new(2);
    let mut stamp = |_| {
        let rows: Vec<String> = (0..48).map(|_| format!("[{}]", (0..48).map(|_| format!("{:.2}", r.unit())).collect::<Vec<_>>().join(","))).collect();
        format!(r#",{{"op":"stamp","position":[{},{},0],"width":1.2,"height":1.2,"depth":0.04,"onto":"front","picture":[{}]}}"#, r.unit() - 0.5, r.unit() - 0.5, rows.join(","))
    };
    let stamps: String = (0..60).map(&mut stamp).collect();
    let mut bump = |_| {
        let p = [r.unit(), r.unit(), r.unit()].map(|v| v - 0.5);
        let far = dot(p, p).sqrt() * r.range(0.9, 1.1);
        format!(r#",{{"op":"inflate","position":[{},{},{}],"radius":0.03,"amount":0.01}}"#, p[0] / far, p[1] / far, p[2] / far)
    };
    let bumps: String = (0..19_000).map(&mut bump).collect();
    let mut spheres = |n: u32| {
        let mut sphere = |_| {
            let p = [r.unit(), r.unit(), r.unit()].map(|v| v - 0.5);
            let far = dot(p, p).sqrt();
            format!(r#"{{"op":"sphere","radius":0.05,"position":[{},{},{}]}}"#, p[0] / far, p[1] / far, p[2] / far)
        };
        (0..n).map(&mut sphere).collect::<Vec<_>>().join(",")
    };
    for (detail, edits) in [
        (0.0, ball.to_string() + &stamps),
        (0.0, ball.to_string() + &bumps),
        (1e-6, r#"{"op":"sphere","radius":1}"#.to_string()),
        (1e-3, r#"{"op":"sphere","radius":1000000}"#.into()),
        (0.004, r#"{"op":"box","width":3,"height":3,"depth":3}"#.into()),
        (0.01, vec![r#"{"op":"sphere","radius":1,"position":[0.01,0,0],"blend":0.5}"#; 4000].join(",")),
        (0.02, vec![r#"{"op":"sphere","radius":1},{"op":"noise","size":0.0001,"amount":0.5,"octaves":8}"#; 200].join(",")),
        (0.02, r#"{"op":"sphere","radius":1},"#.to_string() + &vec![r#"{"op":"pull","position":[0,0,0],"radius":2,"by":[1,0,0]}"#; 500].join(",")),
        (0.02, r#"{"op":"sphere","radius":1},"#.to_string() + &vec![r#"{"op":"groove","points":[[-0.8,0,0],[0,0.8,0],[0.8,0,0]],"onto":"front","radius":0.5,"depth":0.01}"#; 500].join(",")),
        (0.0, ball.to_string() + &lines(2000)),
        (0.0, ball.to_string() + &lines(19_000)),
        (0.0, spheres(8000)),
        (0.0, spheres(20_000)),
        (0.0, ball.to_string() + r#",{"op":"pull","position":[0,1,0],"radius":0.5,"by":[0,2,0]}"#),
        (0.0, ball.to_string() + &(0..700).map(|i| format!(r#",{{"op":"noise","seed":{i},"octaves":8,"size":0.5,"amount":0.001}}"#)).collect::<String>()),
    ] {
        let t = std::time::Instant::now();
        let text = figure(detail, &edits);
        let m = made(&if detail > 0.0 { text } else { text.replace(r#""detail":0,"#, "") });
        assert!(m.as_ref().is_ok_and(|m| m.notes.len() < 12) || m.is_err());
        println!("{detail} {}: {:?} in {:?}", &edits[..60.min(edits.len())], m.map(|m| m.source.indices.len() / 3), t.elapsed());
        // Some three times what it takes on a machine with nothing else to do.
        assert!(t.elapsed().as_secs() < 10, "{}", &edits[..200.min(edits.len())]);
    }
    println!("{:?}", from.elapsed());
}

#[test]
fn laid_on_the_nearest_place_it_follows_the_surface() {
    // Drawn far from it, and still half in it all the way round.
    let text = figure(0.02, r#"{"op":"sphere","radius":[0.5,0.3,0.4]},{"op":"tube","points":[[0.9,0,0],[0,0,0.9],[-0.9,0,0],[0,0,-0.9]],"closed":true,"radius":0.03,"onto":"nearest","blend":0,"part":"belt"}"#);
    let m = made(&text).unwrap();
    let belt = m.parts.iter().position(|p| p.as_deref() == Some("belt")).unwrap() as u16;
    let (run, end) = m.source.faces.iter().enumerate().find(|f| f.1.1 == belt).map(|(i, f)| (f.0 as usize, m.source.faces.get(i + 1).map_or(m.source.indices.len() / 3, |n| n.0 as usize))).unwrap();
    let mut around = [false; 36];
    for i in &m.source.indices[3 * run..3 * end] {
        let p = m.source.positions[*i as usize];
        assert!(p[1].abs() < 0.035, "{p:?}");
        let out = ((p[0] / 0.5).powi(2) + (p[2] / 0.4).powi(2) + (p[1] / 0.3).powi(2)).sqrt();
        assert!((0.99..1.1).contains(&out), "{p:?} is {out} out");
        around[((p[2].atan2(p[0]).to_degrees() + 180.0) / 10.0) as usize % 36] = true;
    }
    assert_eq!(around, [true; 36]);
}

#[test]
fn a_line_that_gets_narrower_runs_out() {
    let top = |x: f64| {
        let m = made(&figure(0.02, r#"{"op":"box","width":2,"height":0.4,"depth":1},{"op":"inflate","points":[[-0.8,0.2,0],[0.8,0.2,0]],"radius":[0.2,0],"amount":0.1}"#)).unwrap();
        let near = m.source.positions.iter().filter(|p| (p[0] - x).abs() < 0.02 && p[2].abs() < 0.02);
        near.map(|p| p[1]).fold(0.0, f64::max) - 0.2
    };
    let [a, b, c] = [-0.7, 0.0, 0.7].map(top);
    assert!((a - 0.067).abs() < 0.005 && (b / a - 0.54).abs() < 0.04 && c < 0.012, "{a} {b} {c}");
}

#[test]
fn noise_follows_its_line_and_both_sides_are_alike() {
    let of = |points: &str| {
        let text = r#"{"v":1,"root":"s","nodes":{"s":{"op":"sculpt","symmetry":"x","detail":0.02,"edits":[{"op":"box","width":2,"height":0.4,"depth":2},{"op":"noise","points":POINTS,"radius":[0.9,0.9],"size":[0.12,3],"amount":0.06,"octaves":1}]}}}"#;
        made(&text.replace("POINTS", points)).unwrap().source.positions
    };
    let height = |m: &Vec<D3>, x: f64, z: f64| m.iter().filter(|p| (p[0] - x).abs() < 0.015 && (p[2] - z).abs() < 0.015).map(|p| p[1]).fold(0.0, f64::max);
    let rough = |m: &Vec<D3>, at: &dyn Fn(f64) -> (f64, f64)| {
        let h: Vec<f64> = (0..12).map(|i| at(i as f64 * 0.04)).map(|(x, z)| height(m, x, z)).collect();
        h.iter().fold(0.0, |a, b| b.max(a)) - h.iter().fold(9.0, |a, b| b.min(a))
    };
    let m = of("[[0.5,0.2,-1],[0.5,0.2,1]]");
    let (along, across) = (rough(&m, &|v| (0.5, v - 0.2)), rough(&m, &|v| (0.3 + v, 0.0)));
    assert!(across > 0.03 && along < 0.3 * across, "{along} along, {across} across");
    for (x, z) in [(0.3, 0.1), (0.5, -0.2), (0.62, 0.3)] {
        assert!((height(&m, x, z) - height(&m, -x, z)).abs() < 0.004, "at {x} {z}");
    }
}

#[test]
fn parts_meet_in_a_line_without_teeth() {
    let m = made(&figure(0.03, r#"{"op":"sphere","radius":0.5,"part":"a"},{"op":"sphere","radius":0.3,"position":[0.5,0,0],"blend":0,"part":"b"}"#)).unwrap();
    // The seam is a circle at the x where both spheres are.
    let seam = (0.25 - 0.09 + 0.25) / 1.0;
    for (n, f) in m.source.faces.iter().enumerate() {
        let end = m.source.faces.get(n + 1).map_or(m.source.indices.len() / 3, |f| f.0 as usize);
        let is_a = m.parts[f.1 as usize].as_deref() == Some("a");
        for i in &m.source.indices[3 * f.0 as usize..3 * end] {
            let x = m.source.positions[*i as usize][0];
            assert!(if is_a { x < seam + 0.004 } else { x > seam - 0.004 }, "{is_a} at {x}, past {seam}");
        }
    }
}

/// A painted spot on coarse triangles, where they lie across its edge.
#[test]
fn paint_ends_at_its_edge() {
    let m = made(&figure(0.08, r#"{"op":"sphere","radius":1},{"op":"paint","position":[0,0.3,0.95],"radius":0.4,"part":"red"}"#)).unwrap();
    let off = |p: D3| ms_solid::math::len(sub(p, [0.0, 0.3, 0.95])) - 0.4;
    let mut red = 0;
    for (n, f) in m.source.faces.iter().enumerate() {
        let end = m.source.faces.get(n + 1).map_or(m.source.indices.len() / 3, |f| f.0 as usize);
        let is_red = m.parts[f.1 as usize].is_some();
        red += is_red as usize * (end - f.0 as usize);
        for i in &m.source.indices[3 * f.0 as usize..3 * end] {
            let d = off(m.source.positions[*i as usize]);
            assert!(if is_red { d < 0.01 } else { d > -0.01 }, "{is_red}: {d}");
        }
    }
    assert!(red > 50, "{red}");
}

/// All work on the surface is made of triangles that suit its size, and not only lines cut into it.
#[test]
fn small_work_gets_small_triangles() {
    let base = r#"{"op":"sphere","radius":0.5}"#;
    for (work, most) in [
        (r#"{"op":"inflate","amount":0.01,"#, 0.45),
        (r#"{"op":"pull","by":[0,0,0.01],"#, 0.45),
        (r#"{"op":"pinch","amount":0.4,"#, 0.45),
        (r#"{"op":"inflate","amount":0.002,"soft":0.5,"#, 0.45),
        (r#"{"op":"crease","depth":0.01,"#, 0.45),
        (r#"{"op":"groove","depth":0.004,"#, 0.6),
    ] {
        for radius in [0.02, 0.04] {
            let m = made(&figure(0.03, &format!(r#"{base},{work}"points":[[-0.15,0,0],[0.15,0,0]],"onto":"front","radius":{radius}}}"#))).unwrap();
            let p = &m.source.positions;
            let mut long: Vec<f64> = (m.source.indices.chunks_exact(3).flat_map(|t| (0..3).map(|k| [p[t[k] as usize], p[t[(k + 1) % 3] as usize]]).collect::<Vec<_>>()))
                .filter(|[a, _]| a[0].abs() < 0.1 && a[1].abs() < radius / 2.0 && a[2] > 0.0)
                .map(|[a, b]| ms_solid::math::len(sub(a, b)))
                .collect();
            long.sort_by(f64::total_cmp);
            let middle = long[long.len() / 2];
            assert!(middle < most * radius, "{work} {radius}: {middle}");
        }
    }
}

fn area(m: &Sculpted) -> f64 {
    let p = |i: u32| m.source.positions[i as usize];
    m.source.indices.chunks_exact(3).map(|t| ms_solid::math::len(ms_solid::math::cross(sub(p(t[1]), p(t[0])), sub(p(t[2]), p(t[0])))) / 2.0).sum()
}

/// Whatever is there gets less of it: an edge, lumps, a line, a seam, also one inside a group.
#[test]
fn a_smoothing_calms_anything() {
    let ball = r#"{"op":"sphere","radius":1}"#;
    let seam = r#"{"op":"sphere","radius":1},{"op":"sphere","radius":0.5,"position":[1,0,0],"blend":0}"#;
    for (what, by) in [
        (r#"{"op":"box","width":1,"height":1,"depth":1}"#.to_string(), 0.05),
        (format!(r#"{ball},{{"op":"noise","size":0.15,"amount":0.05}}"#), 0.3),
        (format!(r#"{ball},{{"op":"crease","points":[[-0.5,0,1],[0.5,0,1]],"radius":0.15,"depth":0.1,"onto":"front"}}"#), 0.05),
        (format!(r#"{ball},{{"op":"inflate","position":[0,0,1],"radius":0.2,"amount":0.08}}"#), 0.05),
        (seam.to_string(), 0.05),
        (format!(r#"{{"op":"group","edits":[{seam}]}}"#), 0.05),
        (format!(r#"{ball},{{"op":"box","width":3,"height":1,"depth":3,"position":[0,1,0],"mode":"carve","blend":0}}"#), 0.05),
    ] {
        let of = |more: &str| area(&made(&figure(0.05, &format!("{what}{more}"))).unwrap());
        let (sharp, small, whole) = (of(""), of(r#",{"op":"smooth","amount":0.05}"#), of(r#",{"op":"smooth","amount":0.2}"#));
        assert!(whole < small && small < sharp && sharp - whole > by, "{what}: {sharp} to {small} to {whole}");
    }
    // Some lumps, seen by how far the surface is from the ball it began as.
    let rough = |more: &str| {
        let m = made(&figure(0.04, &format!(r#"{ball},{{"op":"noise","size":0.12,"amount":0.05}}{more}"#))).unwrap();
        let far: Vec<f64> = m.source.positions.iter().map(|p| ms_solid::math::len(*p)).collect();
        let mean = far.iter().sum::<f64>() / far.len() as f64;
        (far.iter().map(|d| (d - mean) * (d - mean)).sum::<f64>() / far.len() as f64).sqrt()
    };
    let (before, after) = (rough(""), rough(r#",{"op":"smooth","amount":0.15}"#));
    assert!(after < 0.3 * before, "{before} to {after}");
}

#[test]
fn work_too_small_for_the_finest_triangles_is_told() {
    let of = |radius: f64| made(&figure(0.08, &format!(r#"{{"op":"sphere","radius":1}},{{"op":"groove","name":"line","points":[[-0.3,0,1],[0.3,0,1]],"radius":{radius},"depth":0.004}}"#))).unwrap().notes;
    assert!(of(0.05).is_empty(), "{:?}", of(0.05));
    let notes = of(0.005);
    assert!(notes.len() == 1 && notes[0].contains("`line`") && notes[0].contains("detail"), "{notes:?}");
}

#[test]
fn without_a_detail_it_is_as_fine_as_it_can_be_made() {
    let sheets: Vec<String> = (0..60).map(|i| format!(r#"{{"op":"box","width":2,"height":0.004,"depth":2,"position":[0,{},0]}}"#, i as f64 * 0.03)).collect();
    let of = |detail: &str| made(&format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt",{detail}"edits":[{}]}}}}}}"#, sheets.join(",")));
    assert!(of("\"detail\":0.02,").is_err(), "said outright, it is not changed");
    assert!(!of("").unwrap().source.indices.is_empty());
}

#[test]
fn what_spreads_stays_whole() {
    for amount in [-1.0, -0.5, 0.9] {
        for at in ["[0.5,0,0]", "[0.45,0.1,0]", "[0.35,0.35,0]"] {
            let text = figure(0.03, &format!(r#"{{"op":"sphere","radius":0.5}},{{"op":"pinch","position":{at},"radius":0.4,"amount":{amount}}}"#));
            let w = weld(&made(&text).unwrap());
            assert_eq!((edges(&w).0, crossings(&w, 0.1).len()), (0, 0), "{text}");
        }
    }
}

/// Every other step takes a sculpture as it takes any solid.
#[test]
fn sculptures_go_through_the_other_steps() {
    let (mut told, mut n) = (0, 0);
    for seed in var("SEED", 1)..var("SEED", 1) + var("CASES", 3) {
        for kind in (0..SCULPTED.len()).filter(|k| var("KIND", *k as u64) == *k as u64) {
            let text = sculpted(kind, seed, 2 + (seed % 6) as u32, 0.05);
            let own = text.trim_end().strip_suffix("}}").unwrap();
            for (op, step) in [
                ("union", r#"{"op":"union","of":["s","box"]}"#),
                ("subtract", r#"{"op":"subtract","from":"s","cut":["box"]}"#),
                ("from a box", r#"{"op":"subtract","from":"box","cut":["s"]}"#),
                ("intersect", r#"{"op":"intersect","of":["s","ball"]}"#),
                ("simplify", r#"{"op":"simplify","of":"s","error":0.002}"#),
                ("cut and eased", r#"{"op":"bevel","of":"cut","width":0.01,"angle":60}"#),
            ] {
                let more = r#""box":{"op":"box","width":0.31,"height":0.5,"depth":1.7,"position":[0.13,0.07,0.01],"rotation":[0,0,20]},"ball":{"op":"sphere","radius":0.33},"cut":{"op":"subtract","from":"s","cut":["box"]}"#;
                let text = format!(r#"{own},{more},"last":{step}}}}}"#).replacen(r#""root":"s""#, r#""root":"last""#, 1);
                n += 1;
                match ms_model::build(&text) {
                    Ok(b) => {
                        let m = &b.mesh;
                        let mut of: HashMap<[u32; 3], u32> = HashMap::new();
                        let ids: Vec<u32> = m.positions.iter().map(|p| { let next = of.len() as u32; *of.entry(p.map(|v| (v + 0.0).to_bits())).or_insert(next) }).collect();
                        let mut count: HashMap<(u32, u32), i32> = HashMap::new();
                        for t in m.indices.chunks_exact(3) {
                            let t = [ids[t[0] as usize], ids[t[1] as usize], ids[t[2] as usize]];
                            if t[0] != t[1] && t[1] != t[2] && t[2] != t[0] {
                                (0..3).for_each(|k| *count.entry((t[k], t[(k + 1) % 3])).or_default() += 1);
                            }
                        }
                        let open = count.iter().filter(|((a, b), k)| count.get(&(*b, *a)) != Some(k)).count();
                        assert_eq!(open, 0, "{op}\n{text}");
                    }
                    Err(e) => {
                        if var("SAY", 0) == 1 {
                            println!("{op} {kind} {seed}: {e:?}");
                        }
                        told += 1;
                    }
                }
            }
        }
    }
    println!("{n} made, {told} refused");
    assert!(told * 5 < n, "{told} of {n}");
}

/// How long the line through some points is.
fn long(points: &[[f64; 3]], closed: bool) -> f64 {
    let all: Vec<[f64; 5]> = points.iter().map(|p| [p[0], p[1], p[2], 1.0, 1.0]).collect();
    let line = ms_solid::sculpt::form::Line::through(&all, closed, None);
    let at = |p: &ms_solid::sculpt::form::Piece, t: f64| -> D3 { std::array::from_fn(|k| p.a[k] + t * (p.b[k] + t * p.c[k])) };
    let step = |p: &ms_solid::sculpt::form::Piece, i: usize| sub(at(p, i as f64 / 64.0), at(p, (i + 1) as f64 / 64.0));
    line.pieces.iter().flat_map(|p| (0..64).map(|i| step(p, i)).collect::<Vec<_>>()).map(|d| dot(d, d).sqrt()).sum()
}

#[test]
fn a_tube_through_few_points_is_one_piece() {
    let pi = std::f64::consts::PI;
    let check = |points: &[[f64; 3]], closed: bool, radius: f64| {
        let text = figure((radius / 4.0).max(0.01), &format!(r#"{{"op":"tube","points":{points:?},"radius":{radius},"closed":{closed}}}"#));
        let w = weld(&made(&text).unwrap());
        let sweep = pi * radius * radius * long(points, closed) + if closed { 0.0 } else { 4.0 / 3.0 * pi * radius * radius * radius };
        let share = volume(&w) / sweep;
        assert!(pieces(&w).len() == 1 && (0.94..1.02).contains(&share), "{} pieces, {share} of its volume: {text}", pieces(&w).len());
    };
    for n in 3..9 {
        let ring: Vec<[f64; 3]> = (0..n).map(|i| i as f64 / n as f64 * 2.0 * pi).map(|a| [a.cos(), a.sin(), 0.0]).collect();
        [0.02, 0.06, 0.15].iter().for_each(|r| check(&ring, true, *r));
    }
    for angle in [40.0f64, 90.0, 120.0] {
        let a = angle.to_radians();
        [0.02, 0.05, 0.1].iter().for_each(|r| check(&[[-1.0, 0.0, 0.0], [0.0; 3], [a.cos(), a.sin(), 0.0]], false, *r));
    }
}

fn notes(edits: &str) -> Vec<String> {
    made(&figure(0.05, edits)).unwrap_or_else(|e| panic!("{e}\n{edits}")).notes
}

/// A box floats in front of a ball: a fold across both leaps to it, or lies on the ball behind.
#[test]
fn a_line_lies_on_the_form_it_names() {
    let of = |more: &str| {
        let fold = format!(r#"{{"op":"groove","name":"fold","points":[[-0.8,0,0],[0.8,0,0]],"radius":0.06,"depth":-0.04,"part":"fold","onto":"front"{more}}}"#);
        made(&figure(0.05, &format!(r#"{{"op":"sphere","name":"belly","radius":1}},{{"op":"box","name":"hands","width":1,"height":0.5,"depth":0.3,"position":[0,0,1.6],"blend":0}},{fold}"#)))
    };
    // How far the box and the ball come to the front.
    let tops = |s: &Sculpted| {
        let top = |from: f64, to: f64| s.source.positions.iter().filter(|p| p[0].abs() < 0.03 && p[1].abs() < 0.03 && p[2] > from && p[2] < to).fold(0.0, |m, p| p[2].max(m));
        (top(1.5, 9.0), top(0.5, 1.3))
    };

    let leaps = of("").unwrap();
    let (hands, belly) = tops(&leaps);
    assert!(hands > 1.765 && belly < 1.005, "on the box, and the ball is as it was: {hands} {belly}");
    assert!(leaps.notes.len() == 1 && leaps.notes[0].contains("`fold`: between its points 1 and 2 it leaps by") && leaps.notes[0].contains("`of`"), "{:?}", leaps.notes);

    let lies = of(r#","of":"belly""#).unwrap();
    let (hands, belly) = tops(&lies);
    assert!(hands < 1.755 && belly > 1.01, "on the ball, and the box is as it was: {hands} {belly}");
    assert!(lies.notes.is_empty(), "{:?}", lies.notes);

    assert!(of(r#","of":"bely""#).err().unwrap().contains("did you mean \"belly\"?"));
    assert!(of(r#","of":"head""#).err().unwrap().contains("belly"));
    let alone = r#"{"v":1,"root":"s","nodes":{"s":{"op":"sculpt","edits":[{"op":"sphere","name":"a","radius":1},{"op":"inflate","radius":0.2,"position":[0,0,1],"amount":0.1,"of":"a"}]}}}"#;
    assert!(format!("{:?}", Recipe::read(alone).err().unwrap()).contains("`onto`"));
    // A steep side is none.
    assert!(notes(r#"{"op":"sphere","radius":1},{"op":"groove","points":[[-0.97,0,0],[0.97,0,0]],"radius":0.05,"depth":0.03,"onto":"front"}"#).is_empty());
}

#[test]
fn what_an_edit_does_not_do_is_told() {
    let ball = r#"{"op":"sphere","radius":1}"#;
    let work = |z: f64, more: &str| notes(&format!(r#"{ball},{{"op":"inflate","name":"cheek","position":[0,0,{z}],"radius":0.3,"amount":0.1{more}}}"#));
    assert!(work(1.0, "").is_empty() && work(1.15, "").is_empty() && work(0.02, r#","onto":"front""#).is_empty());
    for (z, more, said) in [(1.5, "", "does nothing"), (1.27, "", "only its edge"), (0.5, r#","onto":"front""#, "does nothing")] {
        let n = work(z, more);
        assert!(n.len() == 1 && n[0].contains("`cheek`") && n[0].contains(said), "{n:?}");
    }
    // One that a slider brought to 0 is meant.
    assert!(notes(&format!(r#"{ball},{{"op":"group","scale":0,"edits":[{ball}]}},{{"op":"group","edits":[{{"op":"sphere","radius":0}}]}}"#)).is_empty());
    for group in [r#""edits":[{"op":"sphere","radius":1,"mode":"carve"}]"#, r#""edits":[]"#] {
        let n = notes(&format!(r#"{ball},{{"op":"group","name":"head",{group}}}"#));
        assert!(n.len() == 1 && n[0].contains("`head`") && n[0].contains("left out"), "{n:?}");
    }
    let n = made(&figure(0.2, &format!(r#"{ball},{{"op":"sphere","name":"belly","radius":1,"position":[1.5,0,0],"blend":1000}}"#))).unwrap().notes;
    assert!(n.len() == 1 && n[0].contains("`belly`: its `blend` of 1000"), "{n:?}");
}

#[test]
fn crumbs_are_told() {
    let body = r#"{"op":"box","width":2,"height":1,"depth":1}"#;
    let hair = |x: f64| format!(r#"{{"op":"sphere","name":"hair","radius":0.04,"position":[{x},0.6,0],"blend":0}}"#);
    let n = notes(&format!("{body},{},{},{}", hair(-0.5), hair(0.1), hair(0.6)));
    assert!(n.len() == 1 && n[0].contains("in 4 pieces, 3 of them crumbs") && n[0].contains("`hair`"), "{n:?}");
    assert!(notes(&format!(r#"{body},{{"op":"sphere","radius":0.4,"position":[2,0,0]}}"#)).is_empty(), "two that stand side by side are meant");
    assert!(notes(&format!(r#"{body},{{"op":"sphere","radius":0.04,"mode":"carve"}}"#)).is_empty(), "nobody sees a hollow inside");
}

/// Many small sculptures share what one large one gets.
#[test]
fn small_ones_among_many_have_fewer_triangles() {
    let petal = r#""petal":{"op":"sculpt","edits":[{"op":"sphere","radius":[0.12,0.05,0.2],"position":[0.5,0,0]}]}"#;
    let count = |root: &str, more: &str| ms_model::build(&format!(r#"{{"v":1,"root":"{root}","nodes":{{{petal}{more}}}}}"#)).unwrap().mesh.indices.len() / 3;
    let one = count("petal", "");
    let ring = r#","ring":{"op":"radial","of":"petal","count":20,"axis":"y"}"#;
    let twenty = count("ring", ring);
    assert!(one > 30_000, "{one}");
    assert!(twenty < 200_000 && twenty > 20 * 1000, "{twenty}");
    let two = count("two", r#","two":{"op":"array","of":"petal","count":2,"step":[2,0,0]}"#);
    assert_eq!(two, 2 * one, "few keep theirs");
    // A figure stays as it is beside something small.
    let figure = r#","body":{"op":"sculpt","edits":[{"op":"sphere","radius":2}]}"#;
    assert_eq!(count("both", &format!(r#"{figure},"both":{{"op":"group","of":["body","petal"]}}"#)) > count("body", figure), true);
}

#[test]
fn wear_and_advice_suit_a_sculpture() {
    let of = |last: &str| format!(r#"{{"v":1,"root":"r",{last}"s":{{"op":"sculpt","detail":0.012,"symmetry":"x","edits":[{{"op":"box","width":1,"height":0.8,"depth":0.9,"cornerRadius":0.02}},{{"op":"noise","noise":"ridged","size":0.15,"amount":0.03}}]}}}}}}"#);
    let m = ms_model::build(&of(r#""nodes":{"r":{"op":"group","of":["s"]},"#)).unwrap_or_else(|e| panic!("{e:?}")).mesh;
    let worn = ms_model::detail::wear::wear(&m.positions, &m.normals, &m.indices, [0.01; 2], ms_model::detail::wear::MOST).unwrap();
    let near = worn.wear.iter().filter(|w| w[0].max(w[1]) > 0.1).count();
    assert!(near * 50 > worn.wear.len(), "{near} of {}", worn.wear.len());
    let said = format!("{:?}", ms_model::build(&of(r#""nodes":{"r":{"op":"shell","of":"s","thickness":0.02},"#)).err());
    assert!(!said.contains("segments"), "{said}");
}

/// Locks of hair in rows, each laid on those before it. Between two that lie side by side there is no nearest place to
/// be found by going straight to it.
#[test]
fn hair_can_be_laid_on_in_rows() {
    let mut locks = Vec::new();
    for row in 0..5 {
        for i in 0..14 {
            let around = (i as f64 + 0.5 * (row % 2) as f64) / 14.0 * 360.0;
            let points: Vec<String> = (0..4)
                .map(|k| {
                    let (a, down) = ((around + 6.0 * k as f64).to_radians(), (100.0 - 20.0 * row as f64 + 12.0 * k as f64 - 20.0).to_radians());
                    let (across, up) = (turned(down), turned(down + std::f64::consts::FRAC_PI_2));
                    format!("[{},{},{}]", across * turned(a), up, across * turned(a + std::f64::consts::FRAC_PI_2))
                })
                .collect();
            locks.push(format!(r#"{{"op":"tube","name":"lock","points":[{}],"radius":[0.05,0.1,0.08,0.02],"thickness":[0.03,0.06,0.05,0.02],"onto":"nearest","blend":0.02}}"#, points.join(",")));
        }
    }
    for detail in ["", r#""detail":0.05,"#, r#""detail":0.08,"#] {
        let m = made(&format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt",{detail}"edits":[{{"op":"sphere","radius":1}},{}]}}}}}}"#, locks.join(","))).unwrap_or_else(|e| panic!("{detail} {e}"));
        let w = weld(&m);
        assert!(edges(&w).0 == 0 && pieces(&w).len() < 3, "{detail} {:?}", m.notes);
        let far = w.points.iter().map(|p| dot(*p, *p).sqrt()).fold(0.0, f64::max);
        assert!(far < 1.35, "each lies on the ones below, and none flies off: {far}");
    }
}

/// A sine, as the standard library's isn't the same everywhere.
fn turned(a: f64) -> f64 {
    let a = a - (a / std::f64::consts::TAU).round() * std::f64::consts::TAU;
    let (mut sum, mut term) = (a, a);
    for k in 1..12 {
        term *= -a * a / ((2 * k) * (2 * k + 1)) as f64;
        sum += term;
    }
    sum
}
