//! The GPU side: [`Renderer3D`] draws a decoded [`Scene`] into a caller's
//! texture view on a caller's device. It owns its pipelines, geometry cache,
//! MSAA and depth targets and shadow maps, never a surface, so the 2D render
//! graph can hand it a pooled offscreen (Canvas3D) or a material-input
//! texture (Tex.surface) on the same device.
//!
//! Every scene takes one path (`record`): linear light to the last pass, which
//! tone maps. The conventions around it: camera clip planes and shadow frustums sized from the scene bounds, the
//! default camera, opaque front-to-back then transparent back-to-front
//! sorting with `renderOrder`, double-sided transparent drawn back faces
//! first, `NormalBlending` only when transparent, `depthWrite = !blends`,
//! material groups for material arrays, and a transparent clear (the 2D
//! fill under the scene is the background).

use crate::charts;
use crate::dfg::{AREA_TABLES, DFG_LUT};
use crate::geometry::{self, Group, MeshData};
use crate::pace::{Pace, Tile};
use crate::passes::{Passes, Present};
use crate::recipe::{Fragment, Making, Module, Recipe, Working, at_once};
use crate::record::{PassTime, Recorder, Timers};
use crate::programs::{self as user_programs, GpuPrograms, Programs3D, Uses};
use crate::scene::*;
use crate::scratch::Scratch;
use crate::within::Within;
use bytemuck::{Pod, Zeroable};
use glam::{BVec3, Mat3, Mat4, Vec2, Vec3, Vec4};
use std::cell::RefCell;
use foldhash::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

mod aside;
mod bands;
mod bounced;
mod camera;
mod casters;
mod clusters;
mod compiled;
mod copies;
mod crowd;
mod deform;
mod drawn;
mod draws;
mod effects;
mod environment;
mod felt;
mod ground;
mod indirect;
mod lamps;
mod lights;
mod lines;
mod lists;
mod looks;
mod materials;
mod meshes;
mod mirror;
mod motion;
mod covers;
mod packs;
mod panels;
mod pipelines;
mod plan;
mod ray_passes;
mod rays;
mod reflected;
use reflected::Sight;
mod scene_passes;
mod shadows;
mod shared;
mod stood;
mod sight;
mod stack;
mod targets;
mod textures;
mod traced;
mod uniforms;
mod user;
use camera::{Blur, Eye};
pub use camera::{orthographic_reversed, perspective_reversed};
use bands::{BandSource, Canvas};
use casters::{Stops, boxed};
use compiled::{Compiled, Program, Stage};
pub use compiled::Lacking;
pub use clusters::WantedClusters;
pub use drawn::Drawn;
use deform::{DeformSource, Deformed};
use felt::{FeltKey, GpuFelt};
use draws::{Draws, Extent, Item, Redrawn};
use effects::IdTarget;
use environment::{EnvPasses, Environments, turned};
use indirect::{Indirect, IndirectPasses, WideView};
use lights::{Lighting, Written};
use looks::{BACKGROUND, Look, does};
use materials::*;
use meshes::*;
use mirror::{Mirror, Stand};
use motion::{Motion, Moved};
pub use mirror::flat_plane;
use covers::Covers;
use packs::Packs;
use pipelines::{HEIGHTS_BY_PIXELS, Into, OWN_SLOTS, PipeKey, Switches, Told};
use plan::{Plan, SceneGroups};
use scene_passes::Frame;
pub use shared::{KeptClusters, Shared3D};
use sight::{Culled, Run, View, Views};
use shared::{FRAME_TEXTURES, upload_rgba};
use stack::Stacks;
use targets::{Layers, Pictures, Prepass, SceneTarget, Seen, Wide, mip_levels};
pub(crate) use textures::sampler_key;
pub use textures::TextureKind;
use textures::*;
pub use traced::{Mark3D, Outline3D, Picked};
use uniforms::*;
use user::{ENGINE_SIZE, EngineU, GpuMesh, MESH_SHAPE, Scripts, UserDraw, UserUniforms, VertexShape, engine_bytes};

pub const SAMPLE_COUNT: u32 = 4;
/// View distance where nothing is.
pub(crate) const FAR: f32 = 1e5;
/// Camera depth is reversed-Z ([`perspective_reversed`]): cleared to 0,
/// nearer is greater. Shadow maps keep standard Z.
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
pub(crate) const HDR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const MARKS_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rg8Unorm;
const DISTANCE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R32Float;
const MAX_LIGHTS: usize = 16;
const MAX_SHADOWS: usize = 4;
/// Shadow-map array layers: a lamp takes six (its cube faces), a sun up to four.
const MAX_SHADOW_LAYERS: usize = MAX_SHADOWS * 6;

/// Cube faces of a point shadow (+X -X +Y -Y +Z -Z): forward and up. The
/// shader picks the face and projects with the same basis (`cube_face`), so
/// no cube-map orientation convention is involved.
const CUBE_FACES: [(Vec3, Vec3); 6] = [
    (Vec3::X, Vec3::Y),
    (Vec3::NEG_X, Vec3::Y),
    (Vec3::Y, Vec3::Z),
    (Vec3::NEG_Y, Vec3::Z),
    (Vec3::Z, Vec3::Y),
    (Vec3::NEG_Z, Vec3::Y),
];
/// The map size (`low` quality) that blurs with five samples of one width.
const FEW_SAMPLES: u32 = 512;
const UNIFORM_STRIDE: u64 = 256;
/// A draw's uniform block's place in the buffer of them (`DrawU` outgrew one 256-byte step).
const DRAW_STRIDE: u64 = (std::mem::size_of::<DrawU>() as u64).div_ceil(UNIFORM_STRIDE) * UNIFORM_STRIDE;

