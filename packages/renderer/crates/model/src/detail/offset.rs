//! Steps that move faces along their normals: `inset`, `shell` and `solidify`.

use super::Job;
use super::bevel::meet;
use super::near::Near;
use super::net::{NONE, pair};
use super::surface::{Corner, Corners, Style, Surface};
use crate::boolean::{Expr, Mode, Stats, TOO_MANY, arrange, evaluate_for};
use crate::fast::{FastMap, sort_by_number, sort_ids, sort_numbers};
use crate::math::*;
use crate::shapes::face;
use crate::shapes::outline::fill;
use crate::solid::{FLIPPED, Solid, snap};

/// For each point, how to move it so that every plane at it moves by what `by` says of its triangle.
fn moves(s: &Surface, by: &dyn Fn(usize) -> f64) -> Vec<D3> {
    let mut asks: Vec<Vec<(D3, f64, f64)>> = vec![Vec::new(); s.body.points.len()];
    for (t, tri) in s.body.tris.iter().enumerate() {
        let (n, d) = (s.plane(t), by(t));
        for v in tri {
            let list = &mut asks[*v as usize];
            if !list.iter().any(|(m, e, _)| dot(*m, n) > 1.0 - 1e-12 && *e == d) {
                list.push((n, d, 1.0));
            }
        }
    }
    asks.iter()
        .map(|a| {
            let most = 4.0 * a.iter().map(|a| a.1.abs()).fold(0.0, f64::max);
            // Where more than three meet they can't all have it their way. None gets less.
            let m = meet(a);
            let least = a.iter().map(|(n, d, _)| dot(*n, m) / d).fold(1.0, f64::min);
            let m = mul(m, 1.0 / least.max(0.25));
            mul(m, (most / len(m).max(1e-300)).min(1.0))
        })
        .collect()
}

/// Which triangles of `s` have turned over at these points, or half around: what is thin in every direction goes through
/// itself with its faces still facing the same way.
fn folds(s: &Surface, points: &[D3]) -> impl Iterator<Item = usize> {
    (0..s.body.tris.len()).filter(|t| {
        let tri = s.body.tris[*t];
        let [a, b, c] = tri.map(|v| points[v as usize]);
        let was = tri.map(|v| s.body.points[v as usize]);
        let back = |(p, q): (D3, D3), k: usize| dot(sub(q, p), sub(was[(k + 1) % 3], was[k])) < 0.0;
        dot(cross(sub(b, a), sub(c, a)), s.plane(*t)) < 0.0 || back((a, b), 0) && back((b, c), 1) && back((c, a), 2)
    })
}

/// In a crease that goes into a solid the walls meet farther out than the wall is thick. Among small faces that takes a
/// corner past the next ones and folds everything in between. There it goes no farther than the wall, for a rounder
/// inside.
fn ease(s: &Surface, by: &mut [D3], thickness: f64) {
    let mut lean = vec![0.0; by.len()];
    for tri in &s.body.tris {
        let p = tri.map(|v| s.body.points[v as usize]);
        let middle = mul(add(add(p[0], p[1]), p[2]), 1.0 / 3.0);
        for (v, p) in tri.iter().zip(p) {
            lean[*v as usize] += dot(unit(sub(middle, p)), by[*v as usize]);
        }
    }
    for _ in 0..8 {
        let points: Vec<D3> = s.body.points.iter().zip(&*by).map(|(p, m)| add(*p, *m)).collect();
        let far: Vec<u32> = folds(s, &points).flat_map(|t| s.body.tris[t]).filter(|v| lean[*v as usize] < 0.0 && len(by[*v as usize]) > 1.05 * thickness).collect();
        if far.is_empty() {
            return;
        }
        far.iter().for_each(|v| by[*v as usize] = mul(unit(by[*v as usize]), thickness));
    }
}

/// Per triangle a number for the body it is on: what hangs together by its corners.
fn bodies_of(points: usize, tris: &[[u32; 3]]) -> Vec<u32> {
    let mut root: Vec<u32> = (0..points as u32).collect();
    fn find(root: &mut [u32], mut i: u32) -> u32 {
        while root[i as usize] != i {
            root[i as usize] = root[root[i as usize] as usize];
            i = root[i as usize];
        }
        i
    }
    for t in tris {
        for k in 1..3 {
            let (a, b) = (find(&mut root, t[0]), find(&mut root, t[k]));
            root[a.max(b) as usize] = a.min(b);
        }
    }
    tris.iter().map(|t| find(&mut root, t[0])).collect()
}

/// Whether there is a hollow inside already. Two surfaces that nothing connects can meet without a triangle turning over.
fn is_hollow(s: &Surface) -> bool {
    let mut volumes: FastMap<u32, f64> = FastMap::default();
    for (t, b) in bodies_of(s.body.points.len(), &s.body.tris).into_iter().enumerate() {
        let [a, b_, c] = s.corners(t);
        *volumes.entry(b).or_default() += dot(a, cross(b_, c));
    }
    volumes.values().any(|v| *v < 0.0)
}

fn on_grid(points: &[D3], tris: Vec<[u32; 3]>, surface: Vec<u32>, unit: f64) -> Solid {
    Solid { verts: points.iter().map(|p| snap(*p, unit)).collect(), tris, surface }
}

fn count(job: &mut Job, stats: &Stats) {
    job.report.booleans += 1;
    job.report.fallbacks += stats.resolved.is_some() as usize;
    job.report.because = stats.resolved.or(job.report.because);
    job.report.cut += stats.pieces;
}

/// A result of booleans on `s` and what was added to its facets.
fn finish(s: &Surface, solid: Solid, unit: f64) -> Surface {
    let points = solid.verts.iter().map(|v| v.map(|v| v as f64 * unit)).collect();
    s.with(points, solid.tris, solid.surface.iter().map(|f| f & !FLIPPED).collect())
}

