//! `subdivide`: every face in four, with the corners where they were or moved to where Catmull and Clark's rules put them.

use super::net::{NONE, next, pair};
use super::surface::{Corner, Corners, Surface};
use crate::math::*;

/// Faces of any number of sides. A side is named by the corner it starts at.
#[derive(Default)]
struct Web {
    points: Vec<D3>,
    /// Where each face's corners start, and the end of the last.
    from: Vec<u32>,
    corner: Vec<u32>,
    uv: Vec<D2>,
    twin: Vec<u32>,
    sharp: Vec<bool>,
    style: Vec<u16>,
}

impl Web {
    fn face(&self, f: usize) -> std::ops::Range<usize> {
        self.from[f] as usize..self.from[f + 1] as usize
    }

    fn after(&self, f: usize, c: usize) -> usize {
        if c + 1 == self.from[f + 1] as usize { self.from[f] as usize } else { c + 1 }
    }

    /// Its triangles, put back together: a flat face of any form, or else two and two.
    fn of(s: &Surface, sharp: f64) -> Web {
        let (points, tris) = (&s.body.points, &s.body.tris);
        let planes: Vec<D3> = (0..tris.len()).map(|t| s.plane(t)).collect();
        let twin = pair(points, tris, &planes);
        let p = |h: usize| points[tris[h / 3][h % 3] as usize];
        let uv = |h: usize| s.look(h / 3, p(h)).uv;
        let style = |h: usize| s.body.faces[s.body.facets[h / 3] as usize];
        // One face goes on in the other's texture.
        let goes_on = |h: usize, o: usize| {
            style(h) == style(o) && [(h, next(o)), (next(h), o)].iter().all(|(a, b)| dist2(uv(*a), uv(*b)) < 1e-4 * (1.0 + uv(*a)[0].abs() + uv(*a)[1].abs()))
        };
        let mut open = vec![false; twin.len()];
        let mut done = vec![false; tris.len()];
        for t in 0..tris.len() {
            if done[t] {
                continue;
            }
            let (mut list, mut i) = (vec![t], 0);
            done[t] = true;
            while i < list.len() {
                for h in 3 * list[i]..3 * list[i] + 3 {
                    let o = twin[h] as usize;
                    if twin[h] != NONE && !done[o / 3] && dot(planes[t], planes[o / 3]) > 1.0 - 1e-9 && goes_on(h, o) {
                        done[o / 3] = true;
                        list.push(o / 3);
                    }
                }
                i += 1;
            }
            let own = |h: usize| twin[h] != NONE && list.contains(&(twin[h] as usize / 3));
            let rim: Vec<usize> = if list.len() < 64 { list.iter().flat_map(|t| 3 * t..3 * t + 3).filter(|h| !own(*h)).collect() } else { Vec::new() };
            // One loop without corners in it, that turns left all the way.
            let turns = |h: &usize| {
                let mut on = next(*h);
                for _ in 0..list.len() {
                    if own(on) {
                        on = next(twin[on] as usize);
                    }
                }
                let (a, b) = (sub(p(next(*h)), p(*h)), sub(p(next(on)), p(on)));
                dot(cross(a, b), planes[t]) > 0.02 * len(a) * len(b)
            };
            if list.len() > 1 && rim.len() == list.len() + 2 && rim.iter().all(turns) {
                list.iter().flat_map(|t| 3 * t..3 * t + 3).filter(|h| own(*h)).for_each(|h| open[h] = true);
            }
        }
        // The rest by twos, the most rectangular first.
        let mut pairs: Vec<(f64, usize)> = Vec::new();
        for h in 0..twin.len() {
            let o = twin[h] as usize;
            let whole = |t: usize| (3 * t..3 * t + 3).all(|h| !open[h]);
            if twin[h] == NONE || o < h || !whole(h / 3) || !whole(o / 3) || dot(planes[h / 3], planes[o / 3]) < 0.7 || !goes_on(h, o) {
                continue;
            }
            let quad = [p(h), p(next(next(o))), p(next(h)), p(next(next(h)))];
            let worst = (0..4).map(|i| dot(unit(sub(quad[(i + 1) % 4], quad[i])), unit(sub(quad[(i + 3) % 4], quad[i]))).abs()).fold(0.0, f64::max);
            if worst < 0.8 {
                pairs.push((worst, h));
            }
        }
        crate::fast::sort_by_number(&mut pairs, |p| p.0);
        for (_, h) in pairs {
            let o = twin[h] as usize;
            if (0..3).all(|k| !open[h / 3 * 3 + k] && !open[o / 3 * 3 + k]) {
                (open[h], open[o]) = (true, true);
            }
        }
        let mut web = Web { points: points.clone(), from: vec![0], ..Web::default() };
        let mut number = vec![NONE; twin.len()];
        let mut sides = Vec::new();
        for first in 0..twin.len() {
            if open[first] || number[first] != NONE {
                continue;
            }
            let mut h = first;
            while number[h] == NONE {
                number[h] = sides.len() as u32;
                sides.push(h);
                web.corner.push(tris[h / 3][h % 3]);
                web.uv.push(uv(h));
                h = next(h);
                while open[h] {
                    h = next(twin[h] as usize);
                }
            }
            web.from.push(sides.len() as u32);
            web.style.push(style(first));
        }
        let limit = cos_deg(sharp);
        web.twin = sides.iter().map(|h| if twin[*h] == NONE { NONE } else { number[twin[*h] as usize] }).collect();
        web.sharp = sides.iter().map(|h| twin[*h] == NONE || sharp < 180.0 && dot(planes[h / 3], planes[twin[*h] as usize / 3]) < limit).collect();
        web
    }

