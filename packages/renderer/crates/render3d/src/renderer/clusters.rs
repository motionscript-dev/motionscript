//! Draws a mesh of many triangles by its clusters (`ms_clusters`): a compute pass picks, of every copy, those that are as fine as the
//! picture shows, and one indirect call draws them all with the material's own shader. Only where `Shared3D::cluster_pixels` says so,
//! and only the picture: shadows, mirrors and the wide view draw the whole mesh. See docs-3d-clusters.md.

use super::*;
use draws::Placed;
use ms_clusters::{Cluster, NONE};

/// Below as many triangles a mesh is drawn as it is.
const LEAST: usize = 10_000;
/// How many clusters one workgroup looks at, how many items a block of sums has, and how many groups a row of them (`shaders/clusters.wgsl`).
const CHUNK: usize = 64;
const BLOCK: u32 = 256;
const ACROSS: u32 = 32768;
/// The CPU leaves out what the GPU would, less what rounding may make of it.
const SLACK: f32 = 1.01;
/// A corner of the index buffer names its slot in as many bits.
const SLOTS: u64 = 1 << 24;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CutU {
    sides: [[f32; 4]; 5],
    eye: [f32; 3],
    scale: f32,
    pixels: f32,
    across: u32,
    items: u32,
    clusters: u32,
    groups_at: u32,
    triangles_at: u32,
    pad: [u32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct PlaceU {
    rows: [[f32; 4]; 3],
    eye: [f32; 3],
    size: f32,
    instance: u32,
    one_sided: u32,
    pad: [u32; 2],
}

/// Clusters one after another whose errors are alike: the smallest that made any, and the largest a parent has.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Span {
    made: f32,
    parent: f32,
}

impl Span {
    const NOTHING: Span = Span { made: f32::INFINITY, parent: 0.0 };

    fn with(self, o: Span) -> Span {
        Span { made: self.made.min(o.made), parent: self.parent.max(o.parent) }
    }

    /// Whether any of it may be drawn with an error of `most` at the farthest and `least` at the nearest.
    fn may(&self, least: f32, most: f32) -> bool {
        self.made <= most && self.parent > least
    }
}

struct Level {
    span: Span,
    chunks: std::ops::Range<u32>,
    /// How many triangles the mesh has where nothing finer than this is drawn: no choice from here on has more.
    triangles: u32,
}

/// A mesh's clusters on the GPU, each level's after the one it was made from.
struct GpuClusters {
    /// Clusters, groups and triangles; and which of the mesh's vertices a cluster's are.
    mesh: wgpu::Buffer,
    corners: wgpu::Buffer,
    clusters: u32,
    groups_at: u32,
    triangles_at: u32,
    chunks: Vec<Span>,
    levels: Vec<Level>,
    /// What all of its groups are inside.
    sphere: (Vec3, f32),
}

/// Which of a mesh's chunks one of its copies may be drawn with, and the triangles that is at most.
fn chosen(levels: &[Level], chunks: &[Span], least: f32, most: f32, mut take: impl FnMut(u32)) -> u32 {
    let mut bound = None;
    for l in levels.iter().filter(|l| l.span.may(least, most)) {
        for k in l.chunks.clone().filter(|k| chunks[*k as usize].may(least, most)) {
            bound.get_or_insert(l.triangles);
            take(k);
        }
    }
    bound.unwrap_or(0)
}

/// `clusters` as the GPU looks through them: level by level, those of large errors first.
fn in_order(c: &ms_clusters::Clusters) -> (Vec<Cluster>, Vec<Span>, Vec<Level>) {
    let error = |g: u32, none: f32| if g == NONE { none } else { c.groups[g as usize].error };
    let span = |c: &Cluster| Span { made: error(c.made, 0.0), parent: error(c.parent, f32::INFINITY) };
    let mut all: Vec<Cluster> = c.clusters.clone();
    all.sort_by(|a, b| a.level.cmp(&b.level).then(span(b).parent.total_cmp(&span(a).parent)));
    let (mut sorted, mut chunks, mut levels) = (Vec::with_capacity(all.len()), Vec::new(), Vec::new());
    let mut roots = 0;
    for level in all.chunk_by(|a, b| a.level == b.level) {
        let first = chunks.len() as u32;
        chunks.extend(level.chunks(CHUNK).map(|l| l.iter().map(span).fold(Span::NOTHING, Span::with)));
        let own = |only: bool| level.iter().filter(|c| !only || c.parent == NONE).map(|c| c.triangles as u32).sum::<u32>();
        levels.push(Level { span: chunks[first as usize..].iter().copied().fold(Span::NOTHING, Span::with), chunks: first..chunks.len() as u32, triangles: own(false) + roots });
        roots += own(true);
        sorted.extend_from_slice(level);
        // A chunk is of one level: what fills it up is never drawn.
        sorted.resize(chunks.len() * CHUNK, Cluster { made: NONE, parent: NONE, ..Default::default() });
    }
    (sorted, chunks, levels)
}

/// The clusters of a renderer's meshes, and the buffers its frames choose them in, one after another.
#[derive(Default)]
pub(super) struct Clustered {
    meshes: HashMap<u64, GpuClusters>,
    work: Vec<Work>,
}

struct Work {
    tally: wgpu::Buffer,
    slots: wgpu::Buffer,
    indices: wgpu::Buffer,
    args: wgpu::Buffer,
}

impl Clustered {
    pub(super) fn destroy(&mut self) {
        self.meshes.drain().for_each(|(_, m)| m.destroy());
        for w in self.work.drain(..) {
            [w.tally, w.slots, w.indices, w.args].iter().for_each(wgpu::Buffer::destroy);
        }
    }

    pub(super) fn forget(&mut self, geom: u64) {
        self.meshes.remove(&geom).iter().for_each(GpuClusters::destroy);
    }
}

impl GpuClusters {
    fn destroy(&self) {
        self.mesh.destroy();
        self.corners.destroy();
    }
}

/// What draws one item by its clusters.
pub(super) struct Cut {
    group: wgpu::BindGroup,
    indices: wgpu::Buffer,
    args: wgpu::Buffer,
}

impl Cut {
    /// With the pipeline that is set, one of a [`PipeKey::clustered`].
    pub(super) fn draw(&self, pass: &mut wgpu::RenderPass, it: &Item) {
        pass.set_bind_group(1, &self.group, &[(it.uniform as u64 * DRAW_STRIDE) as u32]);
        pass.set_index_buffer(self.indices.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed_indirect(&self.args, 0);
    }
}

/// A frame's, by the uniforms of what they draw.
#[derive(Default)]
pub(super) struct Cuts(HashMap<u32, Cut>);

impl Cuts {
    pub(super) fn of(&self, it: &Item, view: View) -> Option<&Cut> {
        self.0.get(&it.uniform).filter(|_| view == View::Picture)
    }
}

pub(super) struct Passes {
    draw_layout: wgpu::BindGroupLayout,
    pipe_layout: wgpu::PipelineLayout,
    layout: wgpu::BindGroupLayout,
    /// In the order they run.
    steps: [wgpu::ComputePipeline; 4],
}

fn storage(binding: u32, visibility: wgpu::ShaderStages, read_only: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None }, count: None }
}

