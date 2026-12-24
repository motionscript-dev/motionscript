//! Seeded noise, with how it rises.

use crate::math::*;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Noise {
    Value,
    Ridged,
    Cellular,
}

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
/// run across the triangles as a saw. And how it rises.
fn one(kind: Noise, p: D3, seed: u32, edge: f64) -> (f64, D3) {
    let cell = p.map(|v| v.floor());
    let f: D3 = std::array::from_fn(|i| p[i] - cell[i]);
    let cell = cell.map(|v| v as i32);
    let at = |d: [i32; 3]| hash(std::array::from_fn(|i| cell[i].wrapping_add(d[i])), seed);
    if kind == Noise::Cellular {
        let mut near = [4.0f64; 2];
        let mut ways = [[0.0; 3]; 2];
        for i in 0..27 {
            let d = [i % 3 - 1, i / 3 % 3 - 1, i / 9 - 1];
            let h = at(d);
            let c: D3 = std::array::from_fn(|k| d[k] as f64 + share(h.rotate_left(11 * k as u32).wrapping_mul(0x9e37_79b9)) - f[k]);
            let l = dot(c, c);
            if l < near[0] {
                (near, ways) = ([l, near[0]], [c, ways[0]]);
            } else if l < near[1] {
                (near[1], ways[1]) = (l, c);
            }
        }
        let [a, b] = near.map(|v| (v + edge * edge).sqrt());
        let round = (2.0 * edge - (b - a)).max(0.0);
        let v = a - round * round / (8.0 * edge);
        let k = round / (4.0 * edge);
        let slope = if v < 1.0 { sub(mul(ways[0], 2.0 * (1.0 - k) / a), mul(ways[1], -2.0 * k / b)) } else { [0.0; 3] };
        return (1.0 - 2.0 * v.clamp(0.0, 1.0), slope);
    }
    // Slopes at the corners of a cell, so that there is no trace of the grid.
    let ease = f.map(|t| t * t * t * (t * (t * 6.0 - 15.0) + 10.0));
    let steep = f.map(|t| 30.0 * t * t * (t - 1.0) * (t - 1.0));
    let corner = |i: i32| {
        let d = [i & 1, i >> 1 & 1, i >> 2];
        let h = at(d);
        let slope: D3 = std::array::from_fn(|k| share(h.rotate_left(11 * k as u32).wrapping_mul(0x9e37_79b9)) * 2.0 - 1.0);
        (dot(slope, std::array::from_fn(|k| f[k] - d[k] as f64)), slope)
    };
    let mix = |a: (f64, D3), b: (f64, D3), k: usize| {
        let mut slope = lerp(a.1, b.1, ease[k]);
        slope[k] += (b.0 - a.0) * steep[k];
        (a.0 + (b.0 - a.0) * ease[k], slope)
    };
    let x = [0, 2, 4, 6].map(|i| mix(corner(i), corner(i + 1), 0));
    let (v, slope) = mix(mix(x[0], x[1], 1), mix(x[2], x[3], 1), 2);
    let (v, slope) = ((v * 1.4).clamp(-1.0, 1.0), mul(slope, 1.4));
    if kind != Noise::Ridged {
        return (v, slope);
    }
    let l = (v * v + edge * edge).sqrt();
    ((1.0 - 4.0 * l.min(1.0)).max(-1.0), if l < 0.5 { mul(slope, -4.0 * v / l) } else { [0.0; 3] })
}

/// Several, each half as large and as strong as the one before. Without those smaller than two edges, which would only
/// be a flicker.
pub fn noise_and_slope(kind: Noise, p: D3, first: f64, seed: u32, octaves: u32, edge: f64) -> (f64, D3) {
    let (mut sum, mut slope, mut most, mut much, mut size) = (0.0, [0.0; 3], 0.0, 1.0, first);
    for i in 0..octaves {
        if i > 0 && size < 2.0 * edge {
            break;
        }
        let (v, s) = one(kind, mul(p, 1.0 / size), seed.wrapping_mul(31).wrapping_add(i), (edge / size).min(0.5));
        sum += much * v;
        slope = add(slope, mul(s, much / size));
        most += much;
        (much, size) = (much * 0.5, size * 0.5);
    }
    (sum / most, mul(slope, 1.0 / most))
}