pub fn shell(s: Surface, thickness: f64, open: &[String], job: &mut Job) -> Result<Surface, String> {
    let thickness = thickness.max(8.0 * job.scope.unit);
    let tris = s.body.tris.len();
    // Now and then faces that turned inside out land on others so closely that they can't be told apart. A hair more or
    // less of a wall and they can.
    for by in [1.0, 0.9999, 1.0001, 0.9995] {
        match hollow(s.clone(), thickness * by, open, job) {
            Ok(s) => return Ok(s),
            Err(e) if e == TOO_MANY => return Err(format!("it is too much for {tris} triangles where walls this thick meet, counting the steps before this one; use a smaller `thickness` or fewer `segments`")),
            Err(e) if e.starts_with("it is too much") => return Err(e),
            Err(_) => {}
        }
    }
    Err("walls this thick meet in too many places; use a smaller `thickness` or fewer `segments`".into())
}

/// How many times what is wrong with a wall is looked for and filled.
const ROUNDS: usize = 5;

fn hollow(mut s: Surface, thickness: f64, open: &[String], job: &mut Job) -> Result<Surface, String> {
    job.take(s.body.tris.len() as u64, 350, 2300)?;
    let unit_ = job.scope.unit;
    let (open, part) = (job.parts(open), job.face(face::INSIDE));
    let opens: Vec<bool> = s.body.facets.iter().map(|f| s.style_of(*f).part.is_some_and(|p| open.contains(&p))).collect();
    // Where it is open the hollow goes on out of the solid.
    let full = moves(&s, &|t| if opens[t] { thickness } else { -thickness });
    let mut by = full.clone();
    ease(&s, &mut by, thickness);
    let points: Vec<D3> = s.body.points.iter().zip(&by).map(|(p, m)| add(*p, *m)).collect();
    let whole = Solid::of(&s.body, &Affine::HOME, unit_, 0);
    let skin = s.body.refs.len() as u32;
    // Flat faces stay whole, so that what is in one plane can be joined again.
    let mut inside: FastMap<u32, u32> = FastMap::default();
    let mut surface = Vec::with_capacity(s.body.tris.len());
    for t in 0..s.body.tris.len() {
        let f = s.body.facets[t];
        // One that is lit as if it were round takes its looks from where its corners go.
        let lone = s.body.lone[f as usize] || s.source.corners(f).iter().any(|c| dot(unit(s.source.normals[*c as usize]), s.plane(t)) < 1.0 - 1e-9);
        if let Some(id) = inside.get(&f).filter(|_| !lone) {
            surface.push(*id);
            continue;
        }
        let corners = if lone {
            s.body.tris[t].map(|v| Corner { at: points[v as usize], ..s.look(t, s.body.points[v as usize]) })
        } else {
            let deep = mul(s.plane(t), if opens[t] { thickness } else { -thickness });
            s.source.corners(f).map(|c| c as usize).map(|c| Corner { at: add(s.source.positions[c], deep), normal: s.source.normals[c], uv: s.source.uvs[c] })
        };
        let style = s.style_of(f);
        let (plane, style) = (mul(s.plane(t), -1.0), s.style(Style { part: part.or(style.part), ..style }));
        let id = s.facet(corners.map(|c| Corner { normal: mul(c.normal, -1.0), ..c }), plane, style, lone);
        inside.insert(f, id);
        surface.push(id);
    }
    let mut near = Near::new((0..opens.len()).map(|t| s.corners(t)).collect());
    let mut inner = on_grid(&points, s.body.tris.clone(), surface.clone(), unit_);
    // Thin places turned inside out, and what is so twice over must go too.
    let mut resolved = folds(&s, &points).next().is_some() || is_hollow(&s);
    if resolved {
        inner = resolve(inner, &s, &opens, &mut near, thickness, job)?;
    }
    // Faces with a block of wall behind them, and the blocks.
    let mut thick = vec![0u8; opens.len()];
    let planes: Vec<D3> = (0..opens.len()).map(|t| s.plane(t)).collect();
    let twin = pair(&s.body.points, &s.body.tris, &planes);
    // Where the walls meet beside each edge that goes into the solid.
    let crease = |s: &Surface, h: usize| {
        let (n, o) = (planes[h / 3], twin[h] as usize / 3);
        let m = planes[o];
        let far = (0..3).map(|k| s.body.tris[o][k]).find(|v| !s.body.tris[h / 3].contains(v))?;
        let into = dot(sub(s.body.points[far as usize], s.body.points[s.body.tris[h / 3][h % 3] as usize]), n) > 1e-6 * thickness;
        into.then(|| mul(add(n, m), -thickness / (1.0 + dot(n, m)).max(1e-6)))
    };
    let mut round = 0;
    loop {
        let (mut solid, stats) = evaluate_for(&Expr::Subtract(vec![Expr::Solid(whole.clone()), Expr::Solid(inner.clone())]), None, job.limits)?;
        count(job, &stats);
        without_crumbs(&mut solid, skin, thickness / unit_);
        if solid.surface.iter().all(|f| f & !FLIPPED < skin) {
            job.note("nothing here is thick enough to be hollow with this `thickness`".into());
            return Ok(s);
        }
        let holes = missing(&whole, &solid, skin, &s.body.facets, &opens);
        let (mut left, thin) = too_near(&solid, &s, &opens, &mut near, skin, thickness, job)?;
        holes.iter().for_each(|t| left[*t] = 0.0);
        // A block that isn't enough gets a wider one, against cracks between it and the next.
        let mut new: Vec<usize> = (0..opens.len()).filter(|t| left[*t] < [0.98, 0.8, 0.0][thick[*t] as usize] * thickness).collect();
        if !new.is_empty() && !resolved {
            // It goes through itself without a fold.
            inner = resolve(inner, &s, &opens, &mut near, thickness, job)?;
            resolved = true;
            continue;
        }
        if round >= ROUNDS && !holes.is_empty() {
            // All of it, before it has a hole.
            new = (0..opens.len()).filter(|t| !opens[*t] && thick[*t] < 2).collect();
        }
        if new.is_empty() || round >= ROUNDS && holes.is_empty() {
            if !holes.is_empty() {
                job.note("walls of this `thickness` can't be made here without a hole in them, so it stays solid".into());
                return Ok(s);
            }
            if let Some((far, at)) = thin {
                job.note(format!("the wall is thinner than `thickness` in places, down to {} of {} {}: there is no room for more, or it is too coarse there", rough(far), rough(thickness), job.place(at, None)));
            }
            return Ok(finish(&s, solid, unit_));
        }
        round += 1;
        let mut cut = vec![Expr::Solid(inner)];
        for patch in patches(&s, &new, thickness) {
            let inside = surface[patch[0]];
            let look = (inside, s.body.faces[inside as usize]);
            let wider = patch.iter().any(|t| thick[*t] > 0);
            cut.push(Expr::Solid(block(&mut s, &patch, &full, &crease, thickness, look, wider, unit_)));
        }
        new.iter().for_each(|t| thick[*t] += 1);
        let (solid, stats) = evaluate_for(&Expr::Subtract(cut), None, job.limits)?;
        count(job, &stats);
        inner = solid;
    }
}

