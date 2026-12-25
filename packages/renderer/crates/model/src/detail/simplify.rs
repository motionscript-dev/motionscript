//! Fewer triangles for the same form. A corner is moved onto a neighbour where that changes the least. Corners never
//! end up between others, so what is left is a list of indices into the vertices there were, and levels of detail share
//! them. Edges of parts, sharp edges and seams of the texture only lose corners along themselves.

use super::Job;
use super::near::Near;
use super::offset::from_triangle;
use super::surface::{Corner, Corners, Surface};
use crate::fast::{FastMap, sort_numbers};
use crate::math::*;
use crate::mesh::{Group, Level, Mesh};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

/// A turn of the normal by one, over a face, counts as moving it by the root of this share of its size.
const SHADE: f64 = 0.003;

/// Squared distance to planes: the upper half of a symmetric 4 by 4.
#[derive(Clone, Copy, Default)]
struct Quadric([f64; 10]);

impl Quadric {
    fn plane(n: D3, p: D3, weight: f64) -> Quadric {
        let d = -dot(n, p);
        let [a, b, c] = n;
        Quadric([a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d].map(|v| v * weight))
    }
    fn add(&mut self, o: &Quadric) {
        (0..10).for_each(|i| self.0[i] += o.0[i]);
    }
    fn at(&self, [x, y, z]: D3) -> f64 {
        let q = &self.0;
        (q[0] * x * x + 2.0 * (q[1] * x * y + q[2] * x * z + q[3] * x) + q[4] * y * y + 2.0 * (q[5] * y * z + q[6] * y) + q[7] * z * z + 2.0 * q[8] * z + q[9]).max(0.0)
    }
}

/// Triangles as corners: `ids` say how they look, and `point[id]` where they are.
pub struct Web<'a> {
    pub points: &'a [D3],
    pub point: &'a [u32],
    /// Per corner.
    pub normals: &'a [D3],
    pub ids: Vec<[u32; 3]>,
    /// Per triangle, its part.
    pub part: &'a [u32],
    /// The corners that are gone, by the triangle that is nearest to each now.
    held: Vec<Vec<u32>>,
    quadrics: Vec<Quadric>,
    around: Vec<Vec<u32>>,
    /// Which corners lie on an edge to keep, and how many of those edges end there.
    kept: Vec<Vec<u32>>,
    alive: usize,
    turns: Vec<u32>,
    /// The surface there was: how far this one is off is asked of that, or many small steps would add up.
    first: Vec<[D3; 3]>,
    near: RefCell<Near>,
}

type Ask = Reverse<(u64, u32, u32, u32, u32)>;

