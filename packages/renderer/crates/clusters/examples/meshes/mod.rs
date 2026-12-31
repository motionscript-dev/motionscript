//! The meshes of the bench, and one that is hard to simplify.
#![allow(dead_code)]

use ms_clusters::Mesh;

#[derive(Default, Clone)]
pub struct Made {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    pub colors: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

impl Made {
    pub fn mesh(&self) -> Mesh<'_> {
        Mesh { positions: &self.positions, normals: &self.normals, uvs: &self.uvs, colors: &self.colors, indices: &self.indices, part: false }
    }
    pub fn bytes(&self) -> usize {
        self.positions.len() * 12 + self.normals.len() * 12 + self.uvs.len() * 8 + self.colors.len() * 12 + self.indices.len() * 4
    }
    /// A sheet of `w` by `h` faces, its normals from the surface itself.
    fn sheet(&mut self, w: usize, h: usize, uvs: bool, f: &dyn Fn(f64, f64) -> [f64; 3]) {
        let first = self.positions.len() as u32;
        let e = 1e-4;
        for y in 0..=h {
            for x in 0..=w {
                let (u, v) = (x as f64 / w as f64, y as f64 / h as f64);
                let (a, b, c, d) = (f(u - e, v), f(u + e, v), f(u, v - e), f(u, v + e));
                let (s, t) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| d[k] - c[k]));
                let n = [t[1] * s[2] - t[2] * s[1], t[2] * s[0] - t[0] * s[2], t[0] * s[1] - t[1] * s[0]];
                let l = n.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-30);
                self.positions.push(f(u, v).map(|v| v as f32));
                self.normals.push(n.map(|v| (v / l) as f32));
                if uvs {
                    self.uvs.push([u as f32, v as f32]);
                }
            }
        }
        for y in 0..h as u32 {
            for x in 0..w as u32 {
                let k = first + y * (w as u32 + 1) + x;
                let n = k + w as u32 + 1;
                self.indices.extend([k, n, k + 1, k + 1, n, n + 1]);
            }
        }
    }
}

fn height(mut x: f64, mut z: f64) -> f64 {
    let (mut h, mut a, mut f) = (0.0, 14.0, 0.018);
    for i in 0..6 {
        let i = i as f64;
        h += a * (x * f + i * 1.7).sin() * (z * f * 1.1 + i * 2.3).cos();
        a *= 0.45;
        f *= 2.13;
        (x, z) = (x * 0.8 - z * 0.6, x * 0.6 + z * 0.8);
    }
    h
}

/// b1 of the bench.
pub fn land(tris: usize) -> Made {
    let s = (tris as f64 / 2.0).sqrt().round() as usize;
    let mut m = Made::default();
    m.sheet(s, s, false, &|u, v| {
        let (x, z) = ((u - 0.5) * 600.0, (v - 0.5) * 600.0);
        [x, height(x, z), z]
    });
    m
}

/// b2 of the bench: 200,000 triangles, its poles without size and its seam with one normal.
pub fn statue() -> Made {
    let mut m = Made::default();
    m.sheet(316, 316, false, &|u, v| {
        let (a, p) = (-u * std::f64::consts::TAU, v * std::f64::consts::PI);
        let k = 1.0 + 0.22 * (p * 5.0 + 1.0).sin() + 0.05 * (a * 9.0).sin() * (p * 11.0).sin() + 0.012 * (a * 60.0).sin() * (p * 50.0).sin();
        [p.sin() * a.cos() * 0.6 * k, -p.cos() * 1.4 + 1.4, p.sin() * a.sin() * 0.6 * k]
    });
    // As the bench's, whose first and last column are one line.
    for y in 0..=316usize {
        (m.positions[y * 317 + 316], m.normals[y * 317 + 316]) = (m.positions[y * 317], m.normals[y * 317]);
    }
    for x in 0..=316usize {
        (m.positions[x], m.positions[316 * 317 + x]) = ([0.0, 0.0, 0.0], [0.0, 2.8, 0.0]);
        (m.normals[x], m.normals[316 * 317 + x]) = ([0.0, -1.0, 0.0], [0.0, 1.0, 0.0]);
    }
    m
}

fn noise(p: [f64; 3]) -> f64 {
    let at = |x: i64, y: i64, z: i64| {
        let h = (x as u64).wrapping_mul(0x9e3779b97f4a7c15) ^ (y as u64).wrapping_mul(0xc2b2ae3d27d4eb4f) ^ (z as u64).wrapping_mul(0x165667b19e3779f9);
        let h = (h ^ h >> 31).wrapping_mul(0xbf58476d1ce4e5b9);
        ((h ^ h >> 29) >> 40) as f64 / (1u64 << 24) as f64
    };
    let c = p.map(|v| v.floor());
    let f = [0, 1, 2].map(|k| p[k] - c[k]).map(|v| v * v * (3.0 - 2.0 * v));
    let mut sum = 0.0;
    for i in 0..8 {
        let o = [i & 1, i >> 1 & 1, i >> 2 & 1];
        let w: f64 = (0..3).map(|k| if o[k] == 1 { f[k] } else { 1.0 - f[k] }).product();
        sum += w * at(c[0] as i64 + o[0], c[1] as i64 + o[1], c[2] as i64 + o[2]);
    }
    sum
}

