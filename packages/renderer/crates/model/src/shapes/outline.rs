//! Flat outlines: what extrude, sweep and loft are drawn from.

use super::curve::through;
use super::tangle::untangled;
use crate::exact::{Plane, Point, V3};
use crate::fast::FastMap;
use crate::decimal::short;
use crate::math::*;
use ms_solid::triangulate::{Edge, triangulate};

/// A closed line in a plane, y up. Its end is joined to its start.
#[derive(Clone, Debug, PartialEq)]
pub enum Outline {
    Points { points: Vec<D2>, smooth: bool, segments: u32 },
    Circle { radius: D2, segments: u32 },
    Rect { size: D2, corner_radius: f64, segments: u32 },
}

impl Outline {
    pub fn corners(&self) -> u64 {
        match self {
            Outline::Points { points, smooth, segments } => points.len() as u64 * if *smooth { *segments as u64 } else { 1 },
            Outline::Circle { segments, .. } => *segments as u64,
            Outline::Rect { segments, .. } => 4 * (*segments as u64 + 1),
        }
    }

    /// Whether one of its sizes is 0.
    pub fn is_nothing(&self) -> bool {
        matches!(self, Outline::Circle { radius: size, .. } | Outline::Rect { size, .. } if size.contains(&0.0))
    }

    /// Counter-clockwise, without repeats.
    pub fn ring(&self) -> Result<Vec<D2>, String> {
        let mut ring = match self {
            Outline::Points { points, smooth: false, .. } => points.clone(),
            Outline::Points { points, segments, .. } => through(points, true, *segments),
            Outline::Circle { radius, segments } => {
                (0..*segments).map(|i| sin_cos(i as f64 / *segments as f64 * TAU)).map(|(s, c)| [radius[0] * c, radius[1] * s]).collect()
            }
            Outline::Rect { size, corner_radius, segments } => {
                let r = corner_radius.min(size[0] / 2.0).min(size[1] / 2.0);
                let mut out = Vec::new();
                for (q, (sx, sy)) in [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)].into_iter().enumerate() {
                    let middle = [sx * (size[0] / 2.0 - r), sy * (size[1] / 2.0 - r)];
                    let steps = if r > 0.0 { *segments } else { 0 };
                    for i in 0..=steps {
                        let (s, c) = sin_cos_deg(q as f64 * 90.0 + if steps > 0 { i as f64 / steps as f64 * 90.0 } else { 0.0 });
                        out.push([middle[0] + r * c, middle[1] + r * s]);
                    }
                }
                out
            }
        };
        let size = ring.iter().map(|p| p[0].abs() + p[1].abs()).fold(0.0, f64::max);
        let eps = size * 1e-7;
        ring.dedup_by(|a, b| dist2(*a, *b) <= eps);
        while ring.len() > 1 && dist2(ring[0], ring[ring.len() - 1]) <= eps {
            ring.pop();
        }
        let first = ring.first().copied().unwrap_or_default();
        let off = |p: &D2| [p[0] - first[0], p[1] - first[1]];
        let far = ring.iter().map(off).fold([0.0; 2], |a, b| if dist2(b, [0.0; 2]) > dist2(a, [0.0; 2]) { b } else { a });
        if ring.len() < 3 || ring.iter().map(off).all(|p| (p[0] * far[1] - p[1] * far[0]).abs() <= 2.0 * eps * size) {
            return Err("it encloses nothing: its points are on one line; give at least three points in order around it".into());
        }
        if area(&ring) < 0.0 {
            ring.reverse();
        }
        Ok(ring)
    }
}

pub fn area(ring: &[D2]) -> f64 {
    let n = ring.len();
    (0..n).map(|i| (ring[i], ring[(i + 1) % n])).map(|(a, b)| a[0] * b[1] - a[1] * b[0]).sum::<f64>() / 2.0
}

/// Whether the ring goes around it, as the non-zero rule has it.
pub(super) fn inside(p: D2, ring: &[D2]) -> bool {
    let n = ring.len();
    let mut around = 0;
    for i in 0..n {
        let (a, b) = (ring[i], ring[(i + n - 1) % n]);
        if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
            around += if a[1] > p[1] { 1 } else { -1 };
        }
    }
    around != 0
}

