//! Geometry before it is on the GPU: a plain shape from the modeler's own generators, vertices the stream brought, and
//! the lines drawn over either.

use glam::{DVec3, Vec3};
use ms_model::math::{D3, dot, unit};
use ms_model::shapes::FACES;
use foldhash::{HashMap, HashSet};

use crate::scene::ShapeDesc;

/// The indices of one named part. Without a name they belong to the mesh as a whole.
#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub start: u32,
    pub count: u32,
    pub part: String,
}

#[derive(Clone, Debug, Default)]
pub struct MeshData {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    /// Its second ones, or none.
    pub seconds: Vec<[f32; 2]>,
    /// Per-vertex colour, uploaded as given (three reads it as linear).
    pub colors: Option<Vec<[f32; 3]>>,
    pub indices: Option<Vec<u32>>,
    pub groups: Vec<Group>,
    /// Why the shape could not be made, or what of it can't be drawn.
    pub flaw: Option<String>,
    /// It is a line whose width is in pixels: these say where its vertices go.
    pub band: Option<Box<crate::lines::Band>>,
    /// It is a line whose width is a length: the middle of it at each vertex.
    pub middles: Vec<[f32; 4]>,
}

/// A mesh's vertices and triangles where they lie, a [`MeshData`]'s or those a stream brought.
#[derive(Clone, Copy)]
pub struct Vertices<'a> {
    pub positions: &'a [[f32; 3]],
    pub normals: &'a [[f32; 3]],
    pub uvs: &'a [[f32; 2]],
    pub seconds: &'a [[f32; 2]],
    pub colors: Option<&'a [[f32; 3]]>,
    pub indices: Option<&'a [u32]>,
}

/// Of more triangles than this, some tell how large all are.
const TELLING: usize = 1 << 13;

