//! A surface as a web of triangle sides, for operations that walk over it. It is tidied first: corners nearer than a
//! tolerance are one and slivers are gone, as booleans leave plenty of both. It only guides the work, so nothing is
//! lost by that.

use super::surface::Surface;
use crate::fast::{FastMap, sort_ids, sort_pairs};
use crate::math::*;
use std::collections::VecDeque;

pub const NONE: u32 = u32::MAX;

pub struct Net<'a> {
    pub s: &'a Surface,
    pub points: Vec<D3>,
    pub tris: Vec<[u32; 3]>,
    /// Per triangle, the one in `s` whose facet it has.
    pub of: Vec<u32>,
    /// By triangle side: `3 t + k` runs from corner `k` of triangle `t`. The side it meets inside the solid.
    pub twin: Vec<u32>,
    /// Whether the surface turns there by more than the angle asked for, and which way: 1 out, -1 in, 0 not.
    pub turn: Vec<i8>,
}

pub fn before(h: usize) -> usize {
    h / 3 * 3 + (h + 2) % 3
}
pub fn next(h: usize) -> usize {
    h / 3 * 3 + (h + 1) % 3
}

impl<'a> Net<'a> {
    /// `s` must be closed.
    pub fn new(s: &'a Surface, eps: f64, angle: f64) -> Net<'a> {
        let rep = near_points(&s.body.points, &s.body.tris, eps);
        let (mut tris, mut of) = (Vec::with_capacity(s.body.tris.len()), Vec::with_capacity(s.body.tris.len()));
        for (t, tri) in s.body.tris.iter().enumerate() {
            let t2 = tri.map(|v| rep[v as usize]);
            if t2[0] != t2[1] && t2[1] != t2[2] && t2[2] != t2[0] {
                tris.push(t2);
                of.push(t as u32);
            }
        }
        flip_slivers(&s.body.points, &mut tris, &mut of, eps);
        let planes: Vec<D3> = of.iter().map(|t| s.plane(*t as usize)).collect();
        let twin = pair(&s.body.points, &tris, &planes);
        let mut n = Net { s, points: s.body.points.clone(), tris, of, twin, turn: Vec::new() };
        let limit = cos_deg(angle);
        let mut turn = vec![0i8; n.twin.len()];
        for h in 0..n.twin.len() {
            let o = n.twin[h] as usize;
            if o < h || dot(planes[h / 3], planes[o / 3]) > 0.9986 {
                continue;
            }
            let middle = lerp(n.start(h), n.start(o), 0.5);
            let (a, b) = (n.normal(h / 3, middle), n.normal(o / 3, middle));
            let c = dot(a, b);
            // Two faces back to back have no edge to speak of.
            if c < limit && c > -0.9986 {
                let out = dot(cross(a, b), sub(n.start(o), n.start(h))) > 0.0;
                (turn[h], turn[o]) = if out { (1, 1) } else { (-1, -1) };
            }
        }
        n.turn = turn;
        n
    }

    pub fn start(&self, h: usize) -> D3 {
        self.points[self.tris[h / 3][h % 3] as usize]
    }

    pub fn end(&self, h: usize) -> D3 {
        self.start(next(h))
    }

    /// Per triangle, the first one its UVs run on from without a seam.
    pub fn charts(&self) -> Vec<u32> {
        let mut root: Vec<u32> = (0..self.tris.len() as u32).collect();
        fn find(root: &mut [u32], mut i: u32) -> u32 {
            while root[i as usize] != i {
                root[i as usize] = root[root[i as usize] as usize];
                i = root[i as usize];
            }
            i
        }
        for (h, o) in self.twin.iter().enumerate().filter(|(h, o)| *h < **o as usize) {
            let [a, b] = [h / 3, *o as usize / 3].map(|t| [self.start(h), self.end(h)].map(|p| self.s.look(self.of[t] as usize, p).uv));
            if dist2(a[0], b[0]).max(dist2(a[1], b[1])) <= 1e-3 * dist2(a[0], a[1]) {
                let (a, b) = (find(&mut root, h as u32 / 3), find(&mut root, o / 3));
                root[a.max(b) as usize] = a.min(b);
            }
        }
        (0..root.len() as u32).map(|i| find(&mut root, i)).collect()
    }

    /// As it is shaded.
    pub fn normal(&self, t: usize, p: D3) -> D3 {
        self.s.look(self.of[t] as usize, p).normal
    }

    pub fn plane(&self, t: usize) -> D3 {
        self.s.plane(self.of[t] as usize)
    }

    pub fn facet(&self, t: usize) -> u32 {
        self.s.body.facets[self.of[t] as usize]
    }

    /// Along a sharp side, by the planes that meet there, as those are more exact than its two ends.
    pub fn along(&self, h: usize) -> D3 {
        let d = unit(sub(self.end(h), self.start(h)));
        let way = cross(self.plane(h / 3), self.plane(self.twin[h] as usize / 3));
        if len(way) < 0.1 || dot(unit(way), d).abs() < 0.9 { d } else { unit(mul(way, dot(way, d).signum())) }
    }

    /// Whether the surface bends beside a side: over the triangle there, or on past it.
    pub fn curved(&self, h: usize) -> bool {
        let n = self.normal(h / 3, self.start(h));
        let flat = |o: D3| dot(n, o) > 0.999999;
        !flat(self.normal(h / 3, self.end(h))) || [next(h), before(h)].iter().any(|k| self.turn[*k] == 0 && !flat(self.normal(self.twin[*k] as usize / 3, self.start(*k))))
    }

    /// Puts a new corner on side `h`, a share of the way along it. The first piece keeps its number. Two others don't:
    /// their old numbers and the new ones.
    pub fn split(&mut self, h: usize, share: f64) -> [(usize, usize); 2] {
        let mut renamed = [(0, 0); 2];
        let o = self.twin[h] as usize;
        let m = self.points.len() as u32;
        self.points.push(lerp(self.start(h), self.start(o), share));
        let n = self.tris.len();
        for (i, (s, keeps_start)) in [(h, true), (o, false)].into_iter().enumerate() {
            // The part of the triangle at the side's end goes, for `h`, and the one at its start for its twin.
            let (t, k) = (s / 3, s % 3);
            let mut new = self.tris[t];
            let (mine, moved) = if keeps_start { ((k + 1) % 3, next(s)) } else { (k, before(s)) };
            new[if keeps_start { k } else { (k + 1) % 3 }] = m;
            self.tris[t][mine] = m;
            self.tris.push(new);
            self.of.push(self.of[t]);
            let to = 3 * (n + i);
            let far = to + moved % 3;
            renamed[i] = (moved, far);
            let cut = to + if keeps_start { before(s) } else { next(s) } % 3;
            self.twin.extend([NONE; 3]);
            self.turn.extend([0; 3]);
            let across = self.twin[moved];
            (self.twin[far], self.turn[far]) = (across, self.turn[moved]);
            self.twin[across as usize] = far as u32;
            (self.twin[moved], self.turn[moved]) = (cut as u32, 0);
            self.twin[cut] = moved as u32;
            self.turn[to + k] = self.turn[s];
        }
        let (a, b) = (3 * n + h % 3, 3 * (n + 1) + o % 3);
        (self.twin[a], self.twin[b]) = (b as u32, a as u32);
        renamed
    }

    /// The sides that leave a corner, counter-clockwise from `h`.
    pub fn around(&self, h: usize) -> Vec<u32> {
        let mut ring = vec![h as u32];
        loop {
            let c = self.twin[before(ring[ring.len() - 1] as usize)];
            if c as usize == h || ring.len() > self.twin.len() {
                return ring;
            }
            ring.push(c);
        }
    }
}

/// For each point, one no further than `eps` that stands for it. They are joined along edges only.
pub fn near_points(points: &[D3], tris: &[[u32; 3]], eps: f64) -> Vec<u32> {
    let mut short: Vec<(u32, u32)> = Vec::new();
    for t in tris {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let d = sub(points[a as usize], points[b as usize]);
            if dot(d, d) < eps * eps {
                short.extend([(a, b), (b, a)]);
            }
        }
    }
    let mut rep = vec![NONE; points.len()];
    sort_pairs(&mut short);
    let mut queue = VecDeque::new();
    for v in 0..points.len() as u32 {
        if rep[v as usize] != NONE {
            continue;
        }
        rep[v as usize] = v;
        queue.push_back(v);
        while let Some(u) = queue.pop_front() {
            let from = short.partition_point(|e| e.0 < u);
            for &(_, o) in short[from..].iter().take_while(|e| e.0 == u) {
                if rep[o as usize] == NONE && len(sub(points[o as usize], points[v as usize])) < eps {
                    rep[o as usize] = v;
                    queue.push_back(o);
                }
            }
        }
    }
    rep
}