impl<'a> Web<'a> {
    pub fn new(points: &'a [D3], point: &'a [u32], normals: &'a [D3], ids: Vec<[u32; 3]>, part: &'a [u32]) -> Web<'a> {
        let n = points.len();
        let mut w = Web {
            points,
            point,
            normals,
            alive: ids.len(),
            part,
            held: vec![Vec::new(); ids.len()],
            quadrics: vec![Quadric::default(); n],
            around: vec![Vec::new(); n],
            kept: vec![Vec::new(); n],
            turns: vec![0; n],
            near: RefCell::new(Near::new(Vec::new())),
            first: Vec::new(),
            ids,
        };
        w.first = (0..w.ids.len()).map(|t| w.corners(t)).collect();
        w.near = RefCell::new(Near::new(w.first.clone()));
        let mut sides: FastMap<(u32, u32), Vec<(u32, u32, u32)>> = FastMap::default();
        for t in 0..w.ids.len() {
            let v = w.tri(t);
            let normal = w.cross(v);
            let (area, normal) = (len(normal), unit(normal));
            for k in 0..3 {
                w.around[v[k] as usize].push(t as u32);
                w.quadrics[v[k] as usize].add(&Quadric::plane(normal, points[v[k] as usize], area / 6.0));
                let (a, b) = (v[k], v[(k + 1) % 3]);
                let (ia, ib) = (w.ids[t][k], w.ids[t][(k + 1) % 3]);
                sides.entry((a.min(b), a.max(b))).or_default().push(if a < b { (ia, ib, t as u32) } else { (ib, ia, t as u32) });
            }
        }
        // In the order of the triangles, not of the map.
        for t in 0..w.ids.len() {
            let v = w.tri(t);
            for k in 0..3 {
                let (a, b) = (v[k].min(v[(k + 1) % 3]), v[k].max(v[(k + 1) % 3]));
                let s = &sides[&(a, b)];
                if s[0].2 != t as u32 {
                    continue;
                }
                let plain = s.len() == 2 && (s[0].0, s[0].1) == (s[1].0, s[1].1) && part[s[0].2 as usize] == part[s[1].2 as usize];
                if plain {
                    continue;
                }
                w.kept[a as usize].push(b);
                w.kept[b as usize].push(a);
                if s.len() != 2 {
                    // More than two meet, or it is open: this stays as it is where it isn't straight.
                    let twice = s.len() > 2;
                    (0..twice as usize * 3).for_each(|_| w.kept[a as usize].push(b));
                    (0..twice as usize * 3).for_each(|_| w.kept[b as usize].push(a));
                }
                // Leaving an edge sideways costs as much as leaving its faces.
                let along = sub(points[b as usize], points[a as usize]);
                for s in s {
                    let n = unit(cross(along, w.cross(w.tri(s.2 as usize))));
                    let q = Quadric::plane(n, points[a as usize], dot(along, along) / 2.0);
                    w.quadrics[a as usize].add(&q);
                    w.quadrics[b as usize].add(&q);
                }
            }
        }
        w
    }

    fn tri(&self, t: usize) -> [u32; 3] {
        self.ids[t].map(|c| self.point[c as usize])
    }

    fn corners(&self, t: usize) -> [D3; 3] {
        self.tri(t).map(|v| self.points[v as usize])
    }

    fn cross(&self, v: [u32; 3]) -> D3 {
        let [a, b, c] = v.map(|v| self.points[v as usize]);
        cross(sub(b, a), sub(c, a))
    }

    fn ask(&self, from: u32, to: u32) -> Ask {
        let p = self.points[to as usize];
        let far = sub(p, self.points[from as usize]);
        // Of what costs nothing the shortest first, or long slivers come of it.
        let mut cost = self.quadrics[from as usize].at(p) + self.quadrics[to as usize].at(p) + 1e-9 * dot(far, far) * dot(far, far);
        // A face that is lit another way shows as much as one that moved.
        let (mut wide, mut turn) = (0.0, 0.0f64);
        for &t in &self.around[from as usize] {
            let v = self.tri(t as usize);
            wide += len(self.cross(v)) / 2.0;
            if let Some(k) = v.iter().position(|v| *v == to) {
                let own = v.iter().position(|v| *v == from).unwrap();
                let n = sub(self.normals[self.ids[t as usize][own] as usize], self.normals[self.ids[t as usize][k] as usize]);
                turn = turn.max(dot(n, n));
            }
        }
        cost += SHADE * wide * wide * turn;
        Reverse((cost.to_bits(), from, to, self.turns[from as usize], self.turns[to as usize]))
    }

    /// Whether `from` may go to `to`, and then the corners that take the place of its own.
    fn may(&self, from: u32, to: u32, error: f64) -> Option<Vec<(u32, u32)>> {
        let kept = &self.kept[from as usize];
        if !(kept.is_empty() || kept.len() == 2 && kept.contains(&to)) {
            return None;
        }
        // Fans of more are slow, and shade badly.
        if self.around[from as usize].len() + self.around[to as usize].len() > 48 && self.around[from as usize].len() > 4 {
            return None;
        }
        // Two at most, more or less.
        let mut new: Vec<(u32, u32)> = Vec::new();
        let (mut gone, mut near_from) = (0, Vec::new());
        for &t in &self.around[from as usize] {
            let v = self.tri(t as usize);
            near_from.extend(v.into_iter().filter(|v| *v != from));
            if let Some(k) = v.iter().position(|v| *v == to) {
                gone += 1;
                let own = v.iter().position(|v| *v == from).unwrap();
                let (old, id) = (self.ids[t as usize][own], self.ids[t as usize][k]);
                match new.iter().find(|n| n.0 == old) {
                    Some(n) if n.1 != id => return None,
                    Some(_) => {}
                    None => new.push((old, id)),
                }
            }
        }
        // Around the two there may be no corner next to both but those of the triangles that go.
        sort_numbers(&mut near_from);
        near_from.dedup();
        let mut near_to: Vec<u32> = self.around[to as usize].iter().flat_map(|t| self.tri(*t as usize)).collect();
        sort_numbers(&mut near_to);
        near_to.dedup();
        if gone == 0 || near_from.iter().filter(|v| near_to.binary_search(v).is_ok()).count() != gone + 1 {
            return None;
        }
        let mut fan = Vec::new();
        for &t in &self.around[from as usize] {
            let v = self.tri(t as usize);
            if v.contains(&to) {
                continue;
            }
            let own = v.iter().position(|v| *v == from).unwrap();
            new.iter().find(|n| n.0 == self.ids[t as usize][own])?;
            let after = v.map(|v| if v == from { to } else { v });
            let (a, b) = (self.cross(v), self.cross(after));
            let p = after.map(|v| self.points[v as usize]);
            let long = (0..3).map(|k| sub(p[(k + 1) % 3], p[k])).map(|e| dot(e, e)).fold(0.0, f64::max);
            // Not turned over, and no thinner than a needle unless it was one.
            if dot(a, b) <= 0.5 * len(a) * len(b) || len(b) < 0.02 * long && len(b) < 0.5 * len(a) {
                return None;
            }
            fan.push(p);
        }
        if error < f64::MAX {
            let near = |v: &u32| fan.iter().any(|t| from_triangle(self.points[*v as usize], *t) <= error);
            if !near(&from) || !self.around[from as usize].iter().flat_map(|t| &self.held[*t as usize]).all(near) {
                return None;
            }
            // And the new triangles from the surface there was.
            let mut first = self.near.borrow_mut();
            let mut on = |p: D3| first.any(&[p], error, |o| from_triangle(p, self.first[o as usize]) <= error);
            if !fan.iter().all(|t| over(t, 3, &mut on)) {
                return None;
            }
        }
        Some(new)
    }

    /// Down to `most` triangles, or as near as it gets without moving the surface by more than `error`.
    pub fn reduce(&mut self, most: usize, error: f64) {
        let mut queue: BinaryHeap<Ask> = BinaryHeap::new();
        for t in self.left() {
            let v = self.tri(t);
            for k in 0..3 {
                queue.push(self.ask(v[k], v[(k + 1) % 3]));
                queue.push(self.ask(v[(k + 1) % 3], v[k]));
            }
        }
        while self.alive > most
            && let Some(Reverse((_, from, to, a, b))) = queue.pop()
        {
            if (self.turns[from as usize], self.turns[to as usize]) != (a, b) || self.around[from as usize].is_empty() {
                continue;
            }
            let Some(new) = self.may(from, to, error) else { continue };
            let mut near = Vec::new();
            let (mut held, mut fan) = (vec![from], Vec::new());
            for t in std::mem::take(&mut self.around[from as usize]) {
                let v = self.tri(t as usize);
                held.append(&mut self.held[t as usize]);
                if v.contains(&to) {
                    self.alive -= 1;
                    for v in v.into_iter().filter(|v| *v != from) {
                        self.around[v as usize].retain(|o| *o != t);
                    }
                    self.ids[t as usize] = [u32::MAX; 3];
                    continue;
                }
                let own = v.iter().position(|v| *v == from).unwrap();
                self.ids[t as usize][own] = new.iter().find(|n| n.0 == self.ids[t as usize][own]).unwrap().1;
                self.around[to as usize].push(t);
                fan.push((t, self.tri(t as usize).map(|v| self.points[v as usize])));
            }
            for h in held {
                let far = |t: &[D3; 3]| from_triangle(self.points[h as usize], *t);
                if let Some((_, t)) = fan.iter().map(|(t, p)| (far(p), *t)).min_by(|a, b| a.0.total_cmp(&b.0)) {
                    self.held[t as usize].push(h);
                }
            }
            if let [x, y] = self.kept[from as usize][..] {
                let other = if x == to { y } else { x };
                self.kept[to as usize].iter_mut().filter(|v| **v == from).for_each(|v| *v = other);
                self.kept[other as usize].iter_mut().filter(|v| **v == from).for_each(|v| *v = to);
            }
            let q = self.quadrics[from as usize];
            self.quadrics[to as usize].add(&q);
            self.turns[to as usize] += 1;
            self.turns[from as usize] += 1;
            for t in &self.around[to as usize] {
                near.extend(self.tri(*t as usize).into_iter().filter(|v| *v != to));
            }
            sort_numbers(&mut near);
            near.dedup();
            for v in near {
                queue.push(self.ask(v, to));
                queue.push(self.ask(to, v));
            }
        }
    }

    /// The triangles that are left.
    pub fn left(&self) -> impl Iterator<Item = usize> + '_ {
        (0..self.ids.len()).filter(|t| self.ids[*t][0] != u32::MAX)
    }

    /// How far the surface that is left and the one there was are apart, at most.
    pub fn moved(&self) -> f64 {
        let now: Vec<[D3; 3]> = self.left().map(|t| self.corners(t)).collect();
        let far = off(&self.first, &now, &mut Near::new(now.clone()), 0.0);
        off(&now, &self.first, &mut self.near.borrow_mut(), far)
    }

    /// The work since this was last asked, as `Limits` counts it.
    pub fn work(&self) -> u64 {
        self.near.borrow_mut().work()
    }
}