/// A counter-clockwise ring, then its holes, clockwise, and the triangles over them.
pub type Region = (Vec<Vec<D2>>, Vec<[u32; 3]>);

/// Outlines as solid regions. One inside an odd number of others is a hole. What crosses is filled by the non-zero rule.
pub fn regions(outlines: &[Outline]) -> Result<Vec<Region>, String> {
    let rings = outlines.iter().filter(|o| !o.is_nothing()).map(|o| o.ring()).collect::<Result<Vec<_>, _>>()?;
    let nested = nested(&rings, &|j, i| inside(rings[i][0], &rings[j]));
    if rings.is_empty() || !nested.is_empty() && apart(&nested) {
        if let Ok(done) = filled(nested) {
            return Ok(done);
        }
    }
    // Each by itself first, so that one that crosses itself is a hole, or none, as a whole.
    let holds = |j: usize, i: usize| rings[i].iter().all(|p| inside(*p, &rings[j]));
    let mut all: Vec<Vec<D2>> = Vec::new();
    for i in 0..rings.len() {
        let hole = (0..rings.len()).filter(|&j| j != i && holds(j, i) && !holds(i, j)).count() % 2 == 1;
        for mut ring in untangled(&rings[i..=i], false).ok_or(TANGLE)?.into_iter().flatten() {
            if hole {
                ring.reverse();
            }
            all.push(ring);
        }
    }
    filled(untangled(&all, true).ok_or(TANGLE)?).map_err(crosses)
}

/// What one counter-clockwise ring encloses, by the non-zero rule where it crosses itself.
pub(super) fn enclosed(ring: Vec<D2>) -> Result<Vec<Region>, String> {
    match fill(&[&ring]) {
        Ok(tris) => Ok(vec![(vec![ring], tris)]),
        Err(_) => filled(untangled(&[ring], false).ok_or(TANGLE)?).map_err(crosses),
    }
}

const TANGLE: &str = "its outline crosses itself too often to be followed; use fewer points";
pub(super) fn crosses(at: D2) -> String {
    format!("its outline crosses or touches itself near [{}, {}]; move those points apart", short(at[0]), short(at[1]))
}

#[inline(never)]
pub(super) fn around(rings: &[Vec<D2>]) -> Bounds {
    let mut all: Vec<D3> = Vec::new();
    for r in rings {
        all.extend(r.iter().map(|p| [p[0], p[1], 0.0]));
    }
    Bounds::of(&all)
}

/// Whether no region reaches into another.
fn apart(regions: &[Vec<Vec<D2>>]) -> bool {
    let boxes: Vec<Bounds> = regions.iter().map(|r| around(&r[..1])).collect();
    let near = (0..boxes.len()).any(|i| (0..i).any(|j| (0..2).all(|k| boxes[i].lo[k] <= boxes[j].hi[k] && boxes[j].lo[k] <= boxes[i].hi[k])));
    !near || fill(&regions.iter().flatten().map(|r| r.as_slice()).collect::<Vec<_>>()).is_ok()
}

fn filled(regions: Vec<Vec<Vec<D2>>>) -> Result<Vec<Region>, D2> {
    let mut out = Vec::with_capacity(regions.len());
    for r in regions {
        let tris = fill(&r.iter().map(|r| r.as_slice()).collect::<Vec<_>>())?;
        out.push((r, tris));
    }
    Ok(out)
}

fn nested(rings: &[Vec<D2>], inside: &dyn Fn(usize, usize) -> bool) -> Vec<Vec<Vec<D2>>> {
    // Two that cross can each hold a point of the other.
    let holds = |j: usize, i: usize| j != i && inside(j, i) && !inside(i, j);
    let depth: Vec<usize> = (0..rings.len()).map(|i| (0..rings.len()).filter(|&j| holds(j, i)).count()).collect();
    let mut out: Vec<(usize, Vec<Vec<D2>>)> = Vec::new();
    for i in (0..rings.len()).filter(|&i| depth[i] % 2 == 0) {
        out.push((i, vec![rings[i].clone()]));
    }
    for i in (0..rings.len()).filter(|&i| depth[i] % 2 == 1) {
        if let Some(o) = out.iter_mut().find(|o| depth[o.0] + 1 == depth[i] && holds(o.0, i)) {
            o.1.push(rings[i].iter().rev().copied().collect());
        }
    }
    out.into_iter().map(|o| o.1).collect()
}

