//! What detail steps work on: a finished piece with its looks settled. It is a `Body` whose facets each have a triangle
//! of their own in the `Source`, so it goes back into the model as a shape like any other.

use crate::fast::FastMap;
use crate::math::*;
use crate::mesh::{Around, lay};
use crate::model::{Leaf, Shaped};
use std::rc::Rc;
use crate::recipe::{Map, Uv};
use crate::shapes::Source;
use crate::solid::Body;
use crate::solid::FLIPPED;

/// What the steps inside have said about a facet, so that the ones around it don't.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Style {
    /// Into `Model::parts`.
    pub part: Option<u32>,
    /// Its UVs and its smoothness are settled.
    pub uv: bool,
    pub crease: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Surface {
    pub body: Body,
    pub source: Source,
    pub styles: Vec<Style>,
    /// Why it can't be cut.
    pub open: Option<&'static str>,
}

/// A facet's looks at one point.
#[derive(Clone, Copy, Debug, Default)]
pub struct Corner {
    pub at: D3,
    pub normal: D3,
    pub uv: D2,
}

/// The leaves and shapes a surface number leads to.
#[derive(Clone, Copy)]
pub struct Looks<'a> {
    pub leaves: &'a [Leaf],
    pub shapes: &'a [Rc<Shaped>],
    pub faces: &'a FastMap<usize, Vec<(u8, u32)>>,
}

impl<'a> Looks<'a> {
    /// The leaf a surface belongs to, and which of its facets it is.
    pub fn leaf_of(&self, surface: u32) -> (usize, u32) {
        let l = self.leaves.partition_point(|l| l.base <= surface) - 1;
        (l, surface - self.leaves[l].base)
    }

    fn style(&self, leaf: &Leaf, face: u16) -> Style {
        self.shapes[leaf.shape].styles.get(face as usize).copied().unwrap_or_default()
    }

    pub fn part(&self, leaf: &Leaf, face: u16) -> Option<u32> {
        if leaf.look.all[0] {
            return leaf.look.part;
        }
        let named = if self.shapes[leaf.shape].styles.is_empty() {
            self.faces.get(&leaf.step).and_then(|f| f.iter().find(|f| f.0 as u16 == face)).map(|f| f.1)
        } else {
            self.style(leaf, face).part
        };
        named.or(leaf.look.part)
    }

    /// If it is laid out by projection.
    pub fn uv(&self, leaf: &Leaf, face: u16) -> Option<(Uv, Affine)> {
        leaf.look.uv.filter(|u| u.0.map != Map::Shape && (leaf.look.all[1] || !self.style(leaf, face).uv))
    }

    pub fn crease(&self, leaf: &Leaf, face: u16) -> Option<f64> {
        leaf.look.crease.filter(|_| leaf.look.all[2] || !self.style(leaf, face).crease)
    }

    fn settled(&self, leaf: &Leaf, face: u16) -> Style {
        let own = self.style(leaf, face);
        Style { part: self.part(leaf, face), uv: own.uv || leaf.look.uv.is_some(), crease: own.crease || leaf.look.crease.is_some() }
    }
}

impl Surface {
    /// Of triangles that name their facets, with everything said about their looks put into the facets.
    pub fn bake(looks: &Looks, points: Vec<D3>, tris: Vec<[u32; 3]>, surface: &[u32]) -> Surface {
        let mut out = Surface::default();
        let face_of = |s: u32| {
            let (l, f) = looks.leaf_of(s & !FLIPPED);
            (&looks.leaves[l], f as usize, looks.shapes[looks.leaves[l].shape].body())
        };
        let creased = surface.iter().any(|s| {
            let (leaf, f, body) = face_of(*s);
            looks.crease(leaf, body.faces[f]).is_some()
        });
        let around = creased.then(|| Around::of(looks, &points, &tris, surface));
        let mut made: FastMap<u32, u32> = FastMap::default();
        for (t, tri) in tris.iter().enumerate() {
            let (leaf, f, body) = face_of(surface[t]);
            let face = body.faces[f];
            let uv = looks.uv(leaf, face).map(|(u, a)| (u, a.inverse(), a.inverse().normals()));
            let crease = looks.crease(leaf, face);
            // Neither runs evenly over a whole facet.
            let alone = crease.is_some() || uv.is_some_and(|u| u.0.map == Map::Cylinder);
            if !alone && let Some(f) = made.get(&surface[t]) {
                out.body.facets.push(*f);
                continue;
            }
            let shape = &looks.shapes[leaf.shape];
            let out_way = if surface[t] & FLIPPED != 0 { -1.0 } else { 1.0 };
            let normals = leaf.place.normals();
            let plane = mul(unit(normals.dir(body.normals[f])), out_way);
            let at = if alone {
                tri.map(|v| points[v as usize])
            } else {
                shape.source.corners(body.refs[f]).map(|v| leaf.place.point(shape.source.positions[v as usize]))
            };
            let laid = uv.as_ref().map(|u| lay(u, at, plane));
            let back = leaf.place.inverse();
            let corners = std::array::from_fn(|k| {
                let (n, own) = if alone {
                    shape.source.normal_and_uv(body, f, back.point(at[k]))
                } else {
                    let c = shape.source.corners(body.refs[f])[k] as usize;
                    (shape.source.normals[c], shape.source.uvs[c])
                };
                let mut n = mul(unit(normals.dir(n)), out_way);
                if let (Some(a), Some(c)) = (&around, crease) {
                    n = a.normal(tri[k], t, cos_deg(c)).unwrap_or(n);
                }
                Corner { at: at[k], normal: n, uv: laid.map_or(own, |l| l[k]) }
            });
            let style = out.style(looks.settled(leaf, face));
            let id = out.facet(corners, plane, style, alone || body.lone[f]);
            if !alone {
                made.insert(surface[t], id);
            }
            out.body.facets.push(id);
        }
        (out.body.points, out.body.tris) = (points, tris);
        out
    }

