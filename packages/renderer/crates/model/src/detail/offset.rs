//! Steps that move faces along their normals: `inset`, `shell` and `solidify`.

use super::Job;
use super::bevel::meet;
use super::near::Near;
use super::net::{NONE, pair};
use super::surface::{Corner, Corners, Style, Surface};
use crate::boolean::{Expr, Mode, Stats, TOO_MANY, arrange, evaluate_for};
use crate::fast::{FastMap, sort_by_number};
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

/// Whether some triangle of `s` has turned over at these points, or half around: what is thin in every direction goes
/// through itself with its faces still facing the same way.
fn folds(s: &Surface, points: &[D3]) -> bool {
    s.body.tris.iter().enumerate().any(|(t, tri)| {
        let [a, b, c] = tri.map(|v| points[v as usize]);
        let was = tri.map(|v| s.body.points[v as usize]);
        let back = |(p, q): (D3, D3), k: usize| dot(sub(q, p), sub(was[(k + 1) % 3], was[k])) < 0.0;
        dot(cross(sub(b, a), sub(c, a)), s.plane(t)) < 0.0 || back((a, b), 0) && back((b, c), 1) && back((c, a), 2)
    })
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
    // Now and then faces that turned inside out land on others so closely that they can't be told apart. A hair more or
    // less of a wall and they can.
    let first = hollow(s.clone(), thickness, open, job);
    if first.as_ref().is_err_and(|e| e == TOO_MANY) {
        return Err("walls this thick meet in too many places, counting the steps cut before this one; use a smaller `thickness` or fewer `segments`".into());
    }
    if first.is_ok() {
        return first;
    }
    [0.9999, 1.0001, 0.9995].iter().find_map(|by| hollow(s.clone(), thickness * by, open, job).ok()).map_or(first, Ok)
}

fn hollow(mut s: Surface, thickness: f64, open: &[String], job: &mut Job) -> Result<Surface, String> {
    job.take(s.body.tris.len() as u64, 350, 2300)?;
    let unit_ = job.scope.unit;
    let (open, part) = (job.parts(open), job.face(face::INSIDE));
    let opens: Vec<bool> = s.body.facets.iter().map(|f| s.style_of(*f).part.is_some_and(|p| open.contains(&p))).collect();
    // Where it is open the hollow goes on out of the solid.
    let by = moves(&s, &|t| if opens[t] { thickness } else { -thickness });
    let points: Vec<D3> = s.body.points.iter().zip(&by).map(|(p, m)| add(*p, *m)).collect();
    let whole = Solid::of(&s.body, &Affine::HOME, unit_, 0);
    let mut surface = Vec::with_capacity(s.body.tris.len());
    for t in 0..s.body.tris.len() {
        let corners = s.body.tris[t].map(|v| {
            let c = s.look(t, s.body.points[v as usize]);
            Corner { at: points[v as usize], normal: mul(c.normal, -1.0), ..c }
        });
        let style = s.style_of(s.body.facets[t]);
        let (plane, style) = (mul(s.plane(t), -1.0), s.style(Style { part: part.or(style.part), ..style }));
        surface.push(s.facet(corners, plane, style, true));
    }
    let mut inner = on_grid(&points, s.body.tris.clone(), surface, unit_);
    if folds(&s, &points) || is_hollow(&s) {
        // Thin places turned inside out, and what is so twice over must go too.
        let (solid, stats) = arrange(&Expr::Solid(inner), Mode::Resolve, None, job.limits)?;
        count(job, &stats);
        inner = with_room(solid, &s, &opens, thickness, unit_);
    }
    if inner.tris.is_empty() {
        job.note("nothing here is thick enough to be hollow with this `thickness`".into());
        return Ok(s);
    }
    let mut near = Near::new((0..opens.len()).map(|t| s.corners(t)).collect());
    let mut thin = f64::MAX;
    for t in 0..inner.tris.len() {
        let [a, b, c] = inner.corners(t).map(|v| v.map(|v| v as f64 * unit_));
        for p in [a, b, c, mul(add(add(a, b), c), 1.0 / 3.0)] {
            let reach = 0.9 * thickness;
            near.around(p, reach, |o| {
                if !opens[o as usize] {
                    let far = from_triangle(p, s.corners(o as usize));
                    thin = if far < reach { thin.min(far) } else { thin };
                }
            });
        }
    }
    if thin < f64::MAX {
        job.note(format!("the wall is thinner than `thickness` in places, down to {thin:.3}: there is no room for more, or it is too coarse there"));
    }
    let (solid, stats) = evaluate_for(&Expr::Subtract(vec![Expr::Solid(whole), Expr::Solid(inner)]), None, job.limits)?;
    count(job, &stats);
    Ok(finish(&s, solid, unit_))
}