fn uniform(binding: u32, visibility: wgpu::ShaderStages, has_dynamic_offset: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset, min_binding_size: None }, count: None }
}

impl Shared3D {
    fn cluster_passes(&self) -> &Passes {
        self.clusters.get_or_init(|| {
            use wgpu::ShaderStages as S;
            let device = &self.device;
            let draw = [uniform(0, S::VERTEX_FRAGMENT, true), storage(1, S::FRAGMENT, true), storage(2, S::FRAGMENT, true), storage(3, S::VERTEX, true)];
            let draw_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-clustered"),
                entries: &draw.into_iter().chain((4..9).map(|i| storage(i, S::VERTEX, true))).collect::<Vec<_>>(),
            });
            let pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("r3d-clustered"),
                bind_group_layouts: &[Some(&self.frame_layout), Some(&draw_layout), Some(&self.maps_layout)],
                immediate_size: 0,
            });
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-clusters"),
                entries: &std::iter::once(uniform(0, S::COMPUTE, false)).chain((1..8).map(|i| storage(i, S::COMPUTE, i < 4))).collect::<Vec<_>>(),
            });
            let own = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-clusters"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-clusters"), source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/clusters.wgsl").into()) });
            let steps = ["mark", "add", "total", "write"].map(|entry| {
                device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: Some("r3d-clusters"), layout: Some(&own), module: &module, entry_point: Some(entry), compilation_options: Default::default(), cache: None })
            });
            Passes { draw_layout, pipe_layout, layout, steps }
        })
    }

    pub(super) fn clustered_layout(&self, program: Option<&user_programs::Program3D>) -> wgpu::PipelineLayout {
        let passes = self.cluster_passes();
        program.map_or_else(|| passes.pipe_layout.clone(), |p| {
            self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("user-clustered"),
                bind_group_layouts: &[Some(&self.frame_layout), Some(&passes.draw_layout), Some(&self.map_layout), Some(&p.layout)],
                immediate_size: 0,
            })
        })
    }
}

