//! Draws a mesh of many triangles by its clusters (`ms_clusters`): a compute pass picks, of every copy, those that are as fine as the
//! picture shows, and one indirect call draws them all with the material's own shader. Only where `Shared3D::cluster_pixels` says so,
//! and each view by itself, the shadow maps too. Of many copies the card picks which are looked at, too (`crowd.rs`). See docs-3d-clusters.md.
//!
//! Until a mesh has them it is drawn whole. In a page a worker makes them, asked through `Renderer3D::wanted_clusters`; natively they are
//! made in the frame that wants them.

use super::*;
use copies::Pixels;
use crowd::{Crowd, FEW, GROUP, Sway};
use draws::Placed;
use ms_clusters::pack::{Bend, Head, Most, SLACK};

/// Below as many triangles a mesh is drawn as it is: picking takes a processor as long for each copy as a card does to draw this many.
const LEAST: u32 = 20_000;
/// The same of scattered copies, which the card picks.
const LEAST_SCATTERED: u32 = 2_000;
/// Nor where all its copies together are fewer: what they save is less than what picking costs.
const MANY: u64 = 2_000_000;
/// Of that, what a part with a material of its own has to have.
const PARTS: u64 = 4;
/// A frame waits for them. So many copies and triangles are worth it even for a mesh the next frame may not have again.
const MOVING: (u32, u64) = (16, 16_000_000);
/// Numbers sent to the card at a time, lest a page needs room for all of them twice.
const PIECE: usize = 4 << 20;
/// How many items a block of sums has, and how many groups a row of them (`shaders/clusters.wgsl`).
const BLOCK: u32 = 256;
pub(super) const ACROSS: u32 = 32768;
/// A corner of the index buffer names its slot in as many bits.
const SLOTS: u64 = 1 << 24;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CutU {
    view_proj: [[f32; 4]; 4],
    sides: [[f32; 4]; 5],
    sphere: [f32; 4],
    eye: [f32; 3],
    scale: f32,
    pixels: f32,
    across: u32,
    clusters: u32,
    groups_at: u32,
    triangles_at: u32,
    moved: f32,
    swayed: f32,
    stretch: f32,
    bent: f32,
    front: f32,
    blocks: u32,
    pad: u32,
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
pub(super) struct GpuClusters {
    /// Clusters, groups and triangles; and which of the mesh's vertices a cluster's are.
    mesh: wgpu::Buffer,
    corners: wgpu::Buffer,
    /// What `stands.wgsl` has of each 64 clusters.
    pub(super) spans: wgpu::Buffer,
    head: Head,
    /// For the bend that was asked last.
    most: std::cell::RefCell<Option<([u32; 2], Rc<Most>)>>,
}

/// Geometry, and which of its corners an item draws: all, or those of a part with a material of its own.
type Drawn = (u64, (u32, u32));

/// A mesh whose clusters are to be made by the host, and what [`Renderer3D::put_clusters`] knows it by.
pub struct WantedClusters {
    pub key: u64,
    pub mesh: MeshData,
    part: bool,
}

/// What is being made: its key, and for a part, which of the mesh's vertices its own are.
struct Asked {
    key: u64,
    names: Option<Vec<u32>>,
}

impl WantedClusters {
    /// Whether it is one part of a mesh.
    pub fn part(&self) -> bool {
        self.part
    }

    /// The buffer geometry `words` say (`BUFFER` in `encode.ts`), for keeping its clusters beside it. Nothing where it is never drawn by any.
    pub fn of(words: &[u32]) -> Option<WantedClusters> {
        let desc = crate::scene::decode_geometry(words).ok()?;
        let mesh = Renderer3D::build_mesh(&desc, true);
        (mesh.indices.as_ref().map_or(mesh.positions.len(), Vec::len) as u32 / 3 >= LEAST && WantedClusters::sound(&mesh))
            .then(|| WantedClusters { key: ms_clusters::pack::key(&WantedClusters::mesh(&mesh, false)), mesh, part: false })
    }

    /// Its clusters, made here.
    pub fn build(&self) -> Vec<u32> {
        let of = WantedClusters::mesh(&self.mesh, self.part);
        ms_clusters::pack::pack(&of, &ms_clusters::build(&of, 6))
    }

    /// One with second uvs is drawn whole: what differs in those alone would be joined.
    fn sound(m: &MeshData) -> bool {
        m.seconds.is_empty() && m.normals.len() == m.positions.len() && m.positions.iter().flatten().all(|v| v.is_finite())
    }

    fn mesh(m: &MeshData, part: bool) -> ms_clusters::Mesh<'_> {
        fn all<'a, T>(m: &MeshData, list: &'a [T]) -> &'a [T] {
            if list.len() == m.positions.len() { list } else { &[] }
        }
        ms_clusters::Mesh { positions: &m.positions, normals: &m.normals, uvs: all(m, &m.uvs), colors: all(m, m.colors.as_deref().unwrap_or(&[])), indices: m.indices.as_deref().unwrap_or(&[]), part }
    }
}

/// The clusters of a renderer's meshes, and the buffers its frames choose them in, one after another.
#[derive(Default)]
pub(super) struct Clustered {
    meshes: HashMap<Drawn, GpuClusters>,
    asked: HashMap<Drawn, Asked>,
    /// What is drawn whole for good.
    never: HashSet<Drawn>,
    wanted: Vec<WantedClusters>,
    /// It had a mesh to draw by them, now or before.
    any: bool,
    /// This frame lacks some.
    awaited: bool,
    /// Large meshes built this frame, in case it wants their clusters.
    built: HashMap<u64, MeshData>,
    /// What is chosen now is for a grid of a script (`aside.rs`): the picture comes after it.
    pub(super) aside: bool,
    /// What a view's are picked in, one for each it draws: the next view's go over them.
    work: Vec<Work>,
}