/// The solid that goes through itself as one that doesn't, without the bodies that have no room anywhere.
fn resolve(solid: Solid, s: &Surface, opens: &[bool], near: &mut Near, thickness: f64, job: &mut Job) -> Result<Solid, String> {
    let (mut solid, stats) = arrange(&Expr::Solid(solid), Mode::Resolve, None, job.limits)?;
    count(job, &stats);
    let unit_ = job.scope.unit;
    let step = 1e-3 * thickness.max(unit_);
    let whole = Solid::of(&s.body, &Affine::HOME, step, 0);
    let of = bodies_of(solid.verts.len(), &solid.tris);
    let mut good = vec![false; solid.verts.len()];
    let mut looks = 0;
    for (t, b) in of.iter().enumerate() {
        if good[*b as usize] {
            continue;
        }
        let c = solid.corners(t).map(|v| v.map(|v| v as f64 * unit_));
        for p in [mul(add(add(c[0], c[1]), c[2]), 1.0 / 3.0), c[0], c[1], c[2]] {
            let close = near.any(&[p], 0.98 * thickness, |o| {
                looks += 10;
                !opens[o as usize] && from_triangle(p, s.corners(o as usize)) < 0.98 * thickness
            });
            if !close {
                looks += 30 * whole.tris.len() as u64;
                if whole.winding(p.map(|v| v / step)) > 0.5 {
                    good[*b as usize] = true;
                    break;
                }
            }
        }
        if looks > job.limits.work {
            break;
        }
    }
    job.limits.take(looks, 1, 0).then_some(()).ok_or(TOO_MANY)?;
    keep(&mut solid, &of, &good);
    Ok(solid)
}

/// Leaves only these bodies.
fn keep(solid: &mut Solid, of: &[u32], bodies: &[bool]) {
    let mut left = 0;
    for t in (0..of.len()).filter(|t| bodies[of[*t] as usize]) {
        (solid.tris[left], solid.surface[left]) = (solid.tris[t], solid.surface[t]);
        left += 1;
    }
    solid.tris.truncate(left);
    solid.surface.truncate(left);
}

/// Triangles in groups that hang together, face about the same way and are no wider than the wall is thick: with one block
/// of wall behind each group there are few of them, and little more than the wall needs.
fn patches(s: &Surface, tris: &[usize], thickness: f64) -> Vec<Vec<usize>> {
    let mut at: FastMap<u32, Vec<usize>> = FastMap::default();
    for t in tris {
        s.body.tris[*t].iter().for_each(|v| at.entry(*v).or_default().push(*t));
    }
    let mut used = vec![false; s.body.tris.len()];
    let mut out = Vec::new();
    for first in tris {
        if std::mem::replace(&mut used[*first], true) {
            continue;
        }
        let (n, c) = (s.plane(*first), s.corners(*first));
        let (mut all, middle) = (Bounds::of(&c), mul(add(add(c[0], c[1]), c[2]), 1.0 / 3.0));
        let x = unit(sub(c[1], c[0]));
        let y = cross(n, x);
        let onto = |p: D3| [dot(sub(p, middle), x), dot(sub(p, middle), y)];
        // Its outline as a convex one, and how much of that they cover.
        let mut flat = around(c.map(onto).to_vec());
        let mut area = size(&flat);
        let (mut list, mut i) = (vec![*first], 0);
        while i < list.len() {
            for v in s.body.tris[list[i]] {
                for o in &at[&v] {
                    if used[*o] || dot(s.plane(*o), n) < 0.975 {
                        continue;
                    }
                    let mut more = all;
                    s.corners(*o).iter().for_each(|p| more.add(*p));
                    // Wider is well where the block fills nothing that isn't behind one of them.
                    if s.corners(*o).iter().any(|p| dot(sub(*p, middle), n).abs() > 0.15 * thickness) {
                        continue;
                    }
                    let mut wider = flat.clone();
                    wider.extend(s.corners(*o).map(onto));
                    let c = s.corners(*o);
                    let sum = area + dot(cross(sub(c[1], c[0]), sub(c[2], c[0])), n) / 2.0;
                    wider = around(wider);
                    if more.size() < 1.5 * thickness || size(&wider) < 1.05 * sum + 0.2 * thickness * thickness {
                        (all, flat, area) = (more, wider, sum);
                        used[*o] = true;
                        list.push(*o);
                    }
                }
            }
            i += 1;
        }
        out.push(list);
    }
    out
}

/// The convex outline around points, counter-clockwise.
fn around(mut points: Vec<D2>) -> Vec<D2> {
    let mut ids: Vec<u32> = (0..points.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| {
        let (a, b) = (points[a as usize], points[b as usize]);
        a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1]))
    });
    points = ids.into_iter().map(|i| points[i as usize]).collect();
    let mut out: Vec<D2> = Vec::with_capacity(points.len() + 1);
    for up in [false, true] {
        let from = out.len();
        for i in 0..points.len() {
            let p = points[if up { points.len() - 1 - i } else { i }];
            let left = |a: D2, b: D2| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0.0;
            while out.len() > from + 1 && !left(out[out.len() - 2], out[out.len() - 1]) {
                out.pop();
            }
            out.push(p);
        }
        out.pop();
    }
    out
}

