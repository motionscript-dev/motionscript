//! Where a surface wears and where dirt gathers: for each corner how sharply it bends out, and in, within a radius in
//! meters. It is an integral over the surface nearby, so finer triangles give the same answer. Triangles near bends are
//! first cut down to about the radius, as only corners carry it.

use super::near::Near;
use super::refine::split;
use super::simplify::Web;
use crate::fast::FastMap;
use crate::math::*;
use crate::mesh::{Group, Level, Mesh};

/// How many triangles it may add, if no one says less.
pub const MOST: usize = 150_000;
/// What a clean edge or groove of 90 degrees comes to.
const SQUARE: f64 = 0.16;
const GROOVE: f64 = 0.2415;
/// The cosine of 20 degrees. What bends less, as the sides of a round thing do, hardly wears, and needs no triangles.
const BENDS: f64 = 0.94;

/// What `wear` finds out about a mesh. The mesh's own corners stay as they are, under their own numbers, and what is new comes after them.
#[derive(Default)]
pub struct Worn {
    /// Per new corner where it is, the three of the mesh's own it lies between, and how much of it is each of theirs.
    pub added: Vec<[f32; 3]>,
    pub between: Vec<[u32; 3]>,
    pub shares: Vec<[f32; 3]>,
    /// The mesh's triangles in their order, each as those it was cut into.
    pub indices: Vec<u32>,
    /// Per triangle of the mesh, how many there are now up to it and with it.
    pub ends: Vec<u32>,
    /// Per corner, the new ones too: how sharply the surface bends out there and in.
    pub wear: Vec<[f32; 2]>,
    /// False if there was no room or time for triangles as fine as it wants.
    pub full: bool,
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

/// Which ways the surface faces where, sorted by those ways: a flat face needn't look at its own triangles then.
struct Ways(Vec<(Near, Vec<Face>, Bounds)>);

/// Which way it faces, and the box around it.
type Face = (D3, D3, D3);

impl Ways {
    /// What is smaller than `size`, lies together and faces the same way counts once, or a fine mesh would be slow to ask.
    fn of(tris: &[[D3; 3]], normals: &[D3], size: f64) -> Ways {
        let mut cells: FastMap<[i32; 3], Vec<(u32, u32)>> = FastMap::default();
        let mut ways: FastMap<[i32; 3], u32> = FastMap::default();
        let mut all: Vec<Vec<Face>> = Vec::new();
        for (t, n) in tris.iter().zip(normals) {
            let way = *ways.entry(n.map(|v| (v * 2.0).round() as i32)).or_insert_with(|| {
                all.push(Default::default());
                all.len() as u32 - 1
            });
            let faces = &mut all[way as usize];
            let b = Bounds::of(t);
            if b.size() < size {
                let here = cells.entry(b.lo.map(|v| (v / size).floor() as i32)).or_default();
                if let Some((_, i)) = here.iter().find(|(w, i)| *w == way && dot(faces[*i as usize].0, *n) > 0.9995) {
                    let (_, lo, hi) = &mut faces[*i as usize];
                    (*lo, *hi) = (std::array::from_fn(|k| lo[k].min(b.lo[k])), std::array::from_fn(|k| hi[k].max(b.hi[k])));
                    continue;
                }
                here.push((way, faces.len() as u32));
            }
            faces.push((*n, b.lo, b.hi));
        }
        Ways(all.into_iter().map(|faces| (Near::new(faces.iter().map(|f| [f.1, f.2, f.1]).collect()), Bounds::of(faces.iter().map(|f| &f.0)), faces)).map(|(near, around, faces)| (near, faces, around)).collect())
    }

    /// Whether something within `reach` of the box around these points faces another way than `own`, and lies below them (`side` -1, an
    /// edge) or above (1, a crease).
    fn bends(&mut self, c: &[D3], reach: f64, own: D3, side: f64) -> bool {
        self.0.iter_mut().any(|(near, faces, around)| {
            let least: f64 = (0..3).map(|k| (around.lo[k] * own[k]).min(around.hi[k] * own[k])).sum();
            least < BENDS && near.any(c, reach, |o| {
                let (n, lo, hi) = &faces[o as usize];
                // The highest of its box on that side.
                let high: f64 = (0..3).map(|k| ((lo[k] - c[0][k]) * own[k] * side).max((hi[k] - c[0][k]) * own[k] * side)).sum();
                dot(*n, own) < BENDS && high > 1e-3 * reach
            })
        })
    }