impl Vertices<'_> {
    /// Axis-aligned bounds of the positions (three's `computeBoundingBox`).
    pub fn bounds(self) -> Option<(Vec3, Vec3)> {
        let mut it = self.positions.iter();
        let first = Vec3::from(*it.next()?);
        let (mut lo, mut hi) = (first, first);
        for p in it {
            let v = Vec3::from(*p);
            lo = lo.min(v);
            hi = hi.max(v);
        }
        Some((lo, hi))
    }

    /// Whether it shuts something in, as far as its faces tell: what they span to one side they span to the other.
    pub fn closed(self) -> bool {
        let mut sum = Vec3::ZERO;
        let mut all = 0.0;
        let mut triangle = |t: [usize; 3]| {
            let p = t.map(|i| Vec3::from(self.positions[i]));
            let face = (p[1] - p[0]).cross(p[2] - p[0]);
            sum += face;
            all += face.length();
        };
        match self.indices {
            Some(ix) => ix.chunks_exact(3).for_each(|t| triangle([t[0] as usize, t[1] as usize, t[2] as usize])),
            None => (0..self.positions.len() / 3).for_each(|t| triangle([t * 3, t * 3 + 1, t * 3 + 2])),
        }
        sum.length() < 1e-2 * all
    }

    /// How large its triangles are together, by some of them where they are very many.
    pub fn area(self) -> f32 {
        let at = |i: usize| self.positions.get(self.indices.map_or(i, |x| x[i] as usize)).map_or(Vec3::ZERO, |p| Vec3::from(*p));
        let triangles = self.indices.map_or(self.positions.len(), <[u32]>::len) / 3;
        let every = (triangles / TELLING).max(1);
        every as f32 * (0..triangles).step_by(every).map(|t| 0.5 * (at(t * 3 + 1) - at(t * 3)).cross(at(t * 3 + 2) - at(t * 3)).length()).filter(|a| a.is_finite()).sum::<f32>()
    }

    /// Whether it is the whole box around it, drawn from outside: a wall or a floor that came as a mesh.
    pub fn is_box(self) -> bool {
        self.bounds().is_some_and(|around| self.is_box_in(around))
    }

    /// `is_box`, of what `bounds` gives.
    pub fn is_box_in(self, (lo, hi): (Vec3, Vec3)) -> bool {
        if !lo.cmplt(hi).all() {
            return false;
        }
        if !self.positions.iter().map(|p| Vec3::from(*p)).all(|p| (p.cmpeq(lo) | p.cmpeq(hi)).all()) {
            return false;
        }
        let corners = self.indices.map_or(self.positions.len(), <[u32]>::len);
        let corner = |i: usize| Vec3::from(self.positions[self.indices.map_or(i, |ix| ix[i] as usize)]);
        // What covers each side, less what faces inwards there.
        let mut covered = [Vec3::ZERO; 2];
        for t in 0..corners / 3 {
            let [a, b, c] = [0, 1, 2].map(|k| corner(t * 3 + k));
            let face = (b - a).cross(c - a) * 0.5;
            let flat = a.cmpeq(b) & b.cmpeq(c);
            let Some(k) = (0..3).find(|k| flat.test(*k)) else { return false };
            let high = a[k] == hi[k];
            covered[high as usize][k] += if high { face[k] } else { -face[k] };
        }
        let size = hi - lo;
        let sides = Vec3::new(size.y * size.z, size.x * size.z, size.x * size.y);
        covered.iter().all(|c| (*c - sides).abs().cmple(sides * 1e-4).all())
    }

    /// three's `computeBoundingSphere`: the box centre, and the farthest
    /// vertex from it.
    pub fn bounding_sphere(self) -> (Vec3, f32) {
        let Some((lo, hi)) = self.bounds() else { return (Vec3::ZERO, 0.0) };
        let c = (lo + hi) * 0.5;
        let r2 = self.positions.iter().map(|p| Vec3::from(*p).distance_squared(c)).fold(0.0f32, f32::max);
        (c, r2.sqrt())
    }

    /// How far the flat triangles around each vertex lie under the round shape its normals say they stand for, at most; 0 where
    /// they stand for themselves. An edge a radius long from normal to normal bulges by an eighth of what they part along it.
    pub fn bulges(self) -> Vec<f32> {
        let normal = |i: usize| self.normals.get(i).map_or(Vec3::ZERO, |n| Vec3::from(*n).normalize_or_zero());
        let point = |i: usize| Vec3::from(self.positions[i]);
        let mut most = vec![0.0f32; self.positions.len()];
        // A third more in the middle of a triangle than on its edges.
        let widest = self.bounding_sphere().1 * 0.03;
        let mut triangle = |t: [usize; 3]| {
            let p = t.map(point);
            let n = t.map(normal);
            let face = (p[1] - p[0]).cross(p[2] - p[0]).normalize_or_zero();
            // Normals smoothed over a hard edge stand for no round shape.
            if n.iter().any(|n| n.dot(face).abs() < 0.8) {
                return;
            }
            let parts = [(0, 1), (1, 2), (2, 0)].map(|(a, b)| (n[b] - n[a]).dot(p[b] - p[a]));
            let bulge = (parts.into_iter().fold(0.0, f32::max) / 6.0).min(widest);
            t.iter().for_each(|i| most[*i] = most[*i].max(bulge));
        };
        match self.indices {
            Some(ix) => ix.chunks_exact(3).for_each(|t| triangle([t[0] as usize, t[1] as usize, t[2] as usize])),
            None => (0..self.positions.len() / 3).for_each(|t| triangle([t * 3, t * 3 + 1, t * 3 + 2])),
        }
        most
    }

    /// See `MeshData::compute_normals`.
    pub fn smooth_normals(self) -> Vec<[f32; 3]> {
        let n = self.positions.len();
        let mut acc = vec![Vec3::ZERO; n];
        let p = |i: usize| Vec3::from(self.positions[i]);
        match self.indices {
            Some(ix) => {
                for t in ix.chunks_exact(3) {
                    let (a, b, c) = (t[0] as usize, t[1] as usize, t[2] as usize);
                    if a >= n || b >= n || c >= n {
                        continue;
                    }
                    let f = (p(c) - p(b)).cross(p(a) - p(b));
                    acc[a] += f;
                    acc[b] += f;
                    acc[c] += f;
                }
            }
            None => {
                for t in 0..n / 3 {
                    let (a, b, c) = (t * 3, t * 3 + 1, t * 3 + 2);
                    let f = (p(c) - p(b)).cross(p(a) - p(b));
                    acc[a] = f;
                    acc[b] = f;
                    acc[c] = f;
                }
            }
        }
        acc.into_iter().map(|v| v.normalize_or_zero().to_array()).collect()
    }

    /// Position, normal and UV of each vertex as the shaders read them, the box around them, and whether the first two are all
    /// numbers.
    pub fn laid(self) -> (Vec<[f32; 8]>, Option<(Vec3, Vec3)>, bool) {
        let n = self.positions.len();
        let mut all = Vec::with_capacity(n);
        let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
        // Nothing times 0 is anything else, but for what isn't one.
        let mut odd = 0.0;
        let mut lay = |p: &[f32; 3], a: &[f32; 3], t: &[f32; 2]| {
            for k in 0..3 {
                lo[k] = if p[k] < lo[k] { p[k] } else { lo[k] };
                hi[k] = if p[k] > hi[k] { p[k] } else { hi[k] };
                odd += p[k] * 0.0 + a[k] * 0.0;
            }
            all.push([p[0], p[1], p[2], a[0], a[1], a[2], t[0], t[1]]);
        };
        if self.normals.len() == n && self.uvs.len() == n {
            self.positions.iter().zip(self.normals).zip(self.uvs).for_each(|((p, a), t)| lay(p, a, t));
        } else {
            let (p, a, t) = (self.positions.iter(), self.normals.iter().chain(std::iter::repeat(&[0.0; 3])), self.uvs.iter().chain(std::iter::repeat(&[0.0; 2])));
            p.zip(a).zip(t).for_each(|((p, a), t)| lay(p, a, t));
        }
        (all, (n > 0).then(|| (lo.into(), hi.into())), odd == 0.0)
    }
}