fn size(outline: &[D2]) -> f64 {
    (0..outline.len()).map(|i| (outline[i], outline[(i + 1) % outline.len()])).map(|(a, b)| a[0] * b[1] - a[1] * b[0]).sum::<f64>() / 2.0
}

/// Everything that the wall behind these triangles must fill, as a convex solid: as deep as the wall, and over to where
/// the walls behind their neighbours meet it.
#[allow(clippy::too_many_arguments)]
fn block(s: &mut Surface, patch: &[usize], by: &[D3], crease: &dyn Fn(&Surface, usize) -> Option<D3>, thickness: f64, (inside, style): (u32, u16), wider: bool, unit_: f64) -> Solid {
    // Each with the way that the wall faces there.
    let mut points: Vec<[i32; 3]> = Vec::new();
    let mut looks: Vec<Corner> = Vec::new();
    for &t in patch {
        let n = s.plane(t);
        let edges = [0, 1, 2].map(|k| crease(s, 3 * t + k));
        let at = s.corners(t);
        let ways = [0, 1, 2].map(|k| unit(sub(at[(k + 1) % 3], at[k])));
        for (k, p) in at.iter().enumerate() {
            let look = s.look(t, *p);
            // Some steps of the grid wider than the face, or rounding opens cracks between blocks.
            let (a, b) = (ways[(k + 2) % 3], ways[k]);
            let turn = dot(cross(a, b), n).max(0.1);
            let p = &add(*p, mul(sub(a, b), if wider { 8.0 * unit_ / turn } else { 0.0 }));
            // A little over the face, so that the skin is whole.
            let over = [mul(n, (1e-3 * thickness).max(4.0 * unit_)), mul(n, -thickness), by[s.body.tris[t][k] as usize]];
            for m in over.into_iter().chain(edges[k]).chain(edges[(k + 2) % 3]) {
                let p = add(*p, mul(m, (2.0 * thickness / len(m).max(1e-300)).min(1.0)));
                let g = snap(p, unit_);
                if !points.contains(&g) {
                    points.push(g);
                    looks.push(Corner { at: p, normal: mul(look.normal, -1.0), uv: look.uv });
                }
            }
        }
    }
    let tris = hull(&points);
    let mut surface = Vec::with_capacity(tris.len());
    for tri in &tris {
        let c = tri.map(|v| points[v as usize].map(|v| v as f64 * unit_));
        let plane = unit(cross(sub(c[1], c[0]), sub(c[2], c[0])));
        let corners = tri.map(|v| looks[v as usize]).map(|l| Corner { normal: if dot(l.normal, plane) > 0.9 { l.normal } else { plane }, ..l });
        let whole = dot(plane, s.plane(patch[0])) < -1.0 + 1e-9 && dot(sub(c[0], s.corners(patch[0])[0]), plane) > 0.5 * thickness;
        surface.push(if whole { inside } else { s.facet(corners, plane, style, true) });
    }
    Solid { verts: points, tris, surface }
}

/// The convex hull of a few points, exactly. Empty if they lie in a plane.
fn hull(points: &[[i32; 3]]) -> Vec<[u32; 3]> {
    let above = |t: &[u32; 3], p: usize| -> i128 {
        let o = points[t[0] as usize];
        let [a, b, c] = [t[1] as usize, t[2] as usize, p].map(|i| -> [i128; 3] { std::array::from_fn(|k| points[i][k] as i128 - o[k] as i128) });
        c[0] * (a[1] * b[2] - a[2] * b[1]) + c[1] * (a[2] * b[0] - a[0] * b[2]) + c[2] * (a[0] * b[1] - a[1] * b[0])
    };
    let n = points.len();
    // The points differ, so two make a line, and the first beside it a plane.
    let beside = |c: usize| (0..n).any(|p| above(&[0, 1, c as u32], p) != 0);
    let Some(c) = (2..n).find(|c| beside(*c)) else { return vec![] };
    let Some(d) = (2..n).find(|d| above(&[0, 1, c as u32], *d) != 0) else { return vec![] };
    let q = [0, 1, c, d];
    let [a, mut b, mut c, d] = q.map(|v| v as u32);
    if above(&[a, b, c], q[3]) > 0 {
        (b, c) = (c, b);
    }
    let mut tris = vec![[a, b, c], [a, d, b], [b, d, c], [c, d, a]];
    for p in (0..n).filter(|p| !q.contains(p)) {
        let (seen, rest): (Vec<_>, Vec<_>) = tris.iter().partition(|t| above(t, p) > 0);
        let sides: Vec<[u32; 2]> = seen.iter().flat_map(|t: &[u32; 3]| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]).collect();
        tris = rest;
        tris.extend(sides.iter().filter(|s| !sides.contains(&[s[1], s[0]])).map(|s| [s[0], s[1], p as u32]));
    }
    tris
}

/// Takes out what floats in the hollow, and bubbles in the wall that are next to nothing.
fn without_crumbs(solid: &mut Solid, skin: u32, thickness: f64) {
    let of = bodies_of(solid.verts.len(), &solid.tris);
    // Per body its volume, six times over, and whether some of the skin is on it.
    let mut bodies = vec![(0.0, false); solid.verts.len()];
    let o = solid.verts.first().copied().unwrap_or_default();
    for (t, b) in of.iter().enumerate() {
        let [a, b_, c] = solid.corners(t).map(|v| std::array::from_fn(|k| v[k] as f64 - o[k] as f64));
        let e = &mut bodies[*b as usize];
        e.0 += dot(a, cross(b_, c));
        e.1 |= solid.surface[t] & !FLIPPED < skin;
    }
    let least = 0.01 * thickness * thickness * thickness;
    let floats = |b: u32| !bodies[b as usize].1 && bodies[b as usize].0 >= -least;
    if !of.iter().any(|b| floats(*b)) {
        return;
    }
    let mut stays = vec![true; bodies.len()];
    let (mut old, mut seen) = (Vec::new(), vec![false; bodies.len()]);
    // The wall around a hollow that was there before floats as well. It has some of the skin in it.
    for (t, b) in of.iter().enumerate() {
        if !std::mem::replace(&mut seen[*b as usize], true) && bodies[*b as usize].1 && bodies[*b as usize].0 < 0.0 {
            old.push(solid.verts[solid.tris[t][0] as usize].map(|v| v as f64));
        }
    }
    for b in (0..bodies.len() as u32).filter(|b| seen[*b as usize] && floats(*b)) {
        stays[b as usize] = !old.is_empty() && {
            let tris: Vec<[u32; 3]> = (0..of.len()).filter(|t| of[*t] == b).map(|t| solid.tris[t]).collect();
            let body = Solid { verts: solid.verts.clone(), surface: vec![0; tris.len()], tris };
            old.iter().any(|p| body.winding(*p) > 0.5)
        };
    }
    keep(solid, &of, &stays);
}