    fn work(&mut self) -> u64 {
        self.0.iter_mut().map(|w| w.0.work()).sum()
    }
}

/// Work there is for it, some second, and how much of it a triangle takes at the least.
const WORK: u64 = 150_000_000;
const EACH: u64 = 110;

/// Points, triangles of them, and which of the mesh's own each is of.
type Cut = (Vec<D3>, Vec<[u32; 3]>, Vec<u32>);

/// How a mesh wears within each of the two radii: out in the first and in in the second. A radius of 0 asks for nothing.
/// `most`: how many triangles it may add. None if there are too many to begin with.
pub fn wear(positions: &[[f32; 3]], normals: &[[f32; 3]], indices: &[u32], radii: [f64; 2], most: usize) -> Option<Worn> {
    let mut work = WORK.checked_sub(indices.len() as u64 / 3 * EACH)?;
    let (points, point) = weld(positions);
    let whole: Vec<[u32; 3]> = indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
    let at = |t: &[u32; 3]| t.map(|c| points[point[c as usize] as usize]);
    // Those that are nothing, or name a corner there isn't, are left as they are.
    let sound = |t: &[u32; 3]| t.iter().all(|c| point.get(*c as usize).is_some_and(|p| *p != u32::MAX)) && {
        let [a, b, c] = at(t);
        len(cross(sub(b, a), sub(c, a))) > 0.0
    };
    let old: Vec<u32> = (0..whole.len() as u32).filter(|t| sound(&whole[*t as usize])).collect();
    let corners: Vec<[D3; 3]> = old.iter().map(|t| at(&whole[*t as usize])).collect();
    let faces: Vec<D3> = corners.iter().map(|[a, b, c]| unit(cross(sub(*b, *a), sub(*c, *a)))).collect();
    let start: Cut = (points.clone(), old.iter().map(|t| whole[*t as usize].map(|c| point[c as usize])).collect(), (0..old.len() as u32).collect());
    let mut fine = start.clone();
    let mut places: [Option<Places>; 2] = [None, None];
    let mut full = true;
    // The work is shared out among the cuts and what comes after.
    let mut parts = 1 + 2 * radii.iter().filter(|r| **r > 0.0).count() as u64;
    for (i, radius) in radii.into_iter().enumerate().filter(|r| r.1 > 0.0) {
        let mut asked = Asked { ways: Ways::of(&corners, &faces, 0.25 * radius), faces: &faces, long: 0.0, widest: 0.0, work, side: 2.0 * i as f64 - 1.0 };
        asked.measure(&start);
        let ((p, tris, of), _) = asked.cut(&start, 0.4 * radius, 2.0 * radius, 2 * MOST, parts);
        places[i] = Some(Places::of(&p, &tris, &of, &faces, radius));
        if most > 0 {
            let (next, fits) = asked.cut(&fine, 0.5 * radius, 0.5 * radius, old.len() + most - fine.1.len(), parts - 1);
            (fine, full) = (next, full && fits);
        }
        work = asked.work;
        parts -= 2;
    }

    let (p, tris, of) = fine;
    let mut out = Worn { full, ..Default::default() };
    let mut known: FastMap<[u32; 3], u32> = FastMap::default();
    let mut cut: Vec<Vec<u32>> = vec![Vec::new(); whole.len()];
    for (tri, t) in tris.iter().zip(&of) {
        let own = whole[old[*t as usize] as usize];
        let [a, b, c] = at(&own);
        let n = cross(sub(b, a), sub(c, a));
        let all = dot(n, n);
        for &v in tri {
            let id = if let Some(k) = (0..3).find(|k| point[own[*k] as usize] == v) {
                own[k]
            } else {
                let q = sub(p[v as usize], a);
                let (y, z) = (dot(cross(q, sub(c, a)), n) / all, dot(cross(sub(b, a), q), n) / all);
                let share = [1.0 - y - z, y, z].map(|s| if s.abs() < 1e-9 { 0.0 } else { s });
                // On a side it is one with what lies there beyond it, if that has the same corners.
                let ends = match (0..3).find(|k| share[*k] == 0.0) {
                    Some(k) => [own[(k + 1) % 3], own[(k + 2) % 3]],
                    None => [u32::MAX, old[*t as usize]],
                };
                *known.entry([v, ends[0].min(ends[1]), ends[0].max(ends[1])]).or_insert_with(|| {
                    out.added.push(p[v as usize].map(|v| v as f32));
                    out.between.push(own);
                    out.shares.push(share.map(|s| s as f32));
                    (positions.len() + out.added.len()) as u32 - 1
                })
            };
            cut[old[*t as usize] as usize].push(id);
        }
    }
    for (own, cut) in whole.iter().zip(&cut) {
        out.indices.extend_from_slice(if cut.is_empty() { own } else { cut });
        out.ends.push(out.indices.len() as u32 / 3);
    }

    let wide = |n: &[f32; 3]| n.map(|v| v as f64);
    let blank = [0.0; 3];
    let normal = |i: usize| wide(normals.get(i).unwrap_or(&blank));
    let mut seen: Vec<(D3, f64, D3)> = Vec::new();
    for i in 0..positions.len() + out.added.len() {
        let (at, own) = match i.checked_sub(positions.len()) {
            None => (wide(&positions[i]), normal(i)),
            Some(k) => {
                let (of, share) = (out.between[k], out.shares[k]);
                (wide(&out.added[k]), unit((0..3).fold([0.0; 3], |a, k| add(a, mul(normal(of[k] as usize), share[k] as f64)))))
            }
        };
        let mut wear = [0.0; 2];
        for (k, places) in places.iter().enumerate() {
            if let Some(places) = places.as_ref().filter(|_| at.iter().all(|v| v.is_finite())) {
                wear[k] = places.bend(mul(at, 1.0 / radii[k]), own, &mut seen)[k];
            }
        }
        out.wear.push(wear);
    }
    Some(out)
}

/// Cuts triangles where the surface bends, for as long as there is work left.
struct Asked<'a> {
    ways: Ways,
    faces: &'a [D3],
    /// How long all the bends are together, and how far out the mesh reaches.
    long: f64,
    widest: f64,
    work: u64,
    /// Which bends it looks for, as `Ways::bends` has it.
    side: f64,
}

