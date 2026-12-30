//! cargo run --release -p ms-clusters --example dump -- land 10000000 <folder>
//! Writes the mesh and what comes of it, for `scripts/clusters-wasm.mjs`.
mod meshes;
use std::io::Write;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let tris = args[1].parse().unwrap();
    let m = match args[0].as_str() {
        "land" => meshes::land(tris),
        "statue" => meshes::statue(),
        "rock" => meshes::rock(tris),
        _ => meshes::hard(),
    };
    let c = ms_clusters::build(&m.mesh(), 6);
    fn put<T>(folder: &str, name: &str, v: &[T]) {
        // Only numbers are in them.
        let bytes = unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, size_of_val(v)) };
        std::fs::File::create(format!("{folder}/{name}.bin")).unwrap().write_all(bytes).unwrap();
    }
    let f = &args[2];
    put(f, "positions", &m.positions);
    put(f, "normals", &m.normals);
    put(f, "uvs", &m.uvs);
    put(f, "indices", &m.indices);
    put(f, "out0", &c.clusters);
    put(f, "out1", &c.groups);
    put(f, "out2", &c.vertices);
    put(f, "out3", &c.triangles);
}