/// Closed, rough at every size, like a scan. One vertex to a place.
pub fn rock(tris: usize) -> Made {
    let s = (tris as f64 / 12.0).sqrt().round() as i32;
    let mut m = Made::default();
    let mut seen = std::collections::HashMap::new();
    let mut at = |m: &mut Made, c: [i32; 3]| {
        *seen.entry(c).or_insert_with(|| {
            let p = c.map(|v| v as f64 / s as f64 * 2.0 - 1.0).map(|v| (v * 0.785).tan());
            let l = p.iter().map(|v| v * v).sum::<f64>().sqrt();
            let d = p.map(|v| v / l);
            let mut r = 1.0;
            let (mut a, mut f) = (0.35, 1.7);
            for _ in 0..8 {
                r += a * (noise(d.map(|v| v * f + 17.3)) - 0.5);
                (a, f) = (a * 0.5, f * 2.1);
            }
            m.positions.push([d[0] * r * 1.3, d[1] * r * 0.8, d[2] * r].map(|v| v as f32));
            m.positions.len() as u32 - 1
        })
    };
    for face in 0..6 {
        let k = face % 3;
        for y in 0..s {
            for x in 0..s {
                let mut corner = |dx: i32, dy: i32| {
                    let mut c = [0; 3];
                    (c[k], c[(k + 1) % 3], c[(k + 2) % 3]) = (if face < 3 { s } else { 0 }, x + dx, y + dy);
                    at(&mut m, c)
                };
                let [a, b, c, d] = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
                if face < 3 { m.indices.extend([a, b, c, a, c, d]) } else { m.indices.extend([a, c, b, a, d, c]) }
            }
        }
    }
    let mut n = vec![[0.0f64; 3]; m.positions.len()];
    for t in m.indices.chunks_exact(3) {
        let [a, b, c] = [0, 1, 2].map(|k| m.positions[t[k] as usize].map(|v| v as f64));
        let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
        let x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        t.iter().for_each(|i| (0..3).for_each(|k| n[*i as usize][k] += x[k]));
    }
    m.normals = n.iter().map(|n| { let l = n.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-300); n.map(|v| (v / l) as f32) }).collect();
    m
}

/// So that two sheets that meet have the same bits there.
fn closed(p: [f64; 3]) -> [f64; 3] {
    p.map(|v| (v * 65536.0).round() / 65536.0)
}

/// Thin wires, thin plates with sharp edges, blades that are open sheets, and a ball whose UVs are cut in eight.
pub fn hard() -> Made {
    hard_of("wires plates blades ball")
}

pub fn hard_of(parts: &str) -> Made {
    let mut m = Made::default();
    for i in 0..if parts.contains("wires") { 12 } else { 0 } {
        let o = i as f64 * 0.17 - 1.0;
        m.sheet(400, 10, true, &move |u, v| {
            let (a, b) = (u * 9.0 * std::f64::consts::TAU / 3.0, v * std::f64::consts::TAU);
            let r = 0.3 + 0.006 * b.cos();
            [o + r * a.cos() * 0.5, u * 2.0 - 1.0 + 0.006 * b.sin(), r * a.sin()]
        });
    }
    for i in 0..if parts.contains("plates") { 30 } else { 0 } {
        let (x, w, h, d) = (i as f64 * 0.07 - 1.0, 0.004, 0.8, 0.6);
        for side in 0..6 {
            let n = |k: usize| if k == side % 3 { 1 } else { 24 };
            let (a, b) = ((side + 1) % 3, (side + 2) % 3);
            m.sheet(n(a).max(4), n(b).max(4), true, &move |u, v| {
                let mut p = [0.0; 3];
                let s = if side < 3 { 1.0 } else { -1.0 };
                (p[side % 3], p[a], p[b]) = (s, (u * 2.0 - 1.0) * -s, v * 2.0 - 1.0);
                closed([x + p[0] * w, p[1] * h * 0.5, 1.0 + p[2] * d * 0.5])
            });
        }
    }
    for i in 0..if parts.contains("blades") { 400 } else { 0 } {
        let (x, z) = ((i % 20) as f64 * 0.1 - 1.0, (i / 20) as f64 * 0.05 - 2.0);
        m.sheet(4, 24, true, &move |u, v| [x + (u - 0.5) * 0.02 * (1.0 - v * 0.9), v * 0.5, z + v * v * 0.2]);
    }
    for i in 0..if parts.contains("ball") { 8 } else { 0 } {
        m.sheet(40, 160, true, &move |u, v| {
            let (a, b) = (-(i as f64 + u) / 8.0 * std::f64::consts::TAU, v * std::f64::consts::PI);
            closed([2.0 + b.sin() * a.cos() * 0.6, -b.cos() * 0.6, b.sin() * a.sin() * 0.6])
        });
    }
    m
}
