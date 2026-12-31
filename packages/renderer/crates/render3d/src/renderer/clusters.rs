//! Draws a mesh of many triangles by its clusters (`ms_clusters`): a compute pass picks, of every copy, those that are as fine as the
//! picture shows, and one indirect call draws them all with the material's own shader. Only where `Shared3D::cluster_pixels` says so,
//! and only the picture: shadows, mirrors and the wide view draw the whole mesh. See docs-3d-clusters.md.
//!
//! Until a mesh has them it is drawn whole. In a page a worker makes them, asked through `Renderer3D::wanted_clusters`; natively they are
//! made in the frame that wants them.

use super::*;
use draws::Placed;
use ms_clusters::pack::{CHUNK, Head, SLACK};

/// Below as many triangles a mesh is drawn as it is: picking takes a processor as long for each copy as a card does to draw this many.
const LEAST: u32 = 20_000;
/// Nor where all its copies together are fewer: what they save is less than what picking costs.
const MANY: u64 = 2_000_000;
/// An exact frame waits for them. So many copies and triangles are worth it even for a mesh the next frame may not have again.
const EXACT: (u32, u64) = (16, 16_000_000);
/// Frames a mesh has to stay the same for, where nothing says that it will.
const STAYED: u64 = 30;
/// Numbers sent to the card at a time, lest a page needs room for all of them twice.
const PIECE: usize = 4 << 20;
/// How many items a block of sums has, and how many groups a row of them (`shaders/clusters.wgsl`).
const BLOCK: u32 = 256;
const ACROSS: u32 = 32768;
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

/// A mesh's clusters on the GPU, each level's after the one it was made from.
struct GpuClusters {
    /// Clusters, groups and triangles; and which of the mesh's vertices a cluster's are.
    mesh: wgpu::Buffer,
    corners: wgpu::Buffer,
    head: Head,
}

/// A mesh whose clusters are to be made by the host, and what [`Renderer3D::put_clusters`] knows it by.
pub struct WantedClusters {
    pub key: u64,
    pub mesh: MeshData,
}

impl WantedClusters {
    fn mesh(m: &MeshData) -> ms_clusters::Mesh<'_> {
        fn all<'a, T>(m: &MeshData, list: &'a [T]) -> &'a [T] {
            if list.len() == m.positions.len() { list } else { &[] }
        }
        ms_clusters::Mesh { positions: &m.positions, normals: &m.normals, uvs: all(m, &m.uvs), colors: all(m, m.colors.as_deref().unwrap_or(&[])), indices: m.indices.as_deref().unwrap_or(&[]) }
    }
}

/// The clusters of a renderer's meshes, and the buffers its frames choose them in, one after another.
#[derive(Default)]
pub(super) struct Clustered {
    meshes: HashMap<u64, GpuClusters>,
    /// Those that are being made, by geometry.
    asked: HashMap<u64, u64>,
    /// Geometry that is drawn whole for good.
    never: HashSet<u64>,
    wanted: Vec<WantedClusters>,
    /// This frame is exact, and lacks some.
    awaited: bool,
    /// It draws a mesh that is large enough, by its clusters or whole.
    asks: bool,
    /// Large meshes built this frame, in case it wants their clusters.
    built: HashMap<u64, MeshData>,
    work: Vec<Work>,
}

struct Work {
    tally: wgpu::Buffer,
    slots: wgpu::Buffer,
    indices: wgpu::Buffer,
    args: wgpu::Buffer,
}

impl Clustered {
    /// On the card: the clusters, and what frames pick them with.
    pub(super) fn bytes(&self) -> u64 {
        let made = self.meshes.values().flat_map(|m| [&m.mesh, &m.corners]);
        made.chain(self.work.iter().flat_map(|w| [&w.tally, &w.slots, &w.indices, &w.args])).map(wgpu::Buffer::size).sum()
    }

    pub(super) fn destroy(&mut self) {
        self.meshes.drain().for_each(|(_, m)| m.destroy());
        for w in self.work.drain(..) {
            [w.tally, w.slots, w.indices, w.args].iter().for_each(wgpu::Buffer::destroy);
        }
    }

