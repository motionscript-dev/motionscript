//! Where a mesh folds, out (its edges) and in (its creases), for the material layers that lie there. A pixel adds up the folds within
//! reach of it, each by its angle and by how much of its length is there (`near_folds` in `mesh/stack.wgsl`), so how a surface is cut
//! into triangles doesn't matter, and the mesh stays as it is.

use crate::geometry::MeshData;
use glam::{IVec3, Vec3};
use ms_model::fast::FastMap;
use std::f32::consts::FRAC_PI_2;

/// What bends less than this, in radians, is flat.
const LEAST: f32 = 0.01;
/// What is folded back onto itself is a sheet with two sides, not an edge.
const MOST: f32 = 3.05;
/// Points no farther apart than this share of the mesh's size are one, where a side of a triangle would be alone.
const NEAR: f32 = 3e-5;
/// Folds shorter than this share of the reach are taken together, or a fine mesh would have too many.
const SMALL: f32 = 0.15;
/// What folds no more than this in all is no edge and no crease that any layer comes to: a little over `FLAT`, and under `SHALLOW`, in
/// `mesh/stack.wgsl`, as noise moves an edge's border by less than its width.
const SOFT_EDGE: f32 = 0.27;
const SOFT_CREASE: f32 = 0.045;
/// A bevel no wider than this share of the mesh's middle side is an edge: what a layer without a width covers from its two borders.
const BEVEL: f32 = 0.04;
const ACROSS: f32 = 6.0;
/// A mesh of more folds than this has none so short beside its reach that it matters how they are taken together.
const DENSE: usize = 20_000;
/// Places in the grid the folds may take in all, about; beyond it they are taken together over more of the mesh.
const PLACES: f32 = 3_000_000.0;

/// A straight fold: `bend` in quarter turns, above 0 where it sticks out, all along its length.
#[derive(Clone, Copy, Debug)]
pub struct Fold {
    pub middle: Vec3,
    pub along: Vec3,
    pub half: f32,
    pub bend: f32,
    /// The way its two sides face together.
    pub faces: Vec3,
    /// How far apart the folds lie that it stands for; below 0, how far to its sides it is as sharp as on it.
    pub thick: f32,
}

/// Every fold of a mesh, and how sharp the sharpest is at each vertex.
fn folds(m: &MeshData) -> (Vec<Fold>, Vec<f32>) {
    let count = m.positions.len();
    let mut seen: FastMap<[u32; 3], u32> = FastMap::default();
    let mut points: Vec<Vec3> = Vec::new();
    let place: Vec<u32> = m
        .positions
        .iter()
        .map(|p| {
            *seen.entry(p.map(|v| (v + 0.0).to_bits())).or_insert_with(|| {
                points.push(Vec3::from(*p));
                points.len() as u32 - 1
            })
        })
        .collect();
    let own;
    let indices = match &m.indices {
        Some(i) => i,
        None => {
            own = (0..count as u32).collect::<Vec<u32>>();
            &own
        }
    };
    let mut faces: Vec<Vec3> = Vec::with_capacity(indices.len() / 3);
    // Per side of a triangle: its two points, the lower first, then the triangle, and whether it runs the other way.
    let mut sides: Vec<[u32; 3]> = Vec::with_capacity(indices.len());
    for t in indices.as_chunks::<3>().0 {
        if t.iter().any(|i| *i as usize >= count) {
            continue;
        }
        let at = t.map(|i| place[i as usize]);
        let [a, b, c] = at.map(|i| points[i as usize]);
        let mut n = (b - a).cross(c - a).normalize_or_zero();
        if n == Vec3::ZERO || !n.is_finite() {
            continue;
        }
        // It is out where the normals say so.
        let turned = t.iter().map(|i| m.normals.get(*i as usize).map_or(0.0, |v| Vec3::from(*v).dot(n))).sum::<f32>() < 0.0;
        if turned {
            n = -n;
        }
        let face = faces.len() as u32;
        faces.push(n);
        for (u, v) in [(at[0], at[1]), (at[1], at[2]), (at[2], at[0])] {
            sides.push([u.min(v), u.max(v), face << 1 | ((u > v) != turned) as u32]);
        }
    }
    let mut found = Pairs { faces, out: Vec::new(), ends: Vec::new() };
    let alone = found.pair(&points, sides);
    let mut place = place;
    if !alone.is_empty() {
        let near = tolerance(&points);
        let same = together(&points, &alone, near);
        let alone = alone.into_iter().filter_map(|[u, v, face]| {
            let (a, b) = (same[u as usize], same[v as usize]);
            (a != b).then(|| [a.min(b), a.max(b), face ^ (a > b) as u32])
        });
        let alone = found.pair(&points, alone.collect());
        found.pair(&points, split(&points, &alone, near));
        for ends in &mut found.ends {
            *ends = ends.map(|p| same[p as usize]);
        }
        place.iter_mut().for_each(|p| *p = same[*p as usize]);
    }
    let mut sharp = vec![0.0f32; points.len()];
    for (f, ends) in found.out.iter().zip(&found.ends) {
        ends.iter().for_each(|p| sharp[*p as usize] = sharp[*p as usize].max(f.bend.abs()));
    }
    (joined(&found.out, &found.ends), place.into_iter().map(|p| sharp[p as usize]).collect())
}

/// Sides of triangles, two and two.
struct Pairs {
    faces: Vec<Vec3>,
    out: Vec<Fold>,
    ends: Vec<[u32; 2]>,
}

