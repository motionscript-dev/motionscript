//! A finished, closed mesh as a form: the distance to its triangles, and the side by which way the nearest face, edge or
//! corner looks.

use super::form::Far;
use super::quick::*;
use crate::fast::sort_ids;
use crate::math::{Bounds, D3, acos, atan2, cross, unit_or};

#[derive(Clone, Debug)]
pub struct Tris {
    points: Vec<D3>,
    ids: Vec<[u32; 3]>,
    parts: Vec<u16>,
    face: Vec<D3>,
    edge: Vec<[D3; 3]>,
    corner: Vec<D3>,
    tree: Vec<Knot>,
    /// By triangle, whether the normals of its corners, its sides and itself say little, as slivers lie there.
    doubt: Vec<[bool; 7]>,
    pub bounds: Bounds,
    /// How much larger it is taken, so that solids which only touch leave no gap.
    pub grown: f64,
    /// The one part of all of it, if it is one.
    pub only: Option<u16>,
}

/// A box of the tree: two more from `first` on, or `count` triangles. And its area as a vector, to tell inside from far off.
#[derive(Clone, Debug)]
struct Knot {
    lo: D3,
    hi: D3,
    first: u32,
    count: u32,
    area: D3,
}

const PLACES: usize = 16;
const IN_LEAF: usize = 4;
/// Triangles less high than this share of the whole are slivers.
const SLIVER: f64 = 1e-4;
/// Beside slivers a normal only tells the side if it points so much towards it or away.
const CLEAR: f64 = 0.2;

impl Knot {
    fn far(&self, p: &D3) -> f64 {
        let out = |k: usize| (self.lo[k] - p[k]).max(p[k] - self.hi[k]).max(0.0);
        let v = [out(0), out(1), out(2)];
        dot(v, v)
    }
}

fn surface(b: &Bounds) -> f64 {
    if b.is_empty() {
        return 0.0;
    }
    let d = sub(b.hi, b.lo);
    d[0] * d[1] + d[1] * d[2] + d[2] * d[0]
}

/// Where to part them for the smallest boxes: how many come first, once they are in order.
fn part(order: &mut Vec<u32>, from: usize, to: usize, boxes: &[Bounds]) -> usize {
    let middle = |i: u32, k: usize| boxes[i as usize].lo[k] + boxes[i as usize].hi[k];
    let mut all = Bounds::EMPTY;
    order[from..to].iter().for_each(|i| all.add([middle(*i, 0), middle(*i, 1), middle(*i, 2)]));
    let place = |i: u32, k: usize| (((middle(i, k) - all.lo[k]) / (all.hi[k] - all.lo[k]) * PLACES as f64) as usize).min(PLACES - 1);
    let mut best = (f64::MAX, 0, 0);
    for k in (0..3).filter(|k| all.hi[*k] - all.lo[*k] > 1e-12) {
        let mut places = [(Bounds::EMPTY, 0usize); PLACES];
        for i in &order[from..to] {
            let p = &mut places[place(*i, k)];
            p.0.join(&boxes[*i as usize]);
            p.1 += 1;
        }
        let mut after = [0.0; PLACES];
        let (mut b, mut n) = (Bounds::EMPTY, 0);
        for i in (1..PLACES).rev() {
            b.join(&places[i].0);
            n += places[i].1;
            after[i - 1] = surface(&b) * n as f64;
        }
        (b, n) = (Bounds::EMPTY, 0);
        for i in 0..PLACES - 1 {
            b.join(&places[i].0);
            n += places[i].1;
            let cost = surface(&b) * n as f64 + after[i];
            if n > 0 && n < to - from && cost < best.0 {
                best = (cost, k, i);
            }
        }
    }
    if best.0 == f64::MAX {
        return (from + to) / 2;
    }
    let (first, rest): (Vec<u32>, Vec<u32>) = order[from..to].iter().partition(|i| place(**i, best.1) <= best.2);
    let at = from + first.len();
    order[from..at].copy_from_slice(&first);
    order[at..to].copy_from_slice(&rest);
    at
}

/// The sides of triangles, three to each, with those that two corners have in common beside each other.
struct Sides<'a> {
    ids: &'a [[u32; 3]],
    order: Vec<u32>,
}