/// Whether `is` holds for all points spread over a triangle, its corners left out: `n` to a side, at least the middles.
fn over(t: &[D3; 3], n: usize, is: &mut dyn FnMut(D3) -> bool) -> bool {
    let [a, b, c] = *t;
    let all = (n + 1) as f64;
    for i in 0..=n + 1 {
        for j in 0..=n + 1 - i {
            let p = add(a, add(mul(sub(b, a), i as f64 / all), mul(sub(c, a), j as f64 / all)));
            if ![(0, 0), (n + 1, 0), (0, n + 1)].contains(&(i, j)) && !is(p) {
                return false;
            }
        }
    }
    true
}

/// How far some of `from` is from all of `to` at most, if more than `most`.
fn off(from: &[[D3; 3]], to: &[[D3; 3]], near: &mut Near, mut most: f64) -> f64 {
    let size = Bounds::of(to.iter().chain(from).flatten()).size();
    // How far a point is, if more than `least`.
    let mut far = |p: D3, least: f64| {
        let mut r = least.max(1e-6 * size);
        if near.any(&[p], r, |o| from_triangle(p, to[o as usize]) <= r) {
            return 0.0;
        }
        let mut best = f64::MAX;
        while best > r && r < 4.0 * size {
            r *= 4.0;
            near.any(&[p], r, |o| {
                best = best.min(from_triangle(p, to[o as usize]));
                false
            });
        }
        if best < f64::MAX { best } else { 0.0 }
    };
    let mut seen: FastMap<[u32; 3], u32> = FastMap::default();
    for t in from {
        // Large ones may lie over much, and small ones are off as much as their corners.
        let long = (0..3).map(|k| len(sub(t[(k + 1) % 3], t[k]))).fold(0.0, f64::max);
        let n = ((long / size * 80.0) as usize).min(12);
        let middle = mul(add(add(t[0], t[1]), t[2]), 1.0 / 3.0);
        let mut best = (0.75 * most, None);
        let mut look = |p: D3| {
            let d = far(p, best.0);
            best = if d > best.0 { (d, Some(p)) } else { best };
            true
        };
        for p in t {
            if seen.insert(p.map(|v| (v as f32).to_bits()), 0).is_none() {
                look(*p);
            }
        }
        look(middle);
        if n > 0 {
            over(t, n, &mut look);
        }
        // From the farthest on to where it is farther still.
        let (mut top, Some(mut p)) = best else { continue };
        let mut step = 0.5 / (n + 1) as f64;
        for _ in 0..5 {
            for (a, b) in [(0, 1), (1, 2), (2, 0), (1, 0), (2, 1), (0, 2)] {
                let q = add(p, mul(sub(t[b], t[a]), step));
                if from_triangle(q, *t) < 1e-9 * size {
                    let d = far(q, top);
                    (top, p) = if d > top { (d, q) } else { (top, p) };
                }
            }
            step *= 0.5;
        }
        most = most.max(top);
    }
    most
}