/// Triangles over a region's rings, numbered through all of them. The error is where it crosses or touches itself.
pub fn fill(rings: &[&[D2]]) -> Result<Vec<[u32; 3]>, D2> {
    let all: Vec<D2> = rings.iter().flat_map(|r| r.iter().copied()).collect();
    let mut ends = Vec::with_capacity(all.len());
    let mut base = 0;
    for r in rings {
        let n = r.len() as u32;
        ends.extend((0..n).map(|i| (base + i, base + (i + 1) % n)));
        base += n;
    }
    fill_edges(&all, &ends)
}

/// The same from loose edges, each with the region on its left.
pub fn fill_edges(all: &[D2], edges: &[(u32, u32)]) -> Result<Vec<[u32; 3]>, D2> {
    let b = Bounds::of(&all.iter().map(|p| [p[0], p[1], 0.0]).collect::<Vec<_>>());
    let scale = (1 << 25) as f64 / (b.hi[0] - b.lo[0]).max(b.hi[1] - b.lo[1]).max(f64::MIN_POSITIVE);
    let snap = |p: D2| -> V3 { [((p[0] - b.lo[0]) * scale + 0.5).floor() as i32, ((p[1] - b.lo[1]) * scale + 0.5).floor() as i32, 0] };
    let grid: Vec<V3> = all.iter().map(|p| snap(*p)).collect();
    // Rings may meet at a corner, which is then one corner.
    let mut seen: FastMap<V3, u32> = FastMap::default();
    let ids: Vec<u32> = grid.iter().enumerate().map(|(i, v)| *seen.entry(*v).or_insert(i as u32)).collect();
    let ends: Vec<(u32, u32)> = edges.iter().map(|&(a, b)| (ids[a as usize], ids[b as usize])).filter(|(a, b)| a != b).collect();
    let lines: Vec<Plane> = ends.iter().map(|&(a, b)| Plane::edge(grid[a as usize], grid[b as usize], 2, 1)).collect();
    let edges: Vec<Edge> = ends.iter().zip(&lines).map(|(&(from, to), line)| Edge { from, to, line, neg: false }).collect();
    let points: Vec<Point> = grid.iter().map(|v| Point::grid(*v)).collect();
    let mut out = Vec::new();
    triangulate(&points, &edges, 0, 1, &mut vec![0; points.len()], &mut out).map_err(|_| {
        let at = crossing(&grid, &ends, &lines);
        [at[0] as f64 / scale + b.lo[0], at[1] as f64 / scale + b.lo[1]]
    })?;
    Ok(out)
}

/// Where two edges meet away from a shared corner, for the error message.
fn crossing(grid: &[V3], ends: &[(u32, u32)], lines: &[Plane]) -> V3 {
    let most = ends.len().min(3000);
    for i in 0..most {
        for j in 0..i {
            let ((a, b), (c, d)) = (ends[i], ends[j]);
            let s = |l: usize, v: u32| lines[l].side_v(grid[v as usize]);
            let (sc, sd, sa, sb) = (s(i, c), s(i, d), s(j, a), s(j, b));
            let shared = a == c || a == d || b == c || b == d;
            if !shared && sc * sd <= 0 && sa * sb <= 0 && (sc, sd) != (0, 0) {
                let [p, q, r, t] = [a, b, c, d].map(|v| grid[v as usize].map(|v| v as f64));
                let (u, w) = ([q[0] - p[0], q[1] - p[1]], [t[0] - r[0], t[1] - r[1]]);
                let k = ((r[0] - p[0]) * w[1] - (r[1] - p[1]) * w[0]) / (u[0] * w[1] - u[1] * w[0]);
                return [(p[0] + u[0] * k) as i32, (p[1] + u[1] * k) as i32, 0];
            }
        }
    }
    grid[ends.first().map_or(0, |e| e.0 as usize)]
}
