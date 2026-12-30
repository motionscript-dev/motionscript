//! cargo run --release -p ms-clusters --example compare -- rock 100000
//! Every level against the modeler's `simplify`, which takes the whole mesh at once and all the time it wants.
mod meshes;
#[path = "meshes/near.rs"]
mod near;

fn off(made: &meshes::Made, whole: &near::Surface, tris: &[[u32; 3]]) -> (f64, f64) {
    let now = near::Surface::new(&made.positions, tris.iter().copied());
    let mut far: Vec<f64> = made.positions.iter().step_by((made.positions.len() / 100_000).max(1)).map(|p| now.far(*p)).collect();
    for t in tris.iter().step_by((tris.len() / 50_000).max(1)) {
        let [a, b, d] = t.map(|v| made.positions[v as usize]);
        far.push(whole.far([0, 1, 2].map(|k| (a[k] + b[k] + d[k]) / 3.0)));
    }
    far.sort_by(f64::total_cmp);
    (far[far.len() - 1], (far.iter().map(|v| v * v).sum::<f64>() / far.len() as f64).sqrt())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let tris = args.get(1).and_then(|a| a.parse().ok()).unwrap_or(100_000);
    let made = match args.first().map_or("land", |s| s) {
        "land" => meshes::land(tris),
        "statue" => meshes::statue(),
        "rock" => meshes::rock(tris),
        "hard" => meshes::hard(),
        part => meshes::hard_of(part),
    };
    let mesh = made.mesh();
    let whole = near::Surface::new(mesh.positions, mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]));
    let t = std::time::Instant::now();
    let c = ms_clusters::build(&mesh, 1);
    println!("clusters {:.2} s", t.elapsed().as_secs_f64());
    // As seen from so far that only the error counts.
    let mut errors: Vec<f32> = c.groups.iter().map(|g| g.error).collect();
    errors.sort_by(f32::total_cmp);
    let mut counts = Vec::new();
    println!("{:>9} {:>10} {:>10} {:>10}", "triangles", "says", "most", "rms");
    let mut next = mesh.indices.len() / 6;
    for i in 0..400 {
        let e = errors[(errors.len() - 1) * i / 399];
        let tris: Vec<[u32; 3]> = (0..c.clusters.len())
            .filter(|i| {
                let c0 = &c.clusters[*i];
                (c0.made == ms_clusters::NONE || c.groups[c0.made as usize].error <= e) && !(c0.parent != ms_clusters::NONE && c.groups[c0.parent as usize].error <= e)
            })
            .flat_map(|i| c.corners(i))
            .collect();
        if tris.len() <= next && !tris.is_empty() {
            let (most, rms) = off(&made, &whole, &tris);
            println!("{:>9} {e:>10.5} {most:>10.5} {rms:>10.6}", tris.len());
            counts.push(tris.len());
            next = tris.len() / 2;
        }
    }
    if args.get(2).is_some() {
        return;
    }
    let mut m = ms_model::Mesh { positions: made.positions.clone(), normals: made.normals.clone(), uvs: made.uvs.clone(), indices: made.indices.clone(), ..Default::default() };
    m.groups.push(ms_model::mesh::Group { start: 0, count: m.indices.len() as u32, part: 0 });
    let t = std::time::Instant::now();
    let shares: Vec<f64> = counts.iter().map(|c| *c as f64 * 3.0 / made.indices.len() as f64).collect();
    ms_model::detail::simplify::levels(&mut m, &shares);
    println!("modeler {:.2} s", t.elapsed().as_secs_f64());
    for l in &m.levels {
        let tris: Vec<[u32; 3]> = l.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
        let (most, rms) = off(&made, &whole, &tris);
        println!("{:>9} {:>10.5} {most:>10.5} {rms:>10.6}", tris.len(), l.error);
    }
}
