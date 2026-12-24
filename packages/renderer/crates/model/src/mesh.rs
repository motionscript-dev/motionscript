//! What the renderer draws. Normals and UVs are worked out here, after every cut, from the facet each triangle's
//! surface number names.

use crate::fast::{FastMap, Fnv};
use crate::math::*;
use crate::detail::surface::Looks;
use crate::model::{Leaf, Model, Piece, Shaped};
use crate::recipe::{Map, Uv};
#[cfg(feature = "boolean")]
use crate::{Issue, Recipe};
use crate::solid::FLIPPED;

/// A run of indices in one part.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Group {
    pub start: u32,
    pub count: u32,
    /// Into `Mesh::parts`.
    pub part: u32,
}

#[derive(Clone, Default, Debug)]
pub struct Mesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    pub indices: Vec<u32>,
    /// One per part, in order.
    pub groups: Vec<Group>,
    /// Surfaces no step gives a part come last, under an empty name.
    pub parts: Vec<String>,
    /// Per vertex how sharply the surface bends out and in there, each from 0 to 1. Empty unless the recipe asks.
    pub wear: Vec<[f32; 2]>,
    /// The same vertices with ever fewer triangles, if the recipe asks.
    pub levels: Vec<Level>,
}

#[derive(Clone, Default, Debug)]
pub struct Level {
    pub indices: Vec<u32>,
    /// As the mesh's own, but a part may have nothing left.
    pub groups: Vec<Group>,
    /// How far the surface has moved, at most.
    pub error: f32,
}

impl Mesh {
    pub fn hash(&self) -> u128 {
        let mut h = Fnv::default();
        // Zero has one sign.
        let mut put = |v: &f32| h.word((v + 0.0).to_bits());
        self.positions.iter().chain(&self.normals).flatten().for_each(&mut put);
        self.uvs.iter().chain(&self.wear).flatten().for_each(&mut put);
        self.levels.iter().for_each(|l| put(&l.error));
        self.levels.iter().flat_map(|l| &l.indices).for_each(|v| h.word(*v));
        self.indices.iter().for_each(|v| h.word(*v));
        self.groups.iter().chain(self.levels.iter().flat_map(|l| &l.groups)).for_each(|g| [g.start, g.count, g.part].iter().for_each(|v| h.word(*v)));
        self.parts.iter().for_each(|p| h.text(p));
        h.0
    }
}

/// What the recipe wants to know about the finished mesh, and what there is to say about that.
#[cfg(feature = "boolean")]
pub fn finish(m: &mut Mesh, recipe: &Recipe, limits: &mut crate::boolean::Limits) -> Result<Option<Issue>, Issue> {
    use crate::detail::wear::{OWN, levels, wear};
    let tris = m.indices.len() as u64 / 3;
    let too_much =
        |field: &str| Issue { step: None, message: recipe.advise(None, format!("`{field}` is too much for {tris} triangles, counting the steps before it; use fewer `segments` or a larger `detail`")) };
    limits.work = if recipe.wear.is_some() { limits.work.max(OWN) } else { limits.work };
    let mut take = |field: &str, asked: bool, work: u64, room: u64| {
        if !asked || limits.take(tris, work, room) {
            return Ok(());
        }
        Err(too_much(field))
    };
    take("wear", recipe.wear.is_some(), 110, 500)?;
    take("levels", !recipe.levels.is_empty(), 650, 930)?;
    let full = match recipe.wear {
        Some(r) if !m.indices.is_empty() => wear(m, r, limits),
        _ => true,
    };
    if !recipe.levels.is_empty() && !m.indices.is_empty() {
        levels(m, &recipe.levels);
    }
    Ok((!full).then(|| Issue { step: None, message: "`wear` is coarser than it could be, as this has many edges or triangles for so small a radius; a larger one is finer".into() }))
}

