//! Prints what `scripts/model-compare.mjs` compares the WASM build with: a line for each case of each family.
use ms_model::cases::{count, families, hash};

fn main() {
    let asked: u64 = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(20);
    for f in 0..families() {
        (0..count(f, asked)).for_each(|s| println!("{f} {s} {:016x}", hash(f, s)));
    }
}
