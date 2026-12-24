//! `displace`: moves the surface out and in by a seeded noise.

use super::refine::{MOST, split};
use super::surface::{Corner, Corners, Surface};
use super::{Displace, Job, Noise};
use crate::math::*;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

fn hash(p: [i32; 3], seed: u32) -> u32 {
    let mut h = seed.wrapping_mul(0x9e37_79b9) ^ 0x5bd1_e995;
    for v in p {
        h = (h ^ v as u32).wrapping_mul(0x85eb_ca6b);
        h ^= h >> 13;
        h = h.wrapping_mul(0xc2b2_ae35);
        h ^= h >> 16;
    }
    h
}

fn share(h: u32) -> f64 {
    h as f64 / u32::MAX as f64
}

/// From -1 to 1, a feature per unit of length. Creases are as round as `edge`, a triangle's side: a sharper one would
/// run across the triangles as a saw.
fn one(kind: Noise, p: D3, seed: u32, edge: f64) -> f64 {
    let cell = p.map(|v| v.floor());
    let f: D3 = std::array::from_fn(|i| p[i] - cell[i]);
    let cell = cell.map(|v| v as i32);
    let at = |d: [i32; 3]| hash(std::array::from_fn(|i| cell[i].wrapping_add(d[i])), seed);
    if kind == Noise::Cellular {
        let mut near = [4.0f64; 2];
        for i in 0..27 {
            let d = [i % 3 - 1, i / 3 % 3 - 1, i / 9 - 1];
            let h = at(d);
            let c: D3 = std::array::from_fn(|k| d[k] as f64 + share(h.rotate_left(11 * k as u32).wrapping_mul(0x9e37_79b9)) - f[k]);
            let c = dot(c, c);
            near = if c < near[0] { [c, near[0]] } else { [near[0], near[1].min(c)] };
        }
        let [a, b] = near.map(|v| (v + edge * edge).sqrt());
        let round = (2.0 * edge - (b - a)).max(0.0);
        return 1.0 - 2.0 * (a - round * round / (8.0 * edge)).clamp(0.0, 1.0);
    }
    // Slopes at the corners of a cell, so that there is no trace of the grid.
    let ease = f.map(|t| t * t * t * (t * (t * 6.0 - 15.0) + 10.0));
    let corner = |i: i32| {
        let d = [i & 1, i >> 1 & 1, i >> 2];
        let h = at(d);
        let slope: D3 = std::array::from_fn(|k| share(h.rotate_left(11 * k as u32).wrapping_mul(0x9e37_79b9)) * 2.0 - 1.0);
        dot(slope, std::array::from_fn(|k| f[k] - d[k] as f64))
    };
    let mix = |a: f64, b: f64, t: f64| a + (b - a) * t;
    let x = [0, 2, 4, 6].map(|i| mix(corner(i), corner(i + 1), ease[0]));
    let v = (mix(mix(x[0], x[1], ease[1]), mix(x[2], x[3], ease[1]), ease[2]) * 1.4).clamp(-1.0, 1.0);
    if kind == Noise::Ridged { 1.0 - 4.0 * (v * v + edge * edge).sqrt().min(1.0) } else { v }.max(-1.0)
}

fn noise(d: &Displace, p: D3) -> f64 {
    let (mut sum, mut most, mut much, mut size) = (0.0, 0.0, 1.0, d.size);
    for i in 0..d.octaves {
        // Finer than the triangles it would only be a flicker.
        if i > 0 && size < 2.0 * d.detail {
            break;
        }
        sum += much * one(d.noise, mul(p, 1.0 / size), d.seed.wrapping_mul(31).wrapping_add(i), (d.detail / size).min(0.5));
        most += much;
        (much, size) = (much * 0.5, size * 0.5);
    }
    sum / most
}

fn step(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    v * v * (3.0 - 2.0 * v)
}

/// Bytes a triangle takes, roughly.
const ROOM: u64 = 500;