    pub(super) fn forget(&mut self, geom: u64) {
        self.meshes.remove(&geom).iter().for_each(GpuClusters::destroy);
        self.never.remove(&geom);
        if let Some(key) = self.asked.remove(&geom) {
            self.wanted.retain(|w| w.key != key);
        }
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
    pub(super) fn count(&self) -> u32 {
        self.0.len() as u32
    }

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
    /// Keeps a large mesh that was built for this frame until its end.
    pub(super) fn built_mesh(&mut self, geom: u64, mesh: MeshData) {
        if self.shared.cluster_pixels.is_some() && mesh.indices.as_ref().is_some_and(|i| i.len() as u32 / 3 >= LEAST) {
            self.clusters.built.insert(geom, mesh);
        }
    }

    /// Whether `it` is drawn in a way that is content with any of its mesh's levels, in any order.
    fn fits_clusters(&self, it: &Item, users: &[Option<UserDraw>]) -> bool {
        let p = &it.pipe;
        (it.mesh.is_none() && it.field.is_none() && it.indirect.is_none() && it.folds.is_none() && it.mirror.is_none() && !it.flat)
            && (p.shape == MESH_SHAPE && !p.lines && !p.background && !p.moved && p.blend == 0 && p.depth_write && p.depth_test)
            && it.range == (0, self.geoms[&it.geom].count)
            && it.user.is_none_or(|u| users[u].as_ref().is_some_and(|d| !d.program.uses(user_programs::HAS_VERTEX)))
    }

    fn many(&self, it: &Item) -> bool {
        let count = self.geoms[&it.geom].count / 3;
        count >= LEAST && count as u64 * it.instances as u64 >= MANY
    }

    /// Whether clusters pay for `it`, which has `many`. In an exact frame that hangs on the frame alone.
    fn worth_clusters(&self, it: &Item) -> bool {
        let g = &self.geoms[&it.geom];
        let drawn = (g.count / 3) as u64 * it.instances as u64;
        let stays = if self.shared.exact.get() { g.stays || it.instances >= EXACT.0 && drawn >= EXACT.1 } else { g.stays || self.frame_no - g.made >= STAYED };
        stays && !self.clusters.never.contains(&it.geom)
    }

    /// Records which clusters the picture's items are drawn with, and asks for those there are none of.
    pub(super) fn cut_clusters(&mut self, encoder: &mut Recorder, f: &Frame, plan: &Plan, placed: &[Placed], eye: &Eye, height: u32) -> Cuts {
        let mut cuts = Cuts::default();
        (self.clusters.awaited, self.clusters.asks) = (false, false);
        let Some(pixels) = self.shared.cluster_pixels else { return cuts };
        let mut items: Vec<&Item> = f.draws.items().filter(|it| self.many(it) && self.fits_clusters(it, f.users)).collect();
        self.clusters.asks = !items.is_empty();
        items.retain(|it| self.worth_clusters(it));
        for it in &items {
            if !self.clusters.meshes.contains_key(&it.geom) {
                self.want_clusters(it.geom);
            }
        }
        self.clusters.built.clear();
        let mut work = std::mem::take(&mut self.clusters.work);
        let shared = self.shared.clone();
        // Their pipelines are asked for beside them. A preview doesn't wait for those either.
        items.retain(|it| self.clustered_ready(f, plan, it) || shared.exact.get());
        for it in items.into_iter().filter(|it| self.clusters.meshes.contains_key(&it.geom)) {
            let Some(at) = it.placed else { continue };
            let at_work = cuts.0.len();
            if let Some((cut, w)) = self.cut(encoder, f.draws, it, &placed[at], eye, height as f32, pixels, shared.cluster_passes(), work.get(at_work)) {
                cuts.0.insert(it.uniform, cut);
                if at_work < work.len() { work[at_work] = w } else { work.push(w) }
            }
        }
        self.clusters.work = work;
        cuts
    }

    fn want_clusters(&mut self, geom: u64) {
        if self.clusters.never.contains(&geom) {
            return;
        }
        if !self.clusters.asked.contains_key(&geom) {
            let g = &self.geoms[&geom];
            let built = self.clusters.built.remove(&geom).or_else(|| Some(Self::build_mesh(self.defs.get(&g.def?)?, true)));
            let fits = |m: &MeshData| {
                m.normals.len() == m.positions.len() && m.positions.iter().flatten().all(|v| v.is_finite()) && m.positions.len() as u64 * 32 <= self.device.limits().max_storage_buffer_binding_size
            };
            let Some(mesh) = built.filter(fits) else {
                self.clusters.never.insert(geom);
                return;
            };
            let key = ms_clusters::pack::key(&WantedClusters::mesh(&mesh));
            self.clusters.asked.insert(geom, key);
            #[cfg(not(target_arch = "wasm32"))]
            if !self.shared.clusters_by_host {
                let of = WantedClusters::mesh(&mesh);
                let list = ms_clusters::pack::pack(&of, &ms_clusters::build(&of, 6));
                self.put_clusters(key, Some((list.len(), &mut |r| list[r].to_vec())));
                return;
            }
            if !self.clusters.wanted.iter().any(|w| w.key == key) {
                self.clusters.wanted.push(WantedClusters { key, mesh });
            }
        }
        self.clusters.awaited |= self.shared.exact.get();
    }

    /// A mesh whose clusters are to be made, each once.
    pub fn wanted_clusters(&mut self) -> Option<WantedClusters> {
        self.clusters.wanted.pop()
    }

    /// Whether the last frame was exact and drew a mesh whole that is to be drawn by its clusters: it is no frame to show.
    pub fn awaits_clusters(&self) -> bool {
        self.clusters.awaited
    }

    pub fn cluster_bytes(&self) -> u64 {
        self.clusters.bytes()
    }

    /// Whether the last frame could look otherwise once it is exact, or no longer.
    pub fn asks_for_clusters(&self) -> bool {
        self.clusters.asks
    }

    /// Takes the clusters of the mesh `key` as `ms_clusters::pack` has them: how many numbers, and what gives a part of them. Without
    /// them the mesh is drawn whole from now on. Whether it draws that mesh.
    pub fn put_clusters(&mut self, key: u64, mut list: Option<(usize, &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>)>) -> bool {
        let geoms: Vec<u64> = self.clusters.asked.iter().filter(|(_, k)| **k == key).map(|(g, _)| *g).collect();
        for &geom in &geoms {
            self.clusters.asked.remove(&geom);
            match list.as_mut().and_then(|(len, part)| self.take_clusters(*len, part)) {
                Some(made) => drop(self.clusters.meshes.insert(geom, made)),
                None => drop(self.clusters.never.insert(geom)),
            }
        }
        !geoms.is_empty()
    }

    fn take_clusters(&self, len: usize, part: &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>) -> Option<GpuClusters> {
        let n = Head::len(&part(0..Head::FIRST.min(len)))?;
        let head = Head::read(&part(0..n.min(len)))?;
        let most = self.device.limits().max_storage_buffer_binding_size;
        if head.corners.end != len || [&head.mesh, &head.corners].iter().any(|r| r.is_empty() || r.len() as u64 * 4 > most) {
            return None;
        }
        let mut on_gpu = |label, r: &std::ops::Range<usize>| {
            let b = buffer(&self.device, label, r.len() as u64 * 4, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
            for at in r.clone().step_by(PIECE) {
                self.queue.write_buffer(&b, (at - r.start) as u64 * 4, bytemuck::cast_slice(&part(at..(at + PIECE).min(r.end))));
            }
            b
        };
        Some(GpuClusters { mesh: on_gpu("r3d-clusters", &head.mesh), corners: on_gpu("r3d-cluster-corners", &head.corners), head })
    }

    #[allow(clippy::too_many_arguments)]
    fn cut(&self, encoder: &mut Recorder, draws: &Draws, it: &Item, placed: &Placed, eye: &Eye, height: f32, pixels: f32, passes: &Passes, before: Option<&Work>) -> Option<(Cut, Work)> {
        let m = &self.clusters.meshes[&it.geom];
        let [x, y, z, reach] = m.head.sphere;
        let middle = Vec3::new(x, y, z);
        let scale = eye.proj.y_axis.y * height * 0.5;
        let from = eye.position();
        let all = [Run { first: 0, count: it.instances }];
        let (mut places, mut items, mut triangles): (Vec<PlaceU>, Vec<[u32; 2]>, u64) = Default::default();
        for k in draws.seen(it.field, it.placed, View::Picture).unwrap_or(&all).iter().flat_map(|r| r.first..r.first + r.count) {
            let world = &placed.instances[k as usize];
            let axes = Mat3::from_mat4(*world);
            let size = axes.x_axis.length().max(axes.y_axis.length()).max(axes.z_axis.length());
            let (off, reach) = (world.transform_point3(middle).distance(from), reach * size);
            // The errors a pixel's worth is where the copy is nearest and farthest.
            let worth = |far: f32| pixels / (scale * size).max(f32::MIN_POSITIVE) * if eye.ortho { 1.0 } else { far.max(0.0) };
            let had = items.len();
            let place = places.len() as u32;
            triangles += m.head.chosen(worth(off - reach) / SLACK, worth(off + reach) * SLACK, |chunk| items.push([place, chunk])) as u64;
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
        let u = CutU { sides: sides(eye.proj * eye.view), eye: from.to_array(), scale, pixels, across: eye.ortho as u32, items: count, clusters: m.head.clusters, groups_at: m.head.groups_at, triangles_at: m.head.triangles_at, pad: [0; 2] };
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
