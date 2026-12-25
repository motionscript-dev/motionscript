//! Where a surface wears and where dirt gathers: for each corner how sharply it bends out, and in, within a radius in
//! meters. It is an integral over the surface nearby, so finer triangles give the same answer. Triangles near bends are
//! first cut down to about the radius, as only corners carry it.

use super::near::Near;
use super::refine::split;
use super::simplify::Web;
use super::surface::{Corner, Corners};
use crate::boolean::Limits;
use crate::fast::FastMap;
use crate::math::*;
use crate::mesh::{Group, Level, Mesh};

/// How many triangles it may add.
const MOST: usize = 150_000;
/// What a clean edge or groove of 90 degrees comes to.
const SQUARE: f64 = 0.16;
const GROOVE: f64 = 0.2415;

/// Corners at one place as one point.
fn weld(m: &Mesh) -> (Vec<D3>, Vec<u32>) {
    let mut seen: FastMap<[u32; 3], u32> = FastMap::default();
    let mut points = Vec::new();
    let point = m
        .positions
        .iter()
        .map(|p| {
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

/// Which ways the surface faces where, sorted by those ways: a flat face needn't look at its own triangles then.
struct Ways(Vec<(Near, Vec<D3>, Bounds)>);

impl Ways {
    /// What is smaller than `size`, lies together and faces the same way counts once, or a fine mesh would be slow to ask.
    fn of(tris: &[[D3; 3]], normals: &[D3], size: f64) -> Ways {
        let mut cells: FastMap<[i32; 3], Vec<(u32, u32)>> = FastMap::default();
        let mut ways: FastMap<[i32; 3], u32> = FastMap::default();
        let mut all: Vec<(Vec<[D3; 3]>, Vec<D3>)> = Vec::new();
        for (t, n) in tris.iter().zip(normals) {
            let way = *ways.entry(n.map(|v| (v * 2.0).round() as i32)).or_insert_with(|| {
                all.push(Default::default());
                all.len() as u32 - 1
            });
            let (boxes, faces) = &mut all[way as usize];
            let b = Bounds::of(t);
            if b.size() < size {
                let here = cells.entry(b.lo.map(|v| (v / size).floor() as i32)).or_default();
                if let Some((_, i)) = here.iter().find(|(w, i)| *w == way && dot(faces[*i as usize], *n) > 0.9995) {
                    let [lo, hi, _] = &mut boxes[*i as usize];
                    (*lo, *hi) = (std::array::from_fn(|k| lo[k].min(b.lo[k])), std::array::from_fn(|k| hi[k].max(b.hi[k])));
                    continue;
                }
                here.push((way, boxes.len() as u32));
            }
            boxes.push([b.lo, b.hi, b.lo]);
            faces.push(*n);
        }
        Ways(all.into_iter().map(|(boxes, faces)| (Near::new(boxes), Bounds::of(&faces), faces)).map(|(near, around, faces)| (near, faces, around)).collect())
    }

    /// Whether something within `reach` of the box around these points faces another way than `own`.
    fn bends(&mut self, c: &[D3], reach: f64, own: D3) -> bool {
        self.0.iter_mut().any(|(near, faces, around)| {
            let least: f64 = (0..3).map(|k| (around.lo[k] * own[k]).min(around.hi[k] * own[k])).sum();
            least < 0.97 && near.any(c, reach, |o| dot(faces[o as usize], own) < 0.97)
        })
    }

    fn work(&mut self) -> u64 {
        self.0.iter_mut().map(|w| w.0.work()).sum()
    }
}

/// What there is for it in any case, some second, however much the steps before it took.
pub const OWN: u64 = 150_000_000;

/// False if there was no room or time for triangles as fine as it wants.
pub fn wear(m: &mut Mesh, radius: f64, limits: &mut Limits) -> bool {
    let (points, point) = weld(m);
    let old: Vec<[u32; 3]> = triangles(m).collect();
    let at = |t: &[u32; 3], points: &[D3]| t.map(|c| points[point[c as usize] as usize]);
    let corners: Vec<[D3; 3]> = old.iter().map(|t| at(t, &points)).collect();
    let normals: Vec<D3> = corners.iter().map(|[a, b, c]| unit(cross(sub(*b, *a), sub(*c, *a)))).collect();
    let mut ways = Ways::of(&corners, &normals, 0.25 * radius);
    // How long all the bends are together.
    let mut long = 0.0;
    let mut sides: FastMap<(u32, u32), u32> = FastMap::default();
    for (i, t) in old.iter().enumerate() {
        let v = t.map(|c| point[c as usize]);
        for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
            if let Some(o) = sides.insert((a.min(b), a.max(b)), i as u32)
                && dot(normals[o as usize], normals[i]) < 0.97
            {
                long += len(sub(points[a as usize], points[b as usize]));
            }
        }
    }
    let widest = corners.iter().flatten().fold(0.0f64, |m, p| m.max(len(*p)));
    // Cut where it bends within `reach`, to sides of `fine` or as much longer as there is room for.
    let mut cut = |fine: f64, reach: f64, most: usize, share: u64| {
        let enough = limits.work / share;
        let mut to = |fine: f64, (p, tris, of): &mut (Vec<D3>, Vec<[u32; 3]>, Vec<u32>)| {
            let (mut asked, ask) = (0, 4 * (1 + ways.0.len() as u64));
            let time = limits.work.saturating_sub(enough);
            let fits = split(p, tris, of, old.len() + most, &mut |c, t| {
                let long = (0..3).any(|k| len(sub(c[(k + 1) % 3], c[k])) > fine);
                asked += if long { ask } else { 0 };
                long && asked < time && ways.bends(&c, reach, normals[t as usize])
            }) && asked < time;
            let work = ways.work() + 20 * tris.len() as u64;
            limits.work = limits.work.saturating_sub(work);
            fits && limits.work >= enough
        };
        let whole = (points.clone(), old.iter().map(|t| t.map(|c| point[c as usize])).collect::<Vec<_>>(), (0..old.len() as u32).collect::<Vec<_>>());
        // Along the bends alone there are so many, and some more: what surely is too many needn't be tried.
        if long / fine * (reach / fine).max(1.0) < 2.0 * most as f64 {
            let mut all = whole.clone();
            if to(fine, &mut all) {
                return (all, true);
            }
        }
        // Finer and finer from what is coarse, up to the last that fits.
        let mut best = whole;
        let steps = (1..).take_while(|k| fine * (1..*k).fold(1.0, |f, _| f * 1.6) < 2.0 * widest).count();
        for k in (1..=steps).rev() {
            let mut next = best.clone();
            if !to(fine * (0..k).fold(1.0, |f, _| f * 1.6), &mut next) {
                break;
            }
            best = next;
        }
        (best, false)
    };
    let places = {
        let ((p, tris, of), _) = cut(0.4 * radius, 2.0 * radius, 2 * MOST, 2);
        Places::of(&p, &tris, &of, &normals, radius)
    };
    let ((p, tris, of), full) = cut(0.5 * radius, radius, MOST, 4);
    if tris.len() > old.len() {
        let mut corners = Corners::new(p.len());
        let mut parts: Vec<Vec<u32>> = vec![Vec::new(); m.groups.len()];
        let part = |t: u32| m.groups.partition_point(|g| g.start <= 3 * t) - 1;
        for (tri, t) in tris.iter().zip(&of) {
            let c = old[*t as usize];
            let [a, b, d] = at(&c, &points);
            let n = cross(sub(b, a), sub(d, a));
            let all = dot(n, n).max(1e-300);
            for &v in tri {
                let q = sub(p[v as usize], a);
                let (y, z) = (dot(cross(q, sub(d, a)), n) / all, dot(cross(sub(b, a), q), n) / all);
                let w = [1.0 - y - z, y, z];
                let mix = |f: &dyn Fn(usize) -> f64| (0..3).map(|k| w[k] * f(c[k] as usize)).sum::<f64>();
                let look = if let Some(k) = (0..3).find(|k| point[c[*k] as usize] == v) {
                    let i = c[k] as usize;
                    Corner { at: p[v as usize], normal: m.normals[i].map(|v| v as f64), uv: m.uvs[i].map(|v| v as f64) }
                } else {
                    let normal = unit_or(std::array::from_fn(|i| mix(&|c| m.normals[c][i] as f64)), n);
                    Corner { at: p[v as usize], normal, uv: std::array::from_fn(|i| mix(&|c| m.uvs[c][i] as f64)) }
                };
                parts[part(*t)].push(corners.id(v, look));
            }
        }
        m.positions = corners.list.iter().map(|c| c.at.map(|v| v as f32)).collect();
        m.normals = corners.list.iter().map(|c| c.normal.map(|v| v as f32)).collect();
        m.uvs = corners.list.iter().map(|c| c.uv.map(|v| v as f32)).collect();
        m.indices.clear();
        for (g, part) in m.groups.iter_mut().zip(parts) {
            *g = Group { start: m.indices.len() as u32, count: part.len() as u32, ..*g };
            m.indices.extend(part);
        }
    }
    let mut seen: Vec<(D3, f64, D3)> = Vec::new();
    m.wear = (0..m.positions.len())
        .map(|i| {
            let (p, own) = (m.positions[i].map(|v| v as f64), m.normals[i].map(|v| v as f64));
            seen.clear();
            places.around(mul(p, 1.0 / radius), &mut seen);
            if seen.iter().all(|s| dot(s.2, own) > 0.9999) {
                return [0.0; 2];
            }
            // The way the whole place faces, so that both sides of an edge agree.
            let faces = seen.iter().fold([0.0; 3], |a, (_, w, n)| add(a, mul(*n, w * (0.2 + dot(*n, own)).clamp(0.0, 1.0))));
            let (n, mut out, mut into) = (unit(faces), 0.0, 0.0);
            for (q, w, o) in &seen {
                let h = dot(*q, n);
                if h < 0.0 { out -= h * w * (1.0 + dot(n, *o)) / 2.0 } else { into += h * w }
            }
            // A small rest is the triangles', not the form's.
            [out / SQUARE, into / GROOVE].map(|v| ((v - 0.02) / 0.98).clamp(0.0, 1.0) as f32)
        })
        .collect();
    full
}

/// A surface as patches much smaller than the radius: where, how large, and facing where. The radius is their 1.
struct Places(FastMap<[i32; 3], Vec<(D3, f64, D3)>>);

impl Places {
    fn of(points: &[D3], tris: &[[u32; 3]], of: &[u32], normals: &[D3], radius: f64) -> Places {
        let mut patches: FastMap<[i32; 3], Vec<u32>> = FastMap::default();
        let mut all: Vec<(D3, f64, D3)> = Vec::new();
        for (t, o) in tris.iter().zip(of) {
            let [a, b, c] = t.map(|v| mul(points[v as usize], 1.0 / radius));
            let (area, n) = (len(cross(sub(b, a), sub(c, a))) / 2.0, normals[*o as usize]);
            let middle = mul(add(add(a, b), c), 1.0 / 3.0);
            let here = patches.entry(middle.map(|v| (v * 5.0).floor() as i32)).or_default();
            match here.iter().find(|i| dot(unit(all[**i as usize].2), n) > 0.97) {
                Some(i) => {
                    let e = &mut all[*i as usize];
                    *e = (add(e.0, mul(middle, area)), e.1 + area, add(e.2, mul(n, area)));
                }
                None => {
                    here.push(all.len() as u32);
                    all.push((mul(middle, area), area, mul(n, area)));
                }
            }
        }
        let mut out: FastMap<[i32; 3], Vec<(D3, f64, D3)>> = FastMap::default();
        for (p, area, n) in all.into_iter().filter(|a| a.1 > 0.0) {
            let p = mul(p, 1.0 / area);
            out.entry(p.map(|v| v.floor() as i32)).or_default().push((p, area, unit(n)));
        }
        Places(out)
    }

    /// Each patch within reach from `p`, and how much it counts there: more the nearer it is.
    fn around(&self, p: D3, out: &mut Vec<(D3, f64, D3)>) {
        let cell = p.map(|v| v.floor() as i32);
        for i in 0..27 {
            let at = [cell[0] + i % 3 - 1, cell[1] + i / 3 % 3 - 1, cell[2] + i / 9 - 1];
            for (q, area, n) in self.0.get(&at).into_iter().flatten() {
                let q = sub(*q, p);
                let left = 1.0 - dot(q, q);
                if left > 0.0 {
                    out.push((q, area * left * left, *n));
                }
            }
        }
    }
}

/// The same vertices with fewer triangles, once per share of them.
pub fn levels(m: &mut Mesh, shares: &[f64]) {
    let (points, point) = weld(m);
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