/// The tally, slots, indices and draw arguments; then for a crowd its places, counts, items and dispatch sizes.
struct Work([wgpu::Buffer; 8]);

impl Work {
    fn destroy(&self) {
        self.0.iter().for_each(|b| b.destroy());
    }
}

impl Clustered {
    /// On the card: the clusters, and what frames pick them with.
    pub(super) fn bytes(&self) -> u64 {
        let made = self.meshes.values().flat_map(|m| [&m.mesh, &m.corners, &m.spans]);
        made.chain(self.work.iter().flat_map(|w| &w.0)).map(wgpu::Buffer::size).sum()
    }

    pub(super) fn destroy(&mut self) {
        self.meshes.drain().for_each(|(_, m)| m.destroy());
        self.work.drain(..).for_each(|w| w.destroy());
    }

    pub(super) fn forget(&mut self, geom: u64) {
        self.meshes.extract_if(|d, _| d.0 == geom).for_each(|(_, m)| m.destroy());
        self.never.retain(|d| d.0 != geom);
        for (_, gone) in self.asked.extract_if(|d, _| d.0 == geom) {
            self.wanted.retain(|w| w.key != gone.key);
        }
    }
}

impl GpuClusters {
    fn destroy(&self) {
        self.mesh.destroy();
        self.corners.destroy();
        self.spans.destroy();
    }

    fn most(&self, by: Bend) -> Rc<Most> {
        let key = [by.stretch, by.bent].map(f32::to_bits);
        let mut kept = self.most.borrow_mut();
        match &*kept {
            Some((k, most)) if *k == key => most.clone(),
            _ => kept.insert((key, Rc::new(self.head.most(by)))).1.clone(),
        }
    }
}

/// What draws one item or caster by its clusters.
#[derive(Clone)]
pub(super) struct Cut {
    pub(super) group: wgpu::BindGroup,
    /// For a program without maps, whose item has passes of the renderer's own beside.
    bare: Option<wgpu::BindGroup>,
    indices: wgpu::Buffer,
    args: wgpu::Buffer,
}

impl Cut {
    /// With the pipeline that is set, one of a [`PipeKey::clustered`] and of the shader of `user`, if of any.
    pub(super) fn draw(&self, pass: &mut crate::record::Pass, f: &Frame, user: Option<usize>, uniform: u32) {
        let bare = user.and_then(|u| f.users[u].as_ref()).is_some_and(|d| !d.program.source.has_maps());
        self.draw_with(pass, self.bare.as_ref().filter(|_| bare).unwrap_or(&self.group), &[(uniform as u64 * DRAW_STRIDE) as u32]);
    }

    pub(super) fn draw_with(&self, pass: &mut crate::record::Pass, group: &wgpu::BindGroup, offsets: &[u32]) {
        pass.set_bind_group(1, group, offsets);
        pass.set_index_buffer(self.indices.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed_indirect(&self.args, 0);
    }
}

/// How a view chooses clusters: what it holds, from where, and how large an error it shows.
pub(super) struct Through {
    view_proj: Mat4,
    sides: [[f32; 4]; 5],
    pub(super) from: Vec3,
    pub(super) ortho: bool,
    /// Pixels a length of one takes up at a distance of one, or anywhere in an orthographic view.
    pub(super) scale: f32,
    pub(super) pixels: f32,
}

/// How far a copy reaches from its foot at a size of one, and how far a shader moves a vertex of it.
pub(super) struct Bounds {
    pub(super) reach: f32,
    pub(super) moved: f32,
}

impl Through {
    /// What `f` is drawn with, `lines` high.
    fn frame(f: &FrameU, lines: u32, pixels: f32) -> Through {
        let (view, proj, [x, y, z, ortho]) = (Mat4::from_cols_array_2d(&f.view), Mat4::from_cols_array_2d(&f.proj), f.camera);
        Through { view_proj: proj * view, sides: sides(proj * view), from: Vec3::new(x, y, z), ortho: ortho > 0.5, scale: proj.y_axis.y * lines as f32 * 0.5, pixels }
    }

    /// A light's map, `size` texels across.
    fn map(map: &shadows::Layer, size: u32, pixels: f32) -> Through {
        let rows = map.view_proj.transpose();
        let ortho = rows.w_axis.truncate() == Vec3::ZERO;
        // Where all lines through a lamp's map meet.
        let at = map.view_proj.inverse().z_axis;
        Through { view_proj: map.view_proj, sides: sides(map.view_proj), from: if ortho { Vec3::ZERO } else { at.truncate() / at.w }, ortho, scale: rows.y_axis.truncate().length() * size as f32 * 0.5, pixels }
    }
}

/// What a view is to draw by clusters.
struct Subject<'a> {
    instances: &'a [Mat4],
    runs: &'a [Run],
    first_instance: u32,
    list: Option<u32>,
    reach: f32,
    /// Which way its front winds, where its back isn't drawn.
    front: Option<bool>,
    /// Scattered copies: which, and how the picture counts pixels.
    field: Option<(usize, &'a copies::Field, Pixels)>,
}

/// The copies a view looks at and the 64 clusters it looks at of each; and at most so many triangles.
struct Chosen {
    places: Vec<PlaceU>,
    /// How many, and then each.
    items: Vec<[u32; 2]>,
    /// Where the card picks them, `count` is as many as there may be.
    crowd: Option<Crowd>,
    count: u64,
    triangles: u64,
    clusters: u64,
    front: f32,
    sway: Sway,
}

impl Chosen {
    /// How large its buffers are, in the order [`Work`] has them.
    fn sizes(&self) -> [u64; 8] {
        let blocks = self.crowd.as_ref().map_or(0, |c| c.blocks.len() as u64);
        let picked = if blocks > 0 { [(self.count + 1) * 8, 24] } else { [0; 2] };
        [self.count * 16 + self.count.div_ceil(BLOCK as u64) * 8, self.clusters * 8, self.triangles * 12, 20, blocks * GROUP as u64 * std::mem::size_of::<PlaceU>() as u64, blocks * 4, picked[0], picked[1]]
    }