impl Pairs {
    /// Adds the folds between `sides`, and gives back those that are alone.
    fn pair(&mut self, points: &[Vec3], sides: Vec<[u32; 3]>) -> Vec<[u32; 3]> {
        let mut sides = by_first(&sides, points.len(), |s| s[0]);
        for same in sides.chunk_by_mut(|a, b| a[0] == b[0]) {
            same.sort_unstable();
        }
        let mut alone = Vec::new();
        for same in sides.chunk_by(|a, b| a[..2] == b[..2]) {
            match same {
                [side @ [.., a], [.., b]] if (a ^ b) & 1 == 1 => {
                    let (a, b) = if a & 1 == 0 { (a, b) } else { (b, a) };
                    self.put(points, *side, a >> 1, b >> 1);
                }
                [_] | [_, _] => alone.extend(same),
                // Where more than two meet, each with the one it bends the least to.
                _ => {
                    let mut back: Vec<[u32; 3]> = same.iter().filter(|s| s[2] & 1 == 1).copied().collect();
                    for side in same.iter().filter(|s| s[2] & 1 == 0) {
                        let n = self.faces[(side[2] >> 1) as usize];
                        let to = |k: usize| n.dot(self.faces[(back[k][2] >> 1) as usize]);
                        let Some(k) = (0..back.len()).max_by(|i, j| to(*i).total_cmp(&to(*j))) else {
                            alone.push(*side);
                            continue;
                        };
                        let with = back.swap_remove(k);
                        self.put(points, *side, side[2] >> 1, with[2] >> 1);
                    }
                    alone.extend(back);
                }
            }
        }
        alone
    }

    fn put(&mut self, points: &[Vec3], [u, v, _]: [u32; 3], a: u32, b: u32) {
        let (from, to) = (points[u as usize], points[v as usize]);
        let length = from.distance(to);
        let (na, nb, along) = (self.faces[a as usize], self.faces[b as usize], (to - from) / length);
        let angle = along.dot(na.cross(nb)).atan2(na.dot(nb));
        if angle.abs() < LEAST || angle.abs() > MOST || !(length > 0.0 && length.is_finite()) {
            return;
        }
        self.out.push(Fold { middle: (from + to) / 2.0, along, half: length / 2.0, bend: angle / FRAC_PI_2, faces: (na + nb).normalize_or_zero(), thick: 0.0 });
        self.ends.push([u, v]);
    }
}

/// How far apart two points are that are meant to be one.
fn tolerance(points: &[Vec3]) -> f32 {
    let (lo, hi) = points.iter().filter(|p| p.is_finite()).fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), p| (lo.min(*p), hi.max(*p)));
    NEAR * lo.distance(hi) + 4.0 * f32::EPSILON * lo.abs().max(hi.abs()).max_element()
}

/// The cells from `lo` to `hi`, one or two along each axis for what is smaller than a cell.
fn cells(lo: Vec3, hi: Vec3, size: f32) -> impl Iterator<Item = [i32; 3]> {
    let (lo, hi) = ((lo / size).floor().as_ivec3(), (hi / size).floor().as_ivec3());
    (lo.x..=hi.x).flat_map(move |x| (lo.y..=hi.y).flat_map(move |y| (lo.z..=hi.z).map(move |z| [x, y, z])))
}

/// The ends of `sides`, each once.
fn ends_of(sides: &[[u32; 3]]) -> Vec<u32> {
    let mut all: Vec<u32> = sides.iter().flat_map(|s| [s[0], s[1]]).collect();
    all.sort_unstable();
    all.dedup();
    all
}

/// For each point, itself or the first end of `sides` that is within `near` of it: a point at a seam often is there once for each side,
/// and not quite the same.
fn together(points: &[Vec3], sides: &[[u32; 3]], near: f32) -> Vec<u32> {
    let mut same: Vec<u32> = (0..points.len() as u32).collect();
    let size = 16.0 * near;
    let mut firsts: FastMap<[i32; 3], Vec<u32>> = FastMap::default();
    for i in ends_of(sides) {
        let p = points[i as usize];
        let known = cells(p - near, p + near, size).filter_map(|c| firsts.get(&c)).flatten().find(|q| points[**q as usize].distance(p) <= near);
        match known {
            Some(q) => same[i as usize] = *q,
            None => firsts.entry((p / size).floor().as_ivec3().to_array()).or_default().push(i),
        }
    }
    same
}

/// `sides`, cut where another of them ends on them: an edge is often cut otherwise on one side than on the other.
fn split(points: &[Vec3], sides: &[[u32; 3]], near: f32) -> Vec<[u32; 3]> {
    let ends = ends_of(sides);
    let (lo, hi) = ends.iter().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), i| (lo.min(points[*i as usize]), hi.max(points[*i as usize])));
    let size = (2.0 * (hi - lo).max_element() / (ends.len() as f32).cbrt()).max(16.0 * near);
    let mut at: FastMap<[i32; 3], Vec<u32>> = FastMap::default();
    for i in ends {
        at.entry((points[i as usize] / size).floor().as_ivec3().to_array()).or_default().push(i);
    }
    let mut out = Vec::with_capacity(sides.len());
    let mut on: Vec<(f32, u32)> = Vec::new();
    for &[u, v, face] in sides {
        let (a, b) = (points[u as usize], points[v as usize]);
        let length = a.distance(b);
        let along = (b - a) / length;
        on.clear();
        // Cell by cell the way it runs the most.
        let steps = ((b - a).abs().max_element() / size).ceil().max(1.0);
        for k in 0..steps as u32 {
            let (from, to) = (a + (b - a) * (k as f32 / steps), a + (b - a) * ((k + 1) as f32 / steps));
            for i in cells(from.min(to) - near, from.max(to) + near, size).filter_map(|c| at.get(&c)).flatten() {
                let to = points[*i as usize] - a;
                let t = to.dot(along);
                if t > near && t < length - near && (to - along * t).length() <= near {
                    on.push((t, *i));
                }
            }
        }
        on.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        let mut last = u;
        for i in on.iter().map(|o| o.1).chain([v]) {
            if i != last {
                out.push([last.min(i), last.max(i), face ^ ((last > i) as u32)]);
                last = i;
            }
        }
    }
    out
}

