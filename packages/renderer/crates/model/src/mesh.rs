//! What the renderer draws: 32-bit positions, with corners split where the surface has an edge.

use crate::fast::Fnv;
use crate::exact::Plane;
use crate::solid::Solid;

#[derive(Default, Debug)]
pub struct Mesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

impl Mesh {
    pub fn hash(&self) -> u64 {
        let mut h = Fnv::default();
        self.positions.iter().chain(&self.normals).flatten().for_each(|v| h.word(v.to_bits()));
        self.indices.iter().for_each(|v| h.word(*v));
        h.0
    }
}

/// Smooth over edges whose faces turn less than the angle with cosine `crease`. `unit` is the size of a grid step.
pub fn mesh(s: &Solid, unit: f64, crease: f64) -> Mesh {
    let planes: Vec<Option<([f64; 3], f64)>> = (0..s.tris.len())
        .map(|t| {
            let v = s.corners(t);
            let e = |a: usize, i: usize| v[a][i] as f64 - v[0][i] as f64;
            let c = |i: usize, j: usize| e(1, i) * e(2, j) - e(1, j) * e(2, i);
            Plane::of(&v).map(|p| (p.unit_normal(), (c(1, 2).powi(2) + c(2, 0).powi(2) + c(0, 1).powi(2)).sqrt()))
        })
        .collect();
    let mut start = vec![0u32; s.verts.len() + 1];
    s.tris.iter().flatten().for_each(|&v| start[v as usize + 1] += 1);
    for i in 0..s.verts.len() {
        start[i + 1] += start[i];
    }
    let mut at = start.clone();
    let mut around = vec![0u32; s.tris.len() * 3];
    for (t, tri) in s.tris.iter().enumerate() {
        for &v in tri {
            around[at[v as usize] as usize] = t as u32;
            at[v as usize] += 1;
        }
    }
    let mut out = Mesh::default();
    out.indices.reserve(s.tris.len() * 3);
    // Per vertex, the corners made for it so far.
    let mut made: Vec<(u32, u32)> = vec![(u32::MAX, 0); s.verts.len()];
    for (t, tri) in s.tris.iter().enumerate() {
        let Some((n, _)) = planes[t] else { continue };
        for &v in tri {
            let mut sum = [0.0; 3];
            for &o in &around[start[v as usize] as usize..start[v as usize + 1] as usize] {
                if let Some((m, area)) = planes[o as usize]
                    && (n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) > crease
                {
                    (0..3).for_each(|i| sum[i] += m[i] * area);
                }
            }
            let l = (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt();
            let normal = sum.map(|v| (v / l) as f32);
            let (first, count) = made[v as usize];
            // Corners of one vertex are not always made in a row, so only the latest run is searched.
            let found = (0..count).map(|i| first + i).find(|&i| out.normals[i as usize] == normal);
            out.indices.push(found.unwrap_or_else(|| {
                let id = out.positions.len() as u32;
                out.positions.push(s.verts[v as usize].map(|c| (c as f64 * unit) as f32));
                out.normals.push(normal);
                made[v as usize] = if count > 0 && first + count == id { (first, count + 1) } else { (id, 1) };
                id
            }));
        }
    }
    out
}
