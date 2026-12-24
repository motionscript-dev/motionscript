//! Meshes that must not change on their own: a recipe's hash stands for its mesh, in caches too.
//!
//! If one changed on purpose, raise `VERSION` in `src/recipe.rs` (once a release has 1 in it) and print the new list with
//! `PRINT=1 cargo test -p ms-model --test same -- --nocapture`.

use ms_model::cases::{FAMILIES, RECIPES, each, hash};
use ms_model::{VERSION, build};

const EXAMPLES: [(&str, &str); 5] = [
    ("facade", include_str!("../examples/recipes/facade.json")),
    ("flange", include_str!("../examples/recipes/flange.json")),
    ("vase", include_str!("../examples/recipes/vase.json")),
    ("bottle", include_str!("../examples/recipes/bottle.json")),
    ("bays", include_str!("../examples/recipes/bays.json")),
];

const DETAILED: [(&str, &str); 3] = [
    ("facade-bevel", include_str!("../examples/recipes/facade-bevel.json")),
    ("window", include_str!("../examples/recipes/window.json")),
    ("machine-part", include_str!("../examples/recipes/machine-part.json")),
];

#[test]
fn meshes_are_as_they_were() {
    let mut now = format!("version {VERSION}\n");
    let line = |(name, text): &(&str, &str)| {
        let b = build(text).unwrap();
        format!("{name} {:032x} {:032x}\n", b.hash, b.mesh.hash())
    };
    EXAMPLES.iter().for_each(|e| now += &line(e));
    for (f, name) in FAMILIES.iter().chain(&RECIPES).enumerate() {
        now += &format!("{name}: {}\n", (0..3).map(|s| format!("{:016x}", hash(f as u32, s))).collect::<Vec<_>>().join(" "));
    }
    DETAILED.iter().for_each(|e| now += &line(e));
    let mut seen: Vec<(u128, String)> = Vec::new();
    for (name, text) in each() {
        let b = build(&text).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        now += &format!("{name}: {:032x} {:032x}\n", b.hash, b.mesh.hash());
        let like = seen.iter().find(|s| s.0 == b.mesh.hash()).map(|s| &s.1);
        assert!(like.is_none(), "{name} makes what {} does, so it guards nothing", like.unwrap());
        seen.push((b.mesh.hash(), name));
    }
    if std::env::var("PRINT").is_ok() {
        print!("{now}");
    }
    let before = include_str!("fixtures/same.txt");
    for (a, b) in now.lines().zip(before.lines()) {
        assert_eq!(a, b, "a mesh changed: raise VERSION if you meant it, as the top of this file says");
    }
    assert_eq!(now.lines().count(), before.lines().count());
}

/// What every edit of a sculpture may have, and is tried on one of them.
const PLACED: [&str; 10] = ["position", "rotation", "scale", "mirror", "part", "detail", "once", "onto", "align", "mode"];

/// The names in back quotes or quotes after `from`.
fn named(message: &str, from: &str, quote: char) -> Vec<String> {
    let after = message.split_once(from).unwrap_or_else(|| panic!("{message}")).1;
    after.split(quote).skip(1).step_by(2).map(String::from).collect()
}

#[test]
fn every_field_of_every_op_has_a_mesh_here() {
    let told = |step: &str| {
        let e = build(&format!(r#"{{"v":1,"root":"root","nodes":{{"root":{{{step}}}}}}}"#)).err().unwrap();
        e.into_iter().map(|i| i.message).collect::<Vec<_>>().join("\n")
    };
    let all = each();
    let mut missing = Vec::new();
    for op in named(&told(r#""op":"0123456789""#), "use one of", '"') {
        for field in named(&told(&format!(r#""op":"{op}","0123456789":0"#)), "it takes", '`') {
            // Those of every step are tried on a box, but for the look, which is each step's own.
            let on = if ["position", "rotation", "scale", "mirror"].contains(&field.as_str()) { "box" } else { &op };
            let has = |t: &str| t.contains(&format!(r#""root":{{"op":"{on}","#)) && t.split(r#""root":{"#).last().unwrap().contains(&format!("\"{field}\":"));
            if !["part", "uv", "crease", "faces"].contains(&field.as_str()) && !all.iter().any(|(_, t)| has(t)) {
                missing.push(format!("{op}: {field}"));
            }
        }
    }
    // An edit's words, which are one level down.
    let edit = |e: &str| told(&format!(r#""op":"sculpt","edits":[{{{e}}}]"#));
    for op in named(&edit(r#""op":"0123456789""#), "use one of", '"') {
        for field in named(&edit(&format!(r#""op":"{op}","0123456789":0"#)), "it takes", '`') {
            let on: &[&str] = if PLACED.contains(&field.as_str()) { &["sphere", "box"] } else { &[&op] };
            let has = |e: &str| on.iter().any(|on| e.starts_with(&format!("{on}\""))) && e.contains(&format!("\"{field}\":"));
            if field != "name" && !all.iter().any(|(_, t)| t.split(r#"{"op":""#).any(has)) {
                missing.push(format!("sculpt: {op}: {field}"));
            }
        }
    }
    assert!(missing.is_empty(), "add these to `KINDS` in src/cases.rs: {missing:?}");
}
