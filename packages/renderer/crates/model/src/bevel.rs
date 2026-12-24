//! A trial for the bevels to come: cuts every sharp edge of a finished solid flat, at one width. No recipe reaches it.
//!
//! Each corner of the solid is a ring of triangles. The sharp edges split the ring into sectors, and each sector gets
//! a corner of its own, moved into its faces. Two ways to go on from there:
//!
//! - `moved` moves the faces' own corners. It is closed whatever the input looks like, but turns over any piece of a
//!   face narrower than the bevel, and cuts leave many of those on curved surfaces.
//! - `trimmed` makes a strip along each sharp edge out of the new corners, and lets a boolean take it away, or add it
//!   where the edge is a hollow one. Narrow pieces simply vanish.

use crate::boolean::{Expr, Mode, evaluate, evaluate_in};
use crate::fast::FastMap;
use crate::math::*;
use crate::shapes::outline::fill_edges;
use crate::solid::{Solid, snap};

#[derive(Clone, Debug, Default)]
pub struct Beveled {
    pub points: Vec<D3>,
    pub tris: Vec<[u32; 3]>,
    /// Per triangle, the one it was, or `EDGE` or `CORNER`.
    pub from: Vec<u32>,
    pub sharp: usize,
    /// Triangles of the old faces that now face backwards, before and after their faces were filled again, not
    /// counting any thinner than two grid units.
    pub turned: usize,
    pub still_turned: usize,
    /// Faces whose moved outline crosses itself, so they could not be filled again.
    pub crossed: usize,
    pub refilled: usize,
}

pub const EDGE: u32 = u32::MAX;
pub const CORNER: u32 = u32::MAX - 1;

/// The sharp edges, and the corners that take each corner's place.
struct Rings {
    /// By triangle side: `3 t + k` runs from corner `k` of triangle `t`.
    twin: Vec<u32>,
    sharp: Vec<bool>,
    /// By triangle corner, its new point.
    new: Vec<u32>,
    points: Vec<D3>,
    /// Per corner of the solid, or ring of it: the sides that start its sectors, the first new point, and where it was.
    corners: Vec<(Vec<usize>, u32, D3)>,
}

fn before(h: usize) -> usize {
    h / 3 * 3 + (h + 2) % 3
}
fn next(h: usize) -> usize {
    h / 3 * 3 + (h + 1) % 3
}

impl Rings {
    /// `normals` holds each triangle's, from the plane it was cut from, and `width` is in grid units.
    fn of(s: &Solid, normals: &[D3], width: f64, angle: f64) -> Rings {
        let n = s.tris.len();
        let point = |v: u32| s.verts[v as usize].map(|c| c as f64);
        let twin = pair(s, normals);
        let limit = cos_deg(angle);
        let across: Vec<D3> = twin.iter().map(|o| normals[*o as usize / 3]).collect();
        let sharp: Vec<bool> = (0..n * 3).map(|h| dot(normals[h / 3], across[h]) < limit).collect();
        // A sharp edge is where two planes meet, which says its direction better than two rounded corners.
        let along = |h: usize| {
            let d = sub(point(s.tris[h / 3][(h + 1) % 3]), point(s.tris[h / 3][h % 3]));
            let way = unit(cross(normals[h / 3], across[h]));
            if way == [0.0; 3] { unit(d) } else if dot(way, d) < 0.0 { mul(way, -1.0) } else { way }
        };
        let inward = |h: usize| cross(normals[h / 3], along(h));
        let mut r = Rings { twin, sharp, new: vec![u32::MAX; n * 3], points: Vec::new(), corners: Vec::new() };
        for start in 0..n * 3 {
            if r.new[start] != u32::MAX {
                continue;
            }
            let mut ring = vec![start];
            while let c = r.twin[before(ring[ring.len() - 1])] as usize
                && c != start
            {
                ring.push(c);
            }
            let v = point(s.tris[start / 3][start % 3]);
            let base = r.points.len() as u32;
            let Some(first) = ring.iter().position(|c| r.sharp[*c]) else {
                r.points.push(v);
                ring.iter().for_each(|c| r.new[*c] = base);
                continue;
            };
            ring.rotate_left(first);
            let sectors: Vec<&[usize]> = ring.chunk_by(|_, b| !r.sharp[*b]).collect();
            for sector in &sectors {
                let id = r.points.len() as u32;
                sector.iter().for_each(|c| r.new[*c] = id);
                let by = if sectors.len() == 1 {
                    [0.0; 3] // The bevel runs out here.
                } else {
                    let faces: Vec<D3> = sector.iter().map(|c| normals[c / 3]).collect();
                    offset(inward(sector[0]), inward(before(sector[sector.len() - 1])), &faces, width)
                };
                r.points.push(add(v, by));
            }
            r.corners.push((sectors.iter().map(|s| s[0]).collect(), base, v));
        }
        r
    }

