//! Geometry on the GPU: built from its description once, kept while frames draw it.

use super::*;
use crate::folds::Asked;
use crate::geometry::Vertices;
use crate::scene::BufferDesc;
use crate::within::octahedral;

/// How a geometry's index buffer is built: triangles, or one of the line
/// expansions (all drawn as line lists).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Mode {
    Tri,
    Wire,
    /// Pairs of a GPU program's vertices, or of a model's that move.
    LineSegments,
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
    pub(super) middle: Vec3,
    /// Whether it shuts something in; of one that moved, once something asks (`Renderer3D::closes`).
    pub(super) closed: Option<bool>,
    /// It fills the box around it.
    pub(super) is_box: bool,
    /// How large its triangles are together, in its own space.
    pub(super) area: f32,
    /// Whether its vertices say how far its flat faces lie under the round shape they stand for, which only shadows ask.
    pub(super) bulges: bool,
    /// How curved and thick it is at each vertex, which only light inside it asks, and what it was before it moved (`Within`).
    pub(super) inner: Option<wgpu::Buffer>,
    /// `inner` has the first two.
    pub(super) measured: bool,
    pub(super) used: u64,
    /// The frame it is from, its def as it is, and whether it never changes.
    pub(super) made: u64,
    pub(super) def: Option<u32>,
    pub(super) stays: bool,
    pub(super) prepared: bool,
    /// A line is drawn whole: its width, its joins and its caps are its shape.
    pub(super) line: bool,
    /// Why there is nothing in it, or not all of it.
    pub(super) flaw: Option<String>,
    pub(super) deform: Option<DeformSource>,
    pub(super) band: Option<BandSource>,
    /// The middle of a line in metres at each vertex.
    pub(super) middles: Option<wgpu::Buffer>,
}

/// How a geometry's uvs lie on it (`charts::Lay` per vertex), beside it: only what a material asks for is measured.
pub(super) struct GpuLaid {
    pub(super) buf: wgpu::Buffer,
    pub(super) used: u64,
    pub(super) flaw: Option<String>,
}

/// Where a geometry folds (`folds`), beside it.
pub(super) struct GpuFolds {
    pub(super) buf: wgpu::Buffer,
    /// Whether it has any edges, and any creases.
    pub(super) has: [bool; 2],
    /// Where the longest side around each vertex begins in it, and the shortest of these.
    pub(super) sides: u32,
    pub(super) finest: f32,
    pub(super) used: u64,
}

pub(super) type FoldsKey = (u64, Asked);

/// Keeps a mesh cut up to be pushed apart from the same one as it is.
const PUSHED: u64 = 0x9e37_79b9_7f4a_7c15;

/// What was kept of a draw's geometry, by key.
pub(super) struct Kept {
    pub(super) geom: u64,
    pub(super) laid: Option<u64>,
    pub(super) folds: Option<FoldsKey>,
}