/// The planes a view is on the positive side of, but for its far end, each of length one.
fn sides(view_proj: Mat4) -> [[f32; 4]; 5] {
    let r = view_proj.transpose();
    [r.w_axis, r.w_axis + r.x_axis, r.w_axis - r.x_axis, r.w_axis + r.y_axis, r.w_axis - r.y_axis].map(|p| {
        let long = p.truncate().length();
        // An orthographic view has nothing behind it.
        if long > 1e-12 { (p / long).to_array() } else { [0.0, 0.0, 0.0, 1.0] }
    })
}

impl Renderer3D {
    /// Has the clusters of a mesh of many triangles, for as long as its geometry is kept.
    pub(super) fn cluster(&mut self, geom: u64, m: &MeshData) {
        let Some(indices) = m.indices.as_ref().filter(|i| self.shared.cluster_pixels.is_some() && i.len() / 3 >= LEAST) else { return };
        let n = m.positions.len();
        // Its bounds are the frame's; a vertex without one is drawn from the buffer as it is.
        if m.normals.len() != n || !m.positions.iter().flatten().all(|v| v.is_finite()) {
            return;
        }
        let uvs = if m.uvs.len() == n { &m.uvs[..] } else { &[] };
        let threads = if cfg!(target_arch = "wasm32") { 1 } else { 6 };
        let made = ms_clusters::build(&ms_clusters::Mesh { positions: &m.positions, normals: &m.normals, uvs, indices }, threads);
        let (clusters, chunks, levels) = in_order(&made);
        let mut words: Vec<u32> = Vec::with_capacity(clusters.len() * 10 + made.groups.len() * 5 + made.triangles.len() / 3);
        for c in &clusters {
            words.extend(c.sphere.map(f32::to_bits));
            words.push(u32::from_le_bytes(c.cone.map(|v| v as u8)));
            words.extend([c.made, c.parent, c.first_vertex, c.first_triangle, u32::from_le_bytes([c.vertices, c.triangles, c.level, 0])]);
        }
        let groups_at = words.len() as u32;
        words.extend(made.groups.iter().flat_map(|g| [g.sphere[0], g.sphere[1], g.sphere[2], g.sphere[3], g.error]).map(f32::to_bits));
        let triangles_at = words.len() as u32;
        words.extend(made.triangles.chunks_exact(3).map(|t| u32::from_le_bytes([t[0], t[1], t[2], 0])));
        let most = self.device.limits().max_storage_buffer_binding_size;
        if [words.len() * 4, made.vertices.len() * 4, n * 32].iter().any(|b| *b as u64 > most) {
            return;
        }
        let Some((lo, hi)) = m.bounds() else { return };
        let middle = (lo + hi) * 0.5;
        let reach = made.groups.iter().map(|g| &g.sphere).chain(made.clusters.iter().map(|c| &c.sphere)).map(|s| Vec3::new(s[0], s[1], s[2]).distance(middle) + s[3]).fold(0.0, f32::max);
        let on_gpu = |label, data: &[u32]| init_buffer(&self.device, &self.queue, label, bytemuck::cast_slice(data), wgpu::BufferUsages::STORAGE);
        let kept = GpuClusters { mesh: on_gpu("r3d-clusters", &words), corners: on_gpu("r3d-cluster-corners", &made.vertices), clusters: clusters.len() as u32, groups_at, triangles_at, chunks, levels, sphere: (middle, reach) };
        self.clusters.meshes.insert(geom, kept);
    }

