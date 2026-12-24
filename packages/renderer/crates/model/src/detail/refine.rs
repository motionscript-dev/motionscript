//! More triangles where a step needs them. A side is cut the same way for both its triangles, so nothing opens.

use super::Job;
use super::surface::Surface;
use crate::fast::{FastMap, sort_ids};
use crate::math::*;

/// How many a step may add. Past this it stops where it is.
pub const MOST: usize = 1_500_000;

fn side(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

/// Cuts every triangle for which `big` holds across its longest side, until none is left. False if that is too many.
pub fn split(points: &mut Vec<D3>, tris: &mut Vec<[u32; 3]>, facets: &mut Vec<u32>, most: usize, big: &mut dyn FnMut([D3; 3], u32) -> bool) -> bool {
    // What was small enough stays so, unless a neighbour cut it.
    let mut fresh = vec![true; tris.len()];
    loop {
        let mut middles: FastMap<(u32, u32), u32> = FastMap::default();
        for (t, tri) in tris.iter().enumerate() {
            let p = tri.map(|v| points[v as usize]);
            if !fresh[t] || !big(p, facets[t]) {
                continue;
            }
            // Of sides as long as each other always the same one, whichever triangle asks.
            let long = |k: usize| (len(sub(p[(k + 1) % 3], p[k])) * (1.0 + 1e-9), side(tri[k], tri[(k + 1) % 3]));
            let k = (1..3).fold(0, |a, b| {
                let (x, y) = (long(a), long(b));
                if y.0 > x.0 * (1.0 + 1e-6) || y.0 > x.0 * (1.0 - 1e-6) && y.1 > x.1 { b } else { a }
            });
            let s = side(tri[k], tri[(k + 1) % 3]);
            middles.entry(s).or_insert_with(|| {
                points.push(lerp(points[s.0 as usize], points[s.1 as usize], 0.5));
                points.len() as u32 - 1
            });
        }
        if middles.is_empty() {
            return true;
        }
        if tris.len() + 2 * middles.len() > most {
            points.truncate(points.len() - middles.len());
            return false;
        }
        fresh.fill(false);
        for t in 0..tris.len() {
            let tri = tris[t];
            let m = [0, 1, 2].map(|k| middles.get(&side(tri[k], tri[(k + 1) % 3])).copied());
            let count = m.iter().flatten().count();
            if count == 0 {
                continue;
            }
            fresh[t] = true;
            let (new, more): ([u32; 3], Vec<[u32; 3]>) = match count {
                1 => {
                    let k = (0..3).find(|k| m[*k].is_some()).unwrap();
                    let (a, b, c, x) = (tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3], m[k].unwrap());
                    ([a, x, c], vec![[x, b, c]])
                }
                2 => {
                    // `a` is where the two cut sides meet.
                    let k = (0..3).find(|k| m[(*k + 1) % 3].is_none()).unwrap();
                    let (a, b, c) = (tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]);
                    let (x, y) = (m[k].unwrap(), m[(k + 2) % 3].unwrap());
                    let p = |v: u32| points[v as usize];
                    if len(sub(p(x), p(c))) < len(sub(p(b), p(y))) { ([a, x, y], vec![[x, b, c], [x, c, y]]) } else { ([a, x, y], vec![[x, b, y], [b, c, y]]) }
                }
                _ => {
                    let [x, y, z] = m.map(|m| m.unwrap());
                    ([x, y, z], vec![[tri[0], x, z], [x, tri[1], y], [z, y, tri[2]]])
                }
            };
            tris[t] = new;
            for n in more {
                tris.push(n);
                facets.push(facets[t]);
                fresh.push(true);
            }
        }
    }
}