    /// Itself, where a card takes that much at once, and a crowd that is `whole` triangles is drawn with half as many, as each costs twice by clusters; `copies`: how large
    /// the buffer of them is.
    fn fits(self, whole: u64, copies: u64, most: u64) -> Option<Chosen> {
        let gains = self.crowd.is_none() || self.triangles * 2 <= whole;
        (gains && self.count > 0 && self.clusters <= SLOTS && self.sizes().into_iter().chain([copies]).all(|s| s <= most)).then_some(self)
    }
}

/// What reads the clusters' vertices.
#[derive(Clone, Copy)]
enum Reads<'a> {
    Item(&'a Item),
    Caster(&'a draws::ShadowCaster),
}

impl Reads<'_> {
    fn drawn(&self) -> Drawn {
        match self {
            Reads::Item(it) => (it.geom, it.range),
            Reads::Caster(c) => (c.geom, c.range),
        }
    }
}

/// The views clusters are chosen for beside the shadow maps: what each is drawn with, and how many lines high.
pub(super) type Seen<'a> = (View, &'a FrameU, u32);

/// One item or caster of a view: its place among the frame's, and what it is known by where it is drawn, an item's uniform.
struct Picked {
    at: usize,
    name: u32,
    chosen: Chosen,
    through: Through,
}

/// What of a frame's views is drawn by clusters, by the views' places.
#[derive(Default)]
pub(super) struct Cuts {
    picked: HashMap<usize, Vec<Picked>>,
    /// Those of the view that is being drawn.
    now: std::cell::RefCell<(Option<usize>, HashMap<u32, Cut>)>,
}

impl Cuts {
    /// Items, each for every view that isn't a light's, and casters, each for every map.
    pub(super) fn counts(&self) -> (u32, u32) {
        let count = |shadows: bool| self.picked.iter().filter(|(v, _)| (**v >= View::Shadow(0).index()) == shadows).map(|(_, p)| p.len() as u32).sum();
        (count(false), count(true))
    }

    pub(super) fn of(&self, name: u32, view: View) -> Option<Cut> {
        let now = self.now.borrow();
        (now.0 == Some(view.index())).then(|| now.1.get(&name).cloned())?
    }
}

pub(super) struct Passes {
    draw_layout: wgpu::BindGroupLayout,
    /// Without what a program that says all of its colour doesn't read ([`ProgramSource::has_maps`](crate::programs::ProgramSource)),
    /// as an author's may bring buffers too.
    bare_layout: wgpu::BindGroupLayout,
    /// Only where vertices are, which is all a plain shadow asks.
    shadow_layout: wgpu::BindGroupLayout,
    pipe_layout: wgpu::PipelineLayout,
    shadow_pipe_layout: wgpu::PipelineLayout,
    dressed_shadow_layout: wgpu::PipelineLayout,
    layout: wgpu::BindGroupLayout,
    /// In the order they run. Made by the first frame that takes them and not with the layouts, which are asked for while a page has its
    /// device answer with pipelines that aren't there yet (`compiler.ts`).
    steps: std::cell::OnceCell<[wgpu::ComputePipeline; 4]>,
}

pub(super) fn storage(binding: u32, visibility: wgpu::ShaderStages, read_only: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only }, has_dynamic_offset: false, min_binding_size: None }, count: None }
}

pub(super) fn uniform(binding: u32, visibility: wgpu::ShaderStages, has_dynamic_offset: bool) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset, min_binding_size: None }, count: None }
}

