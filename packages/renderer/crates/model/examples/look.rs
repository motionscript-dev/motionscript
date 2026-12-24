//! Draws recipes as clay, from six sides, without a GPU:
//!   cargo run --release -p ms-model --example look -- <recipe.json> <out.png> [wire] [parts] [size=600] [views=front,right]
use ms_model::{Mesh, build};

type V = [f32; 3];
fn dot(a: V, b: V) -> f32 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: V, b: V) -> V { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
fn unit(a: V) -> V { let l = dot(a, a).sqrt().max(1e-12); a.map(|v| v / l) }

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let text = std::fs::read_to_string(&args[0]).unwrap();
    let t = std::time::Instant::now();
    let b = match build(&text) {
        Ok(b) => b,
        Err(e) => { e.iter().for_each(|e| println!("  {e}")); std::process::exit(1) }
    };
    println!("{}: {:.0} ms, {} triangles", args[0], t.elapsed().as_secs_f64() * 1e3, b.mesh.indices.len() / 3);
    b.notes.iter().for_each(|n| println!("  note: {n}"));
    let opt = |k: &str| args.iter().find_map(|a| a.strip_prefix(k).map(|v| v.to_string()));
    let size: usize = opt("size=").map_or(600, |s| s.parse().unwrap());
    let all = [("front", 0.0, 0.0), ("quarter", 40.0, 12.0), ("right", 90.0, 0.0), ("back", 180.0, 0.0), ("low", -45.0, -8.0), ("top", 0.0, 89.0), ("left", -90.0, 0.0), ("backquarter", 145.0, 20.0), ("bottom", 0.0, -89.0)];
    let names = opt("views=").unwrap_or("front,quarter,right,back,low,top".into());
    let views: Vec<_> = names.split(',').map(|n| *all.iter().find(|v| v.0 == n).unwrap()).collect();
    let zoom: Option<Vec<f32>> = opt("zoom=").map(|z| z.split(',').map(|v| v.parse().unwrap()).collect());
    let (wire, parts) = (args.contains(&"wire".into()), args.contains(&"parts".into()));
    let cols = views.len().min(3);
    let rows = views.len().div_ceil(cols);
    let mut img = vec![0u8; cols * rows * size * size * 3];
    let mut lo = [f32::MAX; 3];
    let mut hi = [f32::MIN; 3];
    for p in &b.mesh.positions { for k in 0..3 { lo[k] = lo[k].min(p[k]); hi[k] = hi[k].max(p[k]); } }
    let mut c: V = [0, 1, 2].map(|k| (lo[k] + hi[k]) / 2.0);
    let mut half = (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f32::max) * 0.56;
    if let Some(z) = zoom { c = [z[0], z[1], z[2]]; half = z[3]; }
    println!("  box {lo:?} {hi:?}");
    for (i, v) in views.iter().enumerate() {
        let tile = draw(&b.mesh, c, half, v.1, v.2, size, wire, parts);
        let (x0, y0) = (i % cols * size, i / cols * size);
        for y in 0..size { for x in 0..size { for k in 0..3 { img[((y0 + y) * cols * size + x0 + x) * 3 + k] = tile[(y * size + x) * 3 + k]; } } }
    }
    std::fs::write(&args[1], png(cols * size, rows * size, &img)).unwrap();
}

