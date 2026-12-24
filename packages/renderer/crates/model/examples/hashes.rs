//! Prints what `scripts/model-compare.mjs` compares the WASM build with: a line for each case of each family.
use ms_model::cases::{FAMILIES, RECIPES, hash};

fn main() {
    let count: u64 = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(20);
    for f in 0..(FAMILIES.len() + RECIPES.len()) as u32 {
        (0..count).for_each(|s| println!("{f} {s} {:016x}", hash(f, s)));
    }
}