impl Sides<'_> {
    fn new(ids: &[[u32; 3]]) -> Sides<'_> {
        let mut out = Sides { ids, order: (0..ids.len() as u32 * 3).collect() };
        let mut order = std::mem::take(&mut out.order);
        sort_ids(&mut order, &mut |a, b| out.pair(a).cmp(&out.pair(b)).then(a.cmp(&b)));
        out.order = order;
        out
    }

    fn pair(&self, side: u32) -> u64 {
        let (t, k) = (self.ids[side as usize / 3], side as usize % 3);
        let (a, b) = (t[k], t[(k + 1) % 3]);
        (a.min(b) as u64) << 32 | a.max(b) as u64
    }

    fn each(&self) -> impl Iterator<Item = &[u32]> {
        self.order.chunk_by(|a, b| self.pair(*a) == self.pair(*b))
    }
}

impl Tris {
    /// Of a closed mesh whose triangles share their points.
    pub fn new(points: Vec<D3>, tris: &[[u32; 3]], parts: &[u16], grown: f64) -> Tris {
        let corners = |t: &[u32; 3]| t.map(|i| points[i as usize]);
        let boxes: Vec<Bounds> = tris.iter().map(|t| Bounds::of(&corners(t))).collect();
        let mut order: Vec<u32> = (0..tris.len() as u32).collect();
        let area = |t: &[u32; 3]| {
            let [a, b, c] = corners(t);
            cross(sub(b, a), sub(c, a))
        };
        let empty = Knot { lo: [0.0; 3], hi: [0.0; 3], first: 0, count: 0, area: [0.0; 3] };
        let mut tree = vec![empty.clone()];
        let mut open = vec![(0usize, 0usize, tris.len())];
        while let Some((at, from, to)) = open.pop() {
            let mut b = Bounds::EMPTY;
            order[from..to].iter().for_each(|i| b.join(&boxes[*i as usize]));
            (tree[at].lo, tree[at].hi) = (b.lo, b.hi);
            if to - from <= IN_LEAF {
                (tree[at].first, tree[at].count) = (from as u32, (to - from) as u32);
                continue;
            }
            let middle = part(&mut order, from, to, &boxes);
            let next = tree.len();
            tree[at].first = next as u32;
            tree.extend([empty.clone(), empty.clone()]);
            open.extend([(next, from, middle), (next + 1, middle, to)]);
        }
        let ids: Vec<[u32; 3]> = order.iter().map(|i| tris[*i as usize]).collect();
        for at in (0..tree.len()).rev() {
            let (first, count) = (tree[at].first as usize, tree[at].count as usize);
            tree[at].area = if count > 0 { ids[first..first + count].iter().fold([0.0; 3], |s, t| add(s, mul(area(t), 0.5))) } else { add(tree[first].area, tree[first + 1].area) };
        }
        let bounds = Bounds::of(&points);
        let least = SLIVER * bounds.size();
        let mut corner = vec![[0.0; 3]; points.len()];
        let mut thin = vec![false; points.len()];
        let is_sliver = |t: &[u32; 3]| {
            let p = corners(t);
            len(area(t)) <= least * (0..3).map(|k| len(sub(p[(k + 1) % 3], p[k]))).fold(0.0, f64::max)
        };
        let mut face: Vec<D3> = ids.iter().map(|t| unit_or(area(t), [0.0; 3])).collect();
        let sides = Sides::new(&ids);
        let longest = |t: usize| {
            let p = corners(&ids[t]);
            let long = |k: usize| len(sub(p[(k + 1) % 3], p[k]));
            (1..3).fold(0, |a, b| if long(b) > long(a) { b } else { a })
        };
        // A sliver lies along its longest side, so it looks as what is beyond that does: its own points say little of it.
        let sliver: Vec<bool> = ids.iter().map(is_sliver).collect();
        let mut beyond: Vec<u32> = (0..ids.len() as u32).collect();
        for side in sides.each() {
            for s in side {
                let t = *s as usize / 3;
                if sliver[t] && longest(t) == *s as usize % 3 {
                    beyond[t] = side.iter().find(|o| *o != s).map_or(t as u32, |o| o / 3);
                }
            }
        }
        for t in (0..ids.len()).filter(|t| sliver[*t]) {
            let to = (0..8).fold(t, |t, _| beyond[t] as usize);
            if !sliver[to] {
                face[t] = face[to];
            }
        }
        for ((t, n), sliver) in ids.iter().zip(&face).zip(&sliver) {
            let p = corners(t);
            for k in 0..3 {
                let (u, v) = (unit_or(sub(p[(k + 1) % 3], p[k]), [0.0; 3]), unit_or(sub(p[(k + 2) % 3], p[k]), [0.0; 3]));
                let i = t[k] as usize;
                corner[i] = add(corner[i], mul(*n, acos(dot(u, v).clamp(-1.0, 1.0))));
                thin[i] |= *sliver;
            }
        }
        let mut edge = vec![[[0.0; 3]; 3]; ids.len()];
        let mut doubt: Vec<[bool; 7]> = ids.iter().zip(&sliver).map(|(t, s)| [thin[t[0] as usize], thin[t[1] as usize], thin[t[2] as usize], false, false, false, *s]).collect();
        for side in sides.each() {
            let of = |s: &u32| (*s as usize / 3, *s as usize % 3);
            let normal = side.iter().fold([0.0; 3], |n, s| add(n, face[of(s).0]));
            let is_thin = side.iter().any(|s| sliver[of(s).0]);
            for (t, k) in side.iter().map(of) {
                edge[t][k] = normal;
                doubt[t][3 + k] = is_thin;
            }
        }
        let parts: Vec<u16> = order.iter().map(|i| parts[*i as usize]).collect();
        let only = parts.first().copied().filter(|p| parts.iter().all(|q| q == p));
        let mut wide = bounds;
        wide.grow(grown);
        Tris { points, ids, parts, face, edge, corner, tree, doubt, bounds: wide, grown, only }
    }

