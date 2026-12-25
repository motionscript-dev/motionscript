//! Geometry before it is on the GPU: a plain shape from the modeler's own generators, vertices the stream brought, and
//! the lines drawn over either.

use glam::{DVec3, Vec3};
use ms_model::math::{D3, dot, unit};
use ms_model::shapes::FACES;
use std::collections::{HashMap, HashSet};

use crate::scene::{ShapeDesc, WearDesc};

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
    /// Per-vertex colour, uploaded as given (three reads it as linear).
    pub colors: Option<Vec<[f32; 3]>>,
    pub indices: Option<Vec<u32>>,
    pub groups: Vec<Group>,
    /// Where it bends, and what it was before it was cut to say so.
    pub wear: Option<WearDesc>,
    /// Why the shape could not be made, or what of it can't be drawn.
    pub flaw: Option<String>,
}

impl WearDesc {
    /// The triangles there were, out of `indices`, which have each of them in pieces: those keep its corners.
    fn whole(&self, indices: &[u32]) -> Vec<u32> {
        let mut from = 0;
        let mut out = Vec::with_capacity(self.ends.len() * 3);
        for end in &self.ends {
            let pieces = indices.get(from..*end as usize * 3).unwrap_or(&[]);
            from = *end as usize * 3;
            let mut corners = [0; 3];
            let mut n = 0;
            for i in pieces.iter().filter(|i| **i < self.own) {
                if n < 3 && !corners[..n].contains(i) {
                    corners[n] = *i;
                    n += 1;
                }
            }
            if n == 3 {
                out.extend(corners);
            }
        }
        out
    }
}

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
        Ok(MeshData { positions, normals, uvs, colors: None, indices: Some(indices), groups, wear: None, flaw: None })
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
        for uv in self.uvs.iter_mut().filter(|uv| !finite(&uv[..])) {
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

    /// Axis-aligned bounds of the positions (three's `computeBoundingBox`).
    pub fn bounds(&self) -> Option<(Vec3, Vec3)> {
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
    pub fn closed(&self) -> bool {
        let mut sum = Vec3::ZERO;
        let mut all = 0.0;
        let mut triangle = |t: [usize; 3]| {
            let p = t.map(|i| Vec3::from(self.positions[i]));
            let face = (p[1] - p[0]).cross(p[2] - p[0]);
            sum += face;
            all += face.length();
        };
        match &self.indices {
            Some(ix) => ix.chunks_exact(3).for_each(|t| triangle([t[0] as usize, t[1] as usize, t[2] as usize])),
            None => (0..self.positions.len() / 3).for_each(|t| triangle([t * 3, t * 3 + 1, t * 3 + 2])),
        }
        sum.length() < 1e-2 * all
    }

    /// three's `computeBoundingSphere`: the box centre, and the farthest
    /// vertex from it.
    pub fn bounding_sphere(&self) -> (Vec3, f32) {
        let Some((lo, hi)) = self.bounds() else { return (Vec3::ZERO, 0.0) };
        let c = (lo + hi) * 0.5;
        let r2 = self.positions.iter().map(|p| Vec3::from(*p).distance_squared(c)).fold(0.0f32, f32::max);
        (c, r2.sqrt())
    }

    /// How far the flat triangles around each vertex lie under the round shape its normals say they stand for, at most; 0 where
    /// they stand for themselves. An edge a radius long from normal to normal bulges by an eighth of what they part along it.
    pub fn bulges(&self) -> Vec<f32> {
        let normal = |i: usize| self.normals.get(i).map_or(Vec3::ZERO, |n| Vec3::from(*n).normalize_or_zero());
        let point = |i: usize| Vec3::from(self.positions[i]);
        let mut most = vec![0.0f32; self.positions.len()];
        // Of a triangle that was cut, as it was: its pieces are as flat as it, and lie as far under.
        if let (Some(w), Some(ix)) = (&self.wear, &self.indices) {
            let whole = MeshData { wear: None, indices: Some(w.whole(ix)), ..self.clone() }.bulges();
            let mut from = 0;
            for end in &w.ends {
                let pieces = ix.get(from..*end as usize * 3).unwrap_or(&[]);
                let bulge = pieces.iter().filter(|i| **i < w.own).map(|i| whole[*i as usize]).fold(0.0, f32::max);
                pieces.iter().for_each(|i| most[*i as usize] = most[*i as usize].max(bulge));
                from = *end as usize * 3;
            }
            return most;
        }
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
        match &self.indices {
            Some(ix) => ix.chunks_exact(3).for_each(|t| triangle([t[0] as usize, t[1] as usize, t[2] as usize])),
            None => (0..self.positions.len() / 3).for_each(|t| triangle([t * 3, t * 3 + 1, t * 3 + 2])),
        }
        most
    }

    /// three's `computeVertexNormals`: area-weighted face normals summed per
    /// vertex (indexed), or flat per triangle (non-indexed).
    pub fn compute_normals(&mut self) {
        let n = self.positions.len();
        let mut acc = vec![Vec3::ZERO; n];
        let p = |i: usize| Vec3::from(self.positions[i]);
        match &self.indices {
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
        self.normals = acc.into_iter().map(|v| v.normalize_or_zero().to_array()).collect();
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
    let mut keys: HashMap<(H, H), usize> = HashMap::new();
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
    let mut seen: HashSet<[u32; 6]> = HashSet::new();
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
    fn a_sound_mesh_is_left_alone() {
        let mut m = quad();
        assert_eq!(m.sound(), None);
        assert_eq!((m.positions, m.indices), (quad().positions, quad().indices));
    }

    #[test]
    fn a_solid_is_closed_and_a_sheet_is_not() {
        let mut m = quad();
        assert!(!m.closed());
        // With its back it is one of no thickness.
        m.indices = Some(vec![0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2]);
        assert!(m.closed());
        assert!(!MeshData::default().closed());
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
    fn a_triangle_cut_for_its_edges_lies_as_far_under_as_it_did() {
        // A side of a round thing, its first triangle cut in two at the middle of its longest edge.
        let tilt = |x: f32| [x, 0.0, (1.0f32 - x * x).sqrt()];
        let mut m = MeshData { normals: vec![tilt(-0.3), tilt(0.3), tilt(0.3), tilt(-0.3)], ..quad() };
        let whole = m.bulges();
        assert!(whole.iter().all(|b| *b > 0.01), "{whole:?}");
        m.positions.push([0.5, 0.5, 0.0]);
        m.normals.push([0.0, 0.0, 1.0]);
        m.uvs.push([0.5, 0.5]);
        m.indices = Some(vec![0, 1, 4, 4, 1, 2, 0, 2, 3]);
        m.wear = Some(WearDesc { widths: [0.1; 2], bends: vec![[0.0; 2]; 5], own: 4, ends: vec![2, 3] });
        let cut = m.bulges();
        assert_eq!(cut[..4], whole[..]);
        assert_eq!(cut[4], whole[0]);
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