    /// Whether `it` is of a mesh with clusters, and what it is drawn with is content with any of its levels, in any order.
    fn has_clusters(&self, it: &Item, users: &[Option<UserDraw>]) -> bool {
        let p = &it.pipe;
        self.clusters.meshes.contains_key(&it.geom)
            && (it.mesh.is_none() && it.field.is_none() && it.indirect.is_none() && it.folds.is_none() && it.mirror.is_none())
            && (p.shape == MESH_SHAPE && !p.lines && !p.background && !p.moved && p.blend == 0 && p.depth_write && p.depth_test)
            && it.range == (0, self.geoms[&it.geom].count)
            && it.user.is_none_or(|u| users[u].as_ref().is_some_and(|d| !d.program.uses(user_programs::HAS_VERTEX)))
    }

    /// Records which clusters the picture's items are drawn with.
    pub(super) fn cut_clusters(&mut self, encoder: &mut Recorder, draws: &Draws, users: &[Option<UserDraw>], placed: &[Placed], eye: &Eye, height: u32) -> Cuts {
        let mut cuts = Cuts::default();
        let Some(pixels) = self.shared.cluster_pixels.filter(|_| !self.clusters.meshes.is_empty()) else { return cuts };
        let mut work = std::mem::take(&mut self.clusters.work);
        let passes = self.shared.clone();
        for it in draws.items().filter(|it| self.has_clusters(it, users)) {
            let Some(at) = it.placed else { continue };
            let at_work = cuts.0.len();
            if let Some((cut, w)) = self.cut(encoder, draws, it, &placed[at], eye, height as f32, pixels, passes.cluster_passes(), work.get(at_work)) {
                cuts.0.insert(it.uniform, cut);
                if at_work < work.len() { work[at_work] = w } else { work.push(w) }
            }
        }
        self.clusters.work = work;
        cuts
    }

