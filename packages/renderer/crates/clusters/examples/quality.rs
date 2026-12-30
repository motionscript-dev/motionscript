//! cargo run --release -p ms-clusters --example quality -- land 1000000 [pixels]
//! What views from ever farther draw, and how far off that is, sampled both ways and in pixels of a 1080p picture.
mod meshes;
#[path = "meshes/near.rs"]
mod near;
use ms_clusters::{Eye, cut};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let tris = args.get(1).and_then(|a| a.parse().ok()).unwrap_or(1_000_000);
    let made = match args.first().map_or("land", |s| s) {
        "land" => meshes::land(tris),
        "statue" => meshes::statue(),
        "rock" => meshes::rock(tris),
        "hard" => meshes::hard(),
        part => meshes::hard_of(part),
    };
    let pixels: f32 = args.get(2).and_then(|a| a.parse().ok()).unwrap_or(1.0);
    let mesh = made.mesh();
    let c = ms_clusters::build(&mesh, 6);
    let whole = near::Surface::new(mesh.positions, mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]));
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    mesh.positions.iter().for_each(|p| (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]))));
    let size = (0..3).map(|k| (hi[k] - lo[k]).powi(2)).sum::<f32>().sqrt();
    let scale = 540.0 / 20f32.to_radians().tan();
    println!("{} triangles, {pixels} pixels allowed", mesh.indices.len() / 3);
    println!("{:>9} {:>10} {:>9} {:>9} {:>9} {:>9} {:>9}", "far", "triangles", "says", "lost", "added", "99.9%", "turn");
    for far in [0.05, 0.2, 0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 32.0] {
        let eye = Eye { at: [(lo[0] + hi[0]) * 0.5 + size * far * 0.6, (lo[1] + hi[1]) * 0.5 + size * far * 0.5, (lo[2] + hi[2]) * 0.5 + size * far * 0.62], scale };
        let drawn = cut(&c, eye, pixels);
        let tris: Vec<[u32; 3]> = drawn.iter().flat_map(|i| c.corners(*i as usize)).collect();
        let says = drawn.iter().filter_map(|i| c.groups.get(c.clusters[*i as usize].made as usize)).map(|g| eye.sees(g)).fold(0.0, f32::max);
        let now = near::Surface::new(mesh.positions, tris.iter().copied());
        let on = |p: [f32; 3], d: f64| d * scale as f64 / (0..3).map(|k| (p[k] - eye.at[k]).powi(2)).sum::<f32>().sqrt() as f64;
        let every = (mesh.positions.len() / 200_000).max(1);
        let mut lost: Vec<f64> = mesh.positions.iter().step_by(every).map(|p| on(*p, now.far(*p))).collect();
        lost.sort_by(f64::total_cmp);
        let mut added = 0.0f64;
        let mut turn = 0.0f64;
        for t in tris.iter().step_by((tris.len() / 100_000).max(1)) {
            let [a, b, d] = t.map(|v| mesh.positions[v as usize]);
            for w in [[1.0 / 3.0; 3], [0.5, 0.5, 0.0], [0.0, 0.5, 0.5], [0.5, 0.0, 0.5]] {
                let p = [0, 1, 2].map(|k| a[k] * w[0] + b[k] * w[1] + d[k] * w[2]);
                added = added.max(on(p, whole.far(p)));
            }
            let _ = &mut turn;
        }
        println!("{far:>9} {:>10} {says:>9.3} {:>9.3} {added:>9.3} {:>9.3}", tris.len(), lost.last().unwrap(), lost[lost.len() * 999 / 1000]);
    }
}