/// Gives the place of every triangle thinner than `eps` to the one across its longest side.
fn flip_slivers(points: &[D3], tris: &mut Vec<[u32; 3]>, of: &mut Vec<u32>, eps: f64) {
    const MANY: u32 = u32::MAX - 1;
    let mut at: FastMap<(u32, u32), u32> = FastMap::default();
    let sides = |t: [u32; 3]| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])];
    let thin = |t: [u32; 3]| {
        let p = t.map(|v| points[v as usize]);
        let l = [0, 1, 2].map(|k| len(sub(p[(k + 1) % 3], p[k])));
        let k = (0..3).fold(0, |a, b| if l[b] > l[a] { b } else { a });
        (len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) < eps * l[k]).then_some(k)
    };
    let mut todo: Vec<u32> = (0..tris.len() as u32).filter(|t| thin(tris[*t as usize]).is_some()).collect();
    if todo.is_empty() {
        return;
    }
    for (i, t) in tris.iter().enumerate() {
        sides(*t).into_iter().for_each(|e| _ = at.entry(e).and_modify(|o| *o = MANY).or_insert(i as u32));
    }
    let mut left = 8 * todo.len() + 100;
    todo.reverse();
    while let Some(i) = todo.pop() {
        let t = tris[i as usize];
        if left == 0 || t[0] == t[1] {
            continue;
        }
        left -= 1;
        let Some(k) = thin(t) else { continue };
        let (a, b, c) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
        let n = at.get(&(b, a)).copied().unwrap_or(MANY);
        if n == MANY || at.get(&(a, b)) != Some(&i) {
            continue;
        }
        let u = tris[n as usize];
        let d = *u.iter().find(|v| **v != a && **v != b).unwrap();
        let new = if d == c { [[0; 3]; 2] } else { [[a, d, c], [d, b, c]] };
        // Not where it would lay two triangles on one side.
        if d != c && (at.contains_key(&(d, c)) || at.contains_key(&(c, d))) {
            continue;
        }
        for (i, t) in [(i, t), (n, u)] {
            sides(t).into_iter().for_each(|e| {
                if at.get(&e) == Some(&i) {
                    at.remove(&e);
                }
            });
        }
        of[i as usize] = of[n as usize];
        for (i, t) in [i, n].into_iter().zip(new) {
            tris[i as usize] = t;
            if t[0] != t[1] {
                sides(t).into_iter().for_each(|e| _ = at.entry(e).and_modify(|o| *o = MANY).or_insert(i));
                todo.push(i);
            }
        }
    }
    let mut keep = tris.iter().map(|t| t[0] != t[1]).collect::<Vec<_>>().into_iter();
    of.retain(|_| keep.next().unwrap());
    tris.retain(|t| t[0] != t[1]);
}