/// `folds` that go from `ends` to `ends`, straight runs of sharp ones as one: a mesh cut finer has its edges as they were.
fn joined(folds: &[Fold], ends: &[[u32; 2]]) -> Vec<Fold> {
    let mut at: Vec<[u32; 2]> = Vec::new();
    for (i, _) in folds.iter().enumerate().filter(|(_, f)| f.bend.abs() > 0.1) {
        at.extend(ends[i].map(|p| [p, i as u32]));
    }
    at.sort_unstable();
    let on = |a: &Fold, b: &Fold| a.along.dot(b.along).abs() > 0.999999 && a.faces.dot(b.faces) > 0.9999 && (a.bend - b.bend).abs() < 0.01;
    let mut next: FastMap<[u32; 2], u32> = FastMap::default();
    for same in at.chunk_by(|a, b| a[0] == b[0]) {
        for (k, a) in same.iter().enumerate() {
            let free = |b: &&[u32; 2]| !next.contains_key(*b) && on(&folds[a[1] as usize], &folds[b[1] as usize]);
            if let Some(b) = same[k + 1..].iter().find(free).filter(|_| !next.contains_key(a)) {
                next.insert(*a, b[1]);
                next.insert(*b, a[1]);
            }
        }
    }
    if next.is_empty() {
        return folds.to_vec();
    }
    let mut taken = vec![false; folds.len()];
    let mut out = Vec::new();
    for i in 0..folds.len() {
        if std::mem::replace(&mut taken[i], true) {
            continue;
        }
        let mut whole = folds[i];
        let mut middle = whole.middle * whole.half;
        for mut end in ends[i] {
            let mut now = i as u32;
            while let Some(&then) = next.get(&[end, now]).filter(|n| !taken[**n as usize]) {
                now = then;
                taken[now as usize] = true;
                let (f, [u, v]) = (&folds[now as usize], ends[now as usize]);
                middle += f.middle * f.half;
                whole.half += f.half;
                end = if end == u { v } else { u };
            }
        }
        whole.middle = middle / whole.half;
        out.push(whole);
    }
    out
}

/// `all` in order of a number below `many` that `of` says.
fn by_first<T: Copy>(all: &[T], many: usize, of: impl Fn(&T) -> u32) -> Vec<T> {
    let mut starts = vec![0u32; many + 1];
    all.iter().for_each(|t| starts[of(t) as usize + 1] += 1);
    (0..many).for_each(|i| starts[i + 1] += starts[i]);
    let mut out = all.to_vec();
    for t in all {
        let at = &mut starts[of(t) as usize];
        out[*at as usize] = *t;
        *at += 1;
    }
    out
}

/// `folds`, those of a bevel as sharp each as all of them: between two flat sides it is one edge, as wide as it is, if it is no wider
/// than `most`.
fn bevelled(folds: &[Fold], most: f32) -> Vec<Fold> {
    let soft = |f: &Fold| f.bend > 0.04 && f.bend < 0.9;
    // Farther than it may be wide, to see whether it ends there.
    let far = 2.0 * most;
    let cell = |p: Vec3| (p / far).floor().as_ivec3();
    let mut at: FastMap<[i32; 3], Vec<u32>> = FastMap::default();
    for (i, f) in folds.iter().enumerate().filter(|(_, f)| soft(f)) {
        let steps = (4.0 * f.half / far).ceil().max(1.0);
        for k in 0..=steps as u32 {
            let list = at.entry(cell(f.middle + f.along * (f.half * (2.0 * k as f32 / steps - 1.0))).to_array()).or_default();
            if list.last() != Some(&(i as u32)) {
                list.push(i as u32);
            }
        }
    }
    let mut out = folds.to_vec();
    let mut beside: Vec<(f32, Vec3, f32)> = Vec::new();
    for (i, f) in folds.iter().enumerate().filter(|(_, f)| soft(f)) {
        // Those that run along it, where its middle is, by how far the surface has turned there.
        beside.clear();
        let mid = cell(f.middle);
        for list in (0..27).filter_map(|k| at.get(&(mid + IVec3::new(k % 3 - 1, k / 3 % 3 - 1, k / 9 - 1)).to_array())) {
            for o in list.iter().map(|o| &folds[*o as usize]) {
                let along = o.along * o.along.dot(f.along).signum();
                let t = (f.middle - o.middle).dot(along);
                let there = o.middle + along * t;
                if along.dot(f.along) > 0.98 && t.abs() <= 1.01 * o.half && there.distance(f.middle) <= far {
                    beside.push((f.along.dot(f.faces.cross(o.faces)).atan2(f.faces.dot(o.faces)), there, o.bend));
                }
            }
        }
        beside.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        beside.dedup_by(|a, b| a.1.distance(b.1) < 1e-3 * most);
        let Some(own) = (0..beside.len()).min_by(|a, b| beside[*a].1.distance(f.middle).total_cmp(&beside[*b].1.distance(f.middle))) else { continue };
        // From fold to fold, the nearest first, for as long as they lie about as close: then comes a flat side.
        let (mut lo, mut hi, mut widest, mut bend, mut wide) = (own, own, f32::INFINITY, f.bend, 0.0);
        loop {
            let gap = |i: usize, j: Option<usize>| j.and_then(|j| beside.get(j)).map_or(f32::INFINITY, |o| o.1.distance(beside[i].1));
            let (below, above) = (gap(lo, lo.checked_sub(1)), gap(hi, Some(hi + 1)));
            let next = below.min(above);
            if next == f32::INFINITY || next > 1.6 * widest {
                break;
            }
            widest = if widest == f32::INFINITY { next } else { widest.max(next) };
            wide += next;
            let on = if below < above { lo -= 1; lo } else { hi += 1; hi };
            bend += beside[on].2;
        }
        // A short piece between wide ones is a flaw of the mesh.
        let long = if wide > 0.0 { (4.0 * f.half / widest - 1.0).clamp(0.0, 1.0) } else { 0.0 };
        let whole = ((most - wide) / (0.25 * most)).clamp(0.0, 1.0) * long;
        out[i].bend += (bend.min(1.0) - f.bend).max(0.0) * whole;
        // It lies over the strip beside it, so that none of the bevel is off its edge.
        if let Some(to) = [hi, lo].into_iter().find(|to| *to != own).map(|to| if to > own { own + 1 } else { own - 1 }) {
            let (by, turned) = (beside[to].1 - f.middle, beside[to].0 / 2.0);
            out[i].middle += by * (0.5 * whole);
            out[i].thick = -0.5 * by.length() * whole;
            out[i].faces = glam::Quat::from_axis_angle(f.along, turned * whole) * f.faces;
        }
    }
    out
}