    fn split(&self) -> Web {
        let faces = self.style.len();
        let n = self.points.len();
        let middle: Vec<D3> = (0..faces).map(|f| mul(self.face(f).fold([0.0; 3], |a, c| add(a, self.points[self.corner[c] as usize])), 1.0 / self.face(f).len() as f64)).collect();
        let mut face_of = vec![0u32; self.corner.len()];
        (0..faces).for_each(|f| face_of[self.face(f)].fill(f as u32));
        let mut out = Web { points: vec![[0.0; 3]; n + faces], from: vec![0], ..Web::default() };
        // For each side the point on it.
        let mut on = vec![NONE; self.corner.len()];
        // Around each corner: its faces' middles, its sides' middles, how many, and the same of its sharp sides.
        let mut around = vec![([0.0; 3], [0.0; 3], 0.0, [0.0; 3], 0u32); n];
        for f in 0..faces {
            out.points[n + f] = middle[f];
            for c in self.face(f) {
                let (a, b) = (self.corner[c] as usize, self.corner[self.after(f, c)] as usize);
                let half = lerp(self.points[a], self.points[b], 0.5);
                let own = &mut around[a];
                own.0 = add(own.0, middle[f]);
                own.1 = add(own.1, half);
                own.2 += 1.0;
                if on[c] != NONE {
                    continue;
                }
                on[c] = out.points.len() as u32;
                let o = self.twin[c];
                let sharp = self.sharp[c];
                if o != NONE {
                    on[o as usize] = on[c];
                }
                if sharp {
                    for (v, w) in [(a, b), (b, a)] {
                        around[v].3 = add(around[v].3, self.points[w]);
                        around[v].4 += 1;
                    }
                }
                out.points.push(if sharp { half } else { lerp(half, lerp(middle[f], middle[face_of[o as usize] as usize], 0.5), 0.5) });
            }
        }
        for (v, (faces, halves, count, ends, sharp)) in around.into_iter().enumerate() {
            let p = self.points[v];
            out.points[v] = match sharp {
                _ if count == 0.0 => p,
                0 | 1 => {
                    let (f, h) = (mul(faces, 1.0 / count), mul(halves, 1.0 / count));
                    mul(add(add(f, mul(h, 2.0)), mul(p, count - 3.0)), 1.0 / count)
                }
                2 => add(mul(p, 0.75), mul(ends, 0.125)),
                _ => p,
            };
        }
        // Corner `c` of a face makes the face 4 c: the corner, on along its side, the middle, back on the side before.
        for f in 0..faces {
            let r = self.face(f);
            let center = mul2(r.clone().fold([0.0; 2], |a, c| [a[0] + self.uv[c][0], a[1] + self.uv[c][1]]), 1.0 / r.len() as f64);
            for c in r.clone() {
                let (nx, last) = (self.after(f, c), if c == r.start { r.end - 1 } else { c - 1 });
                let mid = |a: usize, b: usize| mul2([self.uv[a][0] + self.uv[b][0], self.uv[a][1] + self.uv[b][1]], 0.5);
                out.corner.extend([self.corner[c], on[c], (n + f) as u32, on[last]]);
                out.uv.extend([self.uv[c], mid(c, nx), center, mid(last, c)]);
                let across = |c: usize| if self.twin[c] == NONE { NONE } else { self.twin[c] };
                // The first half of side `c` meets the second half of its twin, in the face of the twin's next corner.
                let (o, p) = (across(c), across(last));
                let ahead = |o: u32| if o == NONE { NONE } else { 4 * self.after(face_of[o as usize] as usize, o as usize) as u32 + 3 };
                let own = |o: u32| if o == NONE { NONE } else { 4 * o };
                out.twin.extend([ahead(o), 4 * nx as u32 + 2, 4 * last as u32 + 1, own(p)]);
                out.sharp.extend([self.sharp[c], false, false, self.sharp[last]]);
                out.style.push(self.style[f]);
                out.from.push(out.corner.len() as u32);
            }
        }
        out
    }

