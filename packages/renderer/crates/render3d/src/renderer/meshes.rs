//! Geometry on the GPU: built from its description once, kept while frames draw it.

use super::*;

/// How a geometry's index buffer is built: triangles, or one of the line
/// expansions (all drawn as line lists).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Mode {
    Tri,
    Wire,
    LineStrip,
    LineSegments,
    LineLoop,
    /// Each vertex expanded to a quad (`gl_PointSize` squares).
    Points,
}

impl Mode {
    pub(super) fn lines(self) -> bool {
        !matches!(self, Mode::Tri | Mode::Points)
    }
}

pub(super) struct GpuGeom {
    pub(super) vbuf: wgpu::Buffer,
    pub(super) cbuf: wgpu::Buffer,
    pub(super) ibuf: wgpu::Buffer,
    pub(super) count: u32,
    pub(super) groups: Vec<Group>,
    pub(super) has_color: bool,
    pub(super) bounds: Option<(Vec3, Vec3)>,
    pub(super) sphere: (Vec3, f32),
    pub(super) used: u64,
    pub(super) deform: Option<DeformSource>,
}

impl Renderer3D {
    pub(super) fn geometry_key(desc: &GeometryDesc, mode: Mode) -> u64 {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        mode.hash(&mut h);
        Self::hash_geometry(desc, &mut h);
        h.finish()
    }