/// A pushed mesh has no edge longer than this share of its size, while it stays within so many triangles.
const FINEST_PUSHED: f32 = 1.0 / 32.0;
const MOST_PUSHED: usize = 150_000;

impl MeshData {
    /// The error says why there is nothing to draw.
    pub fn of_shape(desc: &ShapeDesc) -> Result<MeshData, String> {
        if desc.shape.is_nothing() {
            return Ok(MeshData::default());
        }
        let s = desc.shape.source()?;
        let small = |v: &D3| v.map(|v| v as f32);
        let (positions, normals, turned) = match &desc.place {
            None => (s.positions.iter().map(small).collect(), s.normals.iter().map(small).collect(), false),
            Some(at) => {
                let normals = at.normals();
                (s.positions.iter().map(|p| small(&at.point(*p))).collect(), s.normals.iter().map(|n| small(&unit(normals.m.map(|r| dot(r, *n))))).collect(), at.det() < 0.0)
            }
        };
        let mut indices = s.indices;
        if turned {
            indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        }
        let ends = s.faces.iter().skip(1).map(|f| f.0).chain([indices.len() as u32 / 3]);
        let mut groups: Vec<Group> = Vec::new();
        for (&(from, face), to) in s.faces.iter().zip(ends) {
            let named = desc.faces.iter().find(|f| f.0 == face as u32).map(|f| f.1.as_str());
            let part = named.unwrap_or(if desc.part.is_empty() { FACES[face as usize] } else { &desc.part });
            groups.push(Group { start: from * 3, count: (to - from) * 3, part: part.into() });
        }
        let uvs = s.uvs.iter().map(|u| u.map(|v| v as f32)).collect();
        Ok(MeshData { positions, normals, uvs, colors: None, indices: Some(indices), groups, ..Default::default() })
    }

