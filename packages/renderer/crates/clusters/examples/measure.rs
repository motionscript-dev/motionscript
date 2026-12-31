//! cargo run --release -p ms-clusters --example measure -- land 10000000 6 3
//! mesh, triangles, threads, rounds: how long it takes and how much comes of it.
mod meshes;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number = |i: usize, or: usize| args.get(i).and_then(|a| a.parse().ok()).unwrap_or(or);
    let made = match args.first().map_or("land", |s| s) {
        "land" => meshes::land(number(1, 10_000_000)),
        "statue" => meshes::statue(),
        "rock" => meshes::rock(number(1, 1_000_000)),
        "hard" => meshes::hard(),
        part => meshes::hard_of(part),
    };
    let mesh = made.mesh();
    let mut best = f64::MAX;
    for _ in 0..number(3, 3) {
        let t = std::time::Instant::now();
        let c = ms_clusters::build(&mesh, number(2, 6));
        let took = t.elapsed().as_secs_f64();
        best = best.min(took);
        eprintln!("{took:.3} s");
        std::hint::black_box(&c);
    }
    let c = ms_clusters::build(&mesh, number(2, 6));
    println!("{} triangles, {} threads: {best:.3} s", mesh.indices.len() / 3, number(2, 6));
    println!("saved {:.1} MB with the vertices, {:.1} without; the mesh is {:.1} MB: {:.3}", (c.bytes() + made.bytes() - made.indices.len() * 4) as f64 / 1e6, c.bytes() as f64 / 1e6, made.bytes() as f64 / 1e6, (c.bytes() + made.bytes() - made.indices.len() * 4) as f64 / made.bytes() as f64);
    let levels = c.clusters.iter().map(|c| c.level).max().unwrap_or(0);
    for l in 0..=levels {
        let of: Vec<_> = c.clusters.iter().filter(|c| c.level == l).collect();
        let tris: usize = of.iter().map(|c| c.triangles as usize).sum();
        let roots = of.iter().filter(|c| c.parent == ms_clusters::NONE).count();
        let verts: usize = of.iter().map(|c| c.vertices as usize).sum();
        let e = c.groups.iter().enumerate().filter(|(i, _)| of.iter().any(|c| c.made == *i as u32) ).map(|g| g.1.error).fold(0.0, f32::max);
        if l < 5 && mesh.indices.len() > 3_000_000 { println!("  level {l}: {tris} triangles in {} clusters, {:.1} each, {:.1} vertices, {roots} roots", of.len(), tris as f64 / of.len() as f64, verts as f64 / of.len() as f64); continue }
        println!("  level {l}: {tris} triangles in {} clusters, {:.1} each, {:.1} vertices, {roots} roots, error to {e:.5}", of.len(), tris as f64 / of.len() as f64, verts as f64 / of.len() as f64);
    }
}
