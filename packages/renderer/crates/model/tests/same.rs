//! Meshes that must not change on their own: a recipe's hash stands for its mesh, in caches too.
//!
//! If one changed on purpose, raise `VERSION` in `src/recipe.rs` and print the new list with
//! `PRINT=1 cargo test -p ms-model --test same -- --nocapture`.

use ms_model::cases::{FAMILIES, RECIPES, hash};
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
    if std::env::var("PRINT").is_ok() {
        print!("{now}");
    }
    let before = include_str!("fixtures/same.txt");
    for (a, b) in now.lines().zip(before.lines()) {
        assert_eq!(a, b, "a mesh changed: raise VERSION if you meant it, as the top of this file says");
    }
    assert_eq!(now.lines().count(), before.lines().count());
}