/// `folds`, those shorter than `small` taken together; the longer ones too, if `long`, that run side by side.
fn gathered(folds: &[Fold], small: f32, long: bool) -> Vec<Fold> {
    let mut heaps = Heaps { of: FastMap::default(), all: Vec::new(), size: small };
    let mut out = Vec::new();
    for f in folds {
        if long || 2.0 * f.half < small { heaps.put(f) } else { out.push(*f) }
    }
    out.extend(heaps.all.iter().filter_map(|h| h.fold(small)));
    out
}

/// Small folds that lie together and face the same way, as one.
struct Heaps {
    of: FastMap<[i32; 5], u32>,
    all: Vec<Heap>,
    size: f32,
}

#[derive(Clone, Copy, Default)]
struct Heap {
    /// What the rest is measured from.
    cell: Vec3,
    /// Angle times length, with its sign, and without.
    bent: f32,
    much: f32,
    at: Vec3,
    faces: Vec3,
    /// How the folds run, and how far apart they lie: xx, yy, zz, xy, yz, zx.
    along: [f32; 6],
    wide: [f32; 6],
}

fn squares(v: Vec3, by: f32, into: &mut [f32; 6]) {
    for (o, s) in into.iter_mut().zip([v.x * v.x, v.y * v.y, v.z * v.z, v.x * v.y, v.y * v.z, v.z * v.x]) {
        *o += s * by;
    }
}

fn times(m: &[f32; 6], v: Vec3) -> Vec3 {
    Vec3::new(m[0] * v.x + m[3] * v.y + m[5] * v.z, m[3] * v.x + m[1] * v.y + m[4] * v.z, m[5] * v.x + m[4] * v.y + m[2] * v.z)
}

impl Heaps {
    fn put(&mut self, f: &Fold) {
        let cell = (f.middle / self.size).floor();
        let axis = f.faces.abs().max_position();
        let long = 2.0 * f.half / self.size;
        // Which way it runs matters more the longer it is.
        let run = if long < 1.0 { 0 } else { let a = f.along * f.along.dot(Vec3::new(1.0, 0.1, 0.01)).signum(); (a * 8.0).round().dot(Vec3::new(1.0, 20.0, 400.0)) as i32 };
        let key = [cell.x as i32, cell.y as i32, cell.z as i32, 2 * axis as i32 + (f.faces[axis] < 0.0) as i32 + 8 * (long * 2.0).log2().max(0.0) as i32, run];
        let i = *self.of.entry(key).or_insert_with(|| {
            self.all.push(Heap { cell: (cell + 0.5) * self.size, ..Default::default() });
            self.all.len() as u32 - 1
        });
        let h = &mut self.all[i as usize];
        let (length, at) = (2.0 * f.half, f.middle - h.cell);
        let much = f.bend.abs() * length;
        h.bent += f.bend * length;
        h.much += much;
        h.at += at * much;
        h.faces += f.faces * much;
        squares(f.along, much, &mut h.along);
        squares(at, much, &mut h.wide);
        squares(f.along, much * length * length / 12.0, &mut h.wide);
    }
}