    /// Smooth but for its sharp sides.
    fn surface(self, s: &Surface) -> Surface {
        let faces = self.style.len();
        // By how much of the surface around a corner is each face's.
        let mut normal = Vec::with_capacity(self.corner.len());
        for f in 0..faces {
            let r = self.face(f);
            for c in r.clone() {
                let before = if c == r.start { r.end - 1 } else { c - 1 };
                let [p, a, b] = [c, self.after(f, c), before].map(|c| self.points[self.corner[c] as usize]);
                let (a, b) = (sub(a, p), sub(b, p));
                normal.push(mul(unit(cross(a, b)), acos(dot(unit(a), unit(b)).clamp(-1.0, 1.0))));
            }
        }
        let mut face_of = vec![0u32; self.corner.len()];
        (0..faces).for_each(|f| face_of[self.face(f)].fill(f as u32));
        let before = |c: usize| {
            let r = self.face(face_of[c] as usize);
            if c == r.start { r.end - 1 } else { c - 1 }
        };
        let mut sum = vec![[0.0; 3]; normal.len()];
        let mut seen = vec![false; normal.len()];
        for c in 0..normal.len() {
            if seen[c] {
                continue;
            }
            // Back to a sharp side or all the way around, then on over the fan.
            let mut first = c;
            loop {
                if self.sharp[first] {
                    break;
                }
                first = self.after(face_of[self.twin[first] as usize] as usize, self.twin[first] as usize);
                if first == c {
                    break;
                }
            }
            let (mut fan, mut at) = (vec![first], first);
            while !self.sharp[before(at)] {
                at = self.twin[before(at)] as usize;
                if at == first {
                    break;
                }
                fan.push(at);
            }
            let n = unit(fan.iter().fold([0.0; 3], |a, c| add(a, normal[*c])));
            fan.iter().for_each(|c| (sum[*c], seen[*c]) = (n, true));
        }
        let mut corners = Corners::new(self.points.len());
        let ids: Vec<u32> = (0..normal.len())
            .map(|c| corners.id(self.corner[c], Corner { at: self.points[self.corner[c] as usize], normal: if sum[c] == [0.0; 3] { unit(normal[c]) } else { sum[c] }, uv: self.uv[c] }))
            .collect();
        let (mut tris, mut own, mut style) = (Vec::new(), Vec::new(), Vec::new());
        for f in 0..faces {
            let r = self.face(f);
            // Along the shorter way across.
            let p = |i: usize| self.points[self.corner[r.start + i] as usize];
            let turn = (len(sub(p(3), p(1))) < len(sub(p(2), p(0))) * 0.999999) as usize;
            for q in [[0, 1, 2], [0, 2, 3]] {
                let q = q.map(|i| r.start + (i + turn) % 4);
                tris.push(q.map(|c| self.corner[c]));
                own.push(q.map(|c| ids[c]));
                style.push(self.style[f]);
            }
        }
        Surface { open: s.open, ..Surface::of_corners(self.points, tris, corners.list, own, &style, s.styles.clone()) }
    }
}

fn mul2(a: D2, s: f64) -> D2 {
    [a[0] * s, a[1] * s]
}

pub fn subdivide(s: Surface, levels: u32, smooth: bool, sharp: f64) -> Result<Surface, String> {
    if !smooth {
        return Ok((0..levels).fold(s, |s, _| flat(&s)));
    }
    let mut web = Web::of(&s, sharp);
    for _ in 0..levels {
        web = web.split();
    }
    Ok(web.surface(&s))
}

/// Every triangle in four, that look as it did.
fn flat(s: &Surface) -> Surface {
    let mut points = s.body.points.clone();
    let mut middles = crate::fast::FastMap::default();
    let (mut tris, mut facets) = (Vec::with_capacity(4 * s.body.tris.len()), Vec::with_capacity(4 * s.body.tris.len()));
    for (t, tri) in s.body.tris.iter().enumerate() {
        let m = [0, 1, 2].map(|k| {
            let (a, b) = (tri[k], tri[(k + 1) % 3]);
            *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                points.push(lerp(points[a.min(b) as usize], points[a.max(b) as usize], 0.5));
                points.len() as u32 - 1
            })
        });
        tris.extend([[tri[0], m[0], m[2]], [m[0], tri[1], m[1]], [m[2], m[1], tri[2]], m]);
        facets.extend([s.body.facets[t]; 4]);
    }
    s.with(points, tris, facets)
}