/// Triangles of the skin that aren't all there any more.
fn missing(whole: &Solid, solid: &Solid, skin: u32, facets: &[u32], opens: &[bool]) -> Vec<usize> {
    let mut left = vec![(0.0, 0.0); skin as usize];
    let measure = |s: &Solid, t: usize| {
        let v = s.corners(t).map(|v| v.map(|v| v as f64));
        let sides: f64 = (0..3).map(|k| len(sub(v[(k + 1) % 3], v[k]))).sum();
        (len(cross(sub(v[1], v[0]), sub(v[2], v[0]))) / 2.0, sides)
    };
    for t in 0..whole.tris.len() {
        let (area, sides) = measure(whole, t);
        let e: &mut (f64, f64) = &mut left[whole.surface[t] as usize];
        // Corners move by up to a step of the grid.
        *e = (e.0 + area * (1.0 - 1e-9), e.1 + 4.0 * sides);
    }
    for (t, f) in solid.surface.iter().map(|f| f & !FLIPPED).enumerate().filter(|f| f.1 < skin) {
        left[f as usize].0 -= measure(solid, t).0;
    }
    (0..facets.len()).filter(|t| !opens[*t] && left[facets[*t] as usize].0 > left[facets[*t] as usize].1).collect()
}

/// How thick the wall behind each triangle of the skin is at least, up to `thickness`, and where it is thinnest.
#[allow(clippy::type_complexity)]
fn too_near(solid: &Solid, s: &Surface, opens: &[bool], near: &mut Near, skin: u32, thickness: f64, job: &mut Job) -> Result<(Vec<f64>, Option<(f64, D3)>), String> {
    let reach = 0.98 * thickness;
    let (mut found, mut thin) = (vec![f64::MAX; opens.len()], None);
    let (mut looks, mut far) = (0u64, 0.9 * thickness);
    for t in (0..solid.tris.len()).filter(|t| solid.surface[*t] & !FLIPPED >= skin) {
        let c = solid.corners(t).map(|v| v.map(|v| v as f64 * job.scope.unit));
        let n = unit(cross(sub(c[1], c[0]), sub(c[2], c[0])));
        near.any(&c, reach, |o| {
            let i = o as usize;
            looks += 1;
            if opens[i] {
                return false;
            }
            let (q, m) = (s.corners(i), s.plane(i));
            // Most are far enough by one of the planes alone.
            if c.iter().all(|p| dot(sub(q[0], *p), m) >= reach) || q.iter().all(|p| dot(sub(*p, c[0]), n) <= -reach) {
                return false;
            }
            looks += 15;
            let d = apart(c, q);
            found[i] = found[i].min(d);
            if d < far {
                far = d;
                thin = Some((d, mul(add(add(c[0], c[1]), c[2]), 1.0 / 3.0)));
            }
            false
        });
        if looks > 1 << 20 {
            job.limits.take(looks, 2, 0).then_some(()).ok_or(TOO_MANY)?;
            looks = 0;
        }
    }
    job.limits.take(looks, 2, 0).then_some(()).ok_or(TOO_MANY)?;
    Ok((found, thin))
}

/// How far two triangles are from each other.
fn apart(a: [D3; 3], b: [D3; 3]) -> f64 {
    let mut best = f64::MAX;
    for (x, y) in [(a, b), (b, a)] {
        let n = cross(sub(y[1], y[0]), sub(y[2], y[0]));
        let side = x.map(|p| dot(sub(p, y[0]), n));
        for k in 0..3 {
            best = best.min(from_triangle(x[k], y));
            let (p, q) = (side[k], side[(k + 1) % 3]);
            if p * q < 0.0 && from_triangle(lerp(x[k], x[(k + 1) % 3], p / (p - q)), y) <= 1e-9 * len(sub(x[k], x[(k + 1) % 3])) {
                return 0.0;
            }
        }
    }
    for i in 0..3 {
        for k in 0..3 {
            best = best.min(between([a[i], a[(i + 1) % 3]], [b[k], b[(k + 1) % 3]]));
        }
    }
    best
}

/// How far two lines from point to point are from each other.
fn between([a, b]: [D3; 2], [c, d]: [D3; 2]) -> f64 {
    let (u, v, w) = (sub(b, a), sub(d, c), sub(a, c));
    let (uu, uv, vv, uw, vw) = (dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w));
    let all = uu * vv - uv * uv;
    let s = if all > 1e-12 * uu * vv { ((uv * vw - vv * uw) / all).clamp(0.0, 1.0) } else { 0.0 };
    let t = ((uv * s + vw) / vv.max(1e-300)).clamp(0.0, 1.0);
    let s = ((uv * t - uw) / uu.max(1e-300)).clamp(0.0, 1.0);
    len(sub(add(a, mul(u, s)), add(c, mul(v, t))))
}

pub fn from_triangle(p: D3, [a, b, c]: [D3; 3]) -> f64 {
    let n = unit(cross(sub(b, a), sub(c, a)));
    let mut inside = n != [0.0; 3];
    let mut best = f64::MAX;
    for (x, y) in [(a, b), (b, c), (c, a)] {
        let (e, q) = (sub(y, x), sub(p, x));
        inside &= dot(cross(e, q), n) >= 0.0;
        best = best.min(len(sub(q, mul(e, (dot(e, q) / dot(e, e).max(1e-300)).clamp(0.0, 1.0)))));
    }
    if inside { dot(sub(p, a), n).abs() } else { best }
}