/// Counters for the page's readout.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub draws: u32,
    pub instances: u32,
    pub triangles: u64,
    pub shadow_maps: u32,
    /// Scattered copies drawn in the picture.
    pub copies: u32,
    /// Meshes it draws by their clusters, each for every view: the picture, a mirror's, the wide one.
    pub clustered: u32,
    /// Casters its shadow maps draw by their clusters, each for every map it is in.
    pub clustered_shadows: u32,
    pub geometries: u32,
    pub pipelines: u32,
}

pub struct Renderer3D {
    shared: Arc<Shared3D>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    format: wgpu::TextureFormat,
    textures: HashMap<u32, wgpu::TextureView>,
    /// Those of `textures` this renderer uploaded, and must destroy.
    uploaded: foldhash::HashSet<u32>,
    /// One-channel pictures packed together.
    packs: Packs,
    covers: Covers,
    map_groups: HashMap<MapKey, wgpu::BindGroup>,
    /// The same for user shaders: the first two maps.
    user_map_groups: RefCell<HashMap<(u16, MapKey), wgpu::BindGroup>>,
    frame_buf: wgpu::Buffer,
    /// The same from the eye's reflection, for the wide view, and for the shaders that run over the lit scene.
    mirror_frame_buf: wgpu::Buffer,
    wide_frame_buf: wgpu::Buffer,
    post_frame_buf: wgpu::Buffer,
    traced_frame_buf: wgpu::Buffer,
    draw_buf: wgpu::Buffer,
    draw_cap: u64,
    inst_buf: wgpu::Buffer,
    inst_cap: u64,
    shadow_pass_buf: wgpu::Buffer,
    shadow_maps: Option<targets::ShadowMaps>,
    draw_group: wgpu::BindGroup,
    shadow_group: wgpu::BindGroup,
    target: Option<SceneTarget>,
    /// The same in other sizes, for the grids of GPU programs the scene is drawn into.
    asides: Vec<SceneTarget>,
    layers: Option<Layers>,
    prepass: Option<Prepass>,
    wide: Option<Wide>,
    seen: Option<Seen>,
    pictures: Option<Pictures>,
    moved: Option<Moved>,
    /// What effects ask about each pixel.
    asked: Option<traced::Asked>,
    scratch: Scratch,
    /// User shaders: what the scene's GPU programs keep, their uniforms, and the images they read.
    gpu: GpuPrograms,
    user_buf: wgpu::Buffer,
    user_cap: u64,
    no_order: wgpu::Buffer,
    /// What those of `user_buf`'s programs bind that are given numbers alone.
    bare_groups: HashMap<*const crate::Program3D, (std::rc::Weak<crate::Program3D>, wgpu::BindGroup)>,
    /// What scripts' rays go through this frame, and a world with nothing in it for where there is none.
    sent_through: Option<wgpu::Buffer>,
    no_world: wgpu::Buffer,
    orders: HashMap<u32, wgpu::Buffer>,
    environments: Environments,
    ids: Option<IdTarget>,
    lines: Option<lines::LineTarget>,
    /// Skinned and morphed draws' vertices, by the draw's order.
    deformed: HashMap<u32, Deformed>,
    /// The bands lines are drawn as, by draw, and the frame each was last in.
    bands: HashMap<u32, (wgpu::Buffer, u64)>,
    #[allow(clippy::type_complexity)]
    bloom: Option<Vec<(wgpu::Texture, wgpu::TextureView, wgpu::Texture, wgpu::TextureView)>>,
    /// What the last frame's user shaders could not do, for the host.
    pub issues: Vec<String>,
    /// The same, of pipelines made while the passes are written.
    refusals: RefCell<Vec<String>>,
    /// Geometry of the last frame that can't be drawn, or not as asked: the def, and why.
    pub shape_errors: Vec<(u32, String)>,
    geoms: HashMap<u64, GpuGeom>,
    clusters: clusters::Clustered,
    /// Geometry the last frame stopped drawing, whose buffers a geometry of the
    /// same sizes takes over (an animated surface is a new def every frame).
    spare: Vec<GpuGeom>,
    /// How their uvs lie on them, by geometry and the size of its units; and the last frame's, as with `spare`.
    laid: HashMap<u64, GpuLaid>,
    folded: HashMap<FoldsKey, GpuFolds>,
    felt: HashMap<FeltKey, GpuFelt>,
    spare_laid: Vec<wgpu::Buffer>,
    /// The buffers of lists of copies no longer drawn, for this frame's.
    spare_lists: Vec<wgpu::Buffer>,
    /// Geometry defs by id (stream v3): immutable, kept while a frame refers to them.
    defs: HashMap<u32, GeometryDesc>,
    /// Which of this scene's defs are another but for where their vertices are, and of which.
    remade: HashMap<u32, u32>,
    /// Scattered copies by id (stream v18), as the defs.
    sets: HashMap<u32, copies::GpuSet>,
    /// Lists of copies by id (stream v27), as the defs.
    lists: HashMap<u32, lists::KeptList>,
    frame_no: u64,
    /// What of a mesh light gets into hangs on its triangles alone.
    nets: crate::within::Nets,
    /// How far a lamp is from such a mesh, by the mesh and where the lamp is on it, and the frame that was last asked.
    lamps_off: HashMap<(u64, [u32; 16], [u32; 3]), (f32, u64)>,
    scene: Scene,
    pub stats: Stats,
    /// The subframe the next draw is (see `sample.rs`).
    pub sample: crate::sample::Sample3D,
    /// What a host shows the place of, over the finished picture.
    pub mark: Option<Mark3D>,
    marked: Option<traced::MarkTarget>,
    /// What a host draws lines round, over the finished picture: the last on top.
    pub outlines: Vec<Outline3D>,
    outlined: Option<traced::OutlineTarget>,
    outline_frames: Vec<wgpu::Buffer>,
    /// Material layer stacks: this frame's blocks and the pictures' atlases.
    stacks: Stacks,
    timers: Option<Timers>,
    /// How long frames take whose scripts send rays.
    pace: Pace,
    rays: bounced::Rays,
}

