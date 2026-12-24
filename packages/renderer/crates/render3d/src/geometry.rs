//! Geometry before it is on the GPU: a plain shape from the modeler's own generators, vertices the stream brought, and
//! the lines drawn over either.

use glam::{DVec3, Vec3};
use ms_model::math::{D3, dot, unit};
use ms_model::shapes::FACES;
use std::collections::{HashMap, HashSet};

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
    /// Per-vertex colour, uploaded as given (three reads it as linear).
    pub colors: Option<Vec<[f32; 3]>>,
    pub indices: Option<Vec<u32>>,
    pub groups: Vec<Group>,
    /// Why the shape could not be made.
    pub error: Option<String>,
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
        Ok(MeshData { positions, normals, uvs, colors: None, indices: Some(indices), groups, error: None })
    }

    pub fn vertex_count(&self) -> u32 {
        self.positions.len() as u32
    }

    pub fn element_count(&self) -> u32 {
        self.indices.as_ref().map(|i| i.len() as u32).unwrap_or(self.vertex_count())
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

    /// three's `computeBoundingSphere`: the box centre, and the farthest
    /// vertex from it.
    pub fn bounding_sphere(&self) -> (Vec3, f32) {
        let Some((lo, hi)) = self.bounds() else { return (Vec3::ZERO, 0.0) };
        let c = (lo + hi) * 0.5;
        let r2 = self.positions.iter().map(|p| Vec3::from(*p).distance_squared(c)).fold(0.0f32, f32::max);
        (c, r2.sqrt())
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