pub fn solidify(s: Surface, thickness: f64, side: f64, job: &mut Job) -> Result<Surface, String> {
    let n = s.body.points.len() as u32;
    let planes: Vec<D3> = (0..s.body.tris.len()).map(|t| s.plane(t)).collect();
    let twin = pair(&s.body.points, &s.body.tris, &planes);
    if !twin.contains(&NONE) {
        return Err("it is solid already; `shell` makes one hollow".into());
    }
    let by = moves(&s, &|_| thickness);
    let mut points: Vec<D3> = s.body.points.iter().zip(&by).map(|(p, m)| add(*p, mul(*m, 1.0 - side))).collect();
    points.extend(s.body.points.iter().zip(&by).map(|(p, m)| sub(*p, mul(*m, side))));
    // The rim is smooth along the edge, but for its corners.
    let mut out_ways: FastMap<u32, Vec<D3>> = FastMap::default();
    for h in (0..twin.len()).filter(|h| twin[*h] == NONE) {
        let ends = [h % 3, (h + 1) % 3].map(|k| s.body.tris[h / 3][k]);
        let [a, b] = ends.map(|v| s.body.points[v as usize]);
        ends.iter().for_each(|v| out_ways.entry(*v).or_default().push(unit(cross(sub(b, a), planes[h / 3]))));
    }
    let mut corners = Corners::new(points.len());
    let (mut tris, mut ids, mut styles) = (Vec::new(), Vec::new(), Vec::new());
    let mut list = Surface { styles: s.styles.clone(), ..Default::default() };
    let mut put = |tri: [u32; 3], look: [Corner; 3], style: Style| {
        ids.push([0, 1, 2].map(|k| corners.id(tri[k], Corner { at: points[tri[k] as usize], ..look[k] })));
        tris.push(tri);
        styles.push(list.style(style));
    };
    for (t, tri) in s.body.tris.iter().enumerate() {
        let look = tri.map(|v| s.look(t, s.body.points[v as usize]));
        let style = s.style_of(s.body.facets[t]);
        put(*tri, look, style);
        let [a, b, c] = look.map(|c| Corner { normal: mul(c.normal, -1.0), ..c });
        put([tri[0] + n, tri[2] + n, tri[1] + n], [a, c, b], Style { part: job.face(face::BACK).or(style.part), ..style });
        for k in (0..3).filter(|k| twin[3 * t + k] == NONE) {
            let (a, b) = (tri[k], tri[(k + 1) % 3]);
            let [pa, pb] = [a, b].map(|v| s.body.points[v as usize]);
            let normal = unit(cross(sub(pb, pa), planes[t]));
            let at = |v: u32| {
                let p = if v % n == a { pa } else { pb };
                // The texture goes on over the edge.
                let smooth = out_ways[&(v % n)].iter().filter(|o| dot(**o, normal) > 0.86).fold([0.0; 3], |a, o| add(a, *o));
                Corner { at: p, normal: unit(smooth), uv: s.look(t, if v < n { p } else { add(p, mul(normal, thickness)) }).uv }
            };
            let style = Style { part: job.face(face::RIM).or(style.part), ..style };
            for q in [[b, a, a + n], [b, a + n, b + n]] {
                put(q, q.map(at), style);
            }
        }
    }
    let folded = folds(&s, &points[..n as usize]).chain(folds(&s, &points[n as usize..])).next().is_some();
    let out = Surface::of_corners(points, tris, corners.list, ids, &styles, list.styles);
    if !folded {
        return Ok(out);
    }
    // Where it is thicker than its bends are wide it runs into itself.
    let unit_ = job.scope.unit;
    let (solid, stats) = arrange(&Expr::Solid(Solid::of(&out.body, &Affine::HOME, unit_, 0)), Mode::Resolve, None, job.limits)?;
    count(job, &stats);
    Ok(finish(&out, solid, unit_))
}

