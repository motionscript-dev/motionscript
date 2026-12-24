//! Prints what `scripts/model-compare.mjs` prints for the WASM build. `cases` hashes a boolean per line, `round` the round shapes.
use ms_model::{cases, shapes};
fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let n: u64 = a[1].parse().unwrap();
    if a[0] == "round" {
        for s in 0..n {
            println!("{s} {:016x} {:016x}", shapes::round_hash(s, false), shapes::round_hash(s, true));
        }
        return;
    }
    for f in 0..cases::FAMILIES.len() as u32 {
        for s in 0..n {
            println!("{f} {s} {:016x}", cases::run(cases::case(f, s)).map_or(0, |r| r.0.hash()));
        }
    }
}