pub fn displace(s: Surface, d: &Displace, job: &mut Job) -> Result<Surface, String> {
    let on = job.parts(&d.on);
    let height = |p: D3| {
        let over = |v: f64| if d.fade > 0.0 { step(v / d.fade) } else { (v > 0.0) as u8 as f64 };
        d.above.map_or(1.0, |h| over(p[1] - h)) * d.below.map_or(1.0, |h| over(h - p[1]))
    };
    let (low, high) = (d.above.unwrap_or(f64::MIN) - d.detail, d.below.unwrap_or(f64::MAX) + d.detail);
    let asked = |s: &Surface, f: u32| on.is_empty() || s.style_of(f).part.is_some_and(|p| on.contains(&p));
    let most = MOST.min(job.limits.room / ROOM as usize);
    let too_many = || Err(format!("with `detail` {} it would need more than {most} triangles, and there is no room for more; make `detail` larger", d.detail));
    // No triangle with sides that short has more area, so there will be as many at least.
    let area: f64 = (0..s.body.tris.len())
        .filter(|t| asked(&s, s.body.facets[*t]))
        .map(|t| s.corners(t))
        .filter(|c| c.iter().all(|p| p[1] > low && p[1] < high))
        .map(|[a, b, c]| 0.5 * len(cross(sub(b, a), sub(c, a))))
        .sum();
    if area > 0.434 * d.detail * d.detail * most as f64 {
        return too_many();
    }
    // Cut fine enough where it moves.
    let (mut points, mut tris, mut facets) = (s.body.points.clone(), s.body.tris.clone(), s.body.facets.clone());
    let fits = split(&mut points, &mut tris, &mut facets, most, &mut |p, f| {
        let long = (0..3).any(|k| len(sub(p[(k + 1) % 3], p[k])) > d.detail);
        long && p.iter().any(|p| p[1] > low) && p.iter().any(|p| p[1] < high) && asked(&s, f)
    });
    if !fits {
        return too_many();
    }
    let octaves = (1..d.octaves).take_while(|i| d.size / (1u64 << i) as f64 >= 2.0 * d.detail).count() as u64 + 1;
    job.take(tris.len() as u64, 60 + octaves * if d.noise == Noise::Cellular { 25 } else { 8 }, ROOM)?;
    let s = s.with(points, tris, facets);
    let n = s.body.points.len();
    let looks: Vec<[Corner; 3]> = (0..s.body.tris.len()).map(|t| s.body.tris[t].map(|v| s.look(t, s.body.points[v as usize]))).collect();
    // How much of the noise each corner takes.
    let mut mask: Vec<f64> = s.body.points.iter().map(|p| height(*p)).collect();
    if !on.is_empty() {
        let mut far = vec![if d.fade > 0.0 { f64::MAX } else { 1.0 }; n];
        let mut any = vec![0u8; n];
        for (t, tri) in s.body.tris.iter().enumerate() {
            tri.iter().for_each(|v| any[*v as usize] |= if asked(&s, s.body.facets[t]) { 1 } else { 2 });
        }
        let mut next: Vec<Vec<u32>> = vec![Vec::new(); n];
        for tri in &s.body.tris {
            (0..3).for_each(|k| next[tri[k] as usize].push(tri[(k + 1) % 3]));
        }
        // From the part's edges inwards, along the triangles.
        let mut queue = BinaryHeap::new();
        for v in (0..n).filter(|v| any[*v] & 2 != 0) {
            far[v] = 0.0;
            queue.push(Reverse((0u64, v as u32)));
        }
        while let Some(Reverse((at, v))) = queue.pop() {
            // Numbers above 0 are in order by their bits.
            let at = f64::from_bits(at);
            if at > far[v as usize] || at > d.fade {
                continue;
            }
            for &o in &next[v as usize] {
                let to = at + len(sub(s.body.points[o as usize], s.body.points[v as usize]));
                if to < far[o as usize] {
                    far[o as usize] = to;
                    queue.push(Reverse((to.to_bits(), o)));
                }
            }
        }
        for v in 0..n {
            mask[v] *= if any[v] & 2 != 0 { 0.0 } else if d.fade > 0.0 { step(far[v] / d.fade) } else { 1.0 };
        }
    }
    // Which way each corner goes: out from all the faces there.
    let mut ways: Vec<Vec<D3>> = vec![Vec::new(); n];
    for (tri, look) in s.body.tris.iter().zip(&looks) {
        for (v, c) in tri.iter().zip(look) {
            let list = &mut ways[*v as usize];
            if !list.iter().any(|o| dot(*o, c.normal) > 0.9999) {
                list.push(c.normal);
            }
        }
    }
    let ways: Vec<D3> = ways
        .iter()
        .map(|l| {
            let mean = unit(l.iter().fold([0.0; 3], |a, n| add(a, *n)));
            let least = l.iter().map(|n| dot(*n, mean)).fold(1.0, f64::min);
            mul(mean, 1.0 / least.max(0.6))
        })
        .collect();
    if let Some([a, b]) = d.slope {
        const EDGE: f64 = 8.0;
        for (m, w) in mask.iter_mut().zip(&ways) {
            let turn = acos(unit(*w)[1].clamp(-1.0, 1.0)) / TAU * 360.0;
            let from = if a <= 0.0 { 1.0 } else { step((turn - a) / EDGE + 0.5) };
            *m *= from * if b >= 180.0 { 1.0 } else { step((b - turn) / EDGE + 0.5) };
        }
    }
    // The slope of the mask over the surface.
    let mut rise = vec![([0.0; 3], 0.0); n];
    for (t, tri) in s.body.tris.iter().enumerate() {
        let p = tri.map(|v| s.body.points[v as usize]);
        let normal = s.plane(t);
        let g = (0..3).fold([0.0; 3], |g, k| add(g, mul(cross(normal, sub(p[(k + 2) % 3], p[(k + 1) % 3])), mask[tri[k] as usize])));
        let twice = len(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        for v in tri {
            let r = &mut rise[*v as usize];
            *r = (add(r.0, g), r.1 + twice);
        }
    }
    let h = 0.25 * d.detail;
    let moved: Vec<(D3, D3)> = (0..n)
        .map(|v| {
            let p = s.body.points[v];
            if mask[v] == 0.0 && rise[v].0 == [0.0; 3] {
                return (p, [0.0; 3]);
            }
            let f = noise(d, p);
            let slope: D3 = std::array::from_fn(|i| {
                let by = |s: f64| std::array::from_fn(|k| if k == i { p[k] + s * h } else { p[k] });
                (noise(d, by(1.0)) - noise(d, by(-1.0))) / (2.0 * h)
            });
            let g = add(mul(slope, mask[v]), mul(rise[v].0, f / rise[v].1.max(1e-300)));
            (add(p, mul(ways[v], d.amount * f * mask[v])), mul(g, d.amount))
        })
        .collect();
    let mut corners = Corners::new(n);
    let ids: Vec<[u32; 3]> = s
        .body
        .tris
        .iter()
        .zip(&looks)
        .map(|(tri, look)| {
            [0, 1, 2].map(|k| {
                let (at, g) = moved[tri[k] as usize];
                let normal = look[k].normal;
                corners.id(tri[k], Corner { at, normal: unit(sub(normal, sub(g, mul(normal, dot(g, normal))))), uv: look[k].uv })
            })
        })
        .collect();
    let style: Vec<u16> = s.body.facets.iter().map(|f| s.body.faces[*f as usize]).collect();
    if mask.iter().all(|m| *m == 0.0) {
        job.note("nothing here is where `on`, `above`, `below` and `slope` ask for".into());
    }
    let mut out = Surface::of_corners(moved.into_iter().map(|m| m.0).collect(), s.body.tris, corners.list, ids, &style, s.styles);
    out.open = s.open;
    Ok(out)
}
