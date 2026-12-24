//! Every shape is one generator that writes a `Source`: today's vertices, normals and UVs. A shape nothing cuts is
//! drawn from that. A shape that is cut is welded into a `Body` first, and what the cut leaves of it looks its normals
//! and UVs up in the `Source` again, so both look alike.

#[cfg(feature = "boolean")]
mod carried;
pub mod curve;
pub mod outline;
mod primitives;
mod skin;
mod tangle;

use crate::fast::FastMap;
use crate::math::*;
use curve::{divided, through};
pub use outline::Outline;
pub use skin::{Bevel, Section};

/// Names of the faces a shape can have, by their number in `Source::faces`.
pub const FACES: [&str; 14] = ["side", "top", "bottom", "front", "back", "left", "right", "start", "end", "round", "bevel", "inset", "inside", "rim"];
pub(crate) mod face {
    pub const SIDE: u8 = 0;
    pub const TOP: u8 = 1;
    pub const BOTTOM: u8 = 2;
    pub const FRONT: u8 = 3;
    pub const BACK: u8 = 4;
    pub const LEFT: u8 = 5;
    pub const RIGHT: u8 = 6;
    pub const START: u8 = 7;
    pub const END: u8 = 8;
    pub const ROUND: u8 = 9;
    // Those that detail steps make.
    #[cfg(feature = "boolean")]
    pub use details::*;
    #[cfg(feature = "boolean")]
    mod details {
        pub const BEVEL: u8 = 10;
        pub const INSET: u8 = 11;
        pub const INSIDE: u8 = 12;
        pub const RIM: u8 = 13;
    }
}

/// Part of a revolution, in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Turn {
    pub start: f64,
    pub sweep: f64,
}

impl Turn {
    pub const FULL: Turn = Turn { start: 0.0, sweep: 360.0 };

    pub fn is_full(&self) -> bool {
        self.sweep.abs() >= 360.0
    }

    fn rad(&self) -> (f64, f64) {
        (self.start * (PI / 180.0), if self.is_full() { TAU * self.sweep.signum() } else { self.sweep * (PI / 180.0) })
    }
}

/// Lengths are in the recipe's units, angles in degrees. `capped` closes what the shape leaves open: a cylinder's
/// ends, a tube's, and the two sides of a partial turn.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    Box { size: D3, corner_radius: f64, segments: [u32; 3] },
    Sphere { radius: D3, segments: [u32; 2], turn: Turn, latitude: Turn, capped: bool },
    Cylinder { top: f64, bottom: f64, height: f64, segments: [u32; 2], turn: Turn, capped: bool },
    Torus { radius: f64, thickness: f64, segments: [u32; 2], turn: Turn, capped: bool },
    TorusKnot { radius: f64, thickness: f64, segments: [u32; 2], windings: [f64; 2] },
    Capsule { radius: f64, height: f64, segments: [u32; 2] },
    /// 0 tetrahedron, 1 octahedron, 2 icosahedron, 3 dodecahedron.
    Polyhedron { shape: u32, radius: f64, detail: u32 },
    Plane { size: D2, segments: [u32; 2] },
    Circle { radius: f64, segments: u32, turn: Turn },
    Ring { radius: f64, inner: f64, segments: [u32; 2], turn: Turn },
    /// `points` are radius and height.
    /// `steps` are for every stretch between two points, `segments` go around.
    Lathe { points: Vec<D2>, smooth: bool, steps: u32, segments: u32, turn: Turn, capped: bool },
    /// `segments` along all of it and around, `even` in length as today's tube, or else from point to point.
    Tube { points: Vec<D3>, closed: bool, radius: f64, segments: [u32; 2], even: bool, capped: bool },
    Extrude { outline: Vec<Outline>, depth: f64, bevel: Option<Bevel> },
    /// Here and in a loft `segments` are for every stretch between two points.
    Sweep { outline: Vec<Outline>, path: Vec<D3>, smooth: bool, closed: bool, segments: u32, twist: f64, end_scale: f64, upright: bool, capped: bool },
    Loft { sections: Vec<Section>, smooth: bool, segments: u32, capped: bool },
}

