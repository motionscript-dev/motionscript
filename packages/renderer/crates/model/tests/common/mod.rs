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
            let over = [(a, b), (b, c), (c, a)].iter().all(|&(x, y)| dot(cross(sub(y, x), sub(p, x)), n) >= 0.0);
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
