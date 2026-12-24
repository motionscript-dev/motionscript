//! Ways to look at a mesh that share no code with the modeler.
#![allow(dead_code)]

use ms_model::math::*;
use std::collections::HashMap;

pub fn winding(tris: &[[D3; 3]], p: D3) -> f64 {
    let mut sum = 0.0;
    for t in tris {
        let [a, b, c] = t.map(|c| sub(c, p));
        let l = [len(a), len(b), len(c)];
        sum += 2.0 * dot(a, cross(b, c)).atan2(l[0] * l[1] * l[2] + dot(a, b) * l[2] + dot(b, c) * l[0] + dot(c, a) * l[1]);
    }
    sum / (4.0 * PI)
}

pub fn distance(tris: &[[D3; 3]], p: D3) -> f64 {
    let to_edge = |a: D3, b: D3| {
        let ab = sub(b, a);
        let t = (dot(sub(p, a), ab) / dot(ab, ab).max(1e-300)).clamp(0.0, 1.0);
        len(sub(p, add(a, mul(ab, t))))
    };
    tris.iter()
        .map(|&[a, b, c]| {
            let n = unit(cross(sub(b, a), sub(c, a)));
            // A triangle without area is over nothing.
            let over = n != [0.0; 3] && [(a, b), (b, c), (c, a)].iter().all(|&(x, y)| dot(cross(sub(y, x), sub(p, x)), n) >= 0.0);
            if over { dot(sub(p, a), n).abs() } else { to_edge(a, b).min(to_edge(b, c)).min(to_edge(c, a)) }
        })
        .fold(f64::MAX, f64::min)
}

/// Edges of the drawn mesh without a partner, corners in one place taken as one.
pub fn open_edges(positions: &[[f32; 3]], indices: &[u32]) -> usize {
    let mut ids: HashMap<[u32; 3], u32> = HashMap::new();
    let id: Vec<u32> = positions
        .iter()
        .map(|p| {
            let next = ids.len() as u32;
            *ids.entry(p.map(|v| (v + 0.0).to_bits())).or_insert(next)
        })
        .collect();
    let mut edges: HashMap<(u32, u32), i32> = HashMap::new();
    for t in indices.chunks_exact(3) {
        for k in 0..3 {
            let (a, b) = (id[t[k] as usize], id[t[(k + 1) % 3] as usize]);
            if a != b {
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
    }
    edges.values().map(|n| n.unsigned_abs() as usize).sum()
}

/// Edges over which the light would break: where the normals on the two sides differ by more than `most` degrees
/// though the surface turns by less than `bend`. How much they differ, how long the edge is, and where.
pub fn breaks(positions: &[[f32; 3]], normals: &[[f32; 3]], indices: &[u32], most: f64, bend: f64) -> Vec<(f64, f64, D3)> {
    let wide = |v: [f32; 3]| v.map(|v| v as f64);
    let angle = |a: D3, b: D3| dot(unit(a), unit(b)).clamp(-1.0, 1.0).acos().to_degrees();
    let mut edges: HashMap<([u32; 3], [u32; 3]), (u32, u32, D3)> = HashMap::new();
    let mut out = Vec::new();
    for t in indices.chunks_exact(3) {
        let p = [0, 1, 2].map(|k| wide(positions[t[k] as usize]));
        let plane = cross(sub(p[1], p[0]), sub(p[2], p[0]));
        // Too thin to be seen.
        if len(plane) < 1e-5 * (0..3).map(|k| len(sub(p[(k + 1) % 3], p[k]))).fold(0.0, f64::max) {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let key = |c: u32| positions[c as usize].map(|v| (v + 0.0).to_bits());
            if let Some((c, d, other)) = edges.remove(&(key(b), key(a))) {
                let n = |c: u32| wide(normals[c as usize]);
                let differ = angle(n(a), n(d)).max(angle(n(b), n(c)));
                let (x, y) = (p[k], p[(k + 1) % 3]);
                if differ > most && angle(plane, other) < bend {
                    out.push((differ, len(sub(y, x)), mul(add(x, y), 0.5)));
                }
            } else {
                edges.insert((key(a), key(b)), (a, b, plane));
            }
        }
    }
    out.sort_by(|a, b| b.1.total_cmp(&a.1));
    out
}