pub fn simplify(s: Surface, most: Option<u32>, error: Option<f64>, job: &mut Job) -> Result<Surface, String> {
    let mut corners = Corners::new(s.body.points.len());
    let mut point = Vec::new();
    let mut ids = Vec::with_capacity(s.body.tris.len());
    for (t, tri) in s.body.tris.iter().enumerate() {
        ids.push(tri.map(|v| {
            let id = corners.id(v, s.look(t, s.body.points[v as usize]));
            if id as usize == point.len() {
                point.push(v);
            }
            id
        }));
    }
    let part: Vec<u32> = s.body.facets.iter().map(|f| s.body.faces[*f as usize] as u32).collect();
    let normals: Vec<D3> = corners.list.iter().map(|c| c.normal).collect();
    let before = ids.len();
    let most = most.map_or(0, |m| m as usize);
    // What lies between the points that are asked along the way may be off a little more.
    let mut limit = error.map_or(f64::MAX, |e| 0.85 * e);
    let (web, moved) = loop {
        let mut web = Web::new(&s.body.points, &point, &normals, ids.clone(), &part);
        web.reduce(most, limit);
        let moved = web.moved();
        job.spend(web.work())?;
        if error.is_none_or(|e| moved <= e) {
            break (web, moved);
        }
        limit *= 0.7;
        job.take(before as u64, 650, 930)?;
    };
    let (mut points, mut number) = (Vec::new(), vec![u32::MAX; s.body.points.len()]);
    let (mut tris, mut own, mut style) = (Vec::new(), Vec::new(), Vec::new());
    let mut looks = Vec::<Corner>::new();
    let mut look = vec![u32::MAX; corners.list.len()];
    for t in web.left() {
        tris.push(web.tri(t).map(|v| {
            if number[v as usize] == u32::MAX {
                number[v as usize] = points.len() as u32;
                points.push(s.body.points[v as usize]);
            }
            number[v as usize]
        }));
        own.push(web.ids[t].map(|c| {
            if look[c as usize] == u32::MAX {
                look[c as usize] = looks.len() as u32;
                looks.push(corners.list[c as usize]);
            }
            look[c as usize]
        }));
        style.push(part[t] as u16);
    }
    if most > 0 && tris.len() > most {
        let why = if error.is_some() { "fewer would move it by more than `error`" } else { "its edges, parts and seams need them" };
        job.note(format!("{} triangles are left, and not {most}: {why}", tris.len()));
    }
    job.note(format!("from {before} triangles to {}, which moves the surface by up to {}", tris.len(), rough(moved)));
    let mut out = Surface::of_corners(points, tris, looks, own, &style, s.styles.clone());
    out.open = s.open;
    Ok(out)
}