    pub fn style(&mut self, s: Style) -> u16 {
        // Few, and mostly the last one again.
        let at = self.styles.iter().rposition(|o| *o == s).unwrap_or_else(|| {
            self.styles.push(s);
            self.styles.len() - 1
        });
        at as u16
    }

    pub fn facet(&mut self, corners: [Corner; 3], plane: D3, style: u16, lone: bool) -> u32 {
        for c in corners {
            self.source.indices.push(self.source.positions.len() as u32);
            self.source.positions.push(c.at);
            self.source.normals.push(c.normal);
            self.source.uvs.push(c.uv);
        }
        self.add_facet(plane, style, lone)
    }

    /// The last three indices are its triangle.
    pub fn add_facet(&mut self, plane: D3, style: u16, lone: bool) -> u32 {
        let id = self.body.refs.len() as u32;
        self.body.refs.push(id);
        self.body.normals.push(plane);
        self.body.faces.push(style);
        self.body.lone.push(lone);
        id
    }

    pub fn style_of(&self, facet: u32) -> Style {
        self.styles[self.body.faces[facet as usize] as usize]
    }

    pub fn plane(&self, t: usize) -> D3 {
        self.body.normals[self.body.facets[t] as usize]
    }

    /// The looks of triangle `t`'s facet at `p`, with a normal of length one.
    pub fn look(&self, t: usize, p: D3) -> Corner {
        let f = self.body.facets[t] as usize;
        let (n, uv) = self.source.normal_and_uv(&self.body, f, p);
        let n = unit(n);
        Corner { at: p, normal: if n == [0.0; 3] { self.body.normals[f] } else { n }, uv }
    }

    pub fn corners(&self, t: usize) -> [D3; 3] {
        self.body.tris[t].map(|v| self.body.points[v as usize])
    }

    /// The same facets on other triangles, without the facets nothing uses any more.
    pub fn with(&self, points: Vec<D3>, tris: Vec<[u32; 3]>, facets: Vec<u32>) -> Surface {
        let mut out = Surface { styles: self.styles.clone(), open: self.open, ..Default::default() };
        let mut ids = vec![u32::MAX; self.body.refs.len()];
        out.body.facets = facets
            .into_iter()
            .map(|f| {
                let i = f as usize;
                if ids[i] == u32::MAX {
                    let c = self.source.corners(f).map(|v| v as usize);
                    let corners = c.map(|c| Corner { at: self.source.positions[c], normal: self.source.normals[c], uv: self.source.uvs[c] });
                    ids[i] = out.facet(corners, self.body.normals[i], self.body.faces[i], self.body.lone[i]);
                }
                ids[i]
            })
            .collect();
        (out.body.points, out.body.tris) = (points, tris);
        out
    }

    /// Every triangle a facet of its own, from what each of its corners looks like.
    pub fn of_corners(points: Vec<D3>, tris: Vec<[u32; 3]>, corners: Vec<Corner>, ids: Vec<[u32; 3]>, style: &[u16], styles: Vec<Style>) -> Surface {
        let mut out = Surface { styles, ..Default::default() };
        out.source.positions = corners.iter().map(|c| c.at).collect();
        out.source.normals = corners.iter().map(|c| c.normal).collect();
        out.source.uvs = corners.iter().map(|c| c.uv).collect();
        for (t, tri) in tris.iter().enumerate() {
            let [a, b, c] = tri.map(|v| points[v as usize]);
            out.source.indices.extend(ids[t]);
            let plane = unit(cross(sub(b, a), sub(c, a)));
            let f = out.add_facet(plane, style[t], true);
            out.body.facets.push(f);
            for i in ids[t] {
                let n = &mut out.source.normals[i as usize];
                *n = unit_or(*n, plane);
            }
        }
        (out.body.points, out.body.tris) = (points, tris);
        out
    }

    /// Mirrored if `place` is.
    pub fn through(mut self, place: &Affine) -> Surface {
        if *place == Affine::HOME {
            return self;
        }
        let normals = place.normals();
        self.body.points.iter_mut().chain(&mut self.source.positions).for_each(|p| *p = place.point(*p));
        self.body.normals.iter_mut().chain(&mut self.source.normals).for_each(|n| *n = unit(normals.dir(*n)));
        if place.det() < 0.0 {
            self.body.tris.iter_mut().for_each(|t| t.swap(1, 2));
        }
        self
    }
}

/// Numbers corners so that ones that look the same are one: by point, then by normal and UV.
pub struct Corners {
    last: Vec<u32>,
    before: Vec<u32>,
    pub list: Vec<Corner>,
}

impl Corners {
    pub fn new(points: usize) -> Corners {
        Corners { last: vec![u32::MAX; points], before: Vec::new(), list: Vec::new() }
    }

    pub fn id(&mut self, point: u32, c: Corner) -> u32 {
        let mut at = self.last[point as usize];
        while at != u32::MAX {
            let o = &self.list[at as usize];
            if (0..3).all(|i| (o.normal[i] - c.normal[i]).abs() < 1e-4) && (0..2).all(|i| (o.uv[i] - c.uv[i]).abs() <= 1e-5 * (1.0 + c.uv[i].abs())) {
                return at;
            }
            at = self.before[at as usize];
        }
        let id = self.list.len() as u32;
        self.list.push(c);
        self.before.push(self.last[point as usize]);
        self.last[point as usize] = id;
        id
    }
}