// On WebGPU a dropped texture or buffer is freed only when the browser collects
// its JS object, which a WASM heap rarely prompts: what a scene owns goes with it.
impl Drop for Renderer3D {
    fn drop(&mut self) {
        for b in [&self.frame_buf, &self.mirror_frame_buf, &self.wide_frame_buf, &self.post_frame_buf, &self.traced_frame_buf, &self.draw_buf, &self.inst_buf, &self.shadow_pass_buf, &self.user_buf, &self.no_order, &self.no_world] {
            b.destroy();
        }
        self.scratch.destroy();
        self.timers.iter().for_each(Timers::destroy);
        self.gpu.destroy();
        self.stacks.destroy();
        self.packs.destroy();
        self.covers.destroy();
        self.clusters.destroy();
        for id in &self.uploaded {
            self.textures[id].texture().destroy();
        }
        self.orders.values().for_each(wgpu::Buffer::destroy);
        self.sets.values().for_each(|s| s.buf.destroy());
        self.lists.values().for_each(lists::KeptList::destroy);
        self.target.iter().chain(&self.asides).for_each(SceneTarget::destroy);
        self.layers.iter().for_each(Layers::destroy);
        self.prepass.iter().for_each(Prepass::destroy);
        self.wide.iter().for_each(Wide::destroy);
        self.seen.iter().for_each(Seen::destroy);
        self.pictures.iter().for_each(Pictures::destroy);
        self.moved.iter().for_each(Moved::destroy);
        self.asked.iter().for_each(traced::Asked::destroy);
        self.marked.iter().for_each(traced::MarkTarget::destroy);
        self.outlined.iter().for_each(traced::OutlineTarget::destroy);
        self.outline_frames.iter().for_each(wgpu::Buffer::destroy);
        self.environments.destroy();
        self.rays.destroy();
        self.deformed.values().for_each(Deformed::destroy);
        self.bands.values().for_each(|(b, _)| b.destroy());
        self.felt.values().for_each(GpuFelt::destroy);
        self.laid.values().map(|l| &l.buf).chain(self.folded.values().map(|f| &f.buf)).chain(&self.spare_laid).chain(&self.spare_lists).for_each(wgpu::Buffer::destroy);
        self.lines.iter().flat_map(lines::LineTarget::textures).for_each(wgpu::Texture::destroy);
        if let Some(t) = &self.ids {
            t.textures.iter().for_each(wgpu::Texture::destroy);
        }
        for (a, _, b, _) in self.bloom.iter().flatten() {
            a.destroy();
            b.destroy();
        }
        for g in self.geoms.values().chain(&self.spare) {
            g.vbuf.destroy();
            g.cbuf.destroy();
            g.ibuf.destroy();
            g.inner.iter().for_each(wgpu::Buffer::destroy);
            g.deform.iter().for_each(DeformSource::destroy);
            g.band.iter().for_each(BandSource::destroy); g.middles.iter().for_each(wgpu::Buffer::destroy);
        }
        if let Some(m) = &self.shadow_maps {
            m.texture.destroy();
        }
    }
}

impl Renderer3D {
    /// `format` is the target views' format; output is a canvas's content:
    /// sRGB-encoded, premultiplied by coverage, so use a UNORM (not `*Srgb`)
    /// format.
    /// Builds its own [`Shared3D`].
    #[allow(clippy::arc_with_non_send_sync)]
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Renderer3D {
        Renderer3D::with_shared(&Arc::new(Shared3D::new(device, queue, format)), format)
    }