/// Corners at one place as one point. What isn't a number is none.
fn weld(positions: &[[f32; 3]]) -> (Vec<D3>, Vec<u32>) {
    let mut seen: FastMap<[u32; 3], u32> = FastMap::default();
    let mut points = Vec::new();
    let point = positions
        .iter()
        .map(|p| {
            if !p.iter().all(|v| v.is_finite()) {
                return u32::MAX;
            }
            *seen.entry(p.map(|v| (v + 0.0).to_bits())).or_insert_with(|| {
                points.push(p.map(|v| v as f64));
                points.len() as u32 - 1
            })
        })
        .collect();
    (points, point)
}

fn triangles(m: &Mesh) -> impl Iterator<Item = [u32; 3]> + '_ {
    m.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]])
}

/// The same vertices with fewer triangles, once per share of them.
pub fn levels(m: &mut Mesh, shares: &[f64]) {
    let (points, point) = weld(&m.positions);
    let ids: Vec<[u32; 3]> = triangles(m).collect();
    let part: Vec<u32> = m.groups.iter().enumerate().flat_map(|(i, g)| std::iter::repeat_n(i as u32, g.count as usize / 3)).collect();
    let normals: Vec<D3> = m.normals.iter().map(|n| n.map(|v| v as f64)).collect();
    let all = ids.len();
    let mut web = Web::new(&points, &point, &normals, ids, &part);
    for share in shares {
        web.reduce(((all as f64 * share) as usize).max(4), f64::MAX);
        let mut level = Level { error: web.moved() as f32, ..Level::default() };
        for (i, g) in m.groups.iter().enumerate() {
            let start = level.indices.len() as u32;
            level.indices.extend(web.left().filter(|t| part[*t] == i as u32).flat_map(|t| web.ids[t]));
            level.groups.push(Group { start, count: level.indices.len() as u32 - start, part: g.part });
        }
        m.levels.push(level);
    }
}