pub fn inset(mut s: Surface, width: f64, depth: f64, on: &[String], facing: Option<D3>, job: &mut Job) -> Result<Surface, String> {
    let unit_ = job.scope.unit;
    let least = 16.0 * unit_;
    if depth.abs() < least {
        return Ok(s);
    }
    let width = width.max(least);
    let on = job.parts(on);
    let facing = facing.map(|d| unit(job.scope.frame.inverse().dir(d)));
    let planes: Vec<D3> = (0..s.body.tris.len()).map(|t| s.plane(t)).collect();
    let part = |s: &Surface, t: usize| s.style_of(s.body.facets[t]).part;
    let asked = |t: usize| (on.is_empty() || part(&s, t).is_some_and(|p| on.contains(&p))) && facing.is_none_or(|f| dot(f, planes[t]) > 0.99);
    let twin = pair(&s.body.points, &s.body.tris, &planes);
    // Flat faces: what lies in one plane and hangs together.
    let mut face = vec![NONE; planes.len()];
    let mut faces: Vec<Vec<usize>> = Vec::new();
    for t in 0..planes.len() {
        if face[t] != NONE || !asked(t) {
            continue;
        }
        let mut list = vec![t];
        face[t] = faces.len() as u32;
        let mut i = 0;
        while i < list.len() {
            for k in 0..3 {
                let o = twin[3 * list[i] + k] as usize / 3;
                if face[o] == NONE && dot(planes[o], planes[t]) > 1.0 - 1e-9 && part(&s, o) == part(&s, t) && asked(o) {
                    face[o] = faces.len() as u32;
                    list.push(o);
                }
            }
            i += 1;
        }
        faces.push(list);
    }
    let whole = Solid::of(&s.body, &Affine::HOME, unit_, 0);
    let (bottom, rim) = (job.face(face::INSET), job.face(face::RIM));
    let all = s.body.tris.clone();
    let mut tools = vec![Expr::Solid(whole)];
    let mut near = Near::new((0..all.len()).map(|t| s.corners(t)).collect());
    let (mut odd, mut crooked) = (0, None);
    for (f, list) in faces.iter().enumerate() {
        let up = planes[list[0]];
        let sides: Vec<(usize, usize)> = list.iter().flat_map(|t| (0..3).map(move |k| (*t, k))).filter(|(t, k)| face[twin[3 * t + k] as usize / 3] != f as u32).collect();
        let first = s.body.points[all[list[0]][0] as usize];
        let x = unit(sub(s.body.points[all[list[0]][1] as usize], first));
        let y = cross(up, x);
        let flat = |p: D3| [dot(sub(p, first), x), dot(sub(p, first), y)];
        let end = |&(t, k): &(usize, usize), on: usize| all[t][(k + on) % 3];
        let starts: FastMap<u32, usize> = sides.iter().enumerate().map(|(i, s)| (end(s, 0), i)).collect();
        let around: Vec<([D2; 2], usize)> = sides.iter().map(|s2| ([0, 1].map(|on| flat(s.body.points[end(s2, on) as usize])), starts[&end(s2, 1)])).collect();
        let Some(rings) = within(&around, width, job)? else {
            odd += 1;
            crooked.get_or_insert(list[0]);
            continue;
        };
        if rings.is_empty() {
            continue;
        }
        let loops: Vec<Vec<D2>> = rings.iter().map(|r| r.iter().map(|c| c.0).collect()).collect();
        let Ok(fill) = fill(&loops.iter().map(|l| &l[..]).collect::<Vec<_>>()) else {
            odd += 1;
            crooked.get_or_insert(list[0]);
            continue;
        };
        // A little over the face, so that both surely meet.
        let over = (0.01 * width).max(least);
        let (low, high) = if depth > 0.0 { (-depth, over) } else { (-over, -depth) };
        let look = if depth > 0.0 { low } else { high };
        let at = |p: D2, h: f64| add(first, add(add(mul(x, p[0]), mul(y, p[1])), mul(up, h)));
        let mut block = Block::default();
        let flat: Vec<D2> = loops.concat();
        for t in fill {
            let p = t.map(|v| at(flat[v as usize], 0.0));
            let middle = mul(add(add(p[0], p[1]), p[2]), 1.0 / 3.0);
            // It lies in one of them, but for rounding.
            let mut own = (f64::MAX, list[0]);
            near.any(&[middle], 4.0 * unit_, |t| {
                if face[t as usize] == f as u32 {
                    let far = from_triangle(middle, s.corners(t as usize));
                    own = if far < own.0 { (far, t as usize) } else { own };
                }
                own.0 == 0.0
            });
            let own = own.1;
            let style = s.style_of(s.body.facets[own]);
            let style = s.style(Style { part: bottom.or(style.part), ..style });
            let corners = p.map(|p| Corner { at: add(p, mul(up, look)), ..s.look(own, p) });
            let id = s.facet(corners, up, style, true);
            block.tri(p.map(|p| add(p, mul(up, high))), id, unit_);
            block.tri([p[0], p[2], p[1]].map(|p| add(p, mul(up, low))), id, unit_);
        }
        for ring in &rings {
            for (i, (p, side)) in ring.iter().enumerate() {
                let [p, q] = [*p, ring[(i + 1) % ring.len()].0].map(|p| at(p, 0.0));
                let t = sides[*side].0;
                let style = s.style_of(s.body.facets[t]);
                let style = s.style(Style { part: rim.or(style.part), ..style });
                let inward = unit(cross(up, sub(q, p)));
                // It faces the hole of an inset, and away from what stands out.
                let normal = mul(inward, depth.signum());
                // The texture goes on over the edge of the face that moved, folded down.
                let corner = |p: D3, h: f64| Corner { at: add(p, mul(up, h)), normal, uv: s.look(t, sub(p, mul(inward, (h - look).abs()))).uv };
                let id = s.facet([corner(p, look), corner(q, look), corner(p, 0.0)], normal, style, true);
                block.wall(p, q, mul(up, low), mul(up, high), id, unit_);
            }
        }
        tools.push(Expr::Solid(block.0));
        job.spend(near.work())?;
    }
    if let Some(t) = crooked {
        let [a, b, c] = s.corners(t);
        let crooked = job.place(mul(add(add(a, b), c), 1.0 / 3.0), s.style_of(s.body.facets[t]).part);
        job.note(format!("{odd} faces are left as they are, such as the one {crooked}: their outline is too crooked for this `width`"));
    }
    if tools.len() == 1 {
        job.note(if faces.is_empty() { "no face here is one that `on` and `facing` ask for" } else { "the faces are too narrow for this `width`" }.into());
        return Ok(s);
    }
    if tools.len() > 4000 {
        return Err(format!("it would work on {} faces, and 4000 is the most; name fewer with `on` or `facing`", tools.len() - 1));
    }
    let (solid, stats) = evaluate_for(&if depth > 0.0 { Expr::Subtract(tools) } else { Expr::Union(tools) }, None, job.limits)?;
    count(job, &stats);
    Ok(finish(&s, solid, unit_))
}

