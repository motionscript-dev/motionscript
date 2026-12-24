//! Outlines carried through space: extrude, sweep and loft are all rows of the same outline with walls between them.

use crate::fast::sort_ids;
use super::curve::{Curve, carry, up_beside, ups_beside};
use super::outline::{Outline, area, fill, regions};
use super::{Shape, Source, face};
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
const SMOOTH: f64 = 0.8660254037844387;

/// One ring of an outline: its corners, and which of them look round.
struct Ring {
    smooth: Vec<bool>,
    /// The distance along it to each corner, and all the way round.
    along: Vec<f64>,
}

impl Ring {
    fn of(points: &[D2]) -> Ring {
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
fn walls(m: &mut Source, ring: &Ring, rows: &[Vec<D3>], v: &[f64], sharp: &[bool]) {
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

fn caps_of(region: &[Vec<D2>]) -> Result<Vec<[u32; 3]>, String> {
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

/// Rows of whole regions, with their ends closed.
fn skin(m: &mut Source, region: &[Vec<D2>], rows: &[Affine], sharp: &[bool], capped: bool) -> Result<(), String> {
    let mut v = vec![0.0];
    (1..rows.len()).for_each(|i| v.push(v[i - 1] + len(sub(rows[i].at, rows[i - 1].at))));
    let put = |a: &Affine, p: &D2| a.point([p[0], p[1], 0.0]);
    for ring in region {
        let rows: Vec<Vec<D3>> = rows.iter().map(|a| ring.iter().map(|p| put(a, p)).collect()).collect();
        walls(m, &Ring::of(ring), &rows, &v, sharp);
    }
    if capped {
        let tris = caps_of(region)?;
        for (f, a, way) in [(face::START, &rows[0], -1.0), (face::END, &rows[rows.len() - 1], 1.0)] {
            if a.column(0) == [0.0; 3] {
                continue; // Drawn out to a point.
            }
            let flat: Vec<D2> = region.iter().flatten().copied().collect();
            let points: Vec<D3> = flat.iter().map(|p| put(a, p)).collect();
            m.flat(f, &points, &flat, &tris, mul(cross(a.column(0), a.column(1)), way));
        }
    }
    Ok(())
}

/// The outline's y is kept as near to up as the path allows.
pub fn sweep(shape: &Shape) -> Result<Source, String> {
    let Shape::Sweep { outline, path, smooth, closed, segments, twist, end_scale, upright, capped } = shape else { unreachable!() };
    let mut path = path.clone();
    path.dedup_by(|a, b| len(sub(*a, *b)) < 1e-12);
    if *closed && path.len() > 1 && len(sub(path[0], path[path.len() - 1])) < 1e-12 {
        path.pop();
    }
    if path.len() < 2 + *closed as usize {
        return Err(format!("`points` needs at least {} different points", 2 + *closed as usize));
    }
    // Places, the way on from each, how far each leans on along it to meet a corner's miter, and which are corners.
    let (mut at, mut ways, mut leans, mut sharp) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    if *smooth {
        let count = (path.len() as u32 - !*closed as u32) * segments;
        let curve = Curve::new(path, *closed);
        for i in 0..=count {
            let t = if *closed && i == count { 0.0 } else { i as f64 / count as f64 };
            at.push(curve.point(t));
            ways.push(curve.way(t));
            leans.push([0.0; 3]);
            sharp.push(false);
        }
    } else {
        let n = path.len();
        let last = if *closed { n } else { n - 1 };
        let way = |i: usize| unit(sub(path[(i + 1) % n], path[i % n]));
        let miter = |i: usize| {
            let before = if i > 0 { way(i - 1) } else if *closed { way(n - 1) } else { way(0) };
            let after = if i < last || *closed { way(i % n) } else { before };
            (before, after, unit(add(before, after)))
        };
        for i in 0..=last {
            let (before, after, plane) = miter(i);
            let between = add(before, after);
            if len(between) < 0.1 {
                let p = path[i % n];
                return Err(format!("`points` turns back on itself at [{}, {}, {}]; add a point so that it turns in two steps", p[0], p[1], p[2]));
            }
            at.push(path[i % n]);
            ways.push(after);
            let lean = |plane: D3| mul(plane, 1.0 / dot(after, plane));
            leans.push(lean(plane));
            sharp.push(dot(before, after) < SMOOTH);
            for k in 1..if i < last { *segments } else { 1 } {
                // From one miter's lean to the next one's, so that no row reaches past another inside a corner.
                let t = k as f64 / *segments as f64;
                at.push(lerp(path[i % n], path[(i + 1) % n], t));
                ways.push(after);
                leans.push(lerp(lean(plane), lean(miter(i + 1).2), t));
                sharp.push(false);
            }
        }
    }
    if ways.iter().any(|w| len(*w) < 0.5) {
        return Err("`points` stops along the way; remove points that lie on each other".into());
    }
    let ups = if *upright { ups_beside(&ways) } else { carry(&ways, up_beside(ways[0]), *closed) };
    let mut length = vec![0.0];
    (1..at.len()).for_each(|i| length.push(length[i - 1] + len(sub(at[i], at[i - 1]))));
    let total = length[length.len() - 1];
    let rows: Vec<Affine> = (0..at.len())
        .map(|i| {
            let share = length[i] / total;
            let up = turn_about(ups[i], ways[i], twist * (PI / 180.0) * share);
            let k = 1.0 + (end_scale - 1.0) * share;
            // Slid along the way on, so both sides of a corner keep their width.
            let slide = |a: D3| mul(sub(a, mul(ways[i], dot(a, leans[i]))), k);
            Affine::columns(slide(cross(up, ways[i])), slide(up), ways[i], at[i])
        })
        .collect();
    let mut m = Source::default();
    for region in regions(outline)? {
        skin(&mut m, &region, &rows, &sharp, *capped && !*closed)?;
    }
    Ok(m)
}

/// The ring from where the ray along +x from its middle leaves it, and each corner's share of the way round.
fn unrolled(ring: &[D2]) -> (Vec<D2>, Vec<f64>) {
    let n = ring.len();
    let b = Bounds::of(&ring.iter().map(|p| [p[0], p[1], 0.0]).collect::<Vec<_>>());
    let y = (b.lo[1] + b.hi[1]) / 2.0;
    let mut start = (0, ring[0]);
    let mut far = f64::NEG_INFINITY;
    for i in 0..n {
        let (p, q) = (ring[i], ring[(i + 1) % n]);
        if (p[1] <= y) != (q[1] <= y) {
            let x = p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]);
            if x > far {
                far = x;
                start = (i, [x, y]);
            }
        }
    }
    let mut points = vec![start.1];
    points.extend((1..=n).map(|k| ring[(start.0 + k) % n]));
    let mut along = vec![0.0];
    (1..points.len()).for_each(|i| along.push(along[i - 1] + dist2(points[i], points[i - 1])));
    let total = along[n] + dist2(points[n], points[0]);
    (points, along.into_iter().map(|a| a / total).collect())
}

pub fn loft(sections: &[Section], smooth: bool, segments: u32, capped: bool) -> Result<Source, String> {
    let rings = sections.iter().map(|s| if s.outline.is_nothing() { Ok((vec![[0.0; 2]], vec![0.0])) } else { s.outline.ring().map(|r| unrolled(&r)) }).collect::<Result<Vec<_>, _>>()?;
    // Every section gets a corner wherever any of them has one.
    let mut shares: Vec<f64> = rings.iter().flat_map(|r| r.1.iter().copied()).collect();
    let mut order: Vec<u32> = (0..shares.len() as u32).collect();
    sort_ids(&mut order, &mut |a, b| shares[a as usize].total_cmp(&shares[b as usize]));
    shares = order.iter().map(|i| shares[*i as usize]).collect();
    shares.dedup_by(|a, b| *a - *b < 1e-6);
    while shares.len() > 1 && shares[shares.len() - 1] > 1.0 - 1e-6 {
        shares.pop();
    }
    let flat: Vec<Vec<D2>> = rings
        .iter()
        .map(|(points, along)| {
            shares
                .iter()
                .map(|&s| {
                    let i = along.partition_point(|a| *a <= s + 1e-6) - 1;
                    let (a, b) = (points[i], points[(i + 1) % points.len()]);
                    let run = along.get(i + 1).copied().unwrap_or(1.0) - along[i];
                    let t = if s <= along[i] || run <= 0.0 { 0.0 } else { (s - along[i]) / run };
                    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
                })
                .collect()
        })
        .collect();
    let mut rows: Vec<Vec<D3>> = flat.iter().zip(sections).map(|(r, s)| r.iter().map(|p| s.place.point([p[0], p[1], 0.0])).collect()).collect();
    let middle = |r: &[D3]| mul(r.iter().fold([0.0; 3], |a, b| add(a, *b)), 1.0 / r.len() as f64);
    let facing = |i: usize| cross(sections[i].place.column(0), sections[i].place.column(1));
    let on = sub(middle(&rows[1]), middle(&rows[0]));
    // Sections given from front to back would turn the surface inside out.
    let backwards = dot(facing(0), on) < 0.0;
    let mut m = Source::default();
    if capped {
        let ends = [(0, face::START, if backwards { 1.0 } else { -1.0 }), (sections.len() - 1, face::END, if backwards { -1.0 } else { 1.0 })];
        for (i, f, way) in ends {
            if sections[i].outline.is_nothing() {
                continue;
            }
            let tris = caps_of(std::slice::from_ref(&flat[i]))?;
            m.flat(f, &rows[i], &flat[i], &tris, mul(facing(i), way));
        }
    }
    let n = (rows.len() as u32 - 1) * segments;
    if smooth && rows.len() > 2 {
        let columns: Vec<Curve> = (0..shares.len()).map(|k| Curve::new(rows.iter().map(|r| r[k]).collect(), false)).collect();
        rows = (0..=n).map(|i| columns.iter().enumerate().map(|(k, c)| if i % segments == 0 { rows[(i / segments) as usize][k] } else { c.point(i as f64 / n as f64) }).collect()).collect();
    } else if segments > 1 {
        let between = |i: u32| (&rows[(i / segments) as usize], &rows[(i.div_ceil(segments)) as usize], (i % segments) as f64 / segments as f64);
        rows = (0..=n).map(between).map(|(a, b, t)| a.iter().zip(b).map(|(a, b)| lerp(*a, *b, t)).collect()).collect();
    }
    let sharp: Vec<bool> = (0..rows.len())
        .map(|l| {
            !smooth && l > 0 && l + 1 < rows.len() && (0..shares.len()).any(|k| dot(unit(sub(rows[l][k], rows[l - 1][k])), unit(sub(rows[l + 1][k], rows[l][k]))) < SMOOTH)
        })
        .collect();
    let mut v = vec![0.0];
    (1..rows.len()).for_each(|i| v.push(v[i - 1] + len(sub(middle(&rows[i]), middle(&rows[i - 1])))));
    let widest = (0..flat.len()).fold(0, |a, b| if area(&flat[b]) > area(&flat[a]) { b } else { a });
    let mut ring = Ring::of(&flat[widest]);
    // An edge anywhere along a corner's line is an edge all along it.
    for (f, _) in flat.iter().zip(sections).filter(|f| !f.1.outline.is_nothing()) {
        ring.smooth.iter_mut().zip(Ring::of(f).smooth).for_each(|(a, b)| *a &= b);
    }
    walls(&mut m, &ring, &rows, &v, &sharp);
    if backwards {
        let from = m.faces.last().unwrap().0 as usize * 3;
        m.indices[from..].chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        let first = m.indices[from..].iter().min().copied().unwrap() as usize;
        m.normals[first..].iter_mut().for_each(|n| *n = mul(*n, -1.0));
    }
    Ok(m)
}