    #[allow(clippy::too_many_arguments)]
    fn cut(&self, encoder: &mut Recorder, draws: &Draws, it: &Item, placed: &Placed, eye: &Eye, height: f32, pixels: f32, passes: &Passes, before: Option<&Work>) -> Option<(Cut, Work)> {
        let m = &self.clusters.meshes[&it.geom];
        let scale = eye.proj.y_axis.y * height * 0.5;
        let from = eye.position();
        let all = [Run { first: 0, count: it.instances }];
        let (mut places, mut items, mut triangles): (Vec<PlaceU>, Vec<[u32; 2]>, u64) = Default::default();
        for k in draws.seen(it.field, it.placed, View::Picture).unwrap_or(&all).iter().flat_map(|r| r.first..r.first + r.count) {
            let world = &placed.instances[k as usize];
            let axes = Mat3::from_mat4(*world);
            let size = axes.x_axis.length().max(axes.y_axis.length()).max(axes.z_axis.length());
            let (off, reach) = (world.transform_point3(m.sphere.0).distance(from), m.sphere.1 * size);
            // The errors a pixel's worth is where the copy is nearest and farthest.
            let worth = |far: f32| pixels / (scale * size).max(f32::MIN_POSITIVE) * if eye.ortho { 1.0 } else { far.max(0.0) };
            let had = items.len();
            let place = places.len() as u32;
            triangles += chosen(&m.levels, &m.chunks, worth(off - reach) / SLACK, worth(off + reach) * SLACK, |chunk| items.push([place, chunk])) as u64;
            if items.len() == had {
                continue;
            }
            let rows = world.transpose();
            let one_sided = it.pipe.cull == 1 && !eye.ortho && (axes.determinant() < 0.0) == it.pipe.cw && axes.determinant() != 0.0;
            places.push(PlaceU {
                rows: [rows.x_axis, rows.y_axis, rows.z_axis].map(|r| r.to_array()),
                eye: if one_sided { world.inverse().transform_point3(from).to_array() } else { [0.0; 3] },
                size,
                instance: it.first_instance + k,
                one_sided: one_sided as u32,
                pad: [0; 2],
            });
        }
        let count = items.len() as u32;
        let blocks = count.div_ceil(BLOCK);
        let sizes = [count as u64 * 16 + blocks as u64 * 8, count as u64 * CHUNK as u64 * 8, triangles * 12, 20];
        let copies = self.copies_buf(it.list);
        let most = self.device.limits().max_storage_buffer_binding_size;
        if count == 0 || count as u64 * CHUNK as u64 > SLOTS || sizes.iter().chain([&copies.size()]).any(|s| *s > most) {
            return None;
        }
        use wgpu::BufferUsages as B;
        let room = |k: usize, label, usage: B| {
            let had = before.map(|w| [&w.tally, &w.slots, &w.indices, &w.args][k]);
            match had.filter(|b| b.size() >= sizes[k]) {
                Some(b) => b.clone(),
                None => {
                    had.iter().for_each(|b| b.destroy());
                    buffer(&self.device, label, sizes[k].next_power_of_two().min(most), usage | B::STORAGE)
                }
            }
        };
        let work = Work { tally: room(0, "r3d-cluster-tally", B::empty()), slots: room(1, "r3d-cluster-slots", B::empty()), indices: room(2, "r3d-cluster-indices", B::INDEX), args: room(3, "r3d-cluster-args", B::INDIRECT) };
        let u = CutU { sides: sides(eye.proj * eye.view), eye: from.to_array(), scale, pixels, across: eye.ortho as u32, items: count, clusters: m.clusters, groups_at: m.groups_at, triangles_at: m.triangles_at, pad: [0; 2] };
        let (u, places, items) = (self.scratch.push(bytemuck::bytes_of(&u)), self.scratch.push(bytemuck::cast_slice(&places)), self.scratch.push(bytemuck::cast_slice(&items)));
        let entries = [u.binding(), places.binding(), items.binding(), m.mesh.as_entire_binding(), work.tally.as_entire_binding(), work.slots.as_entire_binding(), work.indices.as_entire_binding(), work.args.as_entire_binding()];
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-clusters"), layout: &passes.layout, entries: &bound(entries) });
        let mut pass = encoder.compute("r3d-clusters");
        pass.set_bind_group(0, &group, &[]);
        let each = (count.min(ACROSS), count.div_ceil(ACROSS));
        for (step, (x, y)) in passes.steps.iter().zip([each, (blocks, 1), (1, 1), each]) {
            pass.set_pipeline(step);
            pass.dispatch_workgroups(x, y, 1);
        }
        drop(pass);
        let g = &self.geoms[&it.geom];
        let draw = wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.draw_buf, offset: 0, size: wgpu::BufferSize::new(std::mem::size_of::<DrawU>() as u64) });
        let read = [&self.stacks.buf, &self.shared.no_folds, &self.shared.no_folds, &work.slots, &m.corners, &g.vbuf, &g.cbuf, copies].map(|b| b.as_entire_binding());
        let entries: Vec<_> = std::iter::once(draw).chain(read).collect();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-clustered"), layout: &passes.draw_layout, entries: &bound(entries) });
        Some((Cut { group, indices: work.indices.clone(), args: work.args.clone() }, work))
    }
}