/// What of a flat region is farther than `width` from its sides, which run with it on their left and each name the one
/// after them. As rings: corners, and for each the side that it goes on along. None if it doesn't add up.
#[allow(clippy::type_complexity)]
fn within(sides: &[([D2; 2], usize)], width: f64, job: &mut Job) -> Result<Option<Vec<Vec<(D2, usize)>>>, String> {
    let go = |p: D2, d: D2, s: f64| [p[0] + d[0] * s, p[1] + d[1] * s];
    let turn = |a: D2, b: D2| a[0] * b[1] - a[1] * b[0];
    let size = sides.iter().flat_map(|s| s.0).fold(width, |m, p| m.max(p[0].abs()).max(p[1].abs()));
    let eps = 1e-10 * size;
    let ways: Vec<(D2, D2)> = sides
        .iter()
        .map(|([a, b], _)| {
            let l = dist2(*a, *b).max(1e-300);
            let d = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
            (d, [-d[1], d[0]])
        })
        .collect();
    // Everything as near as that to a side, or to a corner that points into the region: convex pieces, whose second
    // side but one bounds what is left.
    let mut starts: Vec<f64> = vec![0.0; sides.len()];
    let mut ends = starts.clone();
    let mut joins = Vec::new();
    for (i, ([_, b], n)) in sides.iter().enumerate() {
        let (d, e) = (ways[i].0, ways[*n].0);
        let (sin, cos) = (turn(d, e), d[0] * e[0] + d[1] * e[1]);
        if sin < -1e-9 || cos < 0.0 && sin <= 0.0 {
            let long = width * ((1.0 - cos) / (1.0 + cos).max(1e-12)).sqrt();
            (ends[i], starts[*n]) = (long.min(2.0 * width), long.min(2.0 * width));
            if long > 2.0 * width {
                joins.push((i, *n, *b));
            }
        }
    }
    let far = |i: usize| {
        let ([a, b], (d, into)) = (sides[i].0, ways[i]);
        [go(go(a, into, width), d, -starts[i]), go(go(b, into, width), d, ends[i])]
    };
    let mut bands: Vec<(Vec<D2>, usize)> = (0..sides.len())
        .map(|i| {
            let [p, q] = far(i);
            (vec![q, p, sides[i].0[0], sides[i].0[1]], i)
        })
        .collect();
    bands.extend(joins.iter().map(|(i, n, b)| (vec![far(*n)[0], far(*i)[1], *b], *i)));
    let high = |p: &D2| [p[0], p[1], 0.0];
    let mut near = Near::new(
        bands
            .iter()
            .map(|(b, _)| {
                let b = Bounds::of(&b.iter().map(high).collect::<Vec<_>>());
                [b.lo, b.hi, b.lo]
            })
            .collect(),
    );
    let mut beside: Vec<u32> = Vec::new();
    let mut work = 0;
    let mut pieces: Vec<(D2, D2, usize)> = Vec::new();
    for (i, (band, side)) in bands.iter().enumerate() {
        let (p, q) = (band[1], band[0]);
        let long = dist2(p, q);
        let mut gone: Vec<(f64, f64)> = Vec::new();
        beside.clear();
        near.any(&[high(&p), high(&q)], 20.0 * eps, |j| {
            beside.push(j);
            false
        });
        sort_numbers(&mut beside);
        work += 40 * beside.len() as u64;
        for (j, other) in beside.iter().map(|j| (*j as usize, &bands[*j as usize].0)).filter(|(j, _)| *j != i) {
            let (mut from, mut to) = (0.0f64, 1.0f64);
            for k in 0..other.len() {
                let (u, v) = (other[k], other[(k + 1) % other.len()]);
                let l = dist2(u, v);
                if l < eps {
                    continue;
                }
                let off = |p: D2| turn([v[0] - u[0], v[1] - u[1]], [p[0] - u[0], p[1] - u[1]]) / l;
                let (mut a, mut b) = (off(p) - eps, off(q) - eps);
                if k == 0 && a.abs() < 20.0 * eps && b.abs() < 20.0 * eps {
                    // On one line. Of two that go the same way one stays, and what lies between two that don't is nothing.
                    let same = (v[0] - u[0]) * (p[0] - q[0]) + (v[1] - u[1]) * (p[1] - q[1]) > 0.0;
                    (a, b) = if same && j > i { (-1.0, -1.0) } else { (1.0, 1.0) };
                }
                match (a > 0.0, b > 0.0) {
                    (true, true) => {}
                    (false, false) => to = -1.0,
                    (true, false) => to = to.min(a / (a - b)),
                    (false, true) => from = from.max(a / (a - b)),
                }
            }
            if to > from {
                gone.push((from, to));
            }
        }
        sort_by_number(&mut gone, |g| g.0);
        gone.push((1.0, 1.0));
        let mut at = 0.0;
        for (from, to) in gone {
            if (from - at) * long > 1e3 * eps {
                let point = |t: f64| [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
                pieces.push((point(at), point(from), *side));
            }
            at = at.max(to);
        }
    }
    job.spend(work + near.work() + 200 * bands.len() as u64)?;
    near = Near::new(pieces.iter().map(|p| [high(&p.0); 3]).collect());
    let mut rings = Vec::new();
    let mut used = vec![false; pieces.len()];
    for first in 0..pieces.len() {
        if used[first] {
            continue;
        }
        let (mut ring, mut i) = (Vec::new(), first);
        loop {
            used[i] = true;
            ring.push((pieces[i].0, pieces[i].2));
            let end = pieces[i].1;
            let mut best = (1e5 * eps, usize::MAX);
            near.any(&[high(&end)], best.0, |j| {
                let to = (dist2(pieces[j as usize].0, end), j as usize);
                if (!used[to.1] || to.1 == first) && to <= best {
                    best = to;
                }
                false
            });
            let next = best.1;
            if next == usize::MAX {
                return Ok(None);
            }
            if next == first {
                break;
            }
            i = next;
        }
        if ring.len() > 2 {
            rings.push(ring);
        }
    }
    job.spend(near.work())?;
    Ok(Some(rings))
}

/// A closed solid put together from corners in space.
#[derive(Default)]
struct Block(Solid, FastMap<[i32; 3], u32>);

impl Block {
    fn tri(&mut self, tri: [D3; 3], facet: u32, unit: f64) {
        let t = tri.map(|p| {
            let at = snap(p, unit);
            *self.1.entry(at).or_insert_with(|| {
                self.0.verts.push(at);
                self.0.verts.len() as u32 - 1
            })
        });
        if t[0] != t[1] && t[1] != t[2] && t[2] != t[0] {
            self.0.tris.push(t);
            self.0.surface.push(facet);
        }
    }

    /// Below side `a b` of a face that it is outside of.
    fn wall(&mut self, a: D3, b: D3, low: D3, high: D3, facet: u32, unit: f64) {
        self.tri([add(b, high), add(a, high), add(a, low)], facet, unit);
        self.tri([add(b, high), add(a, low), add(b, low)], facet, unit);
    }
}
