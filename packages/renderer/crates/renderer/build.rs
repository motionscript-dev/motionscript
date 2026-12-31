//! Discovers `src/effects/*.wgsl` (one file per effect) and generates the
//! registry, so adding an effect never edits a shared file. Each effect's
//! body is preceded by its parameter accessors, `src/effects/gen/<name>.wgsl`
//! (generated from its TS port by `scripts/gen-effect-params.mjs`). And stamps the build with what it is made of (`Renderer::stamp`).

use std::{env, fs, path::Path};

/// FNV-1a over the files under `dir` in name order, whichever line endings a checkout gave them.
fn stamp(dir: &Path, mut hash: u64) -> u64 {
    let mut entries: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            hash = stamp(&path, hash);
            continue;
        }
        for byte in fs::read(&path).unwrap().into_iter().filter(|b| *b != b'\r') {
            hash = (hash ^ byte as u64).wrapping_mul(0x100_0000_01b3);
        }
    }
    hash
}

fn main() {
    let made_of = ["src", "../render3d/src"];
    for dir in made_of {
        println!("cargo:rerun-if-changed={dir}");
    }
    println!("cargo:rustc-env=MS_STAMP={:016x}", made_of.iter().fold(0xcbf2_9ce4_8422_2325, |hash, dir| stamp(Path::new(dir), hash)));
    let dir = Path::new("src/effects");
    println!("cargo:rerun-if-changed=src/effects");
    let mut names: Vec<String> = fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| {
                    let p = e.path();
                    (p.extension()? == "wgsl" && !p.file_stem()?.to_str()?.starts_with('_'))
                        .then(|| p.file_stem()?.to_str().map(str::to_string))?
                })
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    let mut out = String::from(
        "/// Built-in effects, sorted by name: (name, WGSL body after its parameter accessors).\npub const EFFECTS: &[(&str, &str)] = &[\n",
    );
    for n in &names {
        let abs = fs::canonicalize(dir.join(format!("{n}.wgsl"))).unwrap();
        let params = fs::canonicalize(dir.join(format!("gen/{n}.wgsl")))
            .unwrap_or_else(|_| panic!("src/effects/gen/{n}.wgsl is missing: run `node scripts/gen-effect-params.mjs`"));
        println!("cargo:rerun-if-changed={}", abs.display());
        println!("cargo:rerun-if-changed={}", params.display());
        out.push_str(&format!(
            "    ({n:?}, ms_render3d::bare!(concat!(include_str!({:?}), include_str!({:?})))),\n",
            params.display().to_string(),
            abs.display().to_string()
        ));
    }
    out.push_str("];\n");
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("effects_gen.rs"), out).unwrap();
}