impl Shared3D {
    fn cluster_passes(&self) -> &Passes {
        self.clusters.get_or_init(|| {
            use wgpu::ShaderStages as S;
            let device = &self.device;
            let draw = [uniform(0, S::VERTEX_FRAGMENT, true), storage(1, S::FRAGMENT, true), storage(2, S::FRAGMENT, true)];
            let layout_of = |entries: Vec<_>| device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-clustered"), entries: &entries });
            let vertices = |all: std::ops::Range<u32>| all.map(|i| storage(i, S::VERTEX, true));
            let bare_layout = layout_of(draw.into_iter().chain(vertices(4..9)).collect());
            let draw_layout = layout_of(draw.into_iter().chain(vertices(4..11)).collect());
            let shadow_layout = layout_of(vertices(0..4).collect());
            let piped = |groups: &[Option<&wgpu::BindGroupLayout>]| device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-clustered"), bind_group_layouts: groups, immediate_size: 0 });
            let pipe_layout = piped(&[Some(&self.frame_layout), Some(&draw_layout), Some(&self.maps_layout)]);
            let shadow_pipe_layout = piped(&[Some(&self.shadow_layout), Some(&shadow_layout)]);
            let dressed_shadow_layout = piped(&[Some(&self.frame_layout), Some(&draw_layout), Some(&self.maps_layout), Some(&self.shadow_layout)]);
            let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-clusters"),
                entries: &std::iter::once(uniform(0, S::COMPUTE, false)).chain((1..8).map(|i| storage(i, S::COMPUTE, i < 4))).collect::<Vec<_>>(),
            });
            Passes { draw_layout, bare_layout, shadow_layout, pipe_layout, shadow_pipe_layout, dressed_shadow_layout, layout, steps: Default::default() }
        })
    }

    fn cluster_steps(&self) -> &[wgpu::ComputePipeline; 4] {
        let passes = self.cluster_passes();
        passes.steps.get_or_init(|| {
            let device = &self.device;
            let own = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-clusters"), bind_group_layouts: &[Some(&passes.layout)], immediate_size: 0 });
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-clusters"), source: wgpu::ShaderSource::Wgsl(crate::hooks::CLUSTERS_WGSL.into()) });
            ["mark", "add", "total", "write"].map(|entry| {
                crate::kept::works(device, (), wgpu::ComputePipelineDescriptor { label: Some("r3d-clusters"), layout: Some(&own), module: &module, entry_point: Some(entry), compilation_options: Default::default(), cache: None })
            })
        })
    }

    /// The layouts of a plain shadow and of one with its material.
    pub(super) fn clustered_shadow_layouts(&self) -> (&wgpu::PipelineLayout, &wgpu::PipelineLayout) {
        let passes = self.cluster_passes();
        (&passes.shadow_pipe_layout, &passes.dressed_shadow_layout)
    }

    pub(super) fn clustered_layout(&self, program: Option<&user_programs::Program3D>, slots: u16) -> wgpu::PipelineLayout {
        let passes = self.cluster_passes();
        program.map_or_else(|| passes.pipe_layout.clone(), |p| {
            self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("user-clustered"),
                bind_group_layouts: &[Some(&self.frame_layout), Some(if p.source.has_maps() { &passes.draw_layout } else { &passes.bare_layout }), Some(&self.some_maps(slots)), Some(&p.layout)],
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
        if self.may_cluster(geom) && mesh.indices.as_ref().is_some_and(|i| i.len() as u32 / 3 >= LEAST_SCATTERED) {
            self.clusters.built.insert(geom, mesh);
            self.clusters.any = true;
        }
    }

    /// Whether the mesh `geom` may be drawn by clusters at all.
    fn may_cluster(&self, geom: u64) -> bool {
        self.shared.cluster_pixels.is_some() && (self.shared.clusters_for_all || self.geoms.get(&geom).is_some_and(|g| g.prepared))
    }

    /// Whether vertices of this kind come by clusters, in any order; `user`: whose shader reads them.
    fn takes_clusters(&self, shape: VertexShape, reach: f32, user: Option<usize>, users: &[Option<UserDraw>]) -> bool {
        // The vertex stage has those of the clusters and one for an author's order of particles.
        let buffers = |UserDraw { program: p, .. }: &UserDraw| {
            let theirs = p.source.bindings.iter().chain(p.parts.iter().flat_map(|part| &part.bindings));
            8 - 2 * u32::from(!p.source.has_maps()) + theirs.filter(|b| matches!(b.kind, user_programs::BindingKind::Buffer)).count() as u32
        };
        VertexShape { laid: false, within: false, copies: false, ..shape } == MESH_SHAPE && reach.is_finite() && user.is_none_or(|u| users[u].as_ref().is_some_and(|d| buffers(d) <= self.device.limits().max_storage_buffers_per_shader_stage))
    }

    /// Whether `it` is drawn in a way that is content with any of its mesh's levels, in any order.
    fn fits_clusters(&self, draws: &Draws, it: &Item, users: &[Option<UserDraw>]) -> bool {
        let p = &it.pipe;
        (it.mesh.is_none() && it.field.is_none_or(|f| draws.fields[f].alone()) && it.indirect.is_none() && it.mirror.is_none() && !it.flat)
            && (!p.lines && !p.background && p.blend == 0 && p.depth_write && p.depth_test)
            && self.takes_clusters(p.shape, it.reach, it.user, users)
    }

    fn casts_by_clusters(&self, draws: &Draws, c: &draws::ShadowCaster, users: &[Option<UserDraw>]) -> bool {
        c.mesh.is_none() && c.field.is_none_or(|f| draws.fields[f].alone()) && c.indirect.is_none() && self.takes_clusters(c.shape, c.reach, c.user.map(|u| u.0), users)
    }

    fn many(&self, (geom, range): Drawn, instances: u32, scattered: bool) -> bool {
        let drawn = |corners: u32| (corners / 3) as u64 * instances as u64;
        let g = &self.geoms[&geom];
        (self.shared.clusters_for_all || g.prepared && !scattered) && !g.line && range.1 / 3 >= if scattered { LEAST_SCATTERED } else { LEAST } && drawn(g.count) >= MANY && drawn(range.1) >= MANY / PARTS
    }

    /// Whether clusters pay for what has `many`. It hangs on the frame alone, so that whoever draws it, and after what, gets the same picture.
    fn worth_clusters(&self, of: Drawn, instances: u32) -> bool {
        let g = &self.geoms[&of.0];
        let drawn = (of.1.1 / 3) as u64 * instances as u64;
        (g.prepared || g.stays || instances >= MOVING.0 && drawn >= MOVING.1) && !self.clusters.never.contains(&of)
    }

    /// Before a frame chooses anything.
    pub(super) fn begin_clusters(&mut self) {
        self.clusters.awaited = false;
    }

    /// Chooses what each of `views` and the shadow maps draws by clusters, and asks for those there are none of. `moves`: what is drawn
    /// for how it moves beside `plan.motion`.
    pub(super) fn cut_clusters(&mut self, f: &Frame, plan: &Plan, moves: Option<&Motion>, placed: &[Placed], views: &[Seen], maps: &[shadows::Layer]) -> Cuts {
        let mut cuts = Cuts::default();
        let Some(pixels) = self.shared.cluster_pixels.filter(|_| self.clusters.any) else { return cuts };
        let many = |field, instances| self.copies_in(f.draws, field, instances);
        let mut items: Vec<(usize, &Item)> = f.draws.items().enumerate().filter(|(_, it)| self.many(drawn_of(it), many(it.field, it.instances), it.field.is_some()) && self.fits_clusters(f.draws, it, f.users)).collect();
        let mut casters: Vec<(usize, &draws::ShadowCaster)> = f.draws.casters.iter().enumerate().filter(|(_, c)| self.many((c.geom, c.range), many(c.field, c.instances), c.field.is_some()) && self.casts_by_clusters(f.draws, c, f.users)).collect();
        items.retain(|(_, it)| self.worth_clusters(drawn_of(it), many(it.field, it.instances)));
        casters.retain(|(_, c)| self.worth_clusters((c.geom, c.range), many(c.field, c.instances)));
        for of in items.iter().map(|(_, it)| drawn_of(it)).chain(casters.iter().map(|(_, c)| (c.geom, c.range))) {
            if !self.clusters.meshes.contains_key(&of) {
                self.want_clusters(of);
            }
        }
        if !self.clusters.aside {
            self.clusters.built.clear();
        }
        // Their pipelines are asked for beside them, before they are there.
        casters.iter().for_each(|(_, c)| self.want_clustered_shadow(f, c));
        let mut sizes: Vec<[u64; 8]> = Vec::new();
        let mut pick = |view: View, p: Picked| {
            let picked = cuts.picked.entry(view.index()).or_default();
            let own = p.chosen.sizes();
            match sizes.get_mut(picked.len()) {
                Some(s) => *s = std::array::from_fn(|n| s[n].max(own[n])),
                None => sizes.push(own),
            }
            picked.push(p);
        };
        let field_of = |field: Option<usize>, pixels: Pixels| field.map(|i| (i, &f.draws.fields[i], pixels));
        // What a map holds goes by the picture's pixels.
        let picture = views.iter().find(|v| v.0 == View::Picture).map(|(_, frame, _)| Pixels::of(frame, frame.viewport[1] / frame.wide[3]));
        for (view, frame, lines) in views {
            for (at, it) in &items {
                let passes = self.passes_of(plan, it, *view);
                if passes.is_empty() {
                    continue;
                }
                let moved = plan.motion.is_some_and(|m| m.draws(*at)) || moves.is_some_and(|m| m.draws(*at));
                let told = [(Told::Motion, moved), (Told::Seen, plan.told && it.solid)].into_iter().filter(|(_, on)| *on && *view == View::Picture).map(|(asked, _)| asked);
                self.want_clustered(f, it, &passes, told);
                let (Some(placed), Some(m)) = (it.placed.map(|p| &placed[p]), self.clusters.meshes.get(&drawn_of(it))) else { continue };
                let through = Through::frame(frame, *lines, pixels);
                let all = [Run { first: 0, count: it.instances }];
                let runs = f.draws.seen(it.field, it.placed, *view).unwrap_or(&all);
                // A pass of the wide view shows what is turned away.
                let one_sided = it.pipe.cull == 1 && !passes.iter().any(|(how, _)| how.into == Into::FarSides);
                let subject = Subject { instances: &placed.instances, runs, first_instance: it.first_instance, list: it.list, reach: it.reach, front: one_sided.then_some(it.pipe.cw), field: field_of(it.field, Pixels::of(frame, frame.viewport[1] / frame.wide[3])) };
                if let Some(chosen) = self.choose(m, &subject, &through) {
                    pick(*view, Picked { at: *at, name: it.uniform, chosen, through });
                }
            }
        }
        for (k, map) in maps.iter().enumerate() {
            for (at, c) in &casters {
                let (Some(pixels_of), Some(m)) = (picture, self.clusters.meshes.get(&(c.geom, c.range))) else { continue };
                let through = Through::map(map, self.shadow_maps.as_ref().unwrap().texture.width() >> map.halved as u32, pixels);
                let runs = c.copies(map.light, f.draws.seen(c.field, Some(c.placed), View::Shadow(k)));
                let subject = Subject { instances: &placed[c.placed].instances, runs: &runs, first_instance: c.first_instance, list: c.list, reach: c.reach, front: None, field: field_of(c.field, pixels_of) };
                if let Some(chosen) = self.choose(m, &subject, &through) {
                    pick(View::Shadow(k), Picked { at: *at, name: *at as u32, chosen, through });
                }
            }
        }
        let mut before = std::mem::take(&mut self.clusters.work).into_iter();
        self.clusters.work = sizes.into_iter().map(|s| self.work(s, before.next())).collect();
        before.for_each(|w| w.destroy());
        cuts
    }

    /// Records which clusters `view` draws, right before it does: into the same buffers as the view before it.
    pub(super) fn cut_view(&self, encoder: &mut Recorder, f: &Frame, view: View) {
        let mut now = f.cuts.now.borrow_mut();
        if now.0 == Some(view.index()) {
            return;
        }
        *now = (Some(view.index()), HashMap::default());
        let Some(picked) = f.cuts.picked.get(&view.index()) else { return };
        let items: Vec<&Item> = f.draws.items().collect();
        for (p, work) in picked.iter().zip(&self.clusters.work) {
            let reads = if matches!(view, View::Shadow(_)) { Reads::Caster(&f.draws.casters[p.at]) } else { Reads::Item(items[p.at]) };
            now.1.insert(p.name, self.cut(encoder, f, view, p, reads, work));
        }
    }

    fn want_clusters(&mut self, of: Drawn) {
        let (geom, range) = of;
        if self.clusters.never.contains(&of) {
            return;
        }
        if !self.clusters.asked.contains_key(&of) {
            let g = &self.geoms[&geom];
            let part = range != (0, g.count);
            if let (false, Some(def)) = (self.clusters.built.contains_key(&geom), g.def.and_then(|d| self.defs.get(&d))) {
                self.clusters.built.insert(geom, Self::build_mesh(def, true));
            }
            let (built, names) = match self.clusters.built.get(&geom) {
                Some(mesh) if part => piece(mesh, range).unzip(),
                mesh if self.clusters.aside => (mesh.cloned(), None),
                _ => (self.clusters.built.remove(&geom), None),
            };
            let fits = |m: &MeshData| WantedClusters::sound(m) && m.positions.len() as u64 * 32 <= self.device.limits().max_storage_buffer_binding_size;
            let Some(mesh) = built.filter(fits) else {
                self.clusters.never.insert(of);
                return;
            };
            let key = ms_clusters::pack::key(&WantedClusters::mesh(&mesh, part));
            self.clusters.asked.insert(of, Asked { key, names });
            #[cfg(not(target_arch = "wasm32"))]
            if !self.shared.clusters_by_host {
                let kept = self.shared.kept_clusters.borrow().get(&key).cloned();
                match kept {
                    Some(list) => self.put_clusters(key, Some((list.len(), &mut |r| list[r].to_vec()))),
                    None => {
                        let list = WantedClusters { key, mesh, part }.build();
                        self.put_clusters(key, Some((list.len(), &mut |r| list[r].to_vec())))
                    }
                };
                return;
            }
            if !self.clusters.wanted.iter().any(|w| w.key == key) {
                self.clusters.wanted.push(WantedClusters { key, mesh, part });
            }
        }
        self.clusters.awaited = true;
    }

    /// A mesh whose clusters are to be made, each once.
    pub fn wanted_clusters(&mut self) -> Option<WantedClusters> {
        self.clusters.wanted.pop()
    }

    /// Whether the last frame drew a mesh whole that is to be drawn by its clusters: it is no frame to show.
    pub fn awaits_clusters(&self) -> bool {
        self.clusters.awaited
    }

    pub fn cluster_bytes(&self) -> u64 {
        self.clusters.bytes()
    }

    /// Takes the clusters of the mesh `key` as `ms_clusters::pack` has them: how many numbers, and what gives a part of them. Without
    /// them the mesh is drawn whole from now on. Whether it draws that mesh.
    pub fn put_clusters(&mut self, key: u64, mut list: Option<(usize, &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>)>) -> bool {
        let all: Vec<(Drawn, Asked)> = self.clusters.asked.extract_if(|_, a| a.key == key).collect();
        let any = !all.is_empty();
        for (of, asked) in all {
            match list.as_mut().and_then(|(len, part)| self.take_clusters(*len, part, asked.names.as_deref())) {
                Some(made) => drop(self.clusters.meshes.insert(of, made)),
                None => drop(self.clusters.never.insert(of)),
            }
        }
        any
    }

    fn take_clusters(&self, len: usize, part: &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>, names: Option<&[u32]>) -> Option<GpuClusters> {
        let n = Head::len(&part(0..Head::FIRST.min(len)))?;
        let head = Head::read(&part(0..n.min(len)))?;
        let most = self.device.limits().max_storage_buffer_binding_size;
        if head.corners.end != len || [&head.mesh, &head.corners].iter().any(|r| r.is_empty() || r.len() as u64 * 4 > most) {
            return None;
        }
        let mut on_gpu = |label, r: &std::ops::Range<usize>, names: Option<&[u32]>| {
            let b = buffer(&self.device, label, r.len() as u64 * 4, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
            for at in r.clone().step_by(PIECE) {
                let mut piece = part(at..(at + PIECE).min(r.end));
                if let Some(names) = names {
                    piece.iter_mut().for_each(|v| *v = names.get(*v as usize).copied().unwrap_or(0));
                }
                self.queue.write_buffer(&b, (at - r.start) as u64 * 4, bytemuck::cast_slice(&piece));
            }
            b
        };
        // What an uncut one says, a shader may not count with.
        let spans: Vec<[f32; 4]> = head.chunks.iter().map(|c| [c.made, c.parent.min(1e35), c.edge, 0.0]).collect();
        let spans = init_buffer(&self.device, &self.queue, "r3d-cluster-spans", bytemuck::cast_slice(&spans), wgpu::BufferUsages::STORAGE);
        Some(GpuClusters { spans, most: Default::default(), mesh: on_gpu("r3d-clusters", &head.mesh, None), corners: on_gpu("r3d-cluster-corners", &head.corners, names), head })
    }

    /// Which copies and parts of the mesh the card looks at. Nothing where that is more than it takes.
    fn choose(&self, m: &GpuClusters, s: &Subject, t: &Through) -> Option<Chosen> {
        let [x, y, z, reach] = m.head.sphere;
        let (reach, moved) = (reach + s.reach, s.reach);
        let middle = Vec3::new(x, y, z);
        let sway = s.field.map_or(Sway::NONE, |(_, f, _)| Sway::of(f));
        let still = s.reach == 0.0 && sway.reach == 0.0;
        let front = s.front.filter(|_| still && !t.ortho).map_or(0.0, |cw| if cw { -1.0 } else { 1.0 });
        let mut out = Chosen { places: Vec::new(), items: vec![[0; 2]], crowd: None, count: 0, triangles: 0, clusters: 0, front, sway };
        let copies = s.runs.iter().map(|r| r.count).sum::<u32>();
        let whole = copies as u64 * m.head.finest[0] as u64;
        let (within, most) = (self.device.limits().max_storage_buffer_binding_size, m.most(sway.bend));
        if let Some((at, f, pixels)) = s.field {
            let set = self.set_of(f)?;
            let bounds = Bounds { reach: middle.with_y(y - f.base()).length() + reach + sway.reach, moved };
            [out.count, out.triangles, out.clusters] = crowd::most_of(f, set, s.runs, t, &pixels, &bounds, &most);
            out.crowd = Some(Crowd { blocks: crowd::blocks(s.runs, 0), field: Some(at) });
            return out.fits(whole, set.buf.size(), within);
        }
        let many = copies > FEW;
        for k in s.runs.iter().flat_map(|r| r.first..r.first + r.count) {
            let world = &s.instances[k as usize];
            let axes = Mat3::from_mat4(*world);
            let size = axes.x_axis.length().max(axes.y_axis.length()).max(axes.z_axis.length());
            let (off, reach) = (world.transform_point3(middle).distance(t.from), reach * size);
            // The errors a pixel's worth is where the copy is nearest and farthest.
            let worth = |far: f32| t.pixels / (t.scale * size).max(f32::MIN_POSITIVE) * if t.ortho { 1.0 } else { far.max(0.0) };
            let (least, farthest) = (worth(off - reach) / SLACK - moved, (worth(off + reach) * SLACK - moved).max(0.0));
            let [chunks, triangles, clusters] = most.of(least, farthest).map(u64::from);
            (out.count, out.triangles, out.clusters) = (out.count + chunks, out.triangles + triangles, out.clusters + clusters);
            if many {
                continue;
            }
            let had = out.items.len();
            let place = out.places.len() as u32;
            out.items.extend(m.head.chosen(least, farthest).map(|chunk| [place, chunk]));
            if out.items.len() == had {
                continue;
            }
            let rows = world.transpose();
            let one_sided = moved == 0.0 && !t.ortho && s.front == Some(axes.determinant() < 0.0) && axes.determinant() != 0.0;
            out.places.push(PlaceU {
                rows: [rows.x_axis, rows.y_axis, rows.z_axis].map(|r| r.to_array()),
                eye: if one_sided { world.inverse().transform_point3(t.from).to_array() } else { [0.0; 3] },
                size,
                instance: s.first_instance + k,
                one_sided: one_sided as u32,
                pad: [0; 2],
            });
        }
        if many {
            out.crowd = Some(Crowd { blocks: crowd::blocks(s.runs, s.first_instance), field: None });
        } else {
            out.count = out.items.len() as u64 - 1;
            out.items[0][0] = out.count as u32;
        }
        out.fits(whole, self.copies_buf(s.list).size(), within)
    }

    /// Buffers of at least `sizes`, the ones there were where they do.
    fn work(&self, sizes: [u64; 8], before: Option<Work>) -> Work {
        use wgpu::BufferUsages as B;
        let most = self.device.limits().max_storage_buffer_binding_size;
        let room = |k: usize, label, usage: B| {
            let had = before.as_ref().map(|w| &w.0[k]);
            match had.filter(|b| b.size() >= sizes[k]) {
                Some(b) => b.clone(),
                None => {
                    had.iter().for_each(|b| b.destroy());
                    // A little more, lest every step nearer makes another.
                    let step = (sizes[k].next_power_of_two() / 8).max(256);
                    buffer(&self.device, label, sizes[k].next_multiple_of(step).min(most), usage | B::STORAGE)
                }
            }
        };
        Work([
            room(0, "r3d-cluster-tally", B::empty()),
            room(1, "r3d-cluster-slots", B::empty()),
            room(2, "r3d-cluster-indices", B::INDEX),
            room(3, "r3d-cluster-args", B::INDIRECT),
            room(4, "r3d-cluster-places", B::empty()),
            room(5, "r3d-cluster-counts", B::empty()),
            room(6, "r3d-cluster-items", B::empty()),
            room(7, "r3d-cluster-sizes", B::INDIRECT),
        ])
    }

    fn cut(&self, encoder: &mut Recorder, f: &Frame, view: View, Picked { chosen, through: t, .. }: &Picked, reads: Reads, work: &Work) -> Cut {
        let m = &self.clusters.meshes[&reads.drawn()];
        let moved = match reads {
            Reads::Item(it) => it.reach,
            Reads::Caster(c) => c.reach,
        };
        let passes = self.shared.cluster_passes();
        let [tally, slots, indices, args, crowd_places, counts, crowd_items, sizes] = &work.0;
        let count = chosen.count as u32;
        let blocks = count.div_ceil(BLOCK);
        let u = CutU {
            view_proj: t.view_proj.to_cols_array_2d(),
            sphere: m.head.sphere,
            swayed: chosen.sway.reach,
            stretch: chosen.sway.bend.stretch,
            bent: chosen.sway.bend.bent,
            front: chosen.front,
            blocks: chosen.crowd.as_ref().map_or(0, |c| c.blocks.len() as u32),
            sides: t.sides,
            eye: t.from.to_array(), scale: t.scale, pixels: t.pixels, across: t.ortho as u32, clusters: m.head.clusters, groups_at: m.head.groups_at, triangles_at: m.head.triangles_at, moved, pad: 0 };
        let u = self.scratch.push(bytemuck::bytes_of(&u));
        let few = chosen.crowd.is_none().then(|| (self.scratch.push(bytemuck::cast_slice(&chosen.places)), self.scratch.push(bytemuck::cast_slice(&chosen.items))));
        let (places, items) = few.as_ref().map_or_else(|| (crowd_places.as_entire_binding(), crowd_items.as_entire_binding()), |(p, i)| (p.binding(), i.binding()));
        let (geom, list, field, uniform) = match reads {
            Reads::Item(it) => (it.geom, it.list, it.field, it.uniform),
            Reads::Caster(c) => (c.geom, c.list, c.field, c.dressed.map_or(0, |d| d.0)),
        };
        let copies = field.and_then(|i| self.set_of(&f.draws.fields[i])).map_or_else(|| self.copies_buf(list), |s| &s.buf);
        if let Some(crowd) = &chosen.crowd {
            self.pick_copies(encoder, view, crowd, u.binding(), copies, m, uniform, [crowd_places, counts, crowd_items, sizes]);
        }
        let entries = [u.binding(), places, items, m.mesh.as_entire_binding(), tally.as_entire_binding(), slots.as_entire_binding(), indices.as_entire_binding(), args.as_entire_binding()];
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-clusters"), layout: &passes.layout, entries: &bound(entries) });
        let mut pass = encoder.compute("r3d-clusters");
        pass.set_bind_group(0, &group, &[]);
        let each = (count.min(ACROSS), count.div_ceil(ACROSS));
        for (step, ((x, y), at)) in self.shared.cluster_steps().iter().zip([(each, Some(0)), ((blocks, 1), Some(12)), ((1, 1), None), (each, Some(0))]) {
            pass.set_pipeline(step);
            match at.filter(|_| chosen.crowd.is_some()) {
                Some(at) => pass.dispatch_workgroups_indirect(sizes, at),
                None => pass.dispatch_workgroups(x, y, 1),
            }
        }
        drop(pass);
        let (user, laid, inner, folds) = match reads {
            Reads::Item(it) => (it.user, &it.laid, &it.inner, it.folds),
            Reads::Caster(c) => (c.user.map(|u| u.0), &c.laid, &c.inner, None),
        };
        let bare = user.and_then(|u| f.users[u].as_ref()).is_some_and(|d| !d.program.source.has_maps());
        let g = &self.geoms[&geom];
        let bind = |layout, entries: &[(u32, wgpu::BindingResource)]| {
            let entries: Vec<_> = entries.iter().map(|(binding, b)| wgpu::BindGroupEntry { binding: *binding, resource: b.clone() }).collect();
            self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-clustered"), layout, entries: &entries })
        };
        let (group, bare) = if matches!(reads, Reads::Caster(c) if c.user.is_none() && c.dressed.is_none()) {
            (bind(&passes.shadow_layout, &[(0, slots.as_entire_binding()), (1, m.corners.as_entire_binding()), (2, g.vbuf.as_entire_binding()), (3, copies.as_entire_binding())]), None)
        } else {
            let draw = wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.draw_buf, offset: 0, size: wgpu::BufferSize::new(std::mem::size_of::<DrawU>() as u64) });
            let folds = folds.map_or(&self.shared.no_folds, |(k, _)| &self.folded[&k].buf);
            let mut read = vec![(0, draw)];
            read.extend([(1, &self.stacks.buf), (2, folds), (4, slots), (5, &m.corners), (6, &g.vbuf), (7, &g.cbuf), (8, copies)].map(|(i, b)| (i, b.as_entire_binding())));
            let bare = bare.then(|| bind(&passes.bare_layout, &read));
            // What its vertices have of the folds is for small triangles, and these may be large: each pixel looks for itself.
            let (laid, inner) = (laid.as_ref().unwrap_or(&self.shared.no_lay), inner.as_ref().unwrap_or(&self.shared.solid));
            read.extend([(9, laid), (10, inner)].map(|(i, b)| (i, b.as_entire_binding())));
            match (reads, bare) {
                (Reads::Caster(_), Some(bare)) => (bare, None),
                (_, bare) => (bind(&passes.draw_layout, &read), bare),
            }
        };
        Cut { group, bare, indices: indices.clone(), args: args.clone() }
    }
}

