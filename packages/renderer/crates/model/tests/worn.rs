//! Sculptures that start from a solid, and work that finds its place by how the surface runs.

mod common;

use common::{distance, open_edges, winding};
use ms_model::cache::Cache;
use ms_model::{Built, Mesh, build, build_with};

type D3 = [f64; 3];

/// Two blocks as one, with an edge that goes in at y = 0.5, and a hole.
const STEPS: &str = r#""a":{"op":"box","width":2,"height":1,"depth":2,"part":"stone"},
    "b":{"op":"box","width":1,"height":0.6,"depth":1,"position":[0,0.8,0],"part":"stone"},
    "c":{"op":"cylinder","radius":0.2,"height":3,"segments":24,"position":[0.75,0,0.75],"part":"hole"},
    "ab":{"op":"union","of":["a","b"]},"steps":{"op":"subtract","from":"ab","cut":["c"]}"#;

fn worn(of: &str, detail: &str, edits: &str) -> String {
    format!(r#"{{"v":1,"root":"worn","nodes":{{{of},"worn":{{"op":"sculpt","of":"steps",{detail}"edits":[{edits}]}}}}}}"#)
}

fn made(detail: &str, edits: &str) -> Built {
    let text = worn(STEPS, detail, edits);
    let b = build(&text).unwrap_or_else(|e| panic!("{e:?}\n{text}"));
    assert_eq!(open_edges(&b.mesh.positions, &b.mesh.indices), 0, "{edits}");
    b
}

fn tris(m: &Mesh) -> Vec<[D3; 3]> {
    m.indices.chunks_exact(3).map(|t| [0, 1, 2].map(|k| m.positions[t[k] as usize].map(|v| v as f64))).collect()
}

fn told(text: &str) -> String {
    build(text).err().unwrap_or_else(|| panic!("fine: {text}")).iter().map(|i| i.message.clone()).collect::<Vec<_>>().join(" / ")
}

const CHIPS: &str = r#"{"op":"inflate","amount":-0.06,"mask":{"type":"edges","width":0.15,"noise":{"seed":3}}},
    {"op":"noise","noise":"cellular","size":0.2,"amount":-0.04,"octaves":3,"mask":{"type":"edges","width":0.15,"noise":{"seed":3}}},
    {"op":"smooth","amount":0.03,"mask":{"type":"creases","width":0.1}},
    {"op":"noise","size":0.1,"amount":0.004},
    {"op":"paint","part":"broken","mask":{"type":"edges","width":0.15,"noise":{"seed":3}}}"#;

#[test]
fn nothing_done_leaves_the_solid_as_it_is() {
    let b = made(r#""detail":0.05,"#, "");
    let (own, steps) = (tris(&b.mesh), tris(&build(&format!(r#"{{"v":1,"root":"steps","nodes":{{{STEPS}}}}}"#)).unwrap().mesh));
    for t in own.iter().step_by(37) {
        assert!(distance(&steps, t[0]) < 1e-3, "{:?}", t[0]);
    }
    // Corners too, which triangles that ignore them would cut off.
    for p in [[1.0, 0.5, 1.0], [-1.0, -0.5, 1.0], [0.5, 1.1, 0.5], [0.5, 0.5, 0.5], [0.75, 0.5, 0.95]] {
        assert!(distance(&own, p) < 0.012, "{p:?}: {}", distance(&own, p));
    }
    let mut parts = b.mesh.parts.clone();
    parts.sort();
    assert_eq!(parts, ["hole", "stone"]);
}

#[test]
fn a_mask_says_where() {
    let at = |mask: &str, amount: f64| tris(&made(r#""detail":0.04,"#, &format!(r#"{{"op":"inflate","amount":{amount},{mask}}}"#)).mesh);
    let is = |tris: &[[D3; 3]], p: D3, moved: bool| {
        let d = distance(tris, p);
        assert!(if moved { d > 0.02 } else { d < 2e-3 }, "{p:?} is {d} off");
    };
    // The middle of a side, an edge, the crease between the blocks, tops and a bottom.
    let (side, edge, crease, top, under) = ([0.0, -0.1, 1.0], [0.2, -0.5, 1.0], [0.1, 0.5, 0.5], [0.0, 1.1, 0.0], [0.0, -0.5, 0.0]);
    let t = at(r#""mask":{"type":"edges","width":0.1,"noise":null}"#, -0.05);
    [(side, false), (edge, true), (crease, false), (top, false), (under, false)].iter().for_each(|(p, m)| is(&t, *p, *m));
    let t = at(r#""mask":{"type":"creases","width":0.1,"noise":null}"#, 0.05);
    [(side, false), (edge, false), (crease, true), (top, false), (under, false)].iter().for_each(|(p, m)| is(&t, *p, *m));
    let t = at(r#""mask":{"type":"top","noise":null}"#, 0.05);
    [(side, false), (top, true), (under, false)].iter().for_each(|(p, m)| is(&t, *p, *m));
    let t = at(r#""mask":{"type":"top","noise":null},"rotation":[180,0,0]"#, 0.05);
    [(side, false), (top, false), (under, true)].iter().for_each(|(p, m)| is(&t, *p, *m));
    let t = at(r#""mask":{"type":"bottom","spread":0.5}"#, 0.05);
    [(under, true), (top, false)].iter().for_each(|(p, m)| is(&t, *p, *m));
    // In a list, and with a place, all of them have to say so.
    let t = at(r#""mask":[{"type":"edges","width":0.1,"noise":null},{"type":"bottom","spread":0.4}]"#, -0.05);
    [(edge, true), ([0.0, 1.1, 0.5], false)].iter().for_each(|(p, m)| is(&t, *p, *m));
    let t = at(r#""position":[1,-0.5,1],"radius":0.4,"mask":{"type":"edges","width":0.1,"noise":null}"#, -0.05);
    [([1.0, -0.5, 1.0], true), ([-0.9, -0.5, 1.0], false), ([0.85, -0.1, 1.0], false)].iter().for_each(|(p, m)| is(&t, *p, *m));
}

#[test]
fn it_is_the_same_on_any_number_of_threads_and_edit_by_edit() {
    let text = worn(STEPS, r#""detail":0.03,"#, CHIPS);
    let on = |threads: usize| {
        let mut c = Cache::new(256 << 20);
        c.sculpts.threads = threads;
        build_with(&text, &mut c).unwrap().mesh
    };
    let one = on(1);
    assert!(one.parts.contains(&"broken".to_string()) && one.parts.contains(&"hole".to_string()));
    assert_eq!(open_edges(&one.positions, &one.indices), 0);
    [2, 3, 8].iter().for_each(|n| assert_eq!(on(*n).hash(), one.hash(), "{n} threads"));
    // After another strength, another solid, and only some of the edits.
    let mut c = Cache::new(256 << 20);
    for other in [text.replace("-0.06", "-0.05"), text.replace(r#""height":0.6"#, r#""height":0.62"#), worn(STEPS, r#""detail":0.03,"#, "")] {
        build_with(&other, &mut c).unwrap();
    }
    assert_eq!(build_with(&text, &mut c).unwrap().mesh.hash(), one.hash());
}

#[test]
fn blocks_that_an_edit_does_not_reach_are_kept() {
    let mut c = Cache::new(256 << 20);
    let text = |amount: f64| worn(STEPS, r#""detail":0.02,"#, &format!(r#"{CHIPS},{{"op":"inflate","position":[-1,-0.5,-1],"radius":0.2,"amount":{amount}}}"#));
    build_with(&text(0.02), &mut c).unwrap();
    let all = c.sculpts.made;
    build_with(&text(0.03), &mut c).unwrap();
    assert!(c.sculpts.made > 0 && c.sculpts.made * 5 < all, "{} of {all}", c.sculpts.made);
}

#[test]
fn small_work_on_a_large_solid_has_triangles_of_its_own() {
    let slab = r#""steps":{"op":"box","width":4,"height":3,"depth":0.4,"part":"wall"}"#;
    let count = |edits: &str| build(&worn(slab, "", edits)).unwrap_or_else(|e| panic!("{e:?}")).mesh.indices.len() / 3;
    let plain = count("");
    let line = r#"{"op":"crease","points":[[-0.3,0,0.2],[0,0.1,0.2],[0.3,0,0.2]],"radius":0.012,"depth":0.012}"#;
    let cracked = count(line);
    // As fine all over it would be hundreds of times as many.
    assert!(cracked > plain + 1000 && cracked < 3 * plain, "{plain} {cracked}");
    let edges = count(r#"{"op":"inflate","amount":-0.01,"mask":{"type":"edges","width":0.02}}"#);
    assert!(edges > plain && edges < 8 * plain, "{plain} {edges}");
}

/// Solids beside each other that only touch are one block, and slivers don't turn anything inside out.
#[test]
fn pieces_and_slivers_are_solid() {
    let of = r#""a":{"op":"box","width":1,"height":1,"depth":1},"b":{"op":"box","width":1,"height":1,"depth":1,"position":[1,0,0]},"steps":{"op":"group","of":["a","b"]}"#;
    let b = build(&worn(of, r#""detail":0.06,"#, "")).unwrap();
    let t = tris(&b.mesh);
    [[0.5, 0.0, 0.0], [0.499, 0.4, 0.4], [0.501, -0.4, 0.4], [1.2, 0.0, 0.0]].iter().for_each(|p| assert!((winding(&t, *p) - 1.0).abs() < 1e-6, "{p:?}"));
    let of = r#""a":{"op":"cylinder","radius":0.5,"height":1,"segments":300},"b":{"op":"capsule","radius":0.1,"height":0.7,"segments":[16,9],"position":[0.52,0,0]},"c":{"op":"radial","of":"b","count":12,"join":false},
        "d":{"op":"subtract","from":"a","cut":["c"]},"steps":{"op":"bevel","of":"d","width":0.004,"segments":2}"#;
    let b = build(&worn(of, r#""detail":0.03,"#, "")).unwrap();
    assert_eq!(open_edges(&b.mesh.positions, &b.mesh.indices), 0);
    let t = tris(&b.mesh);
    for i in 0..60 {
        let (a, r) = (i as f64 * 0.7, 0.4 * (i % 7) as f64 / 7.0);
        let p = [r * a.cos(), (i % 9) as f64 / 10.0 - 0.4, r * a.sin()];
        assert!((winding(&t, p) - 1.0).abs() < 1e-6, "{p:?}");
        let p = [0.62 * a.cos(), p[1], 0.62 * a.sin()];
        assert!(winding(&t, p).abs() < 1e-6, "{p:?}");
    }
}

#[test]
fn what_cannot_be_done_is_told() {
    for (edits, wanted) in [
        (r#"{"op":"paint","part":"x","mask":{"type":"rim"}}"#, "camera"),
        (r#"{"op":"paint","part":"x","mask":{"type":"picture"}}"#, "`stamp`"),
        (r#"{"op":"paint","part":"x","mask":{"type":"shader","source":"fn mask"}}"#, "`layers`"),
        (r#"{"op":"paint","part":"x","mask":{"type":"edge"}}"#, "edges"),
        (r#"{"op":"paint","part":"x","mask":{"type":"top","width":1}}"#, "width"),
        (r#"{"op":"paint","part":"x","mask":"edges"}"#, "object"),
        (r#"{"op":"paint","part":"x"}"#, "radius"),
        (r#"{"op":"groove","points":[[0,0,0],[1,0,0]],"radius":0.1,"depth":0.1,"mask":{"type":"edges"}}"#, "mask"),
    ] {
        let e = told(&worn(STEPS, "", edits));
        assert!(e.contains(wanted), "{edits}: {e}");
    }
    let open = r#""steps":{"op":"plane","width":1,"height":1}"#;
    assert!(told(&worn(open, "", CHIPS)).contains("needs a solid"));
    assert!(told(&worn(STEPS, "", "").replace(r#""of":"steps","#, r#""of":"stepz","#)).contains("did you mean `steps`"));
}

#[test]
fn a_crack_does_not_make_the_rest_coarser() {
    let block = r#""steps":{"op":"box","width":1.3,"height":1,"depth":1.3}"#;
    let made = |edits: &str| build(&worn(block, "", edits)).unwrap_or_else(|e| panic!("{e:?}"));
    let smooth = r#"{"op":"smooth","amount":0.06,"mask":{"type":"edges","width":0.12}}"#;
    let crack = r#"{"op":"crease","points":[[-0.2,0.2,0.65],[0,0.05,0.65],[0.1,-0.15,0.65]],"radius":0.02,"depth":0.03}"#;
    let (without, with) = (made(smooth), made(&format!("{smooth},{crack}")));
    assert!(without.notes.is_empty() && with.notes.is_empty(), "{:?} {:?}", without.notes, with.notes);
    assert!(with.mesh.indices.len() > without.mesh.indices.len());
}

/// What a mask lets grow is covered by what the same mask paints.
#[test]
fn edits_on_top_agree_on_where_that_is() {
    let b = made(r#""detail":0.04,"#, r#"{"op":"inflate","amount":0.12,"mask":{"type":"top"}},{"op":"paint","part":"snow","mask":{"type":"top"}}"#);
    let snow = b.mesh.parts.iter().position(|p| p == "snow").unwrap() as u32;
    let (mut raised, mut bare) = (0, 0);
    let parts = b.mesh.groups.iter().flat_map(|g| std::iter::repeat_n(g.part, g.count as usize / 3));
    for (t, part) in tris(&b.mesh).iter().zip(parts) {
        // Well above the top of the upper block.
        if t.iter().all(|p| p[1] > 1.1 + 0.08) {
            raised += 1;
            bare += (part != snow) as u32;
        }
    }
    assert!(raised > 100 && bare * 50 < raised, "{bare} of {raised}");
}

/// On the front of a slab, whose face is at z = 0.
fn stamped(edits: &str) -> Built {
    let text = format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt","detail":0.04,"edits":[{{"op":"box","width":2,"height":2,"depth":0.4,"position":[0,0,-0.2]}},{edits}]}}}}}}"#);
    let b = build(&text).unwrap_or_else(|e| panic!("{e:?}\n{text}"));
    assert_eq!(open_edges(&b.mesh.positions, &b.mesh.indices), 0, "{edits}");
    b
}

fn stamp(more: &str) -> String {
    format!(r#"{{"op":"stamp","onto":"front","width":0.8,"height":0.8,"depth":0.1,"soft":0.3,"picture":["9"],{more}}}"#)
}

/// How far some corners of one are from the other.
fn apart(a: &Built, b: &Built) -> f64 {
    let t = tris(&a.mesh);
    tris(&b.mesh).iter().step_by(41).map(|c| distance(&t, c[0])).fold(0.0, f64::max)
}

fn highest(b: &Built) -> f32 {
    b.mesh.positions.iter().map(|p| p[2]).fold(f32::MIN, f32::max)
}

#[test]
fn copies_of_a_stamp_do_not_add_up() {
    let (left, right) = (r#""position":[-0.15,0,0]"#, r#""position":[0.15,0,0]"#);
    let one = highest(&stamped(&stamp(left)));
    let both = highest(&stamped(&format!("{},{}", stamp(left), stamp(right))));
    let places = stamped(&stamp(&format!(r#""places":[{{{left}}},{{{right}}}]"#)));
    assert!((one - 0.1).abs() < 0.01 && both > 0.18, "{one} {both}");
    assert!((highest(&places) - one).abs() < 0.005, "{}", highest(&places));
    // Both are there, and the bare slab beside them.
    let t = tris(&places.mesh);
    for (p, on) in [([-0.35, 0.0, 0.1], true), ([0.35, 0.0, 0.1], true), ([0.0, 0.0, 0.1], true), ([0.8, 0.8, 0.0], true), ([0.8, 0.8, 0.1], false)] {
        assert_eq!(distance(&t, p) < 0.01, on, "{p:?}");
    }
    // The other way round it is the same shape.
    let turned = stamped(&stamp(&format!(r#""places":[{{{right}}},{{{left}}}]"#)));
    assert!(apart(&turned, &places) < 1e-3);
    // Pressed in, the deepest counts.
    let deep = stamped(&stamp(&format!(r#""places":[{{{left}}},{{{right}}}]"#)).replace(r#""depth":0.1"#, r#""depth":-0.1"#));
    let floor = distance(&tris(&deep.mesh), [0.0, 0.0, -0.1]);
    assert!(floor < 0.01, "{floor}");
}

#[test]
fn copies_have_a_place_of_their_own_in_that_of_the_edit() {
    let same = |a: &str, b: &str| {
        let far = apart(&stamped(&stamp(a)), &stamped(&stamp(b)));
        assert!(far < 2e-3, "{far}");
    };
    same(r#""position":[0.2,0.1,0],"places":[{"position":[0.1,0,0]}]"#, r#""position":[0.3,0.1,0]"#);
    let half = highest(&stamped(&stamp(r#""places":[{"scale":0.5}]"#)));
    assert!((half - 0.05).abs() < 0.006, "{half}");
    // The small one doesn't take from the large one.
    let mixed = highest(&stamped(&stamp(r#""places":[{"position":[0.4,0,0],"scale":0.5},{"position":[-0.4,0,0]}]"#)));
    assert!((mixed - 0.1).abs() < 0.01, "{mixed}");
    assert!(highest(&stamped(&stamp(r#""places":[]"#))).abs() < 1e-6);
    let text = |places: &str| format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt","edits":[{{"op":"sphere","radius":1}},{}]}}}}}}"#, stamp(&format!(r#""places":{places}"#)));
    assert!(told(&text("3")).contains("`places` must be a list"));
    assert!(told(&text(r#"[{},{"at":[0,0,0]}]"#)).contains("place 2"));
}

#[test]
fn a_copy_that_moved_is_not_taken_from_the_cache() {
    let text = |x: f64| {
        let mut places: Vec<String> = (0..400).map(|i| format!(r#"{{"position":[{},{},0]}}"#, (i % 20) as f64 * 0.09 - 0.85, (i / 20) as f64 * 0.09 - 0.85)).collect();
        places[210] = format!(r#"{{"position":[{x},0.05,0]}}"#);
        format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sculpt","detail":0.02,"edits":[{{"op":"box","width":2,"height":2,"depth":0.4}},{{"op":"stamp","onto":"front","width":0.12,"height":0.12,"depth":0.02,"picture":["19","29"],"places":[{}]}}]}}}}}}"#, places.join(","))
    };
    let mut cache = Cache::new(256 << 20);
    build_with(&text(0.05), &mut cache).unwrap();
    assert_eq!(build_with(&text(0.06), &mut cache).unwrap().mesh.hash(), build(&text(0.06)).unwrap().mesh.hash());
}