    /// Bytes it holds, roughly.
    pub fn room(&self) -> usize {
        self.ids.len() * 130 + self.points.len() * 50 + self.tree.len() * 80
    }

    /// How far it is, and the part of what is nearest there. The first of those as near, whatever was looked at before.
    pub fn far(&self, p: D3) -> (Far, u16) {
        // The one that was nearest the last time is seldom far from this one's, and hides most of the tree.
        thread_local!(static LAST: std::cell::Cell<u32> = const { std::cell::Cell::new(0) });
        let hint = LAST.get().min(self.ids.len() as u32 - 1);
        let look = |t: u32| {
            let (q, which) = self.nearest(t as usize, p);
            let v = sub(p, q);
            (dot(v, v), t, v, which)
        };
        let mut best = look(hint);
        let mut stack = [(0u32, 0.0f64); 96];
        let mut n = 1;
        while n > 0 {
            n -= 1;
            let (at, d) = stack[n];
            // With room for what is rounded, or two that are as near would be told apart by the order.
            if d > best.0 * (1.0 + 1e-9) {
                continue;
            }
            let knot = &self.tree[at as usize];
            if knot.count > 0 {
                for t in knot.first..knot.first + knot.count {
                    let new = look(t);
                    if new.0 < best.0 || new.0 == best.0 && t < best.1 {
                        best = new;
                    }
                }
                continue;
            }
            let of = |i: u32| (i, self.tree[i as usize].far(&p));
            let (a, b) = (of(knot.first), of(knot.first + 1));
            let (near, far) = if a.1 <= b.1 { (a, b) } else { (b, a) };
            (stack[n], stack[n + 1]) = (far, near);
            n += 2;
        }
        let (d, t, v, which) = best;
        LAST.set(t);
        let (t, which) = (t as usize, which as usize);
        let normal = match which {
            0..3 => self.corner[self.ids[t][which] as usize],
            3..6 => self.edge[t][which - 3],
            _ => self.face[t],
        };
        let d = d.sqrt();
        if d < 1e-9 {
            return ((-self.grown, unit_or(normal, [0.0, 1.0, 0.0])), self.parts[t]);
        }
        let side = dot(v, normal);
        let clear = !self.doubt[t][which] || side.abs() > CLEAR * d * len(normal);
        let inside = if clear { side < 0.0 } else { self.winds(p) > 0.5 };
        let s = if inside { -1.0 } else { 1.0 };
        ((s * d - self.grown, mul(v, s / d)), self.parts[t])
    }