impl Shape {
    /// The error says what to change.
    pub fn source(&self) -> Result<Source, String> {
        use primitives as p;
        Ok(match self {
            Shape::Box { size, corner_radius, segments } if *corner_radius > 0.0 => p::rounded_box(*size, *corner_radius, *segments),
            Shape::Box { size, segments, .. } => p::cuboid(*size, *segments),
            Shape::Sphere { radius, segments, turn, latitude, capped } => p::sphere(*radius, *segments, *turn, *latitude, *capped)?,
            Shape::Cylinder { top, bottom, height, segments, turn, capped } => p::cylinder(*top, *bottom, *height, *segments, *turn, *capped)?,
            Shape::Torus { radius, thickness, segments, turn, capped } => p::torus(*radius, *thickness, *segments, *turn, *capped)?,
            Shape::TorusKnot { radius, thickness, segments, windings } => p::torus_knot(*radius, *thickness, *segments, *windings),
            Shape::Capsule { radius, height, segments } => p::capsule(*radius, *height, *segments),
            Shape::Polyhedron { shape, radius, detail } => p::polyhedron(*shape, *radius, *detail),
            Shape::Plane { size, segments } => p::plane(*size, *segments),
            Shape::Circle { radius, segments, turn } => p::circle(*radius, *segments, *turn),
            Shape::Ring { radius, inner, segments, turn } => p::ring(*inner, *radius, *segments, *turn),
            Shape::Lathe { points, smooth, steps, segments, turn, capped } => {
                let points = if *smooth { through(points, false, *steps).into_iter().map(|p| [p[0].max(0.0), p[1]]).collect() } else { divided(points, *steps) };
                p::lathe(&points, *segments, *turn, *capped)?
            }
            Shape::Tube { points, closed, radius, segments, even, capped } => p::tube(points, *closed, *radius, *segments, *even, *capped),
            Shape::Extrude { outline, depth, bevel } => skin::extrude(outline, *depth, *bevel)?,
            #[cfg(feature = "boolean")]
            Shape::Sweep { .. } => carried::sweep(self)?,
            #[cfg(feature = "boolean")]
            Shape::Loft { sections, smooth, segments, capped } => carried::loft(sections, *smooth, *segments, *capped)?,
            #[cfg(not(feature = "boolean"))]
            Shape::Sweep { .. } | Shape::Loft { .. } => return Err("this build has no sweeps and lofts".into()),
        })
    }

    /// How many it will have at most, known before any are made.
    pub fn triangles(&self) -> u64 {
        let grid = |a: u32, b: u32| a as u64 * b as u64 * 2;
        let corners = |o: &[Outline]| o.iter().map(|o| o.corners()).sum::<u64>();
        match self {
            Shape::Box { segments: [x, y, z], corner_radius, .. } => {
                let round = if *corner_radius > 0.0 { 128 * (*x as u64 + *y as u64 + *z as u64) + 8 * 512 } else { 0 };
                2 * (grid(*x, *y) + grid(*y, *z) + grid(*z, *x)) + round
            }
            Shape::Sphere { segments: [a, b], .. } | Shape::Cylinder { segments: [a, b], .. } | Shape::Torus { segments: [a, b], .. } => grid(*a, *b + 2) + 4 * *b as u64,
            Shape::TorusKnot { segments: [a, b], .. } | Shape::Plane { segments: [a, b], .. } | Shape::Ring { segments: [a, b], .. } | Shape::Tube { segments: [a, b], .. } => grid(*a, *b + 1),
            Shape::Capsule { segments: [a, b], .. } => grid(*a, 2 * *b + 1),
            Shape::Polyhedron { detail, .. } => 36 * (*detail as u64 + 1) * (*detail as u64 + 1),
            Shape::Circle { segments, .. } => *segments as u64,
            Shape::Lathe { points, steps, segments, .. } => (*segments as u64 + 1) * 2 * (points.len() as u64 * *steps as u64 + 2),
            Shape::Extrude { outline, bevel, .. } => corners(outline) * (4 + 4 * bevel.map_or(0, |b| b.segments as u64)),
            Shape::Sweep { outline, path, segments, .. } => corners(outline) * 2 * (2 + path.len() as u64 * *segments as u64),
            Shape::Loft { sections, segments, .. } => {
                let rows = sections.len() as u64 * *segments as u64;
                sections.iter().map(|s| s.outline.corners() + 1).sum::<u64>() * 2 * (rows + 1)
            }
        }
    }

