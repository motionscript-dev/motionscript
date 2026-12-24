//! `displace`: moves the surface out and in by a seeded noise.

use super::refine::{MOST, split};
use super::surface::{Corner, Corners, Surface};
use super::{Displace, Job, Noise};
use crate::math::*;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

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
pub(crate) fn noise_and_slope(kind: Noise, p: D3, first: f64, seed: u32, octaves: u32, edge: f64) -> (f64, D3) {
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

fn noise(d: &Displace, p: D3) -> f64 {
    noise_and_slope(d.noise, p, d.size, d.seed, d.octaves, d.detail).0
}

fn step(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    v * v * (3.0 - 2.0 * v)
}

/// A face at a corner.
#[derive(Clone)]
struct Side {
    normal: D3,
    /// How much of the noise it takes, by its slope.
    share: f64,
    rise: D3,
    twice: f64,
}

/// Which way a corner goes: so that each face there moves out by its share, and one that has none stays in its plane.
fn way(sides: &[Side]) -> D3 {
    const MOST: f64 = 1.0 / 0.6;
    let share = sides.iter().map(|s| s.share).fold(0.0, f64::max);
    if sides.iter().all(|s| s.share == share) {
        let mean = unit(sides.iter().fold([0.0; 3], |a, s| add(a, s.normal)));
        let least = sides.iter().map(|s| dot(s.normal, mean)).fold(1.0, f64::min);
        return mul(mean, share / least.max(1.0 / MOST));
    }
    // From one plane to the next, until it is on all.
    let mut way = [0.0; 3];
    for _ in 0..40 {
        for s in sides {
            way = add(way, mul(s.normal, s.share - dot(way, s.normal)));
        }
    }
    mul(way, (MOST * share / len(way).max(1e-300)).min(1.0))
}

/// For each corner those that an edge goes to, all in one list, and where each one's start in it.
struct Beside {
    start: Vec<u32>,
    list: Vec<u32>,
}

impl Beside {
    fn new(corners: usize, tris: &[[u32; 3]]) -> Beside {
        let mut start = vec![0u32; corners + 1];
        tris.iter().flatten().for_each(|v| start[*v as usize + 1] += 1);
        (0..corners).for_each(|v| start[v + 1] += start[v]);
        let (mut at, mut list) = (start.clone(), vec![0u32; 3 * tris.len()]);
        for tri in tris {
            for k in 0..3 {
                let a = &mut at[tri[k] as usize];
                list[*a as usize] = tri[(k + 1) % 3];
                *a += 1;
            }
        }
        Beside { start, list }
    }

    fn of(&self, v: u32) -> &[u32] {
        &self.list[self.start[v as usize] as usize..self.start[v as usize + 1] as usize]
    }
}

/// Where faces meet, a corner also moves along each of them, and would pass those beside it. So these slide with it, less
/// and less over about the distance `far`.
fn slide(s: &Surface, beside: &Beside, sides: &[Vec<Side>], goes: &mut [D3], far: f64) {
    let n = goes.len();
    // From the edges inwards, as far as there is something left of it.
    let mut away: Vec<f64> = sides.iter().map(|l| if l.len() > 1 { 0.0 } else { f64::MAX }).collect();
    let mut order: Vec<u32> = (0..n as u32).filter(|v| away[*v as usize] == 0.0 && goes[*v as usize] != [0.0; 3]).collect();
    let (edges, mut i) = (order.len(), 0);
    while i < order.len() {
        let v = order[i];
        i += 1;
        for &o in beside.of(v) {
            let to = away[v as usize] + len(sub(s.body.points[o as usize], s.body.points[v as usize]));
            if away[o as usize] == f64::MAX && to < 4.0 * far {
                away[o as usize] = to;
                order.push(o);
            }
        }
    }
    let own: Vec<D3> = order[edges..].iter().map(|v| goes[*v as usize]).collect();
    for _ in 0..ROUNDS {
        for (v, own) in order[edges..].iter().zip(&own) {
            let (list, p, normal) = (beside.of(*v), s.body.points[*v as usize], sides[*v as usize][0].normal);
            let (mut sum, mut long) = ([0.0; 3], 0.0);
            for &o in list {
                sum = add(sum, goes[o as usize]);
                let side = sub(s.body.points[o as usize], p);
                long += dot(side, side);
            }
            let share = 1.0 / list.len() as f64;
            let by = mul(sum, share / (1.0 + long * share / (4.0 * far * far)));
            let to = add(*own, sub(by, mul(normal, dot(by, normal))));
            // A little too far, which is there sooner.
            let was = goes[*v as usize];
            goes[*v as usize] = add(was, mul(sub(to, was), 1.7));
        }
    }
}

const ROUNDS: usize = 20;

/// Bytes a triangle takes, roughly.
const ROOM: u64 = 560;

pub fn displace(s: Surface, d: &Displace, job: &mut Job) -> Result<Surface, String> {
    let on = job.parts(&d.on);
    let height = |p: D3| {
        let over = |v: f64| if d.fade > 0.0 { step(v / d.fade) } else { (v > 0.0) as u8 as f64 };
        d.above.map_or(1.0, |h| over(p[1] - h)) * d.below.map_or(1.0, |h| over(h - p[1]))
    };
    let (low, high) = (d.above.unwrap_or(f64::MIN) - d.detail, d.below.unwrap_or(f64::MAX) + d.detail);
    let asked = |s: &Surface, f: u32| on.is_empty() || s.style_of(f).part.is_some_and(|p| on.contains(&p));
    let most = MOST.min(job.limits.room / ROOM as usize);
    let too_many = || Err(format!("with `detail` {} it would need more than {most} triangles, and there is no room for more; make `detail` larger", d.detail));
    // No triangle with sides that short has more area, so there will be as many at least.
    let area: f64 = (0..s.body.tris.len())
        .filter(|t| asked(&s, s.body.facets[*t]))
        .map(|t| s.corners(t))
        .filter(|c| c.iter().all(|p| p[1] > low && p[1] < high))
        .map(|[a, b, c]| 0.5 * len(cross(sub(b, a), sub(c, a))))
        .sum();
    if area > 0.434 * d.detail * d.detail * most as f64 {
        return too_many();
    }
    // Cut fine enough where it moves.
    let (mut points, mut tris, mut facets) = (s.body.points.clone(), s.body.tris.clone(), s.body.facets.clone());
    let fits = split(&mut points, &mut tris, &mut facets, most, &mut |p, f| {
        let long = (0..3).any(|k| len(sub(p[(k + 1) % 3], p[k])) > d.detail);
        long && p.iter().any(|p| p[1] > low) && p.iter().any(|p| p[1] < high) && asked(&s, f)
    });
    if !fits {
        return too_many();
    }
    let octaves = (1..d.octaves).take_while(|i| d.size / (1u64 << i) as f64 >= 2.0 * d.detail).count() as u64 + 1;
    job.take(tris.len() as u64, 90 + octaves * if d.noise == Noise::Cellular { 25 } else { 8 }, ROOM)?;
    let s = s.with(points, tris, facets);
    let n = s.body.points.len();
    let looks: Vec<[Corner; 3]> = (0..s.body.tris.len()).map(|t| s.body.tris[t].map(|v| s.look(t, s.body.points[v as usize]))).collect();
    let beside = Beside::new(n, &s.body.tris);
    // How much of the noise each corner takes.
    let mut mask: Vec<f64> = s.body.points.iter().map(|p| height(*p)).collect();
    if !on.is_empty() {
        let mut far = vec![if d.fade > 0.0 { f64::MAX } else { 1.0 }; n];
        let mut any = vec![0u8; n];
        for (t, tri) in s.body.tris.iter().enumerate() {
            tri.iter().for_each(|v| any[*v as usize] |= if asked(&s, s.body.facets[t]) { 1 } else { 2 });
        }
        // From the part's edges inwards, along the triangles.
        let mut queue = BinaryHeap::new();
        for v in (0..n).filter(|v| any[*v] & 2 != 0) {
            far[v] = 0.0;
            queue.push(Reverse((0u64, v as u32)));
        }
        while let Some(Reverse((at, v))) = queue.pop() {
            // Numbers above 0 are in order by their bits.
            let at = f64::from_bits(at);
            if at > far[v as usize] || at > d.fade {
                continue;
            }
            for &o in beside.of(v) {
                let to = at + len(sub(s.body.points[o as usize], s.body.points[v as usize]));
                if to < far[o as usize] {
                    far[o as usize] = to;
                    queue.push(Reverse((to.to_bits(), o)));
                }
            }
        }
        for v in 0..n {
            mask[v] *= if any[v] & 2 != 0 { 0.0 } else if d.fade > 0.0 { step(far[v] / d.fade) } else { 1.0 };
        }
    }
    // How much of it a face takes that is turned this way.
    let sloped = |normal: D3| {
        const EDGE: f64 = 8.0;
        let Some([a, b]) = d.slope else { return 1.0 };
        let turn = acos(normal[1].clamp(-1.0, 1.0)) / TAU * 360.0;
        let from = if a <= 0.0 { 1.0 } else { step((turn - a) / EDGE + 0.5) };
        from * if b >= 180.0 { 1.0 } else { step((b - turn) / EDGE + 0.5) }
    };
    // The faces at each corner, by their normals, and how the mask rises over each.
    let mut sides: Vec<Vec<Side>> = vec![Vec::new(); n];
    for (t, (tri, look)) in s.body.tris.iter().zip(&looks).enumerate() {
        let p = tri.map(|v| s.body.points[v as usize]);
        let plane = s.plane(t);
        let share = look.map(|c| sloped(c.normal));
        let g = (0..3).fold([0.0; 3], |g, k| add(g, mul(cross(plane, sub(p[(k + 2) % 3], p[(k + 1) % 3])), mask[tri[k] as usize] * share[k])));
        let twice = len(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        for k in 0..3 {
            let list = &mut sides[tri[k] as usize];
            let at = list.iter().position(|o| dot(o.normal, look[k].normal) > 0.9999).unwrap_or_else(|| {
                list.push(Side { normal: look[k].normal, share: share[k], rise: [0.0; 3], twice: 0.0 });
                list.len() - 1
            });
            list[at].rise = add(list[at].rise, g);
            list[at].twice += twice;
        }
    }
    let ways: Vec<D3> = sides.iter().map(|l| way(l)).collect();
    let h = 0.25 * d.detail;
    let moved: Vec<(D3, D3, f64)> = (0..n)
        .map(|v| {
            let p = s.body.points[v];
            if mask[v] == 0.0 && sides[v].iter().all(|s| s.rise == [0.0; 3]) {
                return (p, [0.0; 3], 0.0);
            }
            let f = noise(d, p);
            let slope: D3 = std::array::from_fn(|i| {
                let by = |s: f64| std::array::from_fn(|k| if k == i { p[k] + s * h } else { p[k] });
                (noise(d, by(1.0)) - noise(d, by(-1.0))) / (2.0 * h)
            });
            (add(p, mul(ways[v], d.amount * f * mask[v])), mul(slope, d.amount * mask[v]), d.amount * f)
        })
        .collect();
    let mut goes: Vec<D3> = moved.iter().zip(&s.body.points).map(|(m, p)| sub(m.0, *p)).collect();
    slide(&s, &beside, &sides, &mut goes, 2.0 * d.amount.abs());
    let moved: Vec<(D3, D3, f64)> = moved.iter().zip(&s.body.points).zip(&goes).map(|((m, p), g)| (add(*p, *g), m.1, m.2)).collect();
    let mut corners = Corners::new(n);
    let ids: Vec<[u32; 3]> = s
        .body
        .tris
        .iter()
        .zip(&looks)
        .map(|(tri, look)| {
            [0, 1, 2].map(|k| {
                let (at, slope, f) = moved[tri[k] as usize];
                let normal = look[k].normal;
                let side = sides[tri[k] as usize].iter().find(|o| dot(o.normal, normal) > 0.9999).unwrap();
                let g = add(mul(slope, side.share), mul(side.rise, f / side.twice.max(1e-300)));
                corners.id(tri[k], Corner { at, normal: unit(sub(normal, sub(g, mul(normal, dot(g, normal))))), uv: look[k].uv })
            })
        })
        .collect();
    let style: Vec<u16> = s.body.facets.iter().map(|f| s.body.faces[*f as usize]).collect();
    if mask.iter().zip(&ways).all(|(m, w)| *m == 0.0 || *w == [0.0; 3]) {
        job.note("nothing here is where `on`, `above`, `below` and `slope` ask for".into());
    }
    // Triangles that face against how they are lit.
    let (mut all, mut over, mut worst) = (0.0, 0.0, (0.0, 0));
    for (t, (tri, id)) in s.body.tris.iter().zip(&ids).enumerate() {
        let p = tri.map(|v| moved[v as usize].0);
        let c = cross(sub(p[1], p[0]), sub(p[2], p[0]));
        let lit = id.iter().fold([0.0; 3], |a, c| add(a, corners.list[*c as usize].normal));
        all += len(c);
        if dot(c, lit) < 0.0 {
            over += len(c);
            worst = if len(c) > worst.0 { (len(c), t) } else { worst };
        }
    }
    if over > 1e-4 * all {
        let t = worst.1;
        let at = job.place(moved[s.body.tris[t][0] as usize].0, s.style_of(s.body.facets[t]).part);
        job.note(format!("it folds over itself in places, such as {at}: use a smaller `amount` or a larger `size`, or round its edges wider before"));
    }
    let mut out = Surface::of_corners(moved.into_iter().map(|m| m.0).collect(), s.body.tris, corners.list, ids, &style, s.styles);
    out.open = s.open;
    Ok(out)
}