fn drawn_of(it: &Item) -> Drawn {
    (it.geom, it.range)
}

/// The corners `range` of `mesh` as a mesh, and which vertices its own are.
fn piece(mesh: &MeshData, (first, count): (u32, u32)) -> Option<(MeshData, Vec<u32>)> {
    let corners = mesh.indices.as_ref()?.get(first as usize..(first + count) as usize)?;
    let mut number = vec![u32::MAX; mesh.positions.len()];
    let mut names = Vec::new();
    let indices = corners.iter().map(|v| {
        let n = number.get_mut(*v as usize)?;
        if *n == u32::MAX {
            *n = names.len() as u32;
            names.push(*v);
        }
        Some(*n)
    });
    let indices: Vec<u32> = indices.collect::<Option<_>>()?;
    fn of<T: Copy>(list: &[T], names: &[u32]) -> Vec<T> {
        names.iter().filter_map(|v| list.get(*v as usize).copied()).collect()
    }
    let part = MeshData { positions: of(&mesh.positions, &names), normals: of(&mesh.normals, &names), uvs: of(&mesh.uvs, &names), seconds: of(&mesh.seconds, &names), colors: mesh.colors.as_ref().map(|c| of(c, &names)), indices: Some(indices), ..Default::default() };
    Some((part, names))
}

pub(super) fn bound<'a>(all: impl IntoIterator<Item = wgpu::BindingResource<'a>>) -> Vec<wgpu::BindGroupEntry<'a>> {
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