    pub fn vertices(&self) -> Vertices<'_> {
        Vertices { positions: &self.positions, normals: &self.normals, uvs: &self.uvs, seconds: &self.seconds, colors: self.colors.as_deref(), indices: self.indices.as_deref() }
    }

    pub fn bounds(&self) -> Option<(Vec3, Vec3)> {
        self.vertices().bounds()
    }

    pub fn vertex_count(&self) -> u32 {
        self.positions.len() as u32
    }

    pub fn element_count(&self) -> u32 {
        self.indices.as_ref().map(|i| i.len() as u32).unwrap_or(self.vertex_count())
    }

    /// Leaves out the triangles that can't be drawn (a corner past the vertices, or one that isn't a number) and numbers
    /// the rest can't use, as a file or a script can hold them; says what it left out. Normals not given yet stay so.
    pub fn sound(&mut self) -> Option<String> {
        let finite = |v: &[f32]| v.iter().all(|c| c.is_finite());
        let mut flaws = Vec::new();
        let there: Vec<bool> = self.positions.iter().map(|p| finite(p)).collect();
        let whole = there.iter().all(|t| *t);
        let n = there.len() as u32;
        let corners = self.element_count();
        let bad = |t: &[u32]| t.iter().any(|i| !there.get(*i as usize).is_some_and(|t| *t));
        if self.indices.is_none() && !whole {
            self.indices = Some((0..n).collect());
        }
        if let Some(ix) = &mut self.indices {
            let mut out = 0;
            for t in ix.chunks_exact_mut(3).filter(|t| bad(t)) {
                // Its place in the parts stays, with nothing in it.
                t.fill(0);
                out += 1;
            }
            let tail = ix.len() / 3 * 3;
            ix[tail..].fill(0);
            if out > 0 {
                flaws.push(format!("{out} of its {} triangles point at vertices that aren't there, or whose position isn't a number, and are left out", corners / 3));
            }
        }
        if corners % 3 != 0 {
            flaws.push(format!("its {corners} corners don't come out in threes, and the last {} are left out", corners % 3));
        }
        if !whole {
            let stand_in = there.iter().position(|t| *t).map_or([0.0; 3], |i| self.positions[i]);
            self.positions.iter_mut().filter(|p| !finite(&p[..])).for_each(|p| *p = stand_in);
        }
        let mut unreadable = 0;
        for uv in self.uvs.iter_mut().chain(&mut self.seconds).filter(|uv| !finite(&uv[..])) {
            *uv = [0.0; 2];
            unreadable += 1;
        }
        for v in self.normals.iter_mut().filter(|v| !finite(&v[..])) {
            *v = [0.0, 1.0, 0.0];
            unreadable += 1;
        }
        if unreadable > 0 {
            flaws.push(format!("{unreadable} of its UVs and normals aren't numbers, and count as 0"));
        }
        (!flaws.is_empty()).then(|| flaws.join("; "))
    }

    /// Ready to be moved by heights: cut fine enough to take their shape, and the corners of a hard edge given one way to go,
    /// so its faces stay joined. A normal of length 2 marks such a corner (`mesh/vertex.wgsl`).
    pub fn pushed(&self) -> MeshData {
        let Some((lo, hi)) = self.bounds() else { return self.clone() };
        let extent = (hi - lo).max_element();
        if !(extent > 0.0 && extent.is_finite()) || self.normals.len() != self.positions.len() {
            return self.clone();
        }
        let mut out = self.clone();
        let mut indices = out.indices.take().unwrap_or_else(|| (0..out.vertex_count()).collect());
        let longest = |m: &MeshData, ix: &[u32]| {
            let p = |i: u32| Vec3::from(m.positions[i as usize]);
            ix.chunks_exact(3).map(|t| p(t[0]).distance(p(t[1])).max(p(t[1]).distance(p(t[2]))).max(p(t[2]).distance(p(t[0])))).fold(0.0, f32::max)
        };
        while indices.len() / 3 * 4 <= MOST_PUSHED && longest(&out, &indices) > extent * FINEST_PUSHED {
            indices = out.halved(&indices);
        }
        out.indices = Some(indices);
        out.join_edges(extent);
        out
    }

    /// Every triangle as four, in order, so the parts stay runs of them.
    fn halved(&mut self, indices: &[u32]) -> Vec<u32> {
        let mut seen: HashMap<(u32, u32), u32> = HashMap::default();
        let mut middle = |m: &mut MeshData, a: u32, b: u32| {
            *seen.entry((a.min(b), a.max(b))).or_insert_with(|| {
                let (i, j) = (a as usize, b as usize);
                let half = |x: [f32; 3], y: [f32; 3]| ((Vec3::from(x) + Vec3::from(y)) * 0.5).to_array();
                m.positions.push(half(m.positions[i], m.positions[j]));
                m.normals.push(Vec3::from(half(m.normals[i], m.normals[j])).normalize_or_zero().to_array());
                for uvs in [&mut m.uvs, &mut m.seconds].into_iter().filter(|uvs| uvs.len() > i.max(j)) {
                    let (u, v) = (uvs[i], uvs[j]);
                    uvs.push([(u[0] + v[0]) * 0.5, (u[1] + v[1]) * 0.5]);
                }
                if let Some(colors) = &mut m.colors {
                    let color = half(colors[i], colors[j]);
                    colors.push(color);
                }
                m.positions.len() as u32 - 1
            })
        };
        let mut out = Vec::with_capacity(indices.len() * 4);
        for t in indices.chunks_exact(3) {
            let (a, b, c) = (t[0], t[1], t[2]);
            let (ab, bc, ca) = (middle(self, a, b), middle(self, b, c), middle(self, c, a));
            out.extend_from_slice(&[a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca]);
        }
        for group in &mut self.groups {
            group.start *= 4;
            group.count *= 4;
        }
        out
    }

    fn join_edges(&mut self, extent: f32) {
        let mut at: HashMap<[i64; 3], Vec<usize>> = HashMap::default();
        for (i, p) in self.positions.iter().enumerate() {
            at.entry(p.map(|v| (v / (extent * 1e-5)).round() as i64)).or_default().push(i);
        }
        for n in &mut self.normals {
            *n = Vec3::from(*n).normalize_or_zero().to_array();
        }
        for corner in at.into_values().filter(|c| c.len() > 1) {
            let mut ways: Vec<Vec3> = Vec::new();
            for &i in &corner {
                let n = Vec3::from(self.normals[i]);
                if ways.iter().all(|w| w.dot(n) < 0.999) {
                    ways.push(n);
                }
            }
            let way = ways.iter().copied().sum::<Vec3>().normalize_or_zero();
            if ways.len() < 2 {
                continue;
            }
            // The two faces of a sheet face away from each other and keep their own.
            for &i in &corner {
                if Vec3::from(self.normals[i]).dot(way) > 0.1 {
                    self.normals[i] = (way * 2.0).to_array();
                }
            }
        }
    }

    /// three's `computeVertexNormals`: area-weighted face normals summed per
    /// vertex (indexed), or flat per triangle (non-indexed).
    pub fn compute_normals(&mut self) {
        self.normals = self.vertices().smooth_normals();
    }

    /// Edge list of the triangles, the index three builds for `wireframe`.
    pub fn wireframe_indices(&self) -> Vec<u32> {
        let tri: Vec<u32> = match &self.indices {
            Some(ix) => ix.clone(),
            None => (0..self.vertex_count()).collect(),
        };
        let mut out = Vec::with_capacity(tri.len() * 2);
        for t in tri.chunks_exact(3) {
            out.extend_from_slice(&[t[0], t[1], t[1], t[2], t[2], t[0]]);
        }
        out
    }
}