impl Heap {
    fn fold(&self, size: f32) -> Option<Fold> {
        let middle = self.at / self.much;
        let start = [Vec3::X, Vec3::Y, Vec3::Z][(0..3).max_by(|a, b| self.along[*a].total_cmp(&self.along[*b])).unwrap()];
        let along = (0..12).fold(times(&self.along, start).normalize_or(start), |v, _| times(&self.along, v).normalize_or(start));
        // As long as a straight one that is as spread out.
        let spread = times(&self.wide, along).dot(along) / self.much - middle.dot(along).powi(2);
        let thick = self.wide[..3].iter().sum::<f32>() / self.much - middle.length_squared() - spread;
        let length = (12.0 * spread.max(0.0)).sqrt().max(0.25 * size);
        let bend = self.bent / length;
        (bend.abs() > 0.03).then(|| Fold { middle: self.cell + middle, along, half: length / 2.0, bend, faces: self.faces.normalize_or_zero(), thick: thick.max(0.0).sqrt() })
    }
}

/// How sharply a mesh folds at `p`, out (`way` 1) or in (-1), as `near_folds` in `mesh/stack.wgsl` works it out, or more: what folds the
/// other way isn't taken off, and what faces away isn't left out.
fn strength<'a>(p: Vec3, folds: impl Iterator<Item = &'a Fold>, reach: f32, way: f32) -> f32 {
    let (mut bent, mut off, mut of) = (0.0, 0.0, 0.0);
    for f in folds.filter(|f| f.bend * way > 0.0) {
        let to = p - f.middle;
        let far = to.length_squared();
        if far >= (reach + f.half).powi(2) {
            continue;
        }
        let t = to.dot(f.along);
        let d2 = if f.thick < 0.0 { ((far - t * t).max(0.0).sqrt() + f.thick).max(0.0).powi(2) } else { (far - t * t).max(0.0) + f.thick * f.thick };
        let h2 = 1.0 - d2 / (reach * reach);
        if h2 <= 0.0 {
            continue;
        }
        let h = h2.sqrt();
        let [a, b] = [-f.half - t, f.half - t].map(|u| (u / reach).clamp(-h, h));
        let sums = |u: f32| u * (h2 * h2 - u * u * (0.666_666_7 * h2 - 0.2 * u * u));
        let next = |u: f32| u * (h2 * h2 * h2 - u * u * (h2 * h2 - u * u * (0.6 * h2 - 0.142_857_1 * u * u)));
        let much = f.bend.abs() * 0.9375 * (sums(b) - sums(a));
        let close = 1.0 / ((d2.sqrt() / reach) + 0.15).powi(2);
        bent += much;
        off += close * f.bend.abs() * 1.09375 * (next(b) - next(a));
        of += close * much;
    }
    if of > 0.0 { bent / (off / of).clamp(0.01, 1.0).powf(2.5) } else { 0.0 }
}