#[allow(clippy::too_many_arguments)]
fn draw(m: &Mesh, c: V, half: f32, yaw: f32, pitch: f32, out: usize, wire: bool, parts: bool) -> Vec<u8> {
    let n = out * 2;
    let (sy, cy) = yaw.to_radians().sin_cos();
    let (sp, cp) = pitch.to_radians().sin_cos();
    let to: V = [sy * cp, sp, cy * cp];
    let right: V = [cy, 0.0, -sy];
    let up = cross(to, right);
    let mut depth = vec![f32::MIN; n * n];
    let mut normal = vec![[0.0f32; 3]; n * n];
    let mut color = vec![[0.80f32, 0.76, 0.71]; n * n];
    let mut line = vec![false; n * n];
    const COLORS: [V; 10] = [[0.80, 0.76, 0.71], [0.35, 0.45, 0.7], [0.75, 0.4, 0.25], [0.35, 0.55, 0.38], [0.85, 0.7, 0.3], [0.2, 0.2, 0.22], [0.6, 0.3, 0.5], [0.95, 0.93, 0.9], [0.5, 0.35, 0.25], [0.8, 0.5, 0.5]];
    for g in &m.groups {
        for t in m.indices[g.start as usize..(g.start + g.count) as usize].chunks_exact(3) {
            let p = [0, 1, 2].map(|k| {
                let q = m.positions[t[k] as usize];
                let d: V = [0, 1, 2].map(|i| (q[i] - c[i]) / half);
                [(dot(d, right) + 1.0) * n as f32 / 2.0, (1.0 - dot(d, up)) * n as f32 / 2.0, dot(d, to)]
            });
            let area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
            if area >= 0.0 { continue; }
            let (x0, x1) = (p.iter().map(|p| p[0]).fold(f32::MAX, f32::min).max(0.0) as usize, p.iter().map(|p| p[0]).fold(0.0, f32::max).min(n as f32 - 1.0) as usize);
            let (y0, y1) = (p.iter().map(|p| p[1]).fold(f32::MAX, f32::min).max(0.0) as usize, p.iter().map(|p| p[1]).fold(0.0, f32::max).min(n as f32 - 1.0) as usize);
            for y in y0..=y1.min(n - 1) {
                for x in x0..=x1.min(n - 1) {
                    let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                    let w = [0, 1, 2].map(|k| {
                        let (a, b) = (p[(k + 1) % 3], p[(k + 2) % 3]);
                        ((b[0] - a[0]) * (fy - a[1]) - (b[1] - a[1]) * (fx - a[0])) / area
                    });
                    if w.iter().any(|w| *w < 0.0) { continue; }
                    let z = (0..3).map(|k| w[k] * p[k][2]).sum::<f32>();
                    let i = y * n + x;
                    if z > depth[i] {
                        depth[i] = z;
                        normal[i] = unit([0, 1, 2].map(|j| (0..3).map(|k| w[k] * m.normals[t[k] as usize][j]).sum()));
                        color[i] = if parts { COLORS[g.part as usize % 10] } else { COLORS[0] };
                        line[i] = wire && (0..3).any(|k| {
                            let (a, b) = (p[(k + 1) % 3], p[(k + 2) % 3]);
                            w[k] * -area / ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt() < 0.7
                        });
                    }
                }
            }
        }
    }
    let view = |v: V| unit([0, 1, 2].map(|k| v[0] * right[k] + v[1] * up[k] + v[2] * to[k]));
    let (key, fill) = (view([-0.55, 0.65, 0.55]), view([0.8, 0.1, 0.5]));
    let mut lit = vec![[0.93f32, 0.93, 0.92]; n * n];
    for y in 0..n {
        for x in 0..n {
            let i = y * n + x;
            if depth[i] == f32::MIN { continue; }
            let nn = normal[i];
            // How much of the sky it sees, from the depths around, in three sizes.
            let mut open = 0.0;
            for s in 0..24 {
                let a = s as f32 * 2.399963 + ((x * 7 + y * 13) % 17) as f32;
                let r = [0.012, 0.035, 0.1][s % 3] * (0.4 + 0.6 * ((s * 5 % 8) as f32 / 8.0)) * n as f32 / 2.0;
                let (u, v) = (x as f32 + a.cos() * r, y as f32 + a.sin() * r);
                if u < 0.0 || v < 0.0 || u >= n as f32 || v >= n as f32 { open += 1.0; continue; }
                let d = depth[v as usize * n + u as usize];
                let rise = d - depth[i];
                let rr = r / (n as f32 / 2.0);
                let slope = -(dot(nn, right) * a.cos() - dot(nn, up) * a.sin()) / dot(nn, to).max(0.2) * rr;
                let over = (rise - slope) / rr;
                open += if d == f32::MIN || rise > 6.0 * rr { 1.0 } else { 1.0 - over.clamp(0.0, 1.0) };
            }
            let open = (open / 24.0).powf(1.4);
            // Shadow of the key light, by steps through the depths.
            let mut sun = dot(nn, key).max(0.0);
            if sun > 0.0 {
                let (dx, dy, dz) = (dot(key, right), -dot(key, up), dot(key, to));
                for s in 1..60 {
                    let f = s as f32 * 0.008;
                    let (u, v) = (x as f32 + dx * f * n as f32 / 2.0, y as f32 + dy * f * n as f32 / 2.0);
                    if u < 0.0 || v < 0.0 || u >= n as f32 || v >= n as f32 { break; }
                    let d = depth[v as usize * n + u as usize] - (depth[i] + dz * f);
                    if d > 0.012 && d < 0.35 { sun *= 0.25; break; }
                }
            }
            let sky = 0.5 + 0.5 * nn[1];
            let half = unit([0, 1, 2].map(|k| key[k] + to[k]));
            let shine = dot(nn, half).max(0.0).powi(30) * 0.12 * sun;
            let l = 0.85 * sun + 0.18 * dot(nn, fill).max(0.0) + open * (0.16 + 0.24 * sky);
            lit[i] = [0, 1, 2].map(|k| ((color[i][k] * l * [1.0, 0.98, 0.95][k] + shine).max(0.0) * 0.95).powf(1.0 / 2.0).min(1.0));
            if line[i] { lit[i] = lit[i].map(|v| v * 0.45); }
        }
    }
    let mut img = Vec::with_capacity(out * out * 3);
    for y in 0..out { for x in 0..out { for k in 0..3 {
        let s: f32 = [(0, 0), (1, 0), (0, 1), (1, 1)].iter().map(|(a, b)| lit[(2 * y + b) * n + 2 * x + a][k]).sum();
        img.push((s / 4.0 * 255.0) as u8);
    } } }
    img
}