/// `of` as groups of `N`, without what is left over.
fn whole<const N: usize>(of: &[f32]) -> Vec<[f32; N]>
where
    [f32; N]: bytemuck::Pod,
{
    bytemuck::cast_slice(&of[..of.len() / N * N]).to_vec()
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
        match desc {
            GeometryDesc::Shape(shape) => {
                0u8.hash(h);
                shape.words.hash(h);
            }
            GeometryDesc::Volume(size) => {
                1u8.hash(h);
                size.to_array().iter().for_each(|v| f(h, *v));
            }
            GeometryDesc::Buffer(b) => {
                9u8.hash(h);
                b.positions.iter().for_each(|v| f(h, *v));
                for arr in [&b.normals, &b.uvs, &b.seconds, &b.colors] {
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
                b.parts.iter().for_each(|g| (g.start, g.count, &g.part).hash(h));
            }
            GeometryDesc::Line { source, line } => {
                19u8.hash(h);
                line.words().hash(h);
                Self::hash_geometry(source, h);
            }
            GeometryDesc::SpriteQuad => 10u8.hash(h),
            GeometryDesc::Moved { of, .. } => {
                20u8.hash(h);
                of.hash(h);
            }
            GeometryDesc::Ref(id) => {
                17u8.hash(h);
                id.hash(h);
            }
            GeometryDesc::Gpu { vertices, indices, count, .. } => {
                18u8.hash(h);
                (vertices, indices, count).hash(h);
            }
            GeometryDesc::Unsupported(t) => t.hash(h),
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

    /// `triangles`: drawn as such, so what can't be is left out.
    pub(super) fn build_mesh(desc: &GeometryDesc, triangles: bool) -> MeshData {
        match desc {
            GeometryDesc::Shape(shape) => MeshData::of_shape(shape).unwrap_or_else(|e| MeshData { flaw: Some(e), ..Default::default() }),
            GeometryDesc::Volume(size) => {
                let corners: Vec<Vec3> = (0..8).map(|i| Vec3::new((i & 1) as f32 - 0.5, (i >> 1 & 1) as f32 - 0.5, (i >> 2) as f32 - 0.5) * *size).collect();
                // Two triangles a side, facing out.
                let sides = [[1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4], [4, 5, 7, 6], [0, 2, 3, 1]];
                MeshData {
                    normals: vec![[0.0; 3]; 8],
                    uvs: vec![[0.0; 2]; 8],
                    positions: corners.iter().map(|c| c.to_array()).collect(),
                    indices: Some(sides.iter().flat_map(|[a, b, c, d]| [*a, *b, *c, *a, *c, *d]).collect()),
                    ..Default::default()
                }
            }
            GeometryDesc::Buffer(b) => {
                let n = b.positions.len() / 3;
                let mut m = MeshData {
                    positions: whole::<3>(&b.positions),
                    uvs: match &b.uvs {
                        Some(u) => whole::<2>(u),
                        None => vec![[0.0; 2]; n],
                    },
                    seconds: b.seconds.as_deref().map_or(Vec::new(), |u| bytemuck::cast_slice(u).to_vec()),
                    colors: b.colors.as_deref().map(|c| whole(c)),
                    indices: b.indices.clone(),
                    groups: b.parts.clone(),
                    ..Default::default()
                };
                if let Some(nn) = &b.normals {
                    m.normals = whole::<3>(nn);
                }
                if triangles {
                    m.flaw = m.sound();
                }
                match &b.normals {
                    Some(_) => {}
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
            GeometryDesc::Edges { source, .. } | GeometryDesc::Wireframe { source } => {
                let of = Self::build_mesh(source, true);
                let lines = match desc {
                    GeometryDesc::Edges { threshold, .. } => geometry::edges(&of, *threshold),
                    _ => geometry::wireframe(&of),
                };
                MeshData { flaw: of.flaw, ..lines }
            }
            GeometryDesc::Line { source, line } => line.mesh(&Self::build_mesh(source, false)),
            GeometryDesc::Unsupported(_) | GeometryDesc::Ref(_) | GeometryDesc::Moved { .. } | GeometryDesc::Gpu { .. } => MeshData::default(),
        }
    }

    pub(super) fn line_indices(m: &MeshData, mode: Mode) -> Vec<u32> {
        let seq: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..m.vertex_count()).collect());
        match mode {
            Mode::Wire => m.wireframe_indices(),
            Mode::LineSegments => seq.chunks_exact(2).flatten().copied().collect(),
            Mode::Tri | Mode::Points => Vec::new(),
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

    /// `desc` on the GPU, and where `unit` says how long its units are, how its uvs lie on it. `shadows`: some may fall on it; `inner`: light gets into it;
    /// `folds`: the materials on it, which may lie where it folds, and how long its units are.
    pub(super) fn ensure_geometry(&mut self, desc: &GeometryDesc, mode: Mode, unit: Option<Vec3>, shadows: bool, inner: bool, folds: Option<(&[Arc<MaterialDesc>], Vec3)>, pushed: bool) -> Kept {
        let defs = std::mem::take(&mut self.defs);
        let mut built = None;
        let keys = self.ensure_geometry_of(&mut built, &defs, desc, mode, unit, shadows && mode == Mode::Tri, inner && mode == Mode::Tri, folds.filter(|_| mode == Mode::Tri), pushed && mode == Mode::Tri);
        self.defs = defs;
        if let Some(m) = built.filter(|_| mode == Mode::Tri && self.geoms.get(&keys.geom).is_some_and(|g| g.made == self.frame_no && !g.line)) {
            self.built_mesh(keys.geom, m);
        }
        keys
    }

    #[allow(clippy::too_many_arguments)]
    fn ensure_geometry_of(&mut self, built: &mut Option<MeshData>, defs: &HashMap<u32, GeometryDesc>, desc: &GeometryDesc, mode: Mode, unit: Option<Vec3>, bulges: bool, inner: bool, folds: Option<(&[Arc<MaterialDesc>], Vec3)>, pushed: bool) -> Kept {
        // A def is keyed by its id alone (its content never changes); one
        // that never arrived draws nothing under a key of its own.
        let of = if let GeometryDesc::Line { source, .. } = desc { source } else { desc };
        let id = match of {
            GeometryDesc::Ref(id) => Some(*id),
            _ => None,
        };
        let def = id.and_then(|id| defs.get(&id));
        let key = match (id, def) {
            (Some(id), None) => Self::geometry_key(&GeometryDesc::Unsupported(u32::MAX - id), mode),
            _ => Self::geometry_key(desc, mode),
        };
        let key = if pushed { key ^ PUSHED } else { key };
        let build = || {
            let m = match (desc, def) {
                (GeometryDesc::Line { line, .. }, Some(def)) => line.mesh(&Self::build_mesh(def, false)),
                _ => Self::build_mesh(def.unwrap_or(desc), matches!(mode, Mode::Tri | Mode::Wire)),
            };
            if pushed { m.pushed() } else { m }
        };
        if let (GeometryDesc::Ref(id), Some(GeometryDesc::Buffer(b)), Mode::Tri, false) = (desc, def, mode, pushed || self.geoms.contains_key(&key)) {
            self.move_geometry(defs, *id, b, key, bulges);
        }
        if let Some(g) = self.geoms.get_mut(&key) {
            g.used = self.frame_no;
            if bulges && !g.bulges {
                g.bulges = true;
                let m = build();
                fill_buffer(&self.queue, &g.cbuf, bytemuck::cast_slice(&colors(m.vertices(), true)));
                *built = Some(m);
            }
        } else {
            let m = build();
            let mut g = self.new_geometry(def.unwrap_or(desc), &m, mode, bulges);
            g.line = matches!(desc, GeometryDesc::Line { .. });
            g.def = id.filter(|_| !pushed && !g.line);
            self.geoms.insert(key, g);
            *built = Some(m);
        }
        let g = &self.geoms[&key];
        // Folds stay where they are on a body that moves.
        let asked = folds.and_then(|(materials, unit)| stack::asked(materials, g.bounds, unit));
        let still = asked.is_some() && g.deform.is_some();
        if inner && !g.measured || still && g.inner.is_none() {
            let m = built.get_or_insert_with(build);
            let mut found = if inner { crate::within::measure(m, &mut self.nets, self.frame_no) } else { vec![Within::UNKNOWN; m.positions.len()] };
            if g.deform.is_some() {
                for (i, v) in found.iter_mut().enumerate() {
                    (v.at, v.facing) = (m.positions[i], octahedral(Vec3::from(*m.normals.get(i).unwrap_or(&[0.0; 3]))));
                }
            }
            let buf = init_buffer(&self.device, &self.queue, "r3d-inner", bytemuck::cast_slice(&found), wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC);
            let g = self.geoms.get_mut(&key).unwrap();
            g.measured = inner;
            // This frame may have drawn with the one before.
            drop(g.inner.replace(buf));
        }
        let folds = asked.map(|asked| (key, asked));
        if let Some(of) = folds {
            if !self.folded.contains_key(&of) {
                let crate::folds::Found { words, has, sides, finest } = crate::folds::found(built.get_or_insert_with(build), &of.1);
                let bytes: &[u8] = bytemuck::cast_slice(&words);
                let fits = bytes.len() as u64 <= self.device.limits().max_storage_buffer_binding_size;
                if !fits {
                    self.issues.push("a mesh has too many edges for a layer on its edges or in its creases: nothing lies there".into());
                }
                let buf = init_buffer(&self.device, &self.queue, "r3d-folds", if fits { bytes } else { &[0; 48] }, wgpu::BufferUsages::STORAGE);
                self.folded.insert(of, GpuFolds { buf, has, sides, finest: if fits { finest } else { f32::INFINITY }, used: 0 });
            }
            self.folded.get_mut(&of).unwrap().used = self.frame_no;
        }
        self.shape_errors.extend(self.geoms[&key].flaw.as_ref().map(|e| (id.unwrap_or(0), e.clone())));
        let Some(unit) = unit else { return Kept { geom: key, laid: None, folds } };

        let laid = {
            let mut h = std::collections::hash_map::DefaultHasher::new();
            (key, unit.to_array().map(f32::to_bits)).hash(&mut h);
            h.finish()
        };
        if let Some(l) = self.laid.get_mut(&laid) {
            l.used = self.frame_no;
            return Kept { geom: key, laid: Some(laid), folds };
        }
        // The host sees by itself that there are none.
        let uvless = matches!(def.unwrap_or(desc), GeometryDesc::Buffer(b) if b.uvs.is_none());
        let measured = charts::measure(built.get_or_insert_with(build), unit);
        let data: &[u8] = bytemuck::cast_slice(&measured.verts);
        let buf = match self.spare_laid.iter().position(|b| b.size() == padded_size(data)) {
            Some(i) => {
                let b = self.spare_laid.swap_remove(i);
                fill_buffer(&self.queue, &b, data);
                b
            }
            None => init_buffer(&self.device, &self.queue, "r3d-laid", data, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC),
        };
        self.laid.insert(laid, GpuLaid { buf, used: self.frame_no, flaw: measured.flaw().filter(|_| !uvless) });
        Kept { geom: key, laid: Some(laid), folds }
    }

    /// Def `id` in the buffers of the def it is but for its vertices, where nothing draws that one any more: `b`, under `key`.
    fn move_geometry(&mut self, defs: &HashMap<u32, GeometryDesc>, id: u32, b: &BufferDesc, key: u64, bulges: bool) {
        let Some(of) = self.remade.get(&id).filter(|of| !defs.contains_key(of)) else { return };
        let old = Self::geometry_key(&GeometryDesc::Ref(*of), Mode::Tri);
        let positions: &[[f32; 3]] = bytemuck::cast_slice(&b.positions);
        let same = |g: &GpuGeom| g.flaw.is_none() && g.deform.is_none() && g.vbuf.size() == positions.len() as u64 * 32;
        if !self.geoms.get(&old).is_some_and(same) {
            return;
        }
        let mut v = Vertices {
            positions,
            normals: b.normals.as_deref().map_or(&[], bytemuck::cast_slice),
            uvs: b.uvs.as_deref().map_or(&[], bytemuck::cast_slice),
            seconds: b.seconds.as_deref().map_or(&[], bytemuck::cast_slice),
            colors: b.colors.as_deref().map(bytemuck::cast_slice),
            indices: b.indices.as_deref(),
        };
        let smooth = if b.compute_normals && b.normals.is_none() { v.smooth_normals() } else { Vec::new() };
        if !smooth.is_empty() {
            v.normals = &smooth;
        }
        // What isn't a number is told of, and left out, by building it anew.
        let (laid, bounds, numbers) = v.laid();
        if !numbers {
            return;
        }
        let mut g = self.geoms.remove(&old).unwrap();
        self.clusters.forget(old);
        fill_buffer(&self.queue, &g.vbuf, bytemuck::cast_slice(&laid));
        if bulges || g.bulges {
            fill_buffer(&self.queue, &g.cbuf, bytemuck::cast_slice(&colors(v, bulges)));
        }
        g.inner.take().iter().for_each(wgpu::Buffer::destroy);
        let is_box = bounds.is_some_and(|around| v.is_box_in(around));
        let g = GpuGeom { bounds, middle: middle(bounds), closed: None, is_box, area: v.area(), bulges, measured: false, used: self.frame_no, made: self.frame_no, def: Some(id), stays: b.stays, prepared: b.prepared, ..g };
        self.geoms.insert(key, g);
    }

    /// Whether the geometry under `key`, of a draw of `desc`, shuts something in.
    pub(super) fn closes(&mut self, key: u64, desc: &GeometryDesc) -> bool {
        let g = self.geoms.get_mut(&key).unwrap();
        *g.closed.get_or_insert_with(|| match desc {
            GeometryDesc::Ref(id) => self.defs.get(id).is_some_and(|def| Self::build_mesh(def, true).vertices().closed()),
            _ => false,
        })
    }

    fn new_geometry(&mut self, desc: &GeometryDesc, built: &MeshData, mode: Mode, bulges: bool) -> GpuGeom {
        let quads;
        let m = match mode {
            Mode::Points => {
                quads = Self::point_quads(built);
                &quads
            }
            _ => built,
        };
        let v = m.vertices();
        let (verts, colors) = (v.laid().0, colors(v, bulges));
        let (indices, groups): (std::borrow::Cow<[u32]>, _) = if mode.lines() {
            (Self::line_indices(m, mode).into(), Vec::new())
        } else {
            (m.indices.as_deref().map_or_else(|| (0..m.vertex_count()).collect(), std::borrow::Cow::Borrowed), m.groups.clone())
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
                g.inner.iter().for_each(wgpu::Buffer::destroy);
                (g.vbuf, g.cbuf, g.ibuf)
            }
            None => {
                let dev = &self.device;
                (
                    init_buffer(dev, &self.queue, "r3d-vertices", vdata, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
                    init_buffer(dev, &self.queue, "r3d-colors", cdata, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE),
                    init_buffer(dev, &self.queue, "r3d-indices", idata, wgpu::BufferUsages::INDEX),
                )
            }
        };
        let band = m.band.as_ref().and_then(|b| BandSource::new(&self.device, &self.queue, b));
        let mut flaw = built.flaw.clone();
        if m.band.is_some() && band.is_none() && !m.positions.is_empty() {
            flaw = Some("a line has more points than this device can draw at once: it is left out".into());
        }
        let bounds = v.bounds();
        GpuGeom {
            vbuf,
            cbuf,
            ibuf,
            count: indices.len() as u32,
            groups,
            has_color: m.colors.is_some(),
            bounds,
            middle: middle(bounds),
            closed: Some(v.closed()),
            is_box: v.is_box(),
            area: if mode == Mode::Tri { v.area() } else { 0.0 },
            bulges,
            inner: None,
            measured: false,
            used: self.frame_no,
            made: self.frame_no,
            def: None,
            stays: matches!(desc, GeometryDesc::Buffer(b) if b.stays),
            prepared: matches!(desc, GeometryDesc::Buffer(b) if b.prepared),
            line: false,
            flaw,
            band,
            middles: (m.middles.len() == m.positions.len() && !m.middles.is_empty())
                .then(|| init_buffer(&self.device, &self.queue, "r3d-line-middles", bytemuck::cast_slice(&m.middles), wgpu::BufferUsages::STORAGE)),
            // Points are copied into quads, so their vertices are no longer the geometry's.
            deform: match desc {
                GeometryDesc::Buffer(b) if mode != Mode::Points => DeformSource::new(&self.device, &self.queue, b),
                _ => None,
            },
        }
    }
}

fn middle(bounds: Option<(Vec3, Vec3)>) -> Vec3 {
    bounds.map_or(Vec3::ZERO, |(lo, hi)| (lo + hi) * 0.5)
}

/// Each vertex's colour and how far its faces bulge, 0 without `bulges`. One with second uvs has them for its green and blue, its
/// colour in one number, eight bits of each root, and -1 less the bulge for that, which none else has (`mesh/vertex.wgsl`).
pub(super) fn colors(m: Vertices, bulges: bool) -> Vec<f32> {
    let mut out = [1.0, 1.0, 1.0, 0.0].repeat(m.positions.len());
    if let Some(colors) = m.colors {
        out.chunks_exact_mut(4).zip(colors).for_each(|(v, c)| v[..3].copy_from_slice(c));
    }
    if bulges {
        out.chunks_exact_mut(4).zip(m.bulges()).for_each(|(v, b)| v[3] = b);
    }
    out.chunks_exact_mut(4).zip(m.seconds).for_each(|(v, uv)| {
        let [r, g, b] = [v[0], v[1], v[2]].map(|c| (c.clamp(0.0, 1.0).sqrt() * 255.0).round());
        v.copy_from_slice(&[r * 65536.0 + g * 256.0 + b, uv[0], uv[1], -1.0 - v[3]]);
    });
    out
}

/// Draws a geometry's range, or the mesh a GPU program filled in its place, once for each copy. `indirect` says by itself how many.
pub(super) fn draw_geometry(pass: &mut crate::record::Pass, g: &GpuGeom, mesh: Option<&GpuMesh>, range: (u32, u32), copies: impl IntoIterator<Item = Run>, indirect: Option<&wgpu::Buffer>) {
    let indirect = mesh.and_then(|m| m.indirect.as_ref()).or(indirect);
    let range = range.0..range.0 + range.1;
    let indices = match mesh {
        Some(GpuMesh { indices: None, .. }) => None,
        _ => Some(mesh.and_then(|m| m.indices.as_ref()).unwrap_or(&g.ibuf)),
    };
    if let Some(indices) = indices {
        pass.set_index_buffer(indices.slice(..), wgpu::IndexFormat::Uint32);
    }
    match (indirect, indices) {
        (Some(b), Some(_)) => pass.draw_indexed_indirect(b, 0),
        (Some(b), None) => pass.draw_indirect(b, 0),
        (None, Some(_)) => copies.into_iter().for_each(|c| pass.draw_indexed(range.clone(), 0, c.first..c.first + c.count)),
        (None, None) => copies.into_iter().for_each(|c| pass.draw(range.clone(), c.first..c.first + c.count)),
    }
}