    fn edges(&self) -> impl Iterator<Item = usize> {
        (0..self.sharp.len()).filter(|h| self.sharp[*h] && self.twin[*h] as usize > *h)
    }
}

/// Moves the faces' corners and closes the gaps.
pub fn moved(s: &Solid, normals: &[D3], width: f64, angle: f64) -> Beveled {
    let n = s.tris.len();
    let r = Rings::of(s, normals, width, angle);
    let mut out = Beveled { sharp: r.edges().count(), points: r.points.clone(), ..Default::default() };
    for (sectors, base, _) in &r.corners {
        for i in 2..sectors.len() as u32 {
            out.tris.push([*base, base + i - 1, base + i]);
            out.from.push(CORNER);
        }
    }
    for h in r.edges() {
        let o = r.twin[h] as usize;
        let [a, b, c, d] = [next(h), h, next(o), o].map(|h| r.new[h]);
        out.tris.extend([[a, b, c], [a, c, d]]);
        out.from.extend([EDGE; 2]);
    }
    let (twin, new) = (&r.twin, &r.new);

    // Faces: triangles of one surface joined over edges that stay.
    let mut face = vec![u32::MAX; n];
    for seed in 0..n {
        if face[seed] != u32::MAX {
            continue;
        }
        let mut members = vec![seed];
        face[seed] = seed as u32;
        let mut at = 0;
        while at < members.len() {
            for h in members[at] * 3..members[at] * 3 + 3 {
                let o = twin[h] as usize / 3;
                if face[o] == u32::MAX && s.surface[o] == s.surface[seed] {
                    face[o] = seed as u32;
                    members.push(o);
                }
            }
            at += 1;
        }
        let tris: Vec<[u32; 3]> = members.iter().map(|t| [0, 1, 2].map(|k| new[t * 3 + k])).collect();
        let backwards = |points: &[D3], tris: &[[u32; 3]]| {
            tris.iter()
                .filter(|t| {
                    let [a, b, c] = t.map(|v| points[v as usize]);
                    let area = cross(sub(b, a), sub(c, a));
                    let longest = len(sub(b, a)).max(len(sub(c, a))).max(len(sub(c, b)));
                    dot(area, normals[seed]) < 0.0 && len(area) > 2.0 * longest
                })
                .count()
        };
        let turned = backwards(&out.points, &tris);
        out.turned += turned;
        let filled = if turned == 0 { None } else { refill(&out.points, &tris, normals[seed]) };
        match filled {
            Some(f) => {
                out.refilled += 1;
                out.still_turned += backwards(&out.points, &f);
                out.from.extend(vec![seed as u32; f.len()]);
                out.tris.extend(f);
            }
            None => {
                out.crossed += (turned > 0) as usize;
                out.still_turned += turned;
                out.from.extend(members.iter().map(|t| *t as u32));
                out.tris.extend(tris);
            }
        }
    }
    out
}