fn png(w: usize, h: usize, rgb: &[u8]) -> Vec<u8> {
    let mut raw = Vec::new();
    for y in 0..h { raw.push(0); raw.extend(&rgb[y * w * 3..(y + 1) * w * 3]); }
    let table: Vec<u32> = (0..256u32).map(|i| (0..8).fold(i, |c, _| if c & 1 == 1 { 0xedb88320 ^ (c >> 1) } else { c >> 1 })).collect();
    let mut z = vec![0x78, 1];
    let blocks: Vec<&[u8]> = raw.chunks(65535).collect();
    for (i, b) in blocks.iter().enumerate() {
        z.push((i + 1 == blocks.len()) as u8);
        z.extend((b.len() as u16).to_le_bytes());
        z.extend((!(b.len() as u16)).to_le_bytes());
        z.extend(*b);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for v in &raw { a = (a + *v as u32) % 65521; b = (b + a) % 65521; }
    z.extend((b << 16 | a).to_be_bytes());
    let mut out = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let mut chunk = |kind: &[u8], data: &[u8]| {
        out.extend((data.len() as u32).to_be_bytes());
        let all: Vec<u8> = kind.iter().chain(data).copied().collect();
        let crc = !all.iter().fold(!0u32, |c, v| table[((c ^ *v as u32) & 255) as usize] ^ (c >> 8));
        out.extend(&all);
        out.extend(crc.to_be_bytes());
    };
    let mut head = Vec::new();
    head.extend((w as u32).to_be_bytes());
    head.extend((h as u32).to_be_bytes());
    head.extend([8, 2, 0, 0, 0]);
    chunk(b"IHDR", &head);
    chunk(b"IDAT", &z);
    chunk(b"IEND", &[]);
    out
}