    /// Which of `FACES` it has, found on a coarse one.
    pub fn faces(&self) -> Vec<u8> {
        let mut s = self.clone();
        let circle = |o: &Outline| Outline::Circle { radius: if o.is_nothing() { [0.0; 2] } else { [1.0; 2] }, segments: 3 };
        match &mut s {
            Shape::Box { segments, .. } => *segments = [1; 3],
            Shape::Sphere { segments, .. } => *segments = [3, 2],
            Shape::Cylinder { segments, .. } | Shape::Ring { segments, .. } => *segments = [3, 1],
            Shape::Torus { segments, .. } | Shape::TorusKnot { segments, .. } | Shape::Tube { segments, .. } => *segments = [3, 3],
            Shape::Capsule { segments, .. } => *segments = [3, 1],
            Shape::Polyhedron { detail, .. } => *detail = 0,
            Shape::Plane { segments, .. } => *segments = [1; 2],
            Shape::Circle { segments, .. } => *segments = 3,
            Shape::Lathe { steps, segments, .. } => (*steps, *segments) = (1, 3),
            Shape::Extrude { outline, .. } => *outline = vec![circle(&outline[0])],
            Shape::Sweep { outline, segments, .. } => (*outline, *segments) = (vec![circle(&outline[0])], 1),
            Shape::Loft { sections, segments, .. } => {
                sections.iter_mut().for_each(|s| s.outline = circle(&s.outline));
                *segments = 1;
            }
        }
        // One that can't be made says why when it is.
        let mut has = s.source().map_or((0..FACES.len() as u8).collect(), |s| s.faces.iter().map(|f| f.1 as u8).collect::<Vec<_>>());
        has.dedup();
        has
    }

    /// Whether one of its sizes is 0, so that there is nothing to make.
    pub fn is_nothing(&self) -> bool {
        let none = |sizes: &[f64]| sizes.contains(&0.0);
        match self {
            Shape::Box { size, .. } => none(size),
            Shape::Sphere { radius, turn, latitude, .. } => none(radius) || none(&[turn.sweep, latitude.sweep]) || latitude.start >= 180.0,
            Shape::Cylinder { top, bottom, height, turn, .. } => none(&[top + bottom, *height, turn.sweep]),
            Shape::Torus { radius, thickness, turn, .. } => none(&[*radius, *thickness, turn.sweep]),
            Shape::TorusKnot { radius, thickness, .. } => none(&[*radius, *thickness]),
            Shape::Capsule { radius, .. } | Shape::Polyhedron { radius, .. } | Shape::Tube { radius, .. } => none(&[*radius]),
            Shape::Plane { size, .. } => none(size),
            Shape::Circle { radius, turn, .. } => none(&[*radius, turn.sweep]),
            Shape::Ring { radius, inner, turn, .. } => none(&[*radius, turn.sweep]) || inner >= radius,
            Shape::Lathe { turn, .. } => none(&[turn.sweep]),
            Shape::Extrude { outline, depth, .. } => none(&[*depth]) || outline.iter().all(|o| o.is_nothing()),
            Shape::Sweep { outline, .. } => outline.iter().all(|o| o.is_nothing()),
            Shape::Loft { sections, .. } => sections.iter().all(|s| s.outline.is_nothing()),
        }
    }