struct Writer<'a> {
    looks: Looks<'a>,
    out: Mesh,
    /// Per part, its triangles. The last is for surfaces without one.
    tris: Vec<Vec<u32>>,
}

/// A leaf with what it takes to look a point up in it.
struct Place<'a> {
    leaf: &'a Leaf,
    back: Affine,
    normals: Affine,
    uv: Option<(Uv, Affine, Affine)>,
}

impl<'a> Place<'a> {
    fn of(leaf: &'a Leaf) -> Place<'a> {
        let uv = leaf.look.uv.filter(|u| u.0.map != Map::Shape).map(|(u, a)| (u, a.inverse(), a.inverse().normals()));
        Place { leaf, back: leaf.place.inverse(), normals: leaf.place.normals(), uv }
    }
}

pub fn mesh(model: &Model) -> Mesh {
    let mut w = Writer { looks: model.looks(), out: Mesh::default(), tris: vec![Vec::new(); model.parts.len() + 1] };
    let mut places: FastMap<usize, Place> = FastMap::default();
    for p in &model.pieces {
        match p {
            Piece::Whole(l) => {
                let leaf = &model.leaves[*l];
                let shape = &model.shapes[leaf.shape];
                let look = &leaf.look;
                let asked = look.crease.is_some() || look.uv.is_some_and(|u| u.0.map != Map::Shape);
                if asked && (!shape.settled() || look.all[1] || look.all[2]) {
                    let body = shape.body();
                    let points: Vec<D3> = body.points.iter().map(|p| leaf.place.point(*p)).collect();
                    let turned = leaf.place.det() < 0.0;
                    let tris: Vec<[u32; 3]> = body.tris.iter().map(|&[a, b, c]| if turned { [a, c, b] } else { [a, b, c] }).collect();
                    let surface: Vec<u32> = body.facets.iter().map(|f| f + leaf.base).collect();
                    w.cut(&points, &tris, &surface, &mut places);
                } else {
                    w.whole(leaf);
                }
            }
            Piece::Cut(s) => {
                let points: Vec<D3> = s.solid.verts.iter().map(|v| s.place.point(v.map(|v| v as f64 * model.unit))).collect();
                w.cut(&points, &s.solid.tris, &s.solid.surface, &mut places);
            }
        }
    }
    let mut out = w.out;
    for (i, tris) in w.tris.iter().enumerate().filter(|t| !t.1.is_empty()) {
        out.groups.push(Group { start: out.indices.len() as u32, count: tris.len() as u32, part: out.parts.len() as u32 });
        out.parts.push(model.parts.get(i).cloned().unwrap_or_default());
        out.indices.extend_from_slice(tris);
    }
    out
}

fn small<const N: usize>(v: [f64; N]) -> [f32; N] {
    v.map(|v| v as f32)
}

impl<'a> Writer<'a> {
    fn part_of(&self, leaf: &Leaf, face: u16) -> usize {
        self.looks.part(leaf, face).map_or(self.tris.len() - 1, |p| p as usize)
    }

    /// A shape as it is.
    fn whole(&mut self, leaf: &Leaf) {
        let shape: &Shaped = &self.looks.shapes[leaf.shape];
        let s = shape.drawn();
        let base = self.out.positions.len() as u32;
        if leaf.place == Affine::HOME {
            self.out.positions.extend(s.positions.iter().map(|p| small(*p)));
            self.out.normals.extend(s.normals.iter().map(|n| small(*n)));
        } else {
            let normals = leaf.place.normals();
            self.out.positions.extend(s.positions.iter().map(|p| small(leaf.place.point(*p))));
            self.out.normals.extend(s.normals.iter().map(|n| small(unit(normals.dir(*n)))));
        }
        self.out.uvs.extend(s.uvs.iter().map(|u| small(*u)));
        let turned = leaf.place.det() < 0.0;
        for (i, (from, face)) in s.faces.iter().enumerate() {
            let to = s.faces.get(i + 1).map_or(s.indices.len(), |f| f.0 as usize * 3);
            let part = self.part_of(leaf, *face);
            let tris = s.indices[*from as usize * 3..to].chunks_exact(3);
            self.tris[part].extend(tris.flat_map(|t| if turned { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] }).map(|i| i + base));
        }
    }