impl Asked<'_> {
    fn measure(&mut self, (points, tris, _): &Cut) {
        let mut sides: FastMap<(u32, u32), u32> = FastMap::default();
        for (i, v) in tris.iter().enumerate() {
            for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
                if let Some(o) = sides.insert((a.min(b), a.max(b)), i as u32)
                    && dot(self.faces[o as usize], self.faces[i]) < BENDS
                {
                    self.long += len(sub(points[a as usize], points[b as usize]));
                }
            }
        }
        self.widest = points.iter().fold(0.0f64, |m, p| m.max(len(*p)));
    }

    fn to(&mut self, fine: f64, reach: f64, most: usize, enough: u64, (p, tris, of): &mut Cut) -> bool {
        let (mut asked, ask) = (0, 4 * (1 + self.ways.0.len() as u64));
        let time = self.work.saturating_sub(enough);
        let before = tris.len();
        let fits = split(p, tris, of, before + most, &mut |c, t| {
            let long = (0..3).any(|k| len(sub(c[(k + 1) % 3], c[k])) > fine);
            asked += if long { ask } else { 0 };
            long && asked < time && self.ways.bends(&c, reach, self.faces[t as usize], self.side)
        }) && asked < time;
        let work = self.ways.work() + 20 * tris.len() as u64;
        self.work = self.work.saturating_sub(work);
        fits && self.work >= enough
    }

    /// Cut where it bends within `reach`, to sides of `fine` or as much longer as there is room for, with one of so many
    /// parts of the work that is left.
    fn cut(&mut self, whole: &Cut, fine: f64, reach: f64, most: usize, parts: u64) -> (Cut, bool) {
        let enough = self.work / parts * (parts - 1);
        // Along the bends alone there are so many, and some more: what surely is too many needn't be tried.
        if self.long / fine * (reach / fine).max(1.0) < 2.0 * most as f64 {
            let mut all = whole.clone();
            if self.to(fine, reach, most, enough, &mut all) {
                return (all, true);
            }
        }
        // Finer and finer from what is coarse, up to the last that fits.
        let mut best = whole.clone();
        let steps = (1..).take_while(|k| fine * (1..*k).fold(1.0, |f, _| f * 1.6) < 2.0 * self.widest).count();
        for k in (1..=steps).rev() {
            let mut next = best.clone();
            let left = most.saturating_sub(next.1.len() - whole.1.len());
            if !self.to(fine * (0..k).fold(1.0, |f, _| f * 1.6), reach, left, enough, &mut next) {
                break;
            }
            best = next;
        }
        (best, false)
    }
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

    /// How much it bends at `p`, a corner that faces `own`: out and in.
    fn bend(&self, p: D3, own: D3, seen: &mut Vec<(D3, f64, D3)>) -> [f32; 2] {
        seen.clear();
        self.around(p, seen);
        if seen.iter().all(|s| dot(s.2, own) > 0.9999) {
            return [0.0; 2];
        }
        // The way the whole place faces, so that both sides of an edge agree.
        let faces = seen.iter().fold([0.0; 3], |a, (_, w, n)| add(a, mul(*n, w * (0.2 + dot(*n, own)).clamp(0.0, 1.0))));
        let (n, mut out, mut into) = (unit(faces), 0.0, 0.0);
        // Whether anything falls away here, and rises: elsewhere the triangles may be too coarse to tell.
        let mut bends = [0.0; 2];
        for (q, w, o) in seen {
            let (h, side) = (dot(*q, n), dot(*q, own));
            if dot(*o, own) < BENDS && side.abs() > 0.01 {
                bends[(side > 0.0) as usize] = 1.0;
            }
            if h < 0.0 { out -= h * *w * (1.0 + dot(n, *o)) / 2.0 } else { into += h * *w }
        }
        // A small rest is the triangles', not the form's.
        [bends[0] * out / SQUARE, bends[1] * into / GROOVE].map(|v| ((v - 0.02) / 0.98).clamp(0.0, 1.0) as f32)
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