/// `folds` by where they are, put after `words` as `mesh/stack.wgsl` reads them, in vec4s: a table of blocks of cells by hash, each
/// block's 64 cells, the folds of each cell, the folds. Gives back their head: where the table starts and how many bits a place in it
/// has, where the cells' folds start and where the folds do, the cells' size.
/// What is around folds too soft to be an edge (`way` 1) or a crease (-1) is left out, so a pixel there has nothing to look at.
/// If a pixel would have too many to look at it says how much more they should be taken together, unless this is the `last_try`.
fn filed(folds: &[Fold], cell: f32, way: f32, last_try: bool, words: &mut Vec<u32>) -> Result<[u32; 4], i32> {
    let mut known: FastMap<[i32; 3], u32> = FastMap::default();
    let mut cells: Vec<[i32; 3]> = Vec::new();
    let mut found: Vec<[u32; 2]> = Vec::new();
    for (i, f) in folds.iter().enumerate() {
        let wide = (-f.thick).max(0.0);
        let out = f.along.abs() * f.half + cell + wide;
        let ([x0, y0, z0], [x1, y1, z1]) = (((f.middle - out) / cell).floor().as_ivec3().to_array(), ((f.middle + out) / cell).floor().as_ivec3().to_array());
        for x in x0..=x1 {
            for y in y0..=y1 {
                for z in z0..=z1 {
                    let to = (IVec3::new(x, y, z).as_vec3() + 0.5) * cell - f.middle;
                    let t = to.dot(f.along).clamp(-f.half, f.half);
                    if (to - f.along * t).length() < SEES * cell + wide {
                        let at = *known.entry([x, y, z]).or_insert_with(|| {
                            cells.push([x, y, z]);
                            cells.len() as u32 - 1
                        });
                        found.push([at, i as u32]);
                    }
                }
            }
        }
    }
    let found = by_first(&found, cells.len(), |f| f[0]);
    let lists: Vec<&[[u32; 2]]> = found.chunk_by(|a, b| a[0] == b[0]).collect();
    let most = lists.iter().map(|l| l.len()).max().unwrap_or(0);
    if !last_try && most > MANY {
        return Err(if most > 2 * MANY { 2 } else { 1 });
    }
    let least = if way > 0.0 { SOFT_EDGE } else { SOFT_CREASE };
    // Points along each fold, no farther apart than a cell, and whether the mesh folds enough there.
    let points = |f: &Fold| 2 * (f.half / cell).ceil().max(1.0) as usize;
    let mut begins = Vec::with_capacity(folds.len());
    let mut strong: Vec<bool> = Vec::new();
    for f in folds {
        begins.push(strong.len());
        let last = points(f);
        strong.extend((0..=last).map(|i| {
            f.bend * way > least || f.bend * way > 0.0 && {
                let p = f.middle + f.along * (f.half * (2.0 * i as f32 / last as f32 - 1.0));
                let near = known.get(&(p / cell).floor().as_ivec3().to_array()).map_or(&[][..], |c| lists[*c as usize]);
                strength(p, near.iter().map(|n| &folds[n[1] as usize]), cell, way) > least
            }
        }));
    }
    let lists: Vec<&[[u32; 2]]> = lists
        .into_iter()
        .filter(|list| {
            let middle = (IVec3::from(cells[list[0][0] as usize]).as_vec3() + 0.5) * cell;
            list.iter().any(|&[_, i]| {
                let f = &folds[i as usize];
                let (last, to) = (points(f), middle - f.middle);
                let t = to.dot(f.along);
                let wide = ((SEES * cell + (-f.thick).max(0.0)).powi(2) - to.length_squared() + t * t).max(0.0).sqrt();
                let at = |t: f32| (t / f.half + 1.0) * 0.5 * last as f32;
                let [a, b] = [at(t - wide).floor(), at(t + wide).ceil()].map(|v| (v.max(0.0) as usize).min(last));
                strong[begins[i as usize]..][a..=b].contains(&true)
            })
        })
        .collect();
    // Only the folds that are in one are kept.
    let mut place = vec![u32::MAX; folds.len()];
    let mut kept: Vec<Fold> = Vec::new();
    // Cells lie in blocks of 4 by 4 by 4, so that a flat face finds none at once and neighbours lie together.
    let mut blocks: Vec<[i32; 3]> = Vec::new();
    let mut which: FastMap<[i32; 3], usize> = FastMap::default();
    for list in &lists {
        let block = cells[list[0][0] as usize].map(|v| v >> 2);
        which.entry(block).or_insert_with(|| {
            blocks.push(block);
            blocks.len() - 1
        });
    }
    // With room to spare, as most of what is looked for isn't there.
    let slots = (8 * blocks.len() + 1).next_power_of_two();
    let table = words.len() / 4;
    let first = table + slots;
    let start = first + 16 * blocks.len();
    // Each cell's list begins at a vec4 of its own.
    let long: usize = lists.iter().map(|c| c.len().min(FULL).div_ceil(4)).sum();
    let head = [(table as u32) << 5 | slots.trailing_zeros(), start as u32, (start + long) as u32, cell.to_bits()];
    words.resize(4 * (start + long), 0);
    for (i, block) in blocks.iter().enumerate() {
        let mut slot = hash(*block) as usize & (slots - 1);
        while words[4 * (table + slot) + 3] != 0 {
            slot = (slot + 1) & (slots - 1);
        }
        let [x, y, z] = block.map(|v| v as u32);
        words[4 * (table + slot)..][..4].copy_from_slice(&[x, y, z, (first + 16 * i) as u32]);
    }
    let mut next = 0;
    for list in lists {
        let at = cells[list[0][0] as usize];
        let [x, y, z] = at.map(|v| (v & 3) as usize);
        let many = list.len().min(FULL);
        words[4 * (first + 16 * which[&at.map(|v| v >> 2)]) + x + 4 * y + 16 * z] = (next as u32) << 10 | many as u32;
        for (i, f) in list[..many].iter().enumerate() {
            let to = &mut place[f[1] as usize];
            if *to == u32::MAX {
                *to = kept.len() as u32;
                kept.push(folds[f[1] as usize]);
            }
            words[4 * (start + next) + i] = *to;
        }
        next += many.div_ceil(4);
    }
    let small = |a: f32, b: f32| [a, b].map(|v| (v.clamp(-1.0, 1.0) * 32767.0).round() as i16 as u16 as u32);
    let pair = |a: f32, b: f32| {
        let [a, b] = small(a, b);
        a | b << 16
    };
    for f in &kept {
        let (m, a, n) = (f.middle, f.along, f.faces);
        words.extend([
            m.x.to_bits(), m.y.to_bits(), m.z.to_bits(), f.half.to_bits(),
            pair(a.x, a.y), pair(a.z, n.x), pair(n.y, n.z), half(f.bend) | half(f.thick / cell) << 16,
        ]);
    }
    Ok(head)
}

/// `v`, of 0 or between 1e-4 and 6e4, as the bits of a half.
fn half(v: f32) -> u32 {
    let bits = v.to_bits();
    let small = (bits & 0x7fff_ffff).saturating_sub(112 << 23) >> 13;
    bits >> 16 & 0x8000 | small.min(0x7bff)
}

/// How far from a cell's middle a fold may be that a pixel in it sees, in cells.
const SEES: f32 = 1.867;
/// Where a cell has more folds than this they are taken together over more of the mesh.
const MANY: usize = 400;
/// As many of a cell's folds are looked at.
const FULL: usize = 1023;

/// As in `mesh/stack.wgsl`.
fn hash(c: [i32; 3]) -> u32 {
    let h = (c[0] as u32).wrapping_mul(73_856_093) ^ (c[1] as u32).wrapping_mul(19_349_663) ^ (c[2] as u32).wrapping_mul(83_492_791);
    h ^ (h >> 15)
}

/// What of a mesh's folds is asked for: how far around edges, and around creases, in steps, so that a width that grows seldom asks
/// again; and how long its axes are to each other, as it may be drawn stretched.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Asked {
    steps: [Option<i32>; 2],
    axes: [u32; 3],
}

impl Asked {
    /// `reach`: in metres, 0 for none. `unit`: how long the mesh's units are.
    pub fn new(reach: [f32; 2], unit: Vec3) -> Asked {
        let one = even(unit);
        let axes = if one > 0.0 { (unit.abs() / one * 4096.0).round() / 4096.0 } else { Vec3::ONE };
        Asked { steps: reach.map(|r| (r > 0.0 && one > 0.0).then(|| (2.0 * (r / one).log2()).ceil() as i32)), axes: axes.to_array().map(f32::to_bits) }
    }