/// Cuts a surface along planes across an axis, at these heights in order.
pub fn slice(s: &Surface, axis: usize, at: &[f64], eps: f64, job: &mut Job) -> Result<Surface, String> {
    // Where a corner lies: 2 i + 1 on plane i, 2 i between planes i - 1 and i.
    let spot = |p: &D3| {
        let i = at.partition_point(|h| *h < p[axis] - eps);
        if i < at.len() && at[i] <= p[axis] + eps { 2 * i + 1 } else { 2 * i }
    };
    let spots: Vec<usize> = s.body.points.iter().map(spot).collect();
    let made: usize = s.body.tris.iter().map(|t| {
        let i = t.map(|v| spots[v as usize]);
        1 + (i.iter().max().unwrap() - i.iter().min().unwrap()) * 3 / 2
    }).sum();
    if made > MOST {
        return Err(format!("it would need about {made} triangles, and the most is {MOST}; bend or twist a simpler shape, or by less"));
    }
    job.take(made as u64, 60, 950)?;
    let mut points = s.body.points.clone();
    let mut cuts: FastMap<(u32, u32, usize), u32> = FastMap::default();
    let (mut tris, mut facets) = (Vec::with_capacity(made), Vec::with_capacity(made));
    for (t, tri) in s.body.tris.iter().enumerate() {
        let i = tri.map(|v| spots[v as usize]);
        let (lo, hi) = (*i.iter().min().unwrap(), *i.iter().max().unwrap());
        if hi - lo <= 1 {
            tris.push(*tri);
            facets.push(s.body.facets[t]);
            continue;
        }
        // Around it, with what is new on its sides.
        let mut rim: Vec<(usize, u32)> = Vec::new();
        for k in 0..3 {
            let (a, b) = (tri[k], tri[(k + 1) % 3]);
            let (ia, ib) = (i[k], i[(k + 1) % 3]);
            rim.push((ia, a));
            let (from, to) = side(a, b);
            let mut cut = |spot: usize| {
                let id = *cuts.entry((from, to, spot)).or_insert_with(|| {
                    let (p, q) = (points[from as usize], points[to as usize]);
                    let mut m = lerp(p, q, (at[spot / 2] - p[axis]) / (q[axis] - p[axis]));
                    m[axis] = at[spot / 2];
                    points.push(m);
                    points.len() as u32 - 1
                });
                rim.push((spot, id));
            };
            let odd = |s: &usize| s % 2 == 1;
            if ia < ib { (ia + 1..ib).filter(odd).for_each(&mut cut) } else { (ib + 1..ia).rev().filter(odd).for_each(&mut cut) }
        }
        for slab in lo / 2..=hi / 2 {
            let within = |i: usize| i + 1 >= 2 * slab && i <= 2 * slab + 1;
            let part: Vec<(usize, u32)> = rim.iter().filter(|r| within(r.0)).copied().collect();
            if part.len() < 3 || part.iter().all(|r| r.0 == part[0].0) {
                continue;
            }
            fan(&points, part.iter().map(|r| r.1).collect(), &mut |t2| {
                tris.push(t2);
                facets.push(s.body.facets[t]);
            });
        }
    }
    Ok(s.with(points, tris, facets))
}

/// A convex face with few corners, ear by ear, the best formed first.
fn fan(points: &[D3], mut poly: Vec<u32>, put: &mut dyn FnMut([u32; 3])) {
    while poly.len() > 3 {
        let n = poly.len();
        let form = |i: usize| {
            let [a, b, c] = [poly[(i + n - 1) % n], poly[i], poly[(i + 1) % n]].map(|v| points[v as usize]);
            let long = len(sub(b, a)).max(len(sub(c, b))).max(len(sub(a, c)));
            len(cross(sub(b, a), sub(c, a))) / (long * long).max(1e-300)
        };
        let i = (1..n).fold(0, |a, b| if form(b) > form(a) * (1.0 + 1e-6) { b } else { a });
        put([poly[(i + n - 1) % n], poly[i], poly[(i + 1) % n]]);
        poly.remove(i);
    }
    put([poly[0], poly[1], poly[2]]);
}

/// Numbers in order, without the ones nearer than `eps` to another.
pub fn heights(mut v: Vec<f64>, eps: f64) -> Vec<f64> {
    let mut ids: Vec<u32> = (0..v.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| v[a as usize].total_cmp(&v[b as usize]));
    v = ids.iter().map(|i| v[*i as usize]).collect();
    v.dedup_by(|a, b| *a - *b < eps);
    v
}