fn bound<'a>(all: impl IntoIterator<Item = wgpu::BindingResource<'a>>) -> Vec<wgpu::BindGroupEntry<'a>> {
    all.into_iter().enumerate().map(|(i, resource)| wgpu::BindGroupEntry { binding: i as u32, resource }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hills of two triangles a square.
    fn land(side: u32) -> (Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<u32>) {
        let high = |x: f32, z: f32| (x * 9.0).sin() * (z * 7.0).cos() * 0.05 + (x * 61.0 + z * 43.0).sin() * 0.004;
        let at = |i: u32| ((i % (side + 1)) as f32 / side as f32, (i / (side + 1)) as f32 / side as f32);
        let places = (0..(side + 1) * (side + 1)).map(at).map(|(x, z)| [x, high(x, z), z]).collect();
        let normals = vec![[0.0, 1.0, 0.0]; ((side + 1) * (side + 1)) as usize];
        let corners = (0..side * side).flat_map(|i| {
            let a = i + i / side;
            [a, a + side + 1, a + 1, a + 1, a + side + 1, a + side + 2]
        });
        (places, normals, corners.collect())
    }

    #[test]
    fn what_a_view_draws_is_always_looked_at_and_has_room() {
        let (positions, normals, indices) = land(150);
        let made = ms_clusters::build(&ms_clusters::Mesh { positions: &positions, normals: &normals, uvs: &[], indices: &indices }, 2);
        let (sorted, chunks, levels) = in_order(&made);
        assert_eq!(sorted.len(), chunks.len() * CHUNK);
        let name = |c: &Cluster| (c.first_triangle, c.triangles);
        assert_eq!(sorted.iter().filter(|c| c.triangles > 0).count(), made.clusters.len());
        let chunk_of: HashMap<_, _> = sorted.iter().enumerate().filter(|(_, c)| c.triangles > 0).map(|(i, c)| (name(c), (i / CHUNK) as u32)).collect();
        let middle = Vec3::new(0.5, 0.0, 0.5);
        let reach = made.groups.iter().map(|g| Vec3::from_slice(&g.sphere).distance(middle) + g.sphere[3]).fold(0.0, f32::max);
        let mut spared = false;
        for i in 0..60 {
            let at = middle + Vec3::new(0.3, 0.5, -0.7) * 0.02 * 1.2f32.powi(i);
            let (eye, pixels) = (ms_clusters::Eye { at: at.to_array(), scale: 1500.0 }, 0.25);
            let worth = |far: f32| pixels / eye.scale * far.max(0.0);
            let (off, mut looked) = (at.distance(middle), Vec::new());
            let room = chosen(&levels, &chunks, worth(off - reach) / SLACK, worth(off + reach) * SLACK, |k| looked.push(k));
            let cut = ms_clusters::cut(&made, eye, pixels);
            assert!(cut.iter().all(|c| looked.contains(&chunk_of[&name(&made.clusters[*c as usize])])));
            let drawn: u32 = cut.iter().map(|c| made.clusters[*c as usize].triangles as u32).sum();
            assert!(drawn > 0 && drawn <= room, "{drawn} of {room}");
            spared |= looked.len() < chunks.len() / 2;
        }
        assert!(spared);
    }

    #[test]
    fn the_sides_of_a_view_hold_what_it_shows() {
        let view = Mat4::from_translation(Vec3::new(0.0, 0.0, -5.0));
        for proj in [Mat4::perspective_infinite_reverse_rh(1.0, 1.5, 0.1), Mat4::orthographic_rh(-3.0, 3.0, -2.0, 2.0, 0.1, 100.0)] {
            let planes = sides(proj * view);
            let inside = |p: Vec3| planes.iter().all(|s| Vec4::from_array(*s).dot(p.extend(1.0)) >= 0.0);
            assert!(inside(Vec3::ZERO) && inside(Vec3::new(1.0, 1.0, 0.0)));
            assert!(!inside(Vec3::new(9.0, 0.0, 0.0)) && !inside(Vec3::new(0.0, -9.0, 0.0)));
        }
    }
}