    /// How long its axes are to each other.
    pub fn axes(&self) -> Vec3 {
        Vec3::from(self.axes.map(f32::from_bits))
    }
}

/// How long a unit is on the whole that isn't as long along each axis: what folds are measured in.
pub fn even(unit: Vec3) -> f32 {
    unit.element_product().abs().cbrt()
}

fn middle_side(m: &MeshData) -> f32 {
    let (lo, hi) = m.positions.iter().map(|p| Vec3::from(*p)).filter(|p| p.is_finite()).fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), p| (lo.min(p), hi.max(p)));
    let mut sides = (hi - lo).to_array();
    sides.sort_by(f32::total_cmp);
    sides[1].max(1e-9)
}

/// A mesh's folds for the shader.
pub struct Found {
    /// The heads of those around its edges and of those around its creases, all 0 where it has none, and they; then how long the longest
    /// side around each vertex is.
    pub words: Vec<u32>,
    /// Whether it has any of each.
    pub has: [bool; 2],
    /// Where the sides begin in `words`, and the shortest of them.
    pub sides: u32,
    pub finest: f32,
}

/// The longest side of the triangles around each vertex; `ACROSS` times as long where a triangle goes from one of the `sharp` folds to
/// another, as in its middle it is farther off than its corners say.
fn longest(m: &MeshData, sharp: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0f32; m.positions.len()];
    let at = |i: u32| m.positions.get(i as usize).map_or(Vec3::NAN, |p| Vec3::from(*p));
    let mut of = |t: [u32; 3]| {
        let [a, b, c] = t.map(at);
        let most = a.distance_squared(b).max(b.distance_squared(c)).max(c.distance_squared(a));
        let least = t.iter().filter_map(|i| sharp.get(*i as usize)).fold(1.0f32, |least, v| least.min(*v));
        let most = most * (1.0 + (ACROSS - 1.0) * ((least - 0.1) / 0.2).clamp(0.0, 1.0)).powi(2);
        if most > 0.0 {
            t.iter().for_each(|i| out[*i as usize] = out[*i as usize].max(most));
        }
    };
    match &m.indices {
        Some(i) => i.as_chunks::<3>().0.iter().filter(|t| t.iter().all(|i| (*i as usize) < m.positions.len())).for_each(|t| of(*t)),
        None => (0..m.positions.len() as u32 / 3).for_each(|t| of([3 * t, 3 * t + 1, 3 * t + 2])),
    }
    // What no triangle has is never drawn.
    out.iter_mut().for_each(|v| *v = if *v > 0.0 { v.sqrt() } else { f32::MAX });
    out
}