/// Each triangle side with the one it meets inside the solid. Where parts touch along an edge there are more than two.
/// A side with none keeps `NONE`.
pub fn pair(points: &[D3], tris: &[[u32; 3]], planes: &[D3]) -> Vec<u32> {
    let sides = tris.len() * 3;
    let mut first: FastMap<(u32, u32), u32> = FastMap::with_room(sides / 2);
    // The sides on one edge, as a list.
    let mut more = vec![NONE; sides];
    let mut crowded = Vec::new();
    let mut twin = vec![NONE; sides];
    let end = |h: usize| tris[h / 3][(h + 1) % 3];
    for h in 0..sides {
        let (a, b) = (tris[h / 3][h % 3], end(h));
        let key = (a.min(b), a.max(b));
        if let Some(o) = first.insert(key, h as u32) {
            more[h] = o;
            if more[o as usize] == NONE && end(o as usize) != b {
                (twin[h], twin[o as usize]) = (o, h as u32);
            } else {
                crowded.push(key);
            }
        }
    }
    sort_pairs(&mut crowded);
    for (a, b) in crowded {
        let (mut up, mut down) = (Vec::new(), Vec::new());
        let mut h = first[&(a, b)];
        while h != NONE {
            twin[h as usize] = NONE;
            if end(h as usize) == b { up.push(h) } else { down.push(h) }
            h = more[h as usize];
        }
        sort_ids(&mut up, &mut |a, b| a.cmp(&b));
        let way = unit(sub(points[b as usize], points[a as usize]));
        for h in up {
            let n = planes[h as usize / 3];
            let turn = |o: u32| {
                let into = cross(way, planes[o as usize / 3]);
                let t = atan2(-dot(into, n), dot(into, cross(n, way)));
                if t <= 1e-9 { t + TAU } else { t }
            };
            let Some(i) = (0..down.len()).min_by(|&i, &j| turn(down[i]).total_cmp(&turn(down[j]))) else { break };
            let o = down.swap_remove(i);
            (twin[h as usize], twin[o as usize]) = (o, h);
        }
    }
    twin
}