// ─── Derived line geometry ──────────────────────────────────────────────────

fn f32x3(v: DVec3) -> [f32; 3] {
    v.as_vec3().to_array()
}

fn line_positions(points: Vec<[f32; 3]>) -> MeshData {
    let n = points.len();
    MeshData { positions: points, normals: vec![[0.0; 3]; n], uvs: vec![[0.0; 2]; n], ..Default::default() }
}

/// `EdgesGeometry(source, thresholdAngle)`: edges between faces whose normals
/// differ by more than the angle (degrees), plus unshared edges, as segment pairs.
pub fn edges(src: &MeshData, threshold_deg: f32) -> MeshData {
    let precision = 1e4f64;
    let threshold_dot = (threshold_deg as f64).to_radians().cos();
    let tri: Vec<u32> = src.indices.clone().unwrap_or_else(|| (0..src.vertex_count()).collect());
    let pos = |i: u32| {
        let p = src.positions[i as usize];
        DVec3::new(p[0] as f64, p[1] as f64, p[2] as f64)
    };
    let round = |v: f64| (v * precision + 0.5).floor() as i64;
    let hash = |v: DVec3| (round(v.x), round(v.y), round(v.z));
    type H = (i64, i64, i64);
    struct Edge {
        i0: u32,
        i1: u32,
        normal: DVec3,
        live: bool,
    }
    let mut keys: HashMap<(H, H), usize> = HashMap::default();
    let mut data: Vec<Edge> = Vec::new();
    let mut out: Vec<[f32; 3]> = Vec::new();
    for t in tri.chunks_exact(3) {
        let v = [pos(t[0]), pos(t[1]), pos(t[2])];
        let normal = (v[2] - v[1]).cross(v[0] - v[1]);
        let normal = if normal.length_squared() > 0.0 { normal.normalize() } else { DVec3::ZERO };
        let h = [hash(v[0]), hash(v[1]), hash(v[2])];
        if h[0] == h[1] || h[1] == h[2] || h[2] == h[0] {
            continue;
        }
        for j in 0..3 {
            let k = (j + 1) % 3;
            let reverse = (h[k], h[j]);
            if let Some(&e) = keys.get(&reverse)
                && data[e].live
            {
                if normal.dot(data[e].normal) <= threshold_dot {
                    out.push(f32x3(v[j]));
                    out.push(f32x3(v[k]));
                }
                data[e].live = false;
            } else if !keys.contains_key(&(h[j], h[k])) {
                keys.insert((h[j], h[k]), data.len());
                data.push(Edge { i0: t[j], i1: t[k], normal, live: true });
            }
        }
    }
    for e in data.iter().filter(|e| e.live) {
        out.push(src.positions[e.i0 as usize]);
        out.push(src.positions[e.i1 as usize]);
    }
    line_positions(out)
}