pub fn found(m: &MeshData, asked: &Asked) -> Found {
    let axes = asked.axes();
    let stretched;
    let m = if axes == Vec3::ONE {
        m
    } else {
        stretched = MeshData {
            positions: m.positions.iter().map(|p| (Vec3::from(*p) * axes).to_array()).collect(),
            normals: m.normals.iter().map(|n| (Vec3::from(*n) / axes.max(Vec3::splat(1e-6))).to_array()).collect(),
            indices: m.indices.clone(),
            ..Default::default()
        };
        &stretched
    };
    let (all, sharp) = folds(m);
    let has = [all.iter().any(|f| f.bend > 0.0), all.iter().any(|f| f.bend < 0.0)];
    let mut words = vec![0; 8];
    for (c, way) in [1.0, -1.0].into_iter().enumerate() {
        let Some(step) = asked.steps[c].filter(|_| has[c]) else { continue };
        let reach = (step as f32 / 2.0).exp2();
        let dense = all.len() > DENSE;
        let edges;
        let all = if c == 0 && !dense {
            edges = bevelled(&all, BEVEL * middle_side(m));
            &edges
        } else {
            &all
        };
        let mut much = if dense { 3 } else { 0 };
        let head = loop {
            let share = SMALL * 1.6f32.powi(much);
            let folds = gathered(all, share * reach, much > 0 && !dense);
            let places = folds.iter().map(|f| (f.half * 2.0 / reach + 3.0) * 9.0).sum::<f32>();
            let last_try = share > 0.9;
            match if places > PLACES && !last_try { Err(1) } else { filed(&folds, reach, way, last_try, &mut words) } {
                Ok(head) => break head,
                Err(more) => much += more,
            }
        };
        words[4 * c..][..4].copy_from_slice(&head);
    }
    let long = longest(m, &sharp);
    let sides = words.len() as u32;
    words.extend(long.iter().map(|v| v.to_bits()));
    words.resize(words.len().next_multiple_of(4), 0);
    Found { words, has, sides, finest: long.into_iter().fold(f32::MAX, f32::min) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An L of two square slabs' tops, a floor and a wall 1 on a side, each in `n` by `n` squares.
    fn corner(n: usize) -> MeshData {
        let mut m = MeshData::default();
        let mut indices = Vec::new();
        for wall in [false, true] {
            let first = m.positions.len() as u32;
            for j in 0..=n {
                for i in 0..=n {
                    let (x, y) = (i as f32 / n as f32, j as f32 / n as f32);
                    m.positions.push(if wall { [x, y, 0.0] } else { [x, 0.0, y] });
                    m.normals.push(if wall { [0.0, 0.0, 1.0] } else { [0.0, 1.0, 0.0] });
                    m.uvs.push([0.0; 2]);
                }
            }
            for k in 0..n * n {
                let a = first + (k / n * (n + 1) + k % n) as u32;
                let (b, c, d) = (a + 1, a + n as u32 + 1, a + n as u32 + 2);
                indices.extend(if wall { [a, b, d, a, d, c] } else { [a, d, b, a, c, d] });
            }
        }
        m.indices = Some(indices);
        m
    }

    #[test]
    fn a_fold_is_one_however_its_mesh_is_cut() {
        for n in [1, 7, 40] {
            let all = folds(&corner(n)).0;
            assert_eq!(all.len(), 1, "{n}");
            assert!((all[0].bend + 1.0).abs() < 1e-4 && (all[0].half - 0.5).abs() < 1e-4 && all[0].middle.distance(Vec3::new(0.5, 0.0, 0.0)) < 1e-4);
        }
    }

    #[test]
    fn a_mesh_with_nothing_but_creases_has_no_edges() {
        assert_eq!(found(&corner(3), &Asked::new([0.02, 0.05], Vec3::ONE)).has, [false, true]);
    }

    #[test]
    fn halves_are_as_the_shader_reads_them() {
        for (v, bits) in [(0.0, 0), (1.0, 0x3c00), (-0.5, 0xb800), (0.25, 0x3400)] {
            assert_eq!(half(v), bits, "{v}");
        }
    }

    /// A box 1 on a side as triangles with points of their own, its faces cut into `cuts` by as many, moved by `by` at the most.
    fn soup(cuts: [usize; 3], by: f32) -> MeshData {
        let mut m = MeshData::default();
        let mut seed = 1u32;
        for side in 0..6 {
            let (axis, out) = (side / 2, side % 2);
            let n = cuts[axis];
            for k in 0..n * n {
                let square = |x: usize, y: usize| [(k % n + x) as f32 / n as f32, (k / n + y) as f32 / n as f32];
                let mut two = [square(0, 0), square(1, 0), square(1, 1), square(0, 0), square(1, 1), square(0, 1)];
                if out == 0 {
                    two.reverse();
                }
                for [a, b] in two {
                    let mut p = [0.0; 3];
                    (p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3]) = (out as f32, a, b);
                    m.positions.push(p.map(|v| {
                        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                        v + (seed as f32 / u32::MAX as f32 - 0.5) * by
                    }));
                    let mut n = [0.0; 3];
                    n[axis] = 2.0 * out as f32 - 1.0;
                    m.normals.push(n);
                    m.uvs.push([0.0; 2]);
                }
            }
        }
        m
    }

    #[test]
    fn a_mesh_neednt_be_joined_to_fold() {
        for (cuts, by) in [([1; 3], 0.0), ([8; 3], 0.0), ([1; 3], 1e-7), ([8; 3], 1e-5)] {
            let sharp: Vec<Fold> = folds(&soup(cuts, by)).0.into_iter().filter(|f| f.bend.abs() > 0.1).collect();
            assert!((2.0 * sharp.iter().map(|f| f.half).sum::<f32>() - 12.0).abs() < 1e-2 && sharp.iter().all(|f| (f.bend - 1.0).abs() < 0.01), "{cuts:?} {by}");
        }
    }

    #[test]
    fn an_edge_may_be_cut_otherwise_on_its_two_sides() {
        for by in [0.0, 1e-5] {
            let sharp: Vec<Fold> = folds(&soup([3, 7, 1], by)).0.into_iter().filter(|f| f.bend.abs() > 0.1).collect();
            assert!((2.0 * sharp.iter().map(|f| f.half).sum::<f32>() - 12.0).abs() < 1e-2 && sharp.iter().all(|f| (f.bend - 1.0).abs() < 0.02), "{by}: {sharp:?}");
        }
    }

    /// A strip along z over the points of `line`.
    fn pulled(line: &[[f32; 2]]) -> MeshData {
        let mut m = MeshData::default();
        for ends in line.windows(2) {
            let ([a, b], [c, d]) = (ends[0], ends[1]);
            m.positions.extend([[a, b, 0.0], [c, d, 0.0], [c, d, 1.0], [a, b, 0.0], [c, d, 1.0], [a, b, 1.0]]);
            m.normals.extend([[b - d, c - a, 0.0]; 6]);
        }
        m
    }

    #[test]
    fn a_bevel_is_an_edge_and_a_round_rod_is_none() {
        let arc = |r: f32, n: usize| (0..=n).map(move |i| (r, FRAC_PI_2 * i as f32 / n as f32)).map(|(r, a)| [r * a.sin(), r * a.cos()]);
        for n in [1, 2, 8] {
            let line: Vec<[f32; 2]> = [[-1.0, 0.01]].into_iter().chain(arc(0.01, n)).chain([[0.01, -1.0]]).collect();
            let all = bevelled(&folds(&pulled(&line)).0, 0.04);
            assert!(all.len() == n + 1 && all.iter().all(|f| (f.bend - 1.0).abs() < 0.01 && f.thick < 0.0), "{n}: {all:?}");
        }
        for (r, n) in [(0.05, 16), (0.06, 8), (0.5, 24)] {
            let rod = folds(&pulled(&arc(r, n).collect::<Vec<_>>())).0;
            assert!(rod.len() == n - 1 && bevelled(&rod, 0.04).iter().all(|f| f.bend < 0.13), "{r} {n}");
        }
    }
}
