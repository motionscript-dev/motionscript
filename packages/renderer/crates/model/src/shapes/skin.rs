//! Rows of the same outline with walls between them, which extrusions, sweeps and lofts all are.

use super::outline::{Outline, fill, regions};
use super::{Source, face};
use crate::math::*;

/// An extrusion's rounded rim: it goes `size` out and `thickness` past each end.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bevel {
    pub size: f64,
    pub thickness: f64,
    pub offset: f64,
    pub segments: u32,
}

/// An outline placed in space, for a loft.
#[derive(Clone, Debug, PartialEq)]
pub struct Section {
    pub outline: Outline,
    pub place: Affine,
}

/// cos 30: an outline that turns by less is a curve.
pub(super) const SMOOTH: f64 = 0.8660254037844387;

/// One ring of an outline: its corners, and which of them look round.
pub(super) struct Ring {
    pub(super) smooth: Vec<bool>,
    /// The distance along it to each corner, and all the way round.
    along: Vec<f64>,
}

impl Ring {
    pub(super) fn of(points: &[D2]) -> Ring {
        let n = points.len();
        let mut along = vec![0.0];
        (1..=n).for_each(|i| along.push(along[i - 1] + dist2(points[i % n], points[i - 1])));
        let smooth = (0..n)
            .map(|i| {
                let (a, b) = (normal(points[(i + n - 1) % n], points[i]), normal(points[i], points[(i + 1) % n]));
                a[0] * b[0] + a[1] * b[1] > SMOOTH
            })
            .collect();
        Ring { smooth, along }
    }
}

fn normal(a: D2, b: D2) -> D2 {
    let l = dist2(a, b);
    [(b[1] - a[1]) / l, (a[0] - b[0]) / l]
}

/// Walls between rows of points. `v` is each row's texture height, and at a `sharp` row the wall has an edge.
pub(super) fn walls(m: &mut Source, ring: &Ring, rows: &[Vec<D3>], v: &[f64], sharp: &[bool]) {
    m.face(face::SIDE);
    let n = ring.smooth.len();
    let first = m.positions.len();
    let first_tri = m.indices.len();
    // Per row as drawn, which is twice where it is sharp: the corner starting each edge, and the one ending it.
    let mut drawn: Vec<(Vec<u32>, Vec<u32>)> = Vec::new();
    let mut group: Vec<usize> = Vec::new();
    for (l, row) in rows.iter().enumerate() {
        for _ in 0..1 + (sharp[l] && l > 0 && l + 1 < rows.len()) as usize {
            let (mut starts, mut ends) = (Vec::with_capacity(n), Vec::with_capacity(n));
            for i in 0..=n {
                let k = i % n;
                let g = (drawn.len() * n + k) * 2;
                if i < n {
                    starts.push(m.push(row[k], [0.0; 3], [ring.along[i], v[l]]));
                    group.push(if ring.smooth[k] { g } else { g + 1 });
                }
                if i > 0 {
                    ends.push(m.push(row[k], [0.0; 3], [ring.along[i], v[l]]));
                    group.push(g);
                }
            }
            drawn.push((starts, ends));
        }
    }
    let mut above = 0;
    for l in 0..rows.len() - 1 {
        let (a, b) = (above, above + 1);
        above = if sharp[l + 1] && l + 2 < rows.len() { b + 1 } else { b };
        for i in 0..n {
            let (p, q, r, s) = (drawn[a].0[i], drawn[a].1[i], drawn[b].1[i], drawn[b].0[i]);
            m.tri(p, q, r);
            m.tri(p, r, s);
        }
    }
    // Area-weighted, over each smooth run.
    let mut sums = vec![[0.0; 3]; drawn.len() * n * 2];
    for t in m.indices[first_tri..].chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| m.positions[i as usize]);
        let f = cross(sub(b, a), sub(c, a));
        for &i in t {
            let g = group[i as usize - first];
            sums[g] = add(sums[g], f);
        }
    }
    for (i, g) in group.iter().enumerate() {
        // Where the walls run into a point, some corners have no area of their own.
        let sum = [sums[*g], sums[*g ^ 1]].into_iter().find(|s| *s != [0.0; 3]).unwrap_or([0.0, 1.0, 0.0]);
        m.normals[first + i] = unit(sum);
    }
}

pub(super) fn caps_of(region: &[Vec<D2>]) -> Result<Vec<[u32; 3]>, String> {
    let rings: Vec<&[D2]> = region.iter().map(|r| r.as_slice()).collect();
    fill(&rings).map_err(|at| format!("its outline crosses or touches itself near [{:.4}, {:.4}]; move those points apart", at[0], at[1]))
}

/// Along z from 0 to `depth`, as core's extrusion.
pub fn extrude(outline: &[Outline], depth: f64, bevel: Option<Bevel>) -> Result<Source, String> {
    // How far each row is pushed out, and its z.
    let mut layers: Vec<D2> = Vec::new();
    match bevel {
        Some(b) => {
            let n = b.segments;
            let round = |k: u32| {
                let (s, c) = sin_cos_deg(k as f64 / n as f64 * 90.0);
                [b.size * s + b.offset, b.thickness * c]
            };
            layers.extend((0..n).map(|k| [round(k)[0], -round(k)[1]]));
            layers.extend([[b.size + b.offset, 0.0], [b.size + b.offset, depth]]);
            layers.extend((0..n).rev().map(|k| [round(k)[0], depth + round(k)[1]]));
        }
        None => layers.extend([[0.0, 0.0], [0.0, depth]]),
    }
    let v: Vec<f64> = layers.iter().map(|l| l[1]).collect();
    let sharp = vec![false; layers.len()];
    let mut m = Source::default();
    for region in regions(outline)? {
        let miters: Vec<Vec<D2>> = region
            .iter()
            .map(|ring| {
                let n = ring.len();
                (0..n)
                    .map(|i| {
                        let (a, b) = (normal(ring[(i + n - 1) % n], ring[i]), normal(ring[i], ring[(i + 1) % n]));
                        let (x, y) = (a[0] + b[0], a[1] + b[1]);
                        let l = (x * x + y * y).sqrt();
                        let l = if l > 0.0 { l } else { 1.0 };
                        let k = 1.0 / ((x * b[0] + y * b[1]) / l).max(0.25) / l;
                        [x * k, y * k]
                    })
                    .collect()
            })
            .collect();
        let at = |r: usize, i: usize, l: D2| [region[r][i][0] + miters[r][i][0] * l[0], region[r][i][1] + miters[r][i][1] * l[0], l[1]];
        let tris = caps_of(&region)?;
        for (l, f, z) in [(layers[0], face::BACK, -1.0), (layers[layers.len() - 1], face::FRONT, 1.0)] {
            let points: Vec<D3> = (0..region.len()).flat_map(|r| (0..region[r].len()).map(move |i| (r, i))).map(|(r, i)| at(r, i, l)).collect();
            let uvs: Vec<D2> = points.iter().map(|p| [p[0], p[1]]).collect();
            m.flat(f, &points, &uvs, &tris, [0.0, 0.0, z]);
        }
        for (r, ring) in region.iter().enumerate() {
            let rows: Vec<Vec<D3>> = layers.iter().map(|l| (0..ring.len()).map(|i| at(r, i, *l)).collect()).collect();
            walls(&mut m, &Ring::of(ring), &rows, &v, &sharp);
        }
    }
    Ok(m)
}