    /// A renderer on `shared`'s device that compiles nothing it already has:
    /// one per 3D scene, all drawing with the same pipelines.
    pub fn with_shared(shared: &Arc<Shared3D>, format: wgpu::TextureFormat) -> Renderer3D {
        let device = &shared.device;
        let frame_size = std::mem::size_of::<FrameU>() as u64;
        let frame_buf = buffer(device, "r3d-frame", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let mirror_frame_buf = buffer(device, "r3d-frame-mirror", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let wide_frame_buf = buffer(device, "r3d-frame-wide", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let post_frame_buf = buffer(device, "r3d-frame-post", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let traced_frame_buf = buffer(device, "r3d-frame-traced", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let user_cap = 4 * UNIFORM_STRIDE;
        let user_buf = buffer(device, "r3d-user", user_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let no_order = buffer(device, "r3d-no-order", 16, wgpu::BufferUsages::STORAGE);
        let no_world = rays::empty_world(device, &shared.queue);
        let draw_cap = 64 * UNIFORM_STRIDE;
        let draw_buf = buffer(device, "r3d-draws", draw_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let inst_cap = 256 * std::mem::size_of::<InstanceU>() as u64;
        let inst_buf = buffer(device, "r3d-instances", inst_cap, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
        let shadow_pass_buf = buffer(
            device,
            "r3d-shadow-pass",
            MAX_SHADOW_LAYERS as u64 * UNIFORM_STRIDE,
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let stacks = Stacks::new(device);
        let draw_group = stack::draw_group(device, &shared.draw_layout, &draw_buf, &stacks.buf, &shared.no_folds, &shared.no_folds);
        let shadow_group = make_dyn_group(device, &shared.shadow_layout, &shadow_pass_buf, "r3d-shadow", 64);
        let mut textures = HashMap::default();
        textures.insert(WHITE.0, shared.white.clone());
        textures.insert(NO_ARRAY.0, shared.no_layers.clone());
        Renderer3D {
            shared: shared.clone(),
            device: device.clone(),
            queue: shared.queue.clone(),
            format,
            textures,
            uploaded: Default::default(),
            packs: Packs::default(),
            covers: Covers::default(),
            map_groups: HashMap::default(),
            user_map_groups: Default::default(),
            frame_buf,
            mirror_frame_buf,
            wide_frame_buf,
            post_frame_buf,
            traced_frame_buf,
            draw_buf,
            draw_cap,
            inst_buf,
            inst_cap,
            shadow_pass_buf,
            shadow_maps: None,
            draw_group,
            shadow_group,
            target: None,
            asides: Vec::new(),
            layers: None,
            prepass: None,
            wide: None,
            seen: None,
            pictures: None,
            moved: None,
            asked: None,
            scratch: Scratch::new(device, &shared.queue),
            gpu: GpuPrograms::default(),
            user_buf,
            user_cap,
            no_order,
            bare_groups: HashMap::default(),
            sent_through: None,
            no_world,
            orders: HashMap::default(),
            environments: Environments::default(),
            ids: None,
            lines: None,
            deformed: HashMap::default(),
            bands: HashMap::default(),
            bloom: None,
            issues: Vec::new(),
            refusals: Default::default(),
            shape_errors: Vec::new(),
            geoms: HashMap::default(),
            clusters: Default::default(),
            spare: Vec::new(),
            laid: HashMap::default(),
            folded: HashMap::default(),
            felt: HashMap::default(),
            spare_laid: Vec::new(),
            spare_lists: Vec::new(),
            defs: HashMap::default(),
            remade: HashMap::default(),
            sets: HashMap::default(),
            lists: HashMap::default(),
            frame_no: 0,
            nets: Default::default(),
            lamps_off: Default::default(),
            scene: Scene::default(),
            stats: Stats::default(),
            sample: Default::default(),
            mark: None,
            marked: None,
            outlines: Vec::new(),
            outlined: None,
            outline_frames: Vec::new(),
            stacks,
            timers: Timers::new(device),
            pace: Pace::new(device),
            rays: Default::default(),
        }
    }

    fn take_defs(&mut self, scene: &mut Scene) {
        let live: foldhash::HashSet<u32> = scene.geometry_refs.iter().copied().collect();
        self.remade.clear();
        let mut left: HashMap<u32, usize> = HashMap::default();
        for (_, def) in &scene.geometry_defs {
            if let GeometryDesc::Moved { of, .. } = def {
                *left.entry(*of).or_default() += 1;
            }
        }
        for (id, def) in scene.geometry_defs.drain(..) {
            let def = match def {
                GeometryDesc::Moved { of, positions, normals } => {
                    self.remade.insert(id, of);
                    let left = left.get_mut(&of).unwrap();
                    *left -= 1;
                    let old = if *left == 0 && !live.contains(&of) { self.defs.remove(&of) } else { self.defs.get(&of).cloned() };
                    match old {
                        Some(GeometryDesc::Buffer(b)) => GeometryDesc::Buffer(BufferDesc { positions, normals, stays: false, prepared: false, ..b }),
                        _ => GeometryDesc::Unsupported(19),
                    }
                }
                def => def,
            };
            self.defs.insert(id, def);
        }
        self.defs.retain(|id, _| live.contains(id));
    }

    /// Replaces the scene drawn by the next [`render`](Self::render), taking
    /// its geometry defs and dropping the defs it no longer refers to.
    pub fn set_scene(&mut self, mut scene: Scene) {
        self.take_defs(&mut scene);
        self.take_sets(&mut scene);
        self.take_lists(&mut scene);
        for id in std::mem::take(&mut scene.dropped_textures) {
            self.remove_texture(id);
        }
        self.scene = scene;
    }

    /// The bytes of the pictures this renderer packed from the host's.
    pub fn packed_bytes(&self) -> u64 {
        self.packs.bytes()
    }

    /// What only the GPU knows was wrong with the last frame that was sent: natively it is waited for, in a browser it is there the next time.
    pub fn late_issue(&self) -> Option<String> {
        self.rays.issue(&self.device)
    }

    pub fn scene(&self) -> &Scene {
        &self.scene
    }

    /// Records the scene into `encoder`, ending in `target` (a `width` x `height`
    /// view of the format given to [`new`](Self::new)). Buffer uploads go through
    /// the queue now, so submit `encoder` before the next `render`, and
    /// say so with [`submitted`](Self::submitted).
    /// `programs` are the host's user shaders, by id; a draw whose program isn't there is skipped. The scene's GPU programs run
    /// first, in submissions of their own. The picture is whole unless the host compiles what it lacks ([`Shared3D::lacked`]).
    pub fn render(&mut self, encoder: &mut wgpu::CommandEncoder, target: &wgpu::TextureView, width: u32, height: u32, programs: &Programs3D) {
        self.render_apart(encoder, target, None, width, height, programs);
    }

    /// [`render`](Self::render), with what a motion blur leaves of what moves in a picture of its own (`MotionDesc::ghosts`),
    /// to be laid over `target` as light.
    pub fn render_apart(&mut self, encoder: &mut wgpu::CommandEncoder, target: &wgpu::TextureView, ghosts: Option<&wgpu::TextureView>, width: u32, height: u32, programs: &Programs3D) {
        let mut timers = self.timers.take();
        let mut recorder = Recorder::new(encoder, timers.as_mut());
        self.record(&mut recorder, target, ghosts, width.max(1), height.max(1), programs);
        self.timers = timers;
    }

    /// `render`'s encoder is submitted: what no later frame is known to read is destroyed, though none may follow.
    pub fn submitted(&mut self) {
        let gone = self.packs.retire(self.frame_no, &mut self.textures);
        self.forget_textures(&gone);
        self.environments.submitted();
        self.pace.sent(&self.queue);
    }

    /// Where the last frame's GPU time went, once its encoder is submitted; empty on a device without timestamp queries.
    pub fn pass_times(&self) -> Result<Vec<PassTime>, String> {
        self.timers.as_ref().map_or(Ok(Vec::new()), |t| t.read(&self.device, &self.queue))
    }

    /// One frame, in the order its passes run; `Plan` says which of them it needs.
    fn record(&mut self, encoder: &mut Recorder, target: &wgpu::TextureView, ghosts: Option<&wgpu::TextureView>, width: u32, height: u32, programs: &Programs3D) {
        self.frame_no += 1;
        self.scratch.begin();
        let mut scene = std::mem::take(&mut self.scene);
        let mut stats = Stats::default();
        self.shape_errors.clear();
        self.issues.clear();
        self.sent_through = None;
        self.refusals.get_mut().clear();
        self.stacks.staged.clear();
        let gone = self.stacks.retire(self.frame_no, None, &mut self.textures);
        self.forget_textures(&gone);
        self.stand_out(&mut scene);
        self.begin_clusters();
        self.run_programs(&scene, programs, (width, height));

        // Geometry first: its bounds frame the camera and the shadow frustums.
        let (mut placed, mut extent) = self.place(&scene, programs);
        let shot = scene.shot.as_ref().map_or((scene.camera.as_ref(), width as f32 / height as f32), |(camera, shape)| (Some(camera), *shape));
        let shot = Eye::of(shot.0, extent.span, shot.1);
        let studio = lights::studio(&scene);
        let lights = scene.lights.clone();
        lights::keep_written(&mut scene.lights, programs);
        lights::keep_listed(&mut scene.lights, &mut self.issues);
        let lamps = lamps::split(&mut scene.lights, scene.settings.shadows, studio.len(), &mut self.issues);
        scene.draws.iter_mut().flat_map(|d| &mut d.materials).for_each(|m| m.gather_masks(programs, true));
        self.too_deep(&scene, &placed);
        self.let_out(&mut scene, programs, &mut placed, studio.len());
        let mut bodies = self.bodies(&scene, programs, &mut placed, &shot);
        let drawn = scene.draws.len();
        let far = |span: Option<f32>| scene.camera.as_ref().map(|c| c.distance).filter(|d| *d > 0.0).unwrap_or(span.unwrap_or(5.0));
        let near = scene.settings.indirect.as_ref().and_then(|i| Indirect::reach(i, &shot, far(extent.span))).map(|r| r.0);
        let standing = if scene.settings.shadows || near.is_none() { Vec::new() } else { self.standing(&scene, &placed) };
        let on_ground = if scene.settings.shadows { &bodies } else { &standing };
        if let Some(ground) = ground::draw(&scene, extent.span, &placed, on_ground, &lights::casting(&scene, &studio), near, scene.draws.last().map_or(0, |d| d.order + 1)) {
            scene.draws.push(ground);
            bodies.push(self.place_ground(&scene, &mut placed, &mut extent));
        }
        let Extent { span, inside, loose } = extent;
        let settings = &scene.settings;
        let eye = Eye::new(&scene, &self.sample, span, width, height);
        let mirrors = scene.draws.iter().any(|d| d.materials.iter().any(|m| m.mirror.amount > 0.0 || m.surface.as_ref().is_some_and(|s| s.mirror)));
        let filter = self.shadow_filter(settings);
        let written = Written::new(&scene.lights, programs);
        let scripts = user::sends_rays(&scene, programs);
        let all = scene.shot.is_some() || mirrors || settings.lit_by_rays() || settings.mirrored_by_rays().is_some() || scripts;
        let deepest = Some(settings.fogged_past()).filter(|d| !all && d.is_finite() && !user::covers_by_shade(&scene, programs)).unwrap_or(f32::INFINITY);
        let mut lighting = Lighting::new(&scene, &lamps, &written, &studio, &self.sample, &shadows::Stage {
            bodies: &bodies,
            shot: &shot,
            all,
            deepest,
            size: settings.shadow_map_size,
            filter,
        });
        self.issues.append(&mut lighting.issues);
        self.fit_shadow_maps(&scene, &mut lighting, filter);
        let around = self.surroundings(encoder, &settings.environments, programs);
        let background = settings.env_background && around.is_some();
        let mut draws = self.collect(encoder, &scene, programs, &placed, &eye, Canvas::new((width, height), (width, height)), &lighting, &written.uses, background, &mut stats);
        self.sort_particles(encoder, &scene, programs, eye.world);
        let area = inside.filter(|_| !background).and_then(|b| {
            let past = scene.draws.iter().filter_map(|d| if let GeometryDesc::Line { line, .. } = &d.geometry { Some(line.reach()) } else { None });
            eye.area(b, past.fold(0.0, f32::max), width, height)
        });
        let mut users = self.user_draws(&mut draws);
        let mirror = Mirror::choose(&mut draws, &mut self.issues);
        let looks = far(span);
        let mut rays = std::mem::take(&mut self.rays);
        let traced = self.raised(&mut rays, settings, &mut draws, &scene, &placed, scripts);
        if scripts && traced {
            // What they bind is known now that there is a world.
            self.sent_through = rays.world.buffer().cloned();
            users = self.user_draws(&mut draws);
        }
        if traced && settings.mirrored_by_rays().is_some() {
            draws.bend();
        }
        let before = scene.motion.as_ref().map(|m| Eye::sampled(m.camera.as_ref().or(scene.camera.as_ref()), &self.sample, span, width, height));
        let motion = before.as_ref().and_then(|before| Motion::of(&scene, &mut draws, &placed, &eye, before, (width, height), false));
        let plan = Plan::new(settings, &draws, motion.as_ref(), mirror, traced, programs, self.sample.whole(), (scene.lights.iter().any(|l| l.kind == LightKind::Area), lighting.panels, !lamps.is_empty()), span, &eye, looks, (width, height));

        self.shared.learn(plan.does(background));
        let moves = before.as_ref().filter(|_| plan.moves).and_then(|before| Motion::of(&scene, &mut draws, &placed, &eye, before, (width, height), true));

        self.ensure_scene_target(width, height, plan.marks, plan.data);
        self.ensure_layers(width, height, plan.layers);
        if plan.prepass || plan.late_depth {
            self.ensure_prepass(width, height);
        }
        if let Some(told) = plan.reflected {
            self.ensure_reflected(&mut rays.reflected, (width, height), told, draws.uniforms.len() as u32, plan.traced, rays.world.through || told.has(Sight::Bent), plan.air.is_some());
        } else {
            rays.reflected.take().iter().for_each(reflected::Reflected::destroy);
        }
        let (wide_layers, through) = (if plan.panels { panels::LAYERS } else { 3 }, plan.traced && rays.world.through);
        if let Some(view) = &plan.wide {
            self.ensure_wide(view.size, wide_layers + if through { 2 } else { 0 }, plan.traced);
        } else {
            self.wide.take().iter().for_each(Wide::destroy);
        }
        if plan.effects {
            self.ensure_pictures(width, height);
        }
        if plan.through {
            self.ensure_seen(width, height);
        }
        if let Some(motion) = plan.motion {
            self.ensure_moved(motion);
        }
        if plan.told || plan.data || plan.moves {
            self.ensure_asked((width, height), plan.told, plan.data, plan.moves);
        }
        if settings.post.iter().any(|p| matches!(p, PostDesc::Bloom { .. })) {
            self.ensure_bloom(width, height);
        }
        let lamps_at = lighting.lay(&lamps, &mut self.stacks.staged, exposed(settings));
        self.upload(&draws, &lighting.layers);
        self.map_groups_of(&draws);

        let mut frame = FrameU::new(settings, &eye, &lighting, around.as_ref(), width, height);
        frame.env_turn[1][3] = lamps_at;
        frame.places = plan.places(lighting.studio);
        if let Some([reach, thickness, strength]) = plan.ssr {
            frame.reflections = [reach, thickness, strength, 0.0];
        }
        let shown = |seen| plan.reflected.map_or(0.0, |told| told.shown_in(seen, plan.slid.is_some()));
        frame.rays[2] = shown(Sight::Mirrored);
        frame.glass = [shown(Sight::Bent), shown(Sight::Glass), 0.0, 0.0];
        frame.rays[3] = if through { wide_layers as f32 } else { 0.0 };
        // A studio's panels cast shadows of their own, which the picture takes off its light by itself.
        frame.rays[0] = (plan.traced && lighting.studio == 0) as u32 as f32;
        let wide = plan.wide.as_ref().map(|v| v.frames(&mut frame, &eye, width, height));
        if let Some(wide) = &wide {
            self.queue.write_buffer(&self.wide_frame_buf, 0, bytemuck::bytes_of(wide));
        }
        let lowest = if loose { f32::NEG_INFINITY } else { bodies.iter().map(|b| b.lo.y).fold(f32::INFINITY, f32::min) };
        let mirrored = plan.mirror.as_ref().filter(|_| plan.mirrored.is_some()).map(|m| m.frame(&frame, &eye));
        let shown = if settings.fades_away() && eye.blur.is_none() && draws.all_fogged() { deepest } else { f32::INFINITY };
        self.cull(&mut draws, &placed, &Views { eye: &eye, picture: eye.proj * eye.view, shown, wide: wide.as_ref(), mirror: mirrored.as_ref(), maps: &lighting.layers, size: settings.shadow_map_size, lowest, deepest, height });
        for it in draws.items() {
            let copies = draws.seen(it.field, it.placed, View::Picture).map_or(it.instances, |runs| runs.iter().map(|r| r.count).sum());
            stats.copies += if it.field.is_some() { copies } else { 0 };
            stats.triangles += if it.pipe.lines { 0 } else { (it.range.1 / 3) as u64 * copies as u64 };
        }
        self.queue.write_buffer(&self.frame_buf, 0, bytemuck::bytes_of(&frame));
        for buf in [&self.frame_buf, &self.mirror_frame_buf, &self.wide_frame_buf, &self.post_frame_buf] {
            around.iter().for_each(|a| a.light(encoder, buf));
        }
        let sky = around.as_ref().map_or_else(|| self.shared.white.clone(), |a| a.view.clone());
        let shadow = self.shadow_maps.as_ref().unwrap().view.clone();
        let sh = self.shared.clone();
        let standins = self.frame_group_for(&self.frame_buf, &sh.no_shadow, &sh.no_layers, &sh.far, &sky, &sh.no_layers);
        let first = self.shared.depth_first && self.depth_first(&draws, &placed, &eye, plan.shadows, (width, height));
        let mut f = Frame { draws: &draws, users: &users, cuts: Default::default(), standins, shadows: plan.shadows, areas: plan.areas, many: plan.many, first };
        let views = [Some((View::Picture, &frame, height)), wide.as_ref().zip(plan.wide.as_ref()).map(|(w, v)| (View::Wide, w, v.size.1)), mirrored.as_ref().map(|m| (View::Mirror, m, height))];
        f.cuts = self.cut_clusters(&f, &plan, moves.as_ref(), &placed, &views.into_iter().flatten().collect::<Vec<_>>(), &lighting.layers);
        if self.awaits_clusters() {
            // No frame to show: nor is what it would draw whole worth compiling for.
            self.rays = rays;
            self.sweep();
            scene.draws.truncate(drawn);
            scene.lights = lights;
            self.scene = scene;
            return;
        }
        (stats.clustered, stats.clustered_shadows) = f.cuts.counts();

        let around_rays = bounced::Sky { shadow: &shadow, view: &sky, around: around.as_ref() };
        if self.sent_through.is_some() {
            encoder.part(&self.device, &self.queue, self.pace.begin(width, height));
        }
        // Before anything a script is asked in.
        self.stand_world(&rays.world, encoder, &f, &around_rays);
        self.draw_shadow_maps(encoder, &f, &lighting.layers, lighting.count, &mut stats);
        if let (Some(m), Some(layer)) = (&plan.mirror, plan.mirrored) {
            self.queue.write_buffer(&self.mirror_frame_buf, 0, bytemuck::bytes_of(&m.frame(&frame, &eye)));
            let group = self.frame_group_for(&self.mirror_frame_buf, &shadow, &sh.no_layers, &sh.far, &sky, &sh.no_layers);
            self.draw_mirror(encoder, &f, &group, m, layer);
        }
        if plan.prepass {
            self.draw_prepass(encoder, &f);
        }
        let reflected = rays.reflected.take();
        let rayed = reflected.as_ref().zip(plan.reflected).zip(rays.world.buffer().cloned());
        let air_goes = looks + span.unwrap_or(looks) * 1.5;
        let beyond = reflected::Beyond { sky: &sky, seen: background, air: self.air_met(&plan, programs, &written.uses, air_goes) };
        let aimed = rayed.as_ref().map(|((r, told), world)| self.aim(r, encoder, &f, &frame, &plan, *told, settings, &eye, world, &beyond));
        let mut spots = None;
        if let Some(view) = &plan.wide {
            let group = self.frame_group_for(&self.wide_frame_buf, &shadow, &sh.no_layers, &sh.far, &sky, &sh.no_layers);
            self.draw_wide(encoder, &f, &group, plan.indirect.as_ref().map(|i| i.bounce > 0.0), plan.traced);
            match &plan.indirect {
                Some(i) if plan.traced => spots = self.draw_bounced(&mut rays, encoder, &f, &frame, wide.as_ref().unwrap(), &eye, settings, i, view, &around_rays, reflected.as_ref()),
                Some(i) => self.draw_indirect(encoder, &frame, i, view),
                None => {}
            }
            if plan.panels {
                self.draw_panels(encoder, &shadow, &sky, view);
            }
        }
        if let (Some(((r, _), world)), Some(aimed)) = (&rayed, &aimed) {
            self.draw_reflected(r, encoder, &f, &frame, aimed, world, &around_rays, &beyond, plan.slid, |enc, seen, again| {
                if let Some(bound) = &spots {
                    self.light_far(&rays, enc, bound, seen, again);
                }
            });
        }
        let groups = {
            let distance = self.prepass.as_ref().filter(|_| plan.prepass).map_or(&sh.far, |p| &p.distance);
            let wide = self.wide.as_ref().filter(|_| plan.wide.is_some()).map_or(&sh.no_layers, |w| &w.view);
            let group = |count: u32| {
                let layers = self.layers.as_ref().filter(|_| count > 0).map_or_else(|| sh.no_layers.clone(), |l| l.first(count));
                self.frame_group_for(&self.frame_buf, &shadow, &layers, distance, &sky, wide)
            };
            SceneGroups { before_capture: group(plan.capture.unwrap_or(plan.layers)), all: group(plan.layers) }
        };
        self.draw_scene(encoder, &f, &plan, &groups);
        if let Some(ghosts) = ghosts.filter(|_| plan.motion.is_none()) {
            drop(encoder.over("r3d-no-ghosts", ghosts, false));
        }
        self.finish(encoder, target, ghosts, &scene, &f, &plan, moves.as_ref(), &frame, &eye, area, &shadow, &sky, air_goes, programs, &written.uses);
        for p in &settings.post {
            let PostDesc::Outline(o) = p else { continue };
            if o.only.is_some() || o.crease.1 > 0.0 {
                self.draw_lines(encoder, target, width, height, &f, o, scene.settings.single);
            } else {
                self.draw_outline(encoder, target, width, height, &f, o.edge.0, o.edge.1, scene.settings.single);
            }
        }
        self.draw_mark(encoder, target, width, height, &f, &frame);
        self.draw_outlines(encoder, target, width, height, &f, &frame);

        rays.reflected = reflected;
        self.rays = rays;
        self.issues.append(self.refusals.get_mut());
        if !self.asides.is_empty() || scene.programs.iter().flat_map(|p| &p.passes).any(|p| p.scene.is_some()) {
            // What is drawn twice is wrong twice.
            let (mut said, mut shapes) = (foldhash::HashSet::default(), foldhash::HashSet::default());
            self.issues.retain(|i| said.insert(i.clone()));
            self.shape_errors.retain(|e| shapes.insert(e.clone()));
        }
        self.sweep();
        stats.geometries = self.geoms.len() as u32;
        stats.pipelines = (self.shared.compiled() + programs.values().map(|p| p.compiled()).sum::<usize>()) as u32;
        self.stats = stats;
        scene.draws.truncate(drawn);
        scene.lights = lights;
        self.scene = scene;
    }

    fn shadow_filter(&self, settings: &Settings) -> shadows::Filter {
        match () {
            _ if self.sample.whole() => shadows::Filter::Sharp,
            _ if settings.shadow_map_size <= FEW_SAMPLES => shadows::Filter::Few,
            _ => shadows::Filter::Soft,
        }
    }

    /// Has the texture the scene's shadow maps are drawn into there.
    fn fit_shadow_maps(&mut self, scene: &Scene, lighting: &mut Lighting, filter: shadows::Filter) {
        let maps = lighting.layers.len();
        // Where no light needs more, the texture is only as wide as a soft box's map.
        let halved = maps > 0 && lighting.layers.iter().all(|l| l.halved);
        if halved {
            lighting.layers.iter_mut().for_each(|l| (l.halved, l.uniform.blend[1]) = (false, 0.0));
        }
        // What light gets into is on maps of its own behind the others, which tell where it gets in.
        let twice = maps > 0 && scene.draws.iter().any(|d| d.kind == DrawKind::Mesh && d.materials.iter().any(|m| m.visible && m.scatters(m.wireframe)));
        self.ensure_shadow_maps(maps as u32 * (1 + twice as u32), if maps == 0 { 1 } else { scene.settings.shadow_map_size >> halved as u32 }, maps > 0 && filter == shadows::Filter::Soft);
    }

    /// Writes what the draws read: their uniforms, layer stacks, instances and the shadow passes' projections.
    fn upload(&mut self, draws: &Draws, maps: &[shadows::Layer]) {
        let draw_bytes = draws.uniforms.len().max(1) as u64 * DRAW_STRIDE;
        let mut moved = false;
        if draw_bytes > self.draw_cap {
            moved = true;
            self.draw_cap = draw_bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-draws", self.draw_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.draw_buf, grown).destroy();
        }
        let mut staged = vec![0u8; draw_bytes as usize];
        for (i, u) in draws.uniforms.iter().enumerate() {
            let o = i * DRAW_STRIDE as usize;
            staged[o..o + std::mem::size_of::<DrawU>()].copy_from_slice(bytemuck::bytes_of(u));
        }
        self.queue.write_buffer(&self.draw_buf, 0, &staged);
        moved |= self.stacks.upload(&self.device, &self.queue);
        if moved {
            self.felt.values_mut().for_each(|f| f.group = None);
            self.draw_group = stack::draw_group(&self.device, &self.shared.draw_layout, &self.draw_buf, &self.stacks.buf, &self.shared.no_folds, &self.shared.no_folds);
        }
        self.felt_groups();
        let inst_bytes = (draws.instances.len().max(1) * std::mem::size_of::<InstanceU>()) as u64;
        if inst_bytes > self.inst_cap {
            self.inst_cap = inst_bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-instances", self.inst_cap, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.inst_buf, grown).destroy();
        }
        if !draws.instances.is_empty() {
            self.queue.write_buffer(&self.inst_buf, 0, bytemuck::cast_slice(&draws.instances));
        }
        let mut svp_bytes = vec![0u8; MAX_SHADOW_LAYERS * UNIFORM_STRIDE as usize];
        for (i, m) in maps.iter().enumerate() {
            let o = i * UNIFORM_STRIDE as usize;
            svp_bytes[o..o + 64].copy_from_slice(bytemuck::cast_slice(&m.view_proj.to_cols_array()));
        }
        self.queue.write_buffer(&self.shadow_pass_buf, 0, &svp_bytes);
    }

    /// Lets go of what no draw of this frame used.
    fn sweep(&mut self) {
        // Geometry stays spare for one frame.
        for g in self.spare.drain(..) {
            g.vbuf.destroy();
            g.cbuf.destroy();
            g.ibuf.destroy();
            g.inner.iter().for_each(wgpu::Buffer::destroy);
            g.deform.iter().for_each(DeformSource::destroy);
            g.band.iter().for_each(BandSource::destroy); g.middles.iter().for_each(wgpu::Buffer::destroy);
        }
        let frame_no = self.frame_no;
        let swept: Vec<u64> = self.geoms.iter().filter(|(_, g)| g.used != frame_no).map(|(k, _)| *k).collect();
        for k in swept {
            let g = self.geoms.remove(&k).unwrap();
            self.clusters.forget(k);
            self.spare.push(g);
        }
        self.spare_laid.drain(..).for_each(|b| b.destroy());
        let laid = std::mem::take(&mut self.laid);
        for (k, l) in laid {
            if l.used == frame_no {
                self.laid.insert(k, l);
            } else {
                self.spare_laid.push(l.buf);
            }
        }
        self.folded.retain(|_, f| {
            if f.used != frame_no {
                f.buf.destroy();
            }
            f.used == frame_no
        });
        self.sweep_deformed();
        self.sweep_bands();
        self.sweep_felt();
        self.nets.retire(frame_no);
        self.lamps_off.retain(|_, l| l.1 == frame_no);
    }
}