/// `WireframeGeometry(source)`: every unique triangle edge once, as segment
/// pairs (by group for an indexed source, as three walks it).
pub fn wireframe(src: &MeshData) -> MeshData {
    let mut seen: HashSet<[u32; 6]> = HashSet::default();
    let mut out: Vec<[f32; 3]> = Vec::new();
    let mut edge = |a: [f32; 3], b: [f32; 3], out: &mut Vec<[f32; 3]>| {
        let k = |p: [f32; 3], q: [f32; 3]| [p[0].to_bits(), p[1].to_bits(), p[2].to_bits(), q[0].to_bits(), q[1].to_bits(), q[2].to_bits()];
        if seen.contains(&k(a, b)) || seen.contains(&k(b, a)) {
            return;
        }
        seen.insert(k(a, b));
        seen.insert(k(b, a));
        out.push(a);
        out.push(b);
    };
    match &src.indices {
        Some(ix) => {
            let groups: Vec<(u32, u32)> = if src.groups.is_empty() {
                vec![(0, ix.len() as u32)]
            } else {
                src.groups.iter().map(|g| (g.start, g.count)).collect()
            };
            for (start, count) in groups {
                let end = (start + count).min(ix.len() as u32) as usize;
                let mut i = start as usize;
                while i < end {
                    for j in 0..3 {
                        let (Some(&a), Some(&b)) = (ix.get(i + j), ix.get(i + (j + 1) % 3)) else { continue };
                        edge(src.positions[a as usize], src.positions[b as usize], &mut out);
                    }
                    i += 3;
                }
            }
        }
        None => {
            for t in src.positions.chunks_exact(3) {
                for j in 0..3 {
                    edge(t[j], t[(j + 1) % 3], &mut out);
                }
            }
        }
    }
    line_positions(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quad() -> MeshData {
        MeshData {
            positions: vec![[0.0; 3], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
            uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            normals: vec![[0.0, 0.0, 1.0]; 4],
            indices: Some(vec![0, 1, 2, 0, 2, 3]),
            ..Default::default()
        }
    }

    #[test]
    fn a_pushed_mesh_keeps_its_faces_joined() {
        // A floor and a wall meeting along x, each with its own vertices there.
        let mut m = quad();
        m.positions.extend([[0.0; 3], [1.0, 0.0, 0.0], [1.0, 0.0, 1.0], [0.0, 0.0, 1.0]]);
        m.uvs.extend(quad().uvs);
        m.normals.extend([[0.0, -1.0, 0.0]; 4]);
        m.indices.as_mut().unwrap().extend([4, 5, 6, 4, 6, 7]);
        m.groups = vec![Group { start: 0, count: 6, part: "back".into() }, Group { start: 6, count: 6, part: "floor".into() }];
        let pushed = m.pushed();
        assert!(pushed.element_count() > 12 * 64);
        assert_eq!(pushed.groups[1].start + pushed.groups[1].count, pushed.element_count());
        for (p, n) in pushed.positions.iter().zip(&pushed.normals) {
            let edge = p[1] == 0.0 && p[2] == 0.0;
            let length = Vec3::from(*n).length();
            assert!((length - if edge { 2.0 } else { 1.0 }).abs() < 1e-5, "{p:?} {n:?}");
            if edge {
                assert!((Vec3::from(*n) - Vec3::new(0.0, -1.0, 1.0).normalize() * 2.0).length() < 1e-5);
            }
        }
    }

    #[test]
    fn a_sound_mesh_is_left_alone() {
        let mut m = quad();
        assert_eq!(m.sound(), None);
        assert_eq!((m.positions, m.indices), (quad().positions, quad().indices));
    }

    #[test]
    fn a_solid_is_closed_and_a_sheet_is_not() {
        let mut m = quad();
        assert!(!m.vertices().closed());
        // With its back it is one of no thickness.
        m.indices = Some(vec![0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2]);
        assert!(m.vertices().closed());
        assert!(!MeshData::default().vertices().closed());
    }

    #[test]
    fn a_box_is_known_from_what_only_has_its_corners() {
        let positions = (0..8).map(|c| [(c & 1) as f32, (c >> 1 & 1) as f32 * 0.1, (c >> 2) as f32 * 3.0]).collect();
        let sides = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
        let of = |sides: &[[u32; 4]]| Some(sides.iter().flat_map(|[a, b, c, d]| [*a, *b, *c, *a, *c, *d]).collect::<Vec<u32>>());
        let mut m = MeshData { positions, indices: of(&sides), ..Default::default() };
        assert!(m.vertices().is_box());
        // Open at the top, even with another side there twice; and inside out.
        m.indices = of(&[sides[0], sides[1], sides[2], sides[2], sides[4], sides[5]]);
        assert!(!m.vertices().is_box());
        m.indices = of(&sides.map(|[a, b, c, d]| [d, c, b, a]));
        assert!(!m.vertices().is_box());
        // With something in the middle of a side.
        m.indices = of(&sides);
        m.positions.push([0.5, 0.05, 0.0]);
        assert!(!m.vertices().is_box() && !quad().vertices().is_box());
    }

    #[test]
    fn what_cannot_be_drawn_is_left_out_and_said() {
        let mut m = quad();
        m.indices.as_mut().unwrap()[4] = 999;
        assert!(m.sound().unwrap().contains("1 of its 2 triangles"));
        assert_eq!(m.indices, Some(vec![0, 1, 2, 0, 0, 0]));

        let mut m = quad();
        m.indices.as_mut().unwrap().push(7);
        assert!(m.sound().unwrap().contains("come out in threes"));
        assert!(m.indices.unwrap().iter().all(|i| *i < 4));

        let mut m = quad();
        m.positions[3] = [f32::NAN, 0.0, f32::INFINITY];
        assert!(m.sound().unwrap().contains("1 of its 2"));
        assert_eq!(m.bounds(), Some((Vec3::ZERO, Vec3::new(1.0, 1.0, 0.0))));

        // Without indices, its corners are its vertices in order.
        let mut m = MeshData { positions: [[0.0; 3], [1.0, 0.0, 0.0], [f32::NAN; 3], [0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [5.0; 3]].into(), ..Default::default() };
        assert!(m.sound().is_some());
        assert_eq!(m.indices.unwrap()[..6], [0, 0, 0, 3, 4, 5]);
        assert_eq!(MeshData::default().sound(), None);
    }

    #[test]
    fn lines_over_a_broken_mesh_are_drawn() {
        let mut m = quad();
        m.indices.as_mut().unwrap()[4] = 999;
        m.sound();
        assert_eq!(edges(&m, 1.0).positions.len(), 6);
        assert!(wireframe(&m).positions.len() >= 6);
    }
}