    /// Why it can't be cut, if it can't.
    pub fn open(&self) -> Option<&'static str> {
        match self {
            Shape::Plane { .. } | Shape::Circle { .. } | Shape::Ring { .. } => Some("it is flat, so it has no inside; use a thin box or cylinder, or `solidify` it first"),
            Shape::Sphere { capped: false, .. }
            | Shape::Cylinder { capped: false, .. }
            | Shape::Torus { capped: false, .. }
            | Shape::Lathe { capped: false, .. }
            | Shape::Tube { capped: false, .. }
            | Shape::Sweep { capped: false, .. }
            | Shape::Loft { capped: false, .. } => Some("it is open, because `capped` is false; remove that"),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Source {
    pub positions: Vec<D3>,
    pub normals: Vec<D3>,
    pub uvs: Vec<D2>,
    pub indices: Vec<u32>,
    /// Runs of triangles: the first one, and the face's number in `FACES`.
    pub faces: Vec<(u32, u16)>,
}

impl Source {
    // Not inlined: there are a hundred calls.
    #[inline(never)]
    fn push(&mut self, p: D3, n: D3, uv: D2) -> u32 {
        self.positions.push(p);
        self.normals.push(n);
        self.uvs.push(uv);
        self.positions.len() as u32 - 1
    }

    #[inline(never)]
    fn tri(&mut self, a: u32, b: u32, c: u32) {
        self.indices.extend_from_slice(&[a, b, c]);
    }

    #[inline(never)]
    fn face(&mut self, f: u8) {
        let at = self.indices.len() as u32 / 3;
        if self.faces.last().is_none_or(|l| l.1 != f as u16) {
            self.faces.push((at, f as u16));
        }
    }

    /// A flat piece in one normal, wound to face `towards`.
    #[inline(never)]
    fn flat(&mut self, face: u8, points: &[D3], uvs: &[D2], tris: &[[u32; 3]], towards: D3) {
        self.face(face);
        let mut sum = [0.0; 3];
        for t in tris {
            let [a, b, c] = t.map(|i| points[i as usize]);
            sum = add(sum, cross(sub(b, a), sub(c, a)));
        }
        let turned = dot(sum, towards) < 0.0;
        let n = mul(unit(sum), if turned { -1.0 } else { 1.0 });
        let base = self.positions.len() as u32;
        points.iter().zip(uvs).for_each(|(p, uv)| _ = self.push(*p, n, *uv));
        for &[a, b, c] in tris {
            if turned { self.tri(base + a, base + c, base + b) } else { self.tri(base + a, base + b, base + c) }
        }
    }

    /// Faces the other way.
    fn turn_over(&mut self) {
        self.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        self.normals.iter_mut().for_each(|n| *n = mul(*n, -1.0));
    }

    pub fn corners(&self, t: u32) -> [u32; 3] {
        [0, 1, 2].map(|i| self.indices[t as usize * 3 + i])
    }

    pub fn face_of(&self, t: u32) -> u16 {
        self.faces[self.faces.partition_point(|f| f.0 <= t) - 1].1
    }

    /// Shared corners and flat facets, for cutting.
    pub fn body(&self) -> Body {
        let around = Bounds::of(&self.positions);
        let size = around.size().max(f64::MIN_POSITIVE);
        let eps = size * 1e-9;
        let ids = weld(&self.positions, around.lo, eps);
        let mut b = Body::default();
        let mut new_id = vec![u32::MAX; self.positions.len()];
        let mut area: Vec<f64> = Vec::new();
        for t in 0..self.indices.len() as u32 / 3 {
            let c = self.corners(t);
            let id = c.map(|v| ids[v as usize]);
            if id[0] == id[1] || id[1] == id[2] || id[2] == id[0] {
                continue;
            }
            let id = id.map(|v| {
                if new_id[v as usize] == u32::MAX {
                    new_id[v as usize] = b.points.len() as u32;
                    b.points.push(self.positions[v as usize]);
                }
                new_id[v as usize]
            });
            b.tris.push(id);
            let p = c.map(|v| self.positions[v as usize]);
            let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
            let size = len(n);
            let face = self.face_of(t);
            let joins = b.refs.last().is_some_and(|&r| {
                b.faces[b.faces.len() - 1] == face
                    && dot(n, b.normals[b.normals.len() - 1]) > 0.0
                    && c.iter().all(|&v| {
                        let v = v as usize;
                        let (off, at_n, at_uv) = self.look_up(r, self.positions[v], false);
                        let near = |a: f64, b: f64| (a - b).abs() < 1e-6 * (1.0 + b.abs());
                        off.abs() < eps * 10.0 && (0..3).all(|i| near(at_n[i], self.normals[v][i])) && (0..2).all(|i| near(at_uv[i], self.uvs[v][i]))
                    })
            });
            if !joins {
                b.refs.push(t);
                b.normals.push(unit(n));
                b.faces.push(face);
                b.lone.push(true);
                area.push(size);
            } else {
                *b.lone.last_mut().unwrap() = false;
            }
            if let Some(a) = area.last_mut().filter(|a| **a < size) {
                *a = size;
                *b.refs.last_mut().unwrap() = t;
                *b.normals.last_mut().unwrap() = unit(n);
            }
            b.facets.push(b.refs.len() as u32 - 1);
        }
        b
    }

    /// At a point of a facet, give or take the grid's rounding.
    pub fn normal_and_uv(&self, body: &Body, facet: usize, p: D3) -> (D3, D2) {
        let (_, n, uv) = self.look_up(body.refs[facet], p, body.lone[facet]);
        (n, uv)
    }

    /// How far `p` is off triangle `t`'s plane, and the normal and UV there: continued past its edges, or the normal
    /// `within` them. The UV always goes on, for a bevel lies beyond them.
    fn look_up(&self, t: u32, p: D3, within: bool) -> (f64, D3, D2) {
        let c = self.corners(t).map(|v| v as usize);
        let a = self.positions[c[0]];
        let (e1, e2, d) = (sub(self.positions[c[1]], a), sub(self.positions[c[2]], a), sub(p, a));
        let n = cross(e1, e2);
        let (l1, l2) = (dot(e1, e1), dot(e2, e2));
        let (mut w1, mut w2, off) = if dot(n, n) > 1e-24 * l1 * l2 && dot(n, n) > 1e-300 {
            let k = 1.0 / dot(n, n);
            (dot(cross(d, e2), n) * k, dot(cross(e1, d), n) * k, dot(d, n) * k.sqrt())
        } else if l1.max(l2) > 1e-300 {
            // It is a line, and says nothing beside it.
            let along = |e: D3, l: f64| (dot(d, e) / l).clamp(0.0, 1.0);
            if l1 > l2 { (along(e1, l1), 0.0, 0.0) } else { (0.0, along(e2, l2), 0.0) }
        } else {
            (0.0, 0.0, 0.0)
        };
        let w0 = 1.0 - w1 - w2;
        let uv = [0, 1].map(|i| self.uvs[c[0]][i] * w0 + self.uvs[c[1]][i] * w1 + self.uvs[c[2]][i] * w2);
        if within {
            (w1, w2) = (w1.clamp(0.0, 1.0), w2.clamp(0.0, 1.0));
            let over = (w1 + w2).max(1.0);
            (w1, w2) = (w1 / over, w2 / over);
        }
        let w0 = 1.0 - w1 - w2;
        let normal = [0, 1, 2].map(|i| self.normals[c[0]][i] * w0 + self.normals[c[1]][i] * w1 + self.normals[c[2]][i] * w2);
        (off, normal, uv)
    }
}

/// For each point, the first one in the same place, give or take `eps`.
fn weld(points: &[D3], lo: D3, eps: f64) -> Vec<u32> {
    let cell = eps * 1024.0;
    let mut cells: FastMap<[i64; 3], u32> = FastMap::default();
    let mut next = vec![u32::MAX; points.len()];
    let mut out = Vec::with_capacity(points.len());
    for (i, p) in points.iter().enumerate() {
        let key = |by: f64| [0, 1, 2].map(|k| ((p[k] - lo[k] + by) / cell).floor() as i64);
        let (a, b) = (key(-eps), key(eps));
        let mut found = i as u32;
        'search: for x in a[0]..=b[0] {
            for y in a[1]..=b[1] {
                for z in a[2]..=b[2] {
                    let mut at = cells.get(&[x, y, z]).copied().unwrap_or(u32::MAX);
                    while at != u32::MAX {
                        if (0..3).all(|k| (points[at as usize][k] - p[k]).abs() <= eps) {
                            found = at;
                            break 'search;
                        }
                        at = next[at as usize];
                    }
                }
            }
        }
        if found == i as u32 {
            next[i] = cells.insert(key(0.0), found).unwrap_or(u32::MAX);
        }
        out.push(found);
    }
    out
}

/// A shape's surface with shared corners. A facet is flat, and one of its triangles tells its normals and UVs.
#[derive(Clone, Debug, Default)]
pub struct Body {
    pub points: Vec<D3>,
    pub tris: Vec<[u32; 3]>,
    /// Per triangle.
    pub facets: Vec<u32>,
    /// Per facet, its largest triangle in the `Source`, its plane's normal and its face. What a detail step made has a
    /// number into its styles in place of a face.
    pub refs: Vec<u32>,
    pub normals: Vec<D3>,
    pub faces: Vec<u16>,
    /// Whether it is one triangle only, so no point of it can have a normal from outside that.
    pub lone: Vec<bool>,
}

impl Body {
    pub fn is_closed(&self) -> bool {
        crate::solid::balanced(&self.tris)
    }

    pub fn volume(&self) -> f64 {
        self.tris.iter().map(|t| t.map(|v| self.points[v as usize])).map(|[a, b, c]| dot(a, cross(b, c)) / 6.0).sum()
    }
}

#[cfg(test)]
mod tests;