    /// Triangles that name their facets.
    fn cut(&mut self, points: &[D3], tris: &[[u32; 3]], surface: &[u32], places: &mut FastMap<usize, Place<'a>>) {
        let looks = self.looks;
        const NONE: u32 = u32::MAX;
        // Per point, the last corner made for it, and per corner the one before.
        let mut last = vec![NONE; points.len()];
        let first = self.out.positions.len() as u32;
        let mut before: Vec<u32> = Vec::new();
        let creased = surface.iter().any(|s| looks.leaves[looks.leaf_of(s & !FLIPPED).0].look.crease.is_some());
        let around = creased.then(|| Around::of(&looks, points, tris, surface));
        let mut at = (0, 1, 0);
        for (t, tri) in tris.iter().enumerate() {
            let s = surface[t] & !FLIPPED;
            if s < at.0 || s >= at.1 {
                let l = looks.leaf_of(s).0;
                at = (looks.leaves[l].base, looks.leaves.get(l + 1).map_or(NONE, |n| n.base), l);
            }
            let (leaf, facet) = (at.2, (s - at.0) as usize);
            let place = places.entry(leaf).or_insert_with(|| Place::of(&looks.leaves[leaf]));
            let shape = &looks.shapes[place.leaf.shape];
            let body = shape.body();
            let out_way = if surface[t] & FLIPPED != 0 { -1.0 } else { 1.0 };
            let part = self.part_of(place.leaf, body.faces[facet]);
            let laid = place.uv.as_ref().filter(|_| looks.uv(place.leaf, body.faces[facet]).is_some()).map(|u| lay(u, tri.map(|v| points[v as usize]), mul(place.normals.dir(body.normals[facet]), out_way)));
            let crease = around.as_ref().and_then(|a| Some((a, looks.crease(place.leaf, body.faces[facet])?)));
            for (k, &v) in tri.iter().enumerate() {
                let p = points[v as usize];
                let (mut n, uv) = shape.source.normal_and_uv(body, facet, place.back.point(p));
                n = mul(unit_or(place.normals.dir(n), unit(place.normals.dir(body.normals[facet]))), out_way);
                if let Some((a, c)) = crease {
                    n = a.normal(v, t, cos_deg(c)).unwrap_or(n);
                }
                let (n, uv) = (small(n), small(laid.map_or(uv, |l| l[k])));
                let mut c = last[v as usize];
                while c != NONE {
                    let (m, w) = (self.out.normals[c as usize], self.out.uvs[c as usize]);
                    if (0..3).all(|i| (m[i] - n[i]).abs() < 1e-4) && (0..2).all(|i| (w[i] - uv[i]).abs() <= 1e-5 * (1.0 + uv[i].abs())) {
                        break;
                    }
                    c = before[(c - first) as usize];
                }
                if c == NONE {
                    c = self.out.positions.len() as u32;
                    self.out.positions.push(small(p));
                    self.out.normals.push(n);
                    self.out.uvs.push(uv);
                    before.push(last[v as usize]);
                    last[v as usize] = c;
                }
                self.tris[part].push(c);
            }
        }
    }
}