    pub(super) fn hash_geometry(desc: &GeometryDesc, h: &mut std::collections::hash_map::DefaultHasher) {
        let f = |h: &mut std::collections::hash_map::DefaultHasher, v: f32| v.to_bits().hash(h);
        let seg = |h: &mut std::collections::hash_map::DefaultHasher, s: &geometry::Segments| match s {
            geometry::Segments::Unset => 0u32.hash(h),
            geometry::Segments::Scalar(v) => {
                1u32.hash(h);
                v.to_bits().hash(h)
            }
            geometry::Segments::Tuple(t) => {
                2u32.hash(h);
                t.iter().for_each(|v| v.to_bits().hash(h))
            }
        };

        match desc {
            GeometryDesc::Box { w, h: hh, d, seg: s } => {
                0u8.hash(h);
                [*w, *hh, *d].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Sphere { radius, seg: s, start, sweep, lat_start, lat_sweep } => {
                1u8.hash(h);
                [*radius, *start, *sweep, *lat_start, *lat_sweep].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Plane { w, h: hh, seg: s } => {
                2u8.hash(h);
                [*w, *hh].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Cylinder { top, bottom, height, seg: s, capped, start, sweep } => {
                3u8.hash(h);
                [*top, *bottom, *height, *start, *sweep].iter().for_each(|v| f(h, *v));
                capped.hash(h);
                seg(h, s);
            }
            GeometryDesc::Torus { radius, tube, seg: s, start, sweep } => {
                5u8.hash(h);
                [*radius, *tube, *start, *sweep].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::TorusKnot { radius, tube, seg: s, p, q } => {
                6u8.hash(h);
                [*radius, *tube, *p, *q].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Circle { radius, seg: s, start, sweep } => {
                7u8.hash(h);
                [*radius, *start, *sweep].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Ring { outer, inner, seg: s, start, sweep } => {
                8u8.hash(h);
                [*outer, *inner, *start, *sweep].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Buffer(b) => {
                9u8.hash(h);
                b.positions.iter().for_each(|v| f(h, *v));
                for arr in [&b.normals, &b.uvs, &b.colors] {
                    match arr {
                        Some(a) => {
                            a.len().hash(h);
                            a.iter().for_each(|v| f(h, *v));
                        }
                        None => usize::MAX.hash(h),
                    }
                }
                b.indices.hash(h);
                b.compute_normals.hash(h);
            }
            GeometryDesc::SpriteQuad => 10u8.hash(h),
            GeometryDesc::Ref(id) => {
                17u8.hash(h);
                id.hash(h);
            }
            GeometryDesc::Gpu { vertices, indices, count } => {
                18u8.hash(h);
                (vertices, indices, count).hash(h);
            }
            GeometryDesc::Unsupported(t) => t.hash(h),
            GeometryDesc::Capsule { radius, height, seg: s } => {
                11u8.hash(h);
                [*radius, *height].iter().for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Polyhedron { shape, radius, detail } => {
                12u8.hash(h);
                shape.hash(h);
                [*radius, *detail].iter().for_each(|v| f(h, *v));
            }
            GeometryDesc::Lathe { points, seg: s, start, sweep } => {
                13u8.hash(h);
                points.iter().flatten().chain([start, sweep]).for_each(|v| f(h, *v));
                seg(h, s);
            }
            GeometryDesc::Tube { points, closed, radius, seg: s } => {
                14u8.hash(h);
                points.iter().flatten().chain([radius]).for_each(|v| f(h, *v));
                closed.hash(h);
                seg(h, s);
            }
            GeometryDesc::Edges { source, threshold } => {
                15u8.hash(h);
                f(h, *threshold);
                Self::hash_geometry(source, h);
            }
            GeometryDesc::Wireframe { source } => {
                16u8.hash(h);
                Self::hash_geometry(source, h);
            }
        }
    }

    pub(super) fn build_mesh(desc: &GeometryDesc) -> MeshData {
        let rad = |d: f32| d.to_radians();
        let tau = std::f32::consts::TAU;
        match desc {
            GeometryDesc::Box { w, h, d, seg } => {
                let s = seg.of(&[1.0, 1.0, 1.0]);
                geometry::box_geometry(*w, *h, *d, s[0], s[1], s[2])
            }
            GeometryDesc::Sphere { radius, seg, start, sweep, lat_start, lat_sweep } => {
                let s = seg.of(&[32.0, 16.0]);
                geometry::sphere(*radius, s[0], s[1], rad(*start), rad(*sweep), rad(*lat_start), rad(*lat_sweep))
            }
            GeometryDesc::Plane { w, h, seg } => {
                let s = seg.of(&[1.0, 1.0]);
                geometry::plane(*w, *h, s[0], s[1])
            }
            GeometryDesc::Cylinder { top, bottom, height, seg, capped, start, sweep } => {
                let s = seg.of(&[32.0, 1.0]);
                geometry::cylinder(*top, *bottom, *height, s[0], s[1], !capped, rad(*start), rad(*sweep))
            }
            GeometryDesc::Torus { radius, tube, seg, start, sweep } => {
                let s = seg.of(&[16.0, 48.0]);
                let mut m = geometry::torus(*radius, *tube, s[0], s[1], rad(*sweep), 0.0, tau);
                if *start != 0.0 {
                    let q = glam::Quat::from_rotation_z(rad(*start));
                    for p in m.positions.iter_mut() {
                        *p = (q * Vec3::from(*p)).to_array();
                    }
                    for n in m.normals.iter_mut() {
                        *n = (q * Vec3::from(*n)).normalize_or_zero().to_array();
                    }
                }
                m
            }
            GeometryDesc::TorusKnot { radius, tube, seg, p, q } => {
                let s = seg.of(&[64.0, 8.0]);
                geometry::torus_knot(*radius, *tube, s[0], s[1], *p, *q)
            }
            GeometryDesc::Circle { radius, seg, start, sweep } => {
                let s = seg.of(&[32.0]);
                geometry::circle(*radius, s[0], rad(*start), rad(*sweep))
            }
            GeometryDesc::Ring { outer, inner, seg, start, sweep } => {
                let s = seg.of(&[32.0, 1.0]);
                geometry::ring(*inner, *outer, s[0], s[1], rad(*start), rad(*sweep))
            }
            GeometryDesc::Buffer(b) => {
                let n = b.positions.len() / 3;
                let mut m = MeshData {
                    positions: b.positions.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect(),
                    uvs: match &b.uvs {
                        Some(u) => u.chunks_exact(2).map(|c| [c[0], c[1]]).collect(),
                        None => vec![[0.0; 2]; n],
                    },
                    colors: b.colors.as_ref().map(|c| c.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect()),
                    indices: b.indices.clone(),
                    ..Default::default()
                };
                match &b.normals {
                    Some(nn) => m.normals = nn.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect(),
                    None if b.compute_normals => m.compute_normals(),
                    None => m.normals = vec![[0.0; 3]; n],
                }
                m
            }
            GeometryDesc::SpriteQuad => MeshData {
                positions: vec![[-0.5, -0.5, 0.0], [0.5, -0.5, 0.0], [0.5, 0.5, 0.0], [-0.5, 0.5, 0.0]],
                normals: vec![[0.0, 0.0, 1.0]; 4],
                uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
                indices: Some(vec![0, 1, 2, 0, 2, 3]),
                ..Default::default()
            },
            GeometryDesc::Capsule { radius, height, seg } => {
                let s = seg.of(&[16.0, 8.0]);
                geometry::capsule(*radius, *height, s[1], s[0])
            }
            GeometryDesc::Polyhedron { shape, radius, detail } => geometry::polyhedron(*shape, *radius, *detail),
            GeometryDesc::Lathe { points, seg, start, sweep } => {
                let s = seg.of(&[12.0]);
                geometry::lathe(points, s[0], rad(*start), rad(*sweep))
            }
            GeometryDesc::Tube { points, closed, radius, seg } => {
                let s = seg.of(&[64.0, 8.0]);
                geometry::tube(points, *closed, s[0], *radius, s[1])
            }
            GeometryDesc::Edges { source, threshold } => geometry::edges(&Self::build_mesh(source), *threshold),
            GeometryDesc::Wireframe { source } => geometry::wireframe(&Self::build_mesh(source)),
            GeometryDesc::Unsupported(_) | GeometryDesc::Ref(_) | GeometryDesc::Gpu { .. } => MeshData::default(),
        }
    }

    pub(super) fn line_indices(m: &MeshData, mode: Mode) -> Vec<u32> {
        let seq: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..m.vertex_count()).collect());
        let mut out = Vec::new();
        match mode {
            Mode::Wire => return m.wireframe_indices(),
            Mode::LineSegments => out = seq.chunks_exact(2).flatten().copied().collect(),
            Mode::LineStrip | Mode::LineLoop => {
                for w in seq.windows(2) {
                    out.extend_from_slice(&[w[0], w[1]]);
                }
                if mode == Mode::LineLoop && seq.len() > 1 {
                    out.extend_from_slice(&[seq[seq.len() - 1], seq[0]]);
                }
            }
            Mode::Tri | Mode::Points => {}
        }
        out
    }

    /// three's `computeLineDistances` (non-indexed only, as there), stored in
    /// the normal's x: lines are unlit. Cumulative along the vertices for a
    /// strip or loop, per pair for segments.
    pub(super) fn line_distances(m: &mut MeshData, mode: Mode) {
        if m.indices.is_some() {
            return;
        }
        let p = |i: usize| glam::DVec3::new(m.positions[i][0] as f64, m.positions[i][1] as f64, m.positions[i][2] as f64);
        let n = m.positions.len();
        let mut d = vec![0f64; n];
        if mode == Mode::LineSegments {
            let mut i = 0;
            while i + 1 < n {
                d[i] = if i == 0 { 0.0 } else { d[i - 1] };
                d[i + 1] = d[i] + p(i).distance(p(i + 1));
                i += 2;
            }
        } else {
            for i in 1..n {
                d[i] = d[i - 1] + p(i - 1).distance(p(i));
            }
        }
        m.normals.resize(n, [0.0; 3]);
        for (nm, v) in m.normals.iter_mut().zip(d) {
            *nm = [v as f32, 0.0, 0.0];
        }
    }

    /// Points as quads: four copies of each vertex with the corner in `uv`.
    pub(super) fn point_quads(m: &MeshData) -> MeshData {
        let seq: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..m.vertex_count()).collect());
        let mut out = MeshData { colors: m.colors.as_ref().map(|_| Vec::new()), ..Default::default() };
        let mut ix = Vec::with_capacity(seq.len() * 6);
        for (k, &i) in seq.iter().enumerate() {
            let i = i as usize;
            let Some(p) = m.positions.get(i) else { continue };
            for corner in [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] {
                out.positions.push(*p);
                out.normals.push([0.0, 0.0, 1.0]);
                out.uvs.push(corner);
                if let (Some(dst), Some(src)) = (out.colors.as_mut(), m.colors.as_ref()) {
                    dst.push(src.get(i).copied().unwrap_or([1.0; 3]));
                }
            }
            let b = (k * 4) as u32;
            ix.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        }
        out.indices = Some(ix);
        out
    }

    pub(super) fn ensure_geometry(&mut self, desc: &GeometryDesc, mode: Mode) -> u64 {
        // A def is keyed by its id alone (its content never changes); one
        // that never arrived draws nothing under a key of its own.
        let def = match desc {
            GeometryDesc::Ref(id) => self.defs.get(id),
            _ => None,
        };
        let key = match (desc, def) {
            (GeometryDesc::Ref(id), None) => Self::geometry_key(&GeometryDesc::Unsupported(u32::MAX - *id), mode),
            _ => Self::geometry_key(desc, mode),
        };
        if let Some(g) = self.geoms.get_mut(&key) {
            g.used = self.frame_no;
            return key;
        }
        let mut m = Self::build_mesh(def.unwrap_or(desc));
        if mode == Mode::Points {
            m = Self::point_quads(&m);
        }
        if matches!(mode, Mode::LineStrip | Mode::LineLoop | Mode::LineSegments) {
            Self::line_distances(&mut m, mode);
        }
        let mut verts: Vec<f32> = Vec::with_capacity(m.positions.len() * 8);
        for i in 0..m.positions.len() {
            verts.extend_from_slice(&m.positions[i]);
            verts.extend_from_slice(m.normals.get(i).unwrap_or(&[0.0; 3]));
            verts.extend_from_slice(m.uvs.get(i).unwrap_or(&[0.0; 2]));
        }
        let colors: Vec<f32> = match &m.colors {
            Some(c) => c.iter().flatten().copied().collect(),
            None => vec![1.0; m.positions.len() * 3],
        };
        let (indices, groups) = if mode.lines() {
            (Self::line_indices(&m, mode), Vec::new())
        } else {
            (m.indices.clone().unwrap_or_else(|| (0..m.vertex_count()).collect()), m.groups.clone())
        };
        let (vdata, cdata, idata): (&[u8], &[u8], &[u8]) =
            (bytemuck::cast_slice(&verts), bytemuck::cast_slice(&colors), bytemuck::cast_slice(&indices));
        let sizes = (padded_size(vdata), padded_size(cdata), padded_size(idata));
        let (vbuf, cbuf, ibuf) = match self.spare.iter().position(|g| (g.vbuf.size(), g.cbuf.size(), g.ibuf.size()) == sizes) {
            Some(i) => {
                let g = self.spare.swap_remove(i);
                fill_buffer(&self.queue, &g.vbuf, vdata);
                fill_buffer(&self.queue, &g.cbuf, cdata);
                fill_buffer(&self.queue, &g.ibuf, idata);
                (g.vbuf, g.cbuf, g.ibuf)
            }
            None => {
                let dev = &self.device;
                (
                    init_buffer(dev, &self.queue, "r3d-vertices", vdata, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
                    init_buffer(dev, &self.queue, "r3d-colors", cdata, wgpu::BufferUsages::VERTEX),
                    init_buffer(dev, &self.queue, "r3d-indices", idata, wgpu::BufferUsages::INDEX),
                )
            }
        };
        let g = GpuGeom {
            vbuf,
            cbuf,
            ibuf,
            count: indices.len() as u32,
            groups,
            has_color: m.colors.is_some(),
            bounds: m.bounds(),
            sphere: m.bounding_sphere(),
            used: self.frame_no,
            // Points are copied into quads, so their vertices are no longer the geometry's.
            deform: match def.unwrap_or(desc) {
                GeometryDesc::Buffer(b) if mode != Mode::Points => DeformSource::new(&self.device, &self.queue, b),
                _ => None,
            },
        };
        self.geoms.insert(key, g);
        key
    }
}

/// Draws a geometry's range, or the mesh a GPU program filled in its place.
pub(super) fn draw_geometry(pass: &mut wgpu::RenderPass, g: &GpuGeom, mesh: Option<&GpuMesh>, range: (u32, u32), first: u32, copies: u32, indirect: Option<&wgpu::Buffer>) {
    let indirect = mesh.and_then(|m| m.indirect.as_ref()).or(indirect);
    match mesh {
        Some(GpuMesh { indices: None, .. }) => match indirect {
            Some(b) => pass.draw_indirect(b, 0),
            None => pass.draw(range.0..range.0 + range.1, first..first + copies),
        },
        _ => {
            let indices = mesh.and_then(|m| m.indices.as_ref()).unwrap_or(&g.ibuf);
            pass.set_index_buffer(indices.slice(..), wgpu::IndexFormat::Uint32);
            match indirect {
                Some(b) => pass.draw_indexed_indirect(b, 0),
                None => pass.draw_indexed(range.0..range.0 + range.1, 0, first..first + copies),
            }
        }
    }
}