/// Takes the sharp edges away, or fills them, with booleans. New triangles have surface `surface`.
pub fn trimmed(s: &Solid, normals: &[D3], width: f64, angle: f64, surface: u32) -> Result<(Solid, bool), &'static str> {
    let r = Rings::of(s, normals, width, angle);
    let hollow = |h: usize| {
        let (n, o) = (normals[h / 3], normals[r.twin[h] as usize / 3]);
        let d = sub(s.verts[s.tris[h / 3][(h + 1) % 3] as usize].map(|v| v as f64), s.verts[s.tris[h / 3][h % 3] as usize].map(|v| v as f64));
        dot(cross(n, o), d) < 0.0
    };
    let mut strips = [Solid::default(), Solid::default()];
    // The new corners, then per strip kind the tips: clear of the solid outside, or well within it.
    let mut tip_of = vec![u32::MAX; r.sharp.len()];
    let mut points = r.points.clone();
    let mut caps: [Vec<[u32; 3]>; 2] = Default::default();
    for (sectors, base, v) in &r.corners {
        let k = sectors.len() as u32;
        let kinds: Vec<bool> = sectors.iter().map(|h| hollow(*h)).collect();
        for kind in [false, true] {
            if !kinds.contains(&kind) {
                continue;
            }
            // Out of the solid, or into it for a hollow edge.
            let mut out = [0.0; 3];
            sectors.iter().zip(&kinds).filter(|s| *s.1 == kind).for_each(|(h, _)| {
                out = add(out, add(normals[h / 3], normals[r.twin[*h] as usize / 3]));
            });
            let out = mul(unit(out), if kind { -width } else { width });
            let tip = points.len() as u32;
            points.push(add(*v, out));
            sectors.iter().zip(&kinds).filter(|s| *s.1 == kind).for_each(|(h, _)| tip_of[*h] = tip);
            let all = kinds.iter().all(|h| *h == kind);
            for i in 0..k {
                if all && i >= 2 {
                    caps[kind as usize].push([*base, base + i, base + i - 1]);
                } else if !all && kinds[i as usize] == kind {
                    // The strip along the side that starts sector i lies between that sector and the one before.
                    caps[kind as usize].push([base + i, base + (i + k - 1) % k, tip]);
                }
            }
        }
    }
    for h in r.edges() {
        let o = r.twin[h] as usize;
        let kind = hollow(h) as usize;
        let [a, b, c, d] = [next(h), h, next(o), o].map(|h| r.new[h]);
        // Tips at the start and the end of the side.
        let (from, to) = (tip_of[h], tip_of[o]);
        caps[kind].extend([[a, c, b], [a, d, c], [b, from, to], [b, to, a], [c, d, to], [c, to, from]]);
    }
    for (kind, tris) in caps.iter().enumerate() {
        let out = &mut strips[kind];
        for t in tris {
            let t = if kind == 1 { [t[0], t[2], t[1]] } else { *t };
            if t[0] != t[1] && t[1] != t[2] && t[2] != t[0] {
                out.tris.push(t);
                out.surface.push(surface);
            }
        }
        if !out.tris.is_empty() {
            out.verts = points.iter().map(|p| snap(*p, 1.0)).collect();
            // Strips overlap each other in tight corners.
            *out = evaluate_in(&Expr::Solid(std::mem::take(out)), Mode::Resolve)?.0;
        }
    }
    let [cut, fill] = strips;
    let mut whole = Expr::Solid(s.clone());
    if !cut.tris.is_empty() {
        whole = Expr::Subtract(vec![whole, Expr::Solid(cut)]);
    }
    if !fill.tris.is_empty() {
        whole = Expr::Union(vec![whole, Expr::Solid(fill)]);
    }
    let (solid, stats) = evaluate(&whole)?;
    Ok((solid, stats.resolved.is_some()))
}