/// A triangle's UVs by projection. The normal picks the side, so one flat face is laid out in one way.
pub fn lay((uv, back, normals): &(Uv, Affine, Affine), p: [D3; 3], n: D3) -> [D2; 3] {
    let p = p.map(|p| back.point(p));
    let n = unit(normals.dir(n));
    // Seen from outside, upright, and not mirrored.
    let side = |axis: usize, p: D3| match (axis, n[axis] >= 0.0) {
        (0, true) => [-p[2], p[1]],
        (0, false) => [p[2], p[1]],
        (1, true) => [p[0], -p[2]],
        (1, false) => [p[0], p[2]],
        (_, true) => [p[0], p[1]],
        (_, false) => [-p[0], p[1]],
    };
    let over = |p: D2| [p[0] / uv.size[0], p[1] / uv.size[1]];
    let a = n.map(f64::abs);
    match uv.map {
        Map::Cylinder if a[uv.axis] < 0.7 => {
            let (i, j) = ((uv.axis + 1) % 3, (uv.axis + 2) % 3);
            let angle = p.map(|p| atan2(p[j], p[i]) / TAU);
            // Corners past the seam count on, so no triangle runs back over the whole picture.
            let u = angle.map(|a| if a - angle[0] > 0.5 { a - 1.0 } else if a - angle[0] < -0.5 { a + 1.0 } else { a });
            // On the axis there is no angle: go by the others'.
            let on_axis = p.map(|p| p[i].abs() + p[j].abs() < 1e-9);
            std::array::from_fn(|k| {
                let u = if on_axis[k] { (u[(k + 1) % 3] + u[(k + 2) % 3]) / 2.0 } else { u[k] };
                over([u, p[k][uv.axis]])
            })
        }
        Map::Plane | Map::Cylinder => p.map(|p| over(side(uv.axis, p))),
        _ => {
            // A little in favour of x and z, so that a face at 45 degrees doesn't flicker between sides.
            let axis = if a[1] > a[0] * 1.001 && a[1] > a[2] * 1.001 { 1 } else if a[0] > a[2] * 1.001 { 0 } else { 2 };
            p.map(|p| over(side(axis, p)))
        }
    }
}

/// The triangles around each corner, for normals by angle. Their planes come from the uncut shapes: a triangle a cut
/// left behind can be too small to have a trustworthy one.
pub struct Around {
    normals: Vec<D3>,
    areas: Vec<f64>,
    start: Vec<u32>,
    tris: Vec<u32>,
}

impl Around {
    pub fn of(looks: &Looks, points: &[D3], tris: &[[u32; 3]], surface: &[u32]) -> Around {
        let mut turned: FastMap<usize, Affine> = FastMap::default();
        let normals = surface
            .iter()
            .map(|s| {
                let (l, f) = looks.leaf_of(s & !FLIPPED);
                let leaf = &looks.leaves[l];
                let n = turned.entry(l).or_insert_with(|| leaf.place.normals()).dir(looks.shapes[leaf.shape].body().normals[f as usize]);
                mul(unit(n), if s & FLIPPED != 0 { -1.0 } else { 1.0 })
            })
            .collect();
        let areas = tris
            .iter()
            .map(|t| t.map(|v| points[v as usize]))
            .map(|[a, b, c]| len(cross(sub(b, a), sub(c, a))))
            .collect();
        let mut start = vec![0u32; points.len() + 1];
        tris.iter().flatten().for_each(|v| start[*v as usize + 1] += 1);
        (0..points.len()).for_each(|i| start[i + 1] += start[i]);
        let mut at = start.clone();
        let mut around = vec![0; tris.len() * 3];
        for (t, tri) in tris.iter().enumerate() {
            for &v in tri {
                around[at[v as usize] as usize] = t as u32;
                at[v as usize] += 1;
            }
        }
        Around { normals, areas, start, tris: around }
    }

    pub fn normal(&self, v: u32, t: usize, crease: f64) -> Option<D3> {
        let own = self.normals[t];
        let mut sum = [0.0; 3];
        for &o in &self.tris[self.start[v as usize] as usize..self.start[v as usize + 1] as usize] {
            let n = self.normals[o as usize];
            if dot(n, own) >= crease - 1e-9 {
                sum = add(sum, mul(n, self.areas[o as usize]));
            }
        }
        (len(sum) > 0.0).then(|| unit(sum))
    }
}