    /// How often it goes around a point: 1 inside, 0 outside.
    fn winds(&self, p: D3) -> f64 {
        let (mut stack, mut n, mut sum) = ([0u32; 96], 1, 0.0);
        while n > 0 {
            n -= 1;
            let knot = &self.tree[stack[n] as usize];
            let v = sub(lerp(knot.lo, knot.hi, 0.5), p);
            let d = len(v);
            if d > 0.8 * len(sub(knot.hi, knot.lo)) {
                sum += dot(knot.area, v) / (d * d * d);
                continue;
            }
            let first = knot.first as usize;
            if knot.count == 0 {
                (stack[n], stack[n + 1]) = (first as u32, first as u32 + 1);
                n += 2;
                continue;
            }
            for t in &self.ids[first..first + knot.count as usize] {
                let [a, b, c] = t.map(|i| sub(self.points[i as usize], p));
                let (la, lb, lc) = (len(a), len(b), len(c));
                sum += 2.0 * atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
            }
        }
        sum / (4.0 * std::f64::consts::PI)
    }

    /// The nearest place on a triangle, and whether that is a corner (0 to 2), on a side (3 to 5) or inside (6).
    fn nearest(&self, t: usize, p: D3) -> (D3, u8) {
        let [a, b, c] = self.ids[t].map(|i| self.points[i as usize]);
        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
        let (d1, d2) = (dot(ab, ap), dot(ac, ap));
        if d1 <= 0.0 && d2 <= 0.0 {
            return (a, 0);
        }
        let bp = sub(p, b);
        let (d3, d4) = (dot(ab, bp), dot(ac, bp));
        if d3 >= 0.0 && d4 <= d3 {
            return (b, 1);
        }
        let vc = d1 * d4 - d3 * d2;
        if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
            return (add(a, mul(ab, d1 / (d1 - d3))), 3);
        }
        let cp = sub(p, c);
        let (d5, d6) = (dot(ab, cp), dot(ac, cp));
        if d6 >= 0.0 && d5 <= d6 {
            return (c, 2);
        }
        let vb = d5 * d2 - d1 * d6;
        if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
            return (add(a, mul(ac, d2 / (d2 - d6))), 5);
        }
        let va = d3 * d6 - d5 * d4;
        if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
            return (add(b, mul(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)))), 4);
        }
        let k = 1.0 / (va + vb + vc);
        (add(a, add(mul(ab, vb * k), mul(ac, vc * k))), 6)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box with one corner cut in: it has edges and corners of both kinds.
    fn step() -> Tris {
        let flat = [[0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [1.0, 1.0], [1.0, 2.0], [0.0, 2.0]];
        let points: Vec<D3> = [0.0, 1.0].iter().flat_map(|z| flat.map(|p| [p[0], p[1], *z])).collect();
        let mut tris = Vec::new();
        for [a, b, c] in [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]] {
            tris.extend([[a, c, b], [a + 6, b + 6, c + 6]]);
        }
        for i in 0..6 {
            let k = (i + 1) % 6;
            tris.extend([[i, k, k + 6], [i, k + 6, i + 6]]);
        }
        let parts: Vec<u16> = (0..tris.len() as u16).collect();
        Tris::new(points, &tris, &parts, 0.0)
    }

    #[test]
    fn far_is_the_same_whatever_was_asked_before() {
        let t = step();
        let at = |i: u32| -> D3 { [7, 11, 13].map(|m| ((i * 7919) % (m * 31)) as f64 / (m * 31) as f64 * 3.0 - 0.5) };
        let one: Vec<_> = (0..500).map(|i| t.far(at(i))).collect();
        for i in (0..500).rev() {
            let ((d, n), part) = t.far(at(i));
            assert_eq!((d.to_bits(), n.map(f64::to_bits), part), (one[i as usize].0.0.to_bits(), one[i as usize].0.1.map(f64::to_bits), one[i as usize].1));
            let p = at(i);
            let inside = (0..3).all(|k| p[k] > 0.0) && p[2] < 1.0 && p[0] < 2.0 && p[1] < 2.0 && (p[0] < 1.0 || p[1] < 1.0);
            assert_eq!(d < 0.0, inside, "{p:?}");
            assert_eq!(t.winds(p) > 0.5, inside, "{p:?}");
        }
        assert!((t.far([1.5, 1.5, 0.5]).0.0 - 0.5).abs() < 1e-12);
        assert!((t.far([3.0, 2.0, 0.5]).0.0 - 2f64.sqrt()).abs() < 1e-12);
    }
}