/// How far a corner moves: `width` away from both sharp edges, and along the faces between them.
fn offset(m1: D3, m2: D3, faces: &[D3], width: f64) -> D3 {
    let mut a = [[1e-6, 0.0, 0.0], [0.0, 1e-6, 0.0], [0.0, 0.0, 1e-6]];
    let mut b = [0.0; 3];
    let mut ask = |n: D3, d: f64, weight: f64| {
        for i in 0..3 {
            (0..3).for_each(|j| a[i][j] += weight * n[i] * n[j]);
            b[i] += weight * n[i] * d;
        }
    };
    ask(m1, width, 1.0);
    ask(m2, width, 1.0);
    faces.iter().for_each(|n| ask(*n, 0.0, 10.0));
    let by = Affine { m: a, at: [0.0; 3] }.inverse().dir(b);
    let far = len(by) / (4.0 * width);
    if far > 1.0 { mul(by, 1.0 / far) } else { by }
}

/// Each triangle side with the one it meets inside the solid. Where parts touch along an edge there are more than two.
fn pair(s: &Solid, normals: &[D3]) -> Vec<u32> {
    let mut at: FastMap<(u32, u32), (Vec<u32>, Vec<u32>)> = FastMap::default();
    for (t, tri) in s.tris.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (tri[k], tri[(k + 1) % 3]);
            let e = at.entry((a.min(b), a.max(b))).or_default();
            if a < b { e.0.push((t * 3 + k) as u32) } else { e.1.push((t * 3 + k) as u32) }
        }
    }
    let mut twin = vec![u32::MAX; s.tris.len() * 3];
    let mut keys: Vec<_> = at.iter().collect();
    keys.sort_unstable_by_key(|k| *k.0);
    for ((a, b), (up, down)) in keys {
        let way = unit(sub(s.verts[*b as usize].map(|v| v as f64), s.verts[*a as usize].map(|v| v as f64)));
        let mut left = down.clone();
        for &h in up {
            let n = normals[h as usize / 3];
            let turn = |o: u32| {
                let into = cross(way, normals[o as usize / 3]);
                let t = atan2(-dot(into, n), dot(into, cross(n, way)));
                if t <= 1e-9 { t + TAU } else { t }
            };
            let i = (0..left.len()).min_by(|&i, &j| turn(left[i]).total_cmp(&turn(left[j]))).expect("an open edge");
            let o = left.swap_remove(i);
            twin[h as usize] = o;
            twin[o as usize] = h;
        }
    }
    twin
}

/// Triangles over what is inside the outline of these.
fn refill(points: &[D3], tris: &[[u32; 3]], n: D3) -> Option<Vec<[u32; 3]>> {
    let mut edges: FastMap<(u32, u32), i32> = FastMap::default();
    let mut order = Vec::new();
    for t in tris {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            if a == b {
                continue;
            }
            if let Some(o) = edges.get_mut(&(b, a)).filter(|o| **o > 0) {
                *o -= 1;
            } else {
                *edges.entry((a, b)).or_default() += 1;
                order.push((a, b));
            }
        }
    }
    let k = (0..3).fold(0, |a, b| if n[b].abs() > n[a].abs() { b } else { a });
    let (mut i, mut j) = ((k + 1) % 3, (k + 2) % 3);
    if n[k] < 0.0 {
        (i, j) = (j, i);
    }
    let mut ids: Vec<u32> = Vec::new();
    let mut local: FastMap<u32, u32> = FastMap::default();
    let mut ends = Vec::new();
    for e in order {
        let Some(left) = edges.get_mut(&e).filter(|n| **n > 0) else { continue };
        *left -= 1;
        let mut id = |v: u32| {
            *local.entry(v).or_insert_with(|| {
                ids.push(v);
                ids.len() as u32 - 1
            })
        };
        ends.push((id(e.0), id(e.1)));
    }
    let flat: Vec<D2> = ids.iter().map(|v| [points[*v as usize][i], points[*v as usize][j]]).collect();
    let filled = fill_edges(&flat, &ends).ok()?;
    Some(filled.into_iter().map(|t| t.map(|v| ids[v as usize])).collect())
}