/// The bodies of `solid` that lie inside `s` with the walls between them.
fn with_room(mut solid: Solid, s: &Surface, opens: &[bool], thickness: f64, unit_: f64) -> Solid {
    let mut bodies: FastMap<u32, Vec<u32>> = FastMap::default();
    let of = bodies_of(solid.verts.len(), &solid.tris);
    for (t, b) in of.iter().enumerate() {
        bodies.entry(*b).or_default().push(t as u32);
    }
    let whole = Solid::of(&s.body, &Affine::HOME, 1e-3 * thickness.max(unit_), 0);
    let fits = |tris: &Vec<u32>| {
        let few = tris.len().div_ceil(12);
        let good = |t: &u32| {
            let c = solid.corners(*t as usize).map(|v| v.map(|v| v as f64 * unit_));
            let p = mul(add(add(c[0], c[1]), c[2]), 1.0 / 3.0);
            // By the faces it stays away from: out of an open one it may go.
            let near = (0..s.body.tris.len()).map(|t| (from_triangle(p, s.corners(t)), t)).min_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
            opens[near.1] || near.0 > 0.8 * thickness && whole.winding(p.map(|v| v / (1e-3 * thickness.max(unit_)))) > 0.5
        };
        let all = tris.len().div_ceil(few);
        tris.iter().step_by(few).filter(|t| good(t)).count() * 2 > all
    };
    let keep: FastMap<u32, bool> = bodies.iter().map(|(b, tris)| (*b, fits(tris))).collect();
    let mut it = of.iter();
    solid.surface.retain(|_| keep[it.next().unwrap()]);
    it = of.iter();
    solid.tris.retain(|_| keep[it.next().unwrap()]);
    solid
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
    let folded = folds(&s, &points[..n as usize]) || folds(&s, &points[n as usize..]);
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
    let mut odd = 0;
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
        let Some(rings) = within(&around, width) else {
            odd += 1;
            continue;
        };
        if rings.is_empty() {
            continue;
        }
        let loops: Vec<Vec<D2>> = rings.iter().map(|r| r.iter().map(|c| c.0).collect()).collect();
        let Ok(fill) = fill(&loops.iter().map(|l| &l[..]).collect::<Vec<_>>()) else {
            odd += 1;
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
            let own = *list.iter().min_by(|a, b| from_triangle(middle, s.corners(**a)).total_cmp(&from_triangle(middle, s.corners(**b)))).unwrap();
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
                // It faces the hole of an inset, and away from what stands out.
                let normal = mul(unit(cross(up, sub(q, p))), depth.signum());
                let corner = |p: D3, h: f64| Corner { at: add(p, mul(up, h)), normal, uv: s.look(t, sub(p, mul(normal, (h - look).abs()))).uv };
                let id = s.facet([corner(p, look), corner(q, look), corner(p, 0.0)], normal, style, true);
                block.wall(p, q, mul(up, low), mul(up, high), id, unit_);
            }
        }
        tools.push(Expr::Solid(block.0));
    }
    if odd > 0 {
        job.note(format!("{odd} faces are left as they are, as their outline is too crooked for this `width`"));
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
fn within(sides: &[([D2; 2], usize)], width: f64) -> Option<Vec<Vec<(D2, usize)>>> {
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
    let mut pieces: Vec<(D2, D2, usize)> = Vec::new();
    for (i, (band, side)) in bands.iter().enumerate() {
        let (p, q) = (band[1], band[0]);
        let long = dist2(p, q);
        let mut gone: Vec<(f64, f64)> = Vec::new();
        for (j, (other, _)) in bands.iter().enumerate().filter(|(j, _)| *j != i) {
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
            let next = (0..pieces.len()).filter(|j| !used[*j] || *j == first).min_by(|a, b| dist2(pieces[*a].0, end).total_cmp(&dist2(pieces[*b].0, end)))?;
            if dist2(pieces[next].0, end) > 1e5 * eps {
                return None;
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
    Some(rings)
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
