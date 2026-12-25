//! The GPU side: [`Renderer3D`] draws a decoded [`Scene`] into a caller's
//! texture view on a caller's device. It owns its pipelines, geometry cache,
//! MSAA and depth targets and shadow maps, never a surface, so the 2D render
//! graph can hand it a pooled offscreen (Canvas3D) or a material-input
//! texture (Tex.surface) on the same device.
//!
//! What three.js does that this mirrors:
//! camera clip planes and shadow frustums sized from the scene bounds, the
//! default camera, opaque front-to-back then transparent back-to-front
//! sorting with `renderOrder`, double-sided transparent drawn back faces
//! first, `NormalBlending` only when transparent, `depthWrite = !blends`,
//! material groups for material arrays, and a transparent clear (the 2D
//! fill under the scene is the background).

use crate::dfg::DFG_LUT;
use crate::geometry::{self, Group, MeshData};
use crate::passes::Passes;
use crate::programs::{self as user_programs, GpuPrograms, Programs3D};
use crate::scene::*;
use bytemuck::{Pod, Zeroable};
use glam::{Mat3, Mat4, Vec3, Vec4};
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::rc::Rc;
use std::sync::{Arc, Mutex, Weak};

mod deform;
mod layers;
mod stack;
mod user;
use deform::{DeformSource, Deformed};
use layers::LayersU;
use stack::Stacks;
use user::{EngineU, EnvMap, GpuMesh, HdrTarget, IdTarget, PostFrame, MESH_SHAPE, SkyTarget, UserDraw, UserUniforms, VertexShape, ENGINE_SIZE};

pub const SAMPLE_COUNT: u32 = 4;
/// View distance where nothing is.
pub(crate) const FAR: f32 = 1e5;
/// Camera depth is reversed-Z ([`perspective_reversed`]): cleared to 0,
/// nearer is greater. Shadow maps keep standard Z.
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
const MAX_LIGHTS: usize = 16;
const MAX_SHADOWS: usize = 4;
/// Shadow-map array layers: a point light takes six (its cube faces).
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
const UNIFORM_STRIDE: u64 = 256;
/// A draw's uniform block's place in the buffer of them (`DrawU` outgrew one 256-byte step).
const DRAW_STRIDE: u64 = (std::mem::size_of::<DrawU>() as u64).div_ceil(UNIFORM_STRIDE) * UNIFORM_STRIDE;

/// A camera projection with reversed Z: `near` lands on depth 1, `far` (which
/// may be infinite) on 0. Float depth is densest near 0, so this puts its
/// precision at the far end, where standard Z leaves steps of about
/// `distance² × 6e-8 / near` (1e-3 at 20 units with a 0.02 near plane) and
/// thin parts a hair apart stripe through each other. Mathematically
/// `z = 1 - z_standard`.
pub fn perspective_reversed(fov_y: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    if far.is_infinite() {
        Mat4::perspective_infinite_reverse_rh(fov_y, aspect, near)
    } else {
        Mat4::perspective_rh(fov_y, aspect, far, near)
    }
}

/// [`perspective_reversed`]'s orthographic twin.
pub fn orthographic_reversed(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Mat4 {
    Mat4::orthographic_rh(left, right, bottom, top, far, near)
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
struct LightU {
    info: [f32; 4],
    color: [f32; 4],
    ground: [f32; 4],
    position: [f32; 4],
    direction: [f32; 4],
    params: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
struct ShadowU {
    matrix: [[f32; 4]; 4],
    params: [f32; 4],
    /// kind (0 2D map, 1 point cube), near, far, first array layer.
    extra: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct FrameU {
    view: [[f32; 4]; 4],
    proj: [[f32; 4]; 4],
    camera: [f32; 4],
    camera_dir: [f32; 4],
    ambient: [f32; 4],
    env: [f32; 4],
    fog: [f32; 4],
    fog_params: [f32; 4],
    tone: [f32; 4],
    viewport: [f32; 4],
    /// Transmission target width, height, present; w = 1 for linear output
    /// (the transmission pre-pass: no tone mapping, no sRGB encode).
    trans: [f32; 4],
    /// Linear rgb behind everything; w: levels of the sky's map.
    backdrop: [f32; 4],
    /// A mirror pass cuts what is under this plane (normal, offset).
    clip_plane: [f32; 4],
    /// Screen-space reflections: reach (0 off), thickness, strength; w a mirror pass's fade height (0 none).
    reflections: [f32; 4],
    env_turn: [[f32; 4]; 3],
    lights: [LightU; MAX_LIGHTS],
    shadows: [ShadowU; MAX_SHADOWS],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct DrawU {
    color: [f32; 4],
    emissive: [f32; 4],
    pbr: [f32; 4],
    flags: [u32; 4],
    /// Phong specular (linear rgb), shininess.
    spec: [f32; 4],
    /// The map's uv transform, two rows of a 3x2.
    map0: [f32; 4],
    map1: [f32; 4],
    /// Physical: clearcoat, clearcoat roughness, transmission, thickness.
    layer0: [f32; 4],
    /// ior, attenuation distance (-1 infinite), dashSize, gapSize.
    layer1: [f32; 4],
    /// Attenuation colour (linear), dash scale.
    layer2: [f32; 4],
    /// The other maps' uv offset and scale.
    maps: [[f32; 4]; 6],
    layers: LayersU,
}

/// Per instance: model matrix, normal matrix (3 columns), colour.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct InstanceU {
    model: [[f32; 4]; 4],
    normal: [[f32; 4]; 3],
    color: [f32; 4],
}

const F_VERTEX_COLORS: u32 = 1;
const F_FLAT: u32 = 2;
const F_TONE_MAPPED: u32 = 4;
const F_RECEIVE_SHADOW: u32 = 8;
const F_FOG: u32 = 16;
const F_INSTANCE_COLOR: u32 = 32;
const F_OPAQUE: u32 = 64;
const F_BILLBOARD: u32 = 128;
const F_FLIP_SIDED: u32 = 256;
const F_DOUBLE_SIDED: u32 = 512;
const F_SIZE_ATTENUATION: u32 = 1024;
const F_POINTS: u32 = 2048;
const F_MAP: u32 = 4096;
const F_MAP_FLIP_Y: u32 = 8192;
const F_DASHED: u32 = 16384;
const F_GRADIENT: u32 = 32768;
const F_GRADIENT_FLIP_Y: u32 = 65536;
/// The other maps' flags, from this bit on, in `MaterialDesc::maps`'s order.
const F_NORMAL_MAP: u32 = 131072;

/// How a geometry's index buffer is built: triangles, or one of the line
/// expansions (all drawn as line lists).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Mode {
    Tri,
    Wire,
    LineStrip,
    LineSegments,
    LineLoop,
    /// Each vertex expanded to a quad (`gl_PointSize` squares).
    Points,
}

impl Mode {
    fn lines(self) -> bool {
        !matches!(self, Mode::Tri | Mode::Points)
    }
}

struct GpuGeom {
    vbuf: wgpu::Buffer,
    cbuf: wgpu::Buffer,
    ibuf: wgpu::Buffer,
    count: u32,
    groups: Vec<Group>,
    has_color: bool,
    bounds: Option<(Vec3, Vec3)>,
    sphere: (Vec3, f32),
    used: u64,
    deform: Option<DeformSource>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct PipeKey {
    lines: bool,
    /// 0 none, 1 back, 2 front.
    cull: u8,
    cw: bool,
    /// 0 none, 1 normal, 2 additive, 3 subtractive, 4 multiply.
    blend: u8,
    depth_write: bool,
    depth_test: bool,
    background: bool,
    /// Drawn into the transmission target (half float) instead of the output format.
    hdr: bool,
    /// `polygonOffset` as depth bias: (constant, slope scale's bits), signs
    /// flipped for reversed Z; (0, 0) when unset.
    bias: (i32, u32),
    shape: VertexShape,
    /// The frame reflects something here (mirror or `ssr`): off, `REFLECTIONS` compiles that shading out.
    reflections: bool,
}

struct Item {
    /// The map and gradient map ((texture id, sampler key), WHITE when absent).
    maps: MapKey,
    geom: u64,
    pipe: PipeKey,
    uniform: u32,
    first_instance: u32,
    instances: u32,
    range: (u32, u32),
    z: f32,
    render_order: f32,
    order: u32,
    /// A user shader, by place in the frame's list.
    user: Option<usize>,
    /// A GPU program's mesh, by place in the frame's list.
    mesh: Option<usize>,
    /// Draw arguments from a buffer (particles).
    indirect: Option<wgpu::Buffer>,
    /// What the item reads of the frame (`programs::USES_*`).
    uses: u32,
    mirror: Option<[f32; 4]>,
    /// A standard surface's mirror: its strength's place in the uniforms, and how high its reflections reach.
    mirrored: Option<(u32, f32)>,
    /// Something an outline goes around.
    solid: bool,
}

struct ShadowCaster {
    geom: u64,
    cull: u8,
    cw: bool,
    first_instance: u32,
    instances: u32,
    range: (u32, u32),
    /// A user shader that moves its vertices, and its engine block for the first shadow layer.
    user: Option<(usize, u32)>,
    /// A displaced built-in material: its draw uniform and maps.
    displaced: Option<(u32, MapKey)>,
    shape: VertexShape,
    indirect: Option<wgpu::Buffer>,
    mesh: Option<usize>,
}

/// Counters for the page's readout.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub draws: u32,
    pub instances: u32,
    pub triangles: u64,
    pub shadow_maps: u32,
    pub geometries: u32,
    pub pipelines: u32,
}

/// The opaque scene three renders for transmissive materials: an MSAA
/// half-float target, resolved into a mipmapped texture (three's
/// `transmissionRenderTarget`, sampled with roughness-based lods).
struct TransmissionTarget {
    w: u32,
    h: u32,
    msaa: wgpu::TextureView,
    view: wgpu::TextureView,
    mips: Vec<wgpu::TextureView>,
    /// Bind groups sampling level `i` (to draw level `i + 1`).
    blits: Vec<wgpu::BindGroup>,
    /// The MSAA and resolved textures, destroyed with the target.
    textures: [wgpu::Texture; 2],
}

pub(crate) const HDR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;

/// GPU state every [`Renderer3D`] on one device can share: shader modules,
/// bind group and pipeline layouts, pipelines (per target format), the DFG
/// LUT and samplers. [`Shared3D::get`] returns the device's live one, so
/// renderers built with [`Renderer3D::with_shared`] compile each pipeline
/// once; it is freed with the last renderer that holds it.
pub struct Shared3D {
    device: wgpu::Device,
    queue: wgpu::Queue,
    module: wgpu::ShaderModule,
    shadow_module: wgpu::ShaderModule,
    frame_layout: wgpu::BindGroupLayout,
    draw_layout: wgpu::BindGroupLayout,
    shadow_layout: wgpu::BindGroupLayout,
    /// A material's maps: all of them for built-in materials, the first two for user shaders (whose own textures take the rest).
    maps_layout: wgpu::BindGroupLayout,
    map_layout: wgpu::BindGroupLayout,
    mip_layout: wgpu::BindGroupLayout,
    pipe_layout: wgpu::PipelineLayout,
    shadow_pipe_layout: wgpu::PipelineLayout,
    mip_pipeline: wgpu::RenderPipeline,
    dfg_view: wgpu::TextureView,
    sampler: wgpu::Sampler,
    shadow_sampler: wgpu::Sampler,
    /// Trilinear, clamped: the transmission target's sampler.
    mip_sampler: wgpu::Sampler,
    sky_sampler: wgpu::Sampler,
    deform: std::cell::OnceCell<(wgpu::BindGroupLayout, wgpu::ComputePipeline)>,
    displaced_layout: std::cell::OnceCell<wgpu::PipelineLayout>,
    /// A layer stack's atlas: a picture into its tile, a level from the one above.
    atlas: std::cell::OnceCell<(wgpu::RenderPipeline, wgpu::RenderPipeline)>,
    displaced_pipelines: RefCell<HashMap<(u8, bool, VertexShape), wgpu::RenderPipeline>>,
    id_module: std::cell::OnceCell<wgpu::ShaderModule>,
    id_pipelines: std::cell::RefCell<HashMap<PipeKey, wgpu::RenderPipeline>>,
    white: wgpu::TextureView,
    /// Transparent black, and a depth nothing is nearer than.
    clear: wgpu::TextureView,
    far: wgpu::TextureView,
    /// A shadow map with nothing in it, for passes that draw into the real ones.
    no_shadow: wgpu::TextureView,
    white_color: wgpu::Buffer,
    passes: Passes,
    pipelines: Mutex<HashMap<(PipeKey, wgpu::TextureFormat), wgpu::RenderPipeline>>,
    shadow_pipelines: Mutex<HashMap<(u8, bool, VertexShape), wgpu::RenderPipeline>>,
    samplers: Mutex<HashMap<u8, wgpu::Sampler>>,
}

thread_local! {
    static SHARED: RefCell<Vec<Weak<Shared3D>>> = const { RefCell::new(Vec::new()) };
}

pub struct Renderer3D {
    shared: Arc<Shared3D>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    format: wgpu::TextureFormat,
    /// Handles cloned from the shared caches, so passes borrow without locking.
    pipelines: HashMap<PipeKey, wgpu::RenderPipeline>,
    shadow_pipelines: HashMap<(u8, bool, VertexShape), wgpu::RenderPipeline>,
    textures: HashMap<u32, wgpu::TextureView>,
    map_groups: HashMap<MapKey, wgpu::BindGroup>,
    /// The same for user shaders: the first two maps.
    user_map_groups: HashMap<MapKey, wgpu::BindGroup>,
    frame_buf: wgpu::Buffer,
    /// The frame uniforms of the transmission pre-pass (linear output, no tone mapping).
    trans_frame_buf: wgpu::Buffer,
    mirror_frame_buf: wgpu::Buffer,
    post_frame_buf: wgpu::Buffer,
    draw_buf: wgpu::Buffer,
    draw_cap: u64,
    inst_buf: wgpu::Buffer,
    inst_cap: u64,
    shadow_pass_buf: wgpu::Buffer,
    /// The shadow-map array: its texture, array view, layers, size and per-layer views.
    shadow_tex: Option<(wgpu::Texture, wgpu::TextureView, u32, u32, Vec<wgpu::TextureView>)>,
    draw_group: wgpu::BindGroup,
    shadow_group: wgpu::BindGroup,
    /// Width, height, MSAA colour and depth views, and their textures.
    targets: Option<(u32, u32, wgpu::TextureView, wgpu::TextureView, [wgpu::Texture; 2], bool)>,
    transmission: Option<TransmissionTarget>,
    /// User shaders: what the scene's GPU programs keep, their uniforms, and the images they read.
    gpu: GpuPrograms,
    user_buf: wgpu::Buffer,
    user_cap: u64,
    no_order: wgpu::Buffer,
    orders: HashMap<u32, wgpu::Buffer>,
    sky: Option<SkyTarget>,
    /// The panoramas the host uploaded, by id: as they came until a frame filters them.
    env_maps: HashMap<u32, EnvMap>,
    /// The mirror's picture and its mips.
    mirror: Option<TransmissionTarget>,
    hdr: Option<HdrTarget>,
    ids: Option<IdTarget>,
    /// Skinned and morphed draws' vertices, by the draw's order.
    deformed: HashMap<u32, Deformed>,
    depth_copy: Option<(u32, u32, wgpu::TextureView, wgpu::Texture)>,
    #[allow(clippy::type_complexity)]
    bloom: Option<Vec<(wgpu::Texture, wgpu::TextureView, wgpu::Texture, wgpu::TextureView)>>,
    /// What the last frame's user shaders could not do, for the host.
    pub issues: Vec<String>,
    geoms: HashMap<u64, GpuGeom>,
    /// Geometry the last frame stopped drawing, whose buffers a geometry of the
    /// same sizes takes over (an animated surface is a new def every frame).
    spare: Vec<GpuGeom>,
    /// Geometry defs by id (stream v3): immutable, kept while a frame refers to them.
    defs: HashMap<u32, GeometryDesc>,
    frame_no: u64,
    scene: Scene,
    pub stats: Stats,
    /// The subframe the next draw is (see `sample.rs`).
    pub sample: crate::sample::Sample3D,
    /// Material layer stacks: this frame's blocks and the pictures' atlases.
    stacks: Stacks,
}

// On WebGPU a dropped texture or buffer is freed only when the browser collects
// its JS object, which a WASM heap rarely prompts: what a scene owns goes with it.
impl Drop for Renderer3D {
    fn drop(&mut self) {
        for b in [&self.frame_buf, &self.trans_frame_buf, &self.mirror_frame_buf, &self.post_frame_buf, &self.draw_buf, &self.inst_buf, &self.shadow_pass_buf, &self.user_buf, &self.no_order] {
            b.destroy();
        }
        self.gpu.destroy();
        self.stacks.destroy();
        self.orders.values().for_each(wgpu::Buffer::destroy);
        if let Some(t) = &self.hdr {
            t.textures.iter().for_each(wgpu::Texture::destroy);
        }
        if let Some(s) = &self.sky {
            s.texture.destroy();
        }
        self.env_maps.values().for_each(EnvMap::destroy);
        self.deformed.values().for_each(|d| d.vertices.destroy());
        if let Some(t) = &self.ids {
            t.textures.iter().for_each(wgpu::Texture::destroy);
        }
        if let Some((.., t)) = &self.depth_copy {
            t.destroy();
        }
        for (a, _, b, _) in self.bloom.iter().flatten() {
            a.destroy();
            b.destroy();
        }
        for g in self.geoms.values().chain(&self.spare) {
            g.vbuf.destroy();
            g.cbuf.destroy();
            g.ibuf.destroy();
            g.deform.iter().for_each(DeformSource::destroy);
        }
        if let Some((t, ..)) = &self.shadow_tex {
            t.destroy();
        }
        if let Some((.., t, _)) = &self.targets {
            t.iter().for_each(wgpu::Texture::destroy);
        }
        for t in [&self.transmission, &self.mirror].into_iter().flatten() {
            t.textures.iter().for_each(wgpu::Texture::destroy);
        }
    }
}

pub(crate) fn sampler_key(m: &MapDesc) -> u8 {
    m.wrap_s | (m.wrap_t << 2) | ((m.mag_nearest as u8) << 4) | ((m.min_nearest as u8) << 5) | (m.anisotropy << 6)
}

/// A material's textures: (id, sampler key) of the `map` and of the toon
/// `gradientMap`, then of the other maps; `WHITE` stands in for any.
type MapKey = [(u32, u8); MAP_SLOTS];
const NO_MAPS: MapKey = [WHITE; MAP_SLOTS];
/// `map`, `gradientMap`, the six other maps, then the anisotropy, iridescence thickness and displacement maps.
const MAP_SLOTS: usize = 11;
const WHITE: (u32, u8) = (u32::MAX, 0);

fn mat(m: Mat4) -> [[f32; 4]; 4] {
    m.to_cols_array_2d()
}

fn v4(v: Vec3, w: f32) -> [f32; 4] {
    [v.x, v.y, v.z, w]
}

fn buffer(device: &wgpu::Device, label: &str, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false })
}

fn init_buffer(device: &wgpu::Device, queue: &wgpu::Queue, label: &str, data: &[u8], usage: wgpu::BufferUsages) -> wgpu::Buffer {
    let b = buffer(device, label, padded_size(data), usage | wgpu::BufferUsages::COPY_DST);
    fill_buffer(queue, &b, data);
    b
}

fn padded_size(data: &[u8]) -> u64 {
    (data.len() as u64).max(4).div_ceil(4) * 4
}

fn fill_buffer(queue: &wgpu::Queue, b: &wgpu::Buffer, data: &[u8]) {
    if data.is_empty() {
        return;
    }
    if data.len() % 4 == 0 {
        queue.write_buffer(b, 0, data);
    } else {
        let mut padded = data.to_vec();
        padded.resize(padded_size(data) as usize, 0);
        queue.write_buffer(b, 0, &padded);
    }
}

fn make_dyn_group(device: &wgpu::Device, layout: &wgpu::BindGroupLayout, buf: &wgpu::Buffer, label: &str, size: u64) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some(label),
        layout,
        entries: &[wgpu::BindGroupEntry {
            binding: 0,
            resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: buf, offset: 0, size: wgpu::BufferSize::new(size) }),
        }],
    })
}

fn texture_entry(binding: u32, visibility: wgpu::ShaderStages, sample_type: wgpu::TextureSampleType, dim: wgpu::TextureViewDimension) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Texture { sample_type, view_dimension: dim, multisampled: false },
        count: None,
    }
}

fn sampler_entry(binding: u32, visibility: wgpu::ShaderStages, ty: wgpu::SamplerBindingType) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry { binding, visibility, ty: wgpu::BindingType::Sampler(ty), count: None }
}

impl Shared3D {
    /// The shared resources of `device`: the one a live renderer already
    /// holds, or a new one (kept only as long as some renderer holds it).
    #[allow(clippy::arc_with_non_send_sync)]
    pub fn get(device: &wgpu::Device, queue: &wgpu::Queue) -> Arc<Shared3D> {
        SHARED.with(|list| {
            let mut list = list.borrow_mut();
            list.retain(|w| w.strong_count() > 0);
            if let Some(s) = list.iter().filter_map(Weak::upgrade).find(|s| s.device == *device) {
                return s;
            }
            let s = Arc::new(Shared3D::new(device, queue));
            list.push(Arc::downgrade(&s));
            s
        })
    }

    fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Shared3D {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-mesh"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/mesh.wgsl").into()),
        });
        let shadow_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-shadow"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/shadow.wgsl").into()),
        });
        let mip_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("r3d-mip"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/mip.wgsl").into()),
        });
        let vf = wgpu::ShaderStages::VERTEX_FRAGMENT;
        let fs = wgpu::ShaderStages::FRAGMENT;
        let float = wgpu::TextureSampleType::Float { filterable: true };
        let d2 = wgpu::TextureViewDimension::D2;
        let uniform = |binding, visibility, dynamic| wgpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: dynamic, min_binding_size: None },
            count: None,
        };
        let frame_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-frame"),
            entries: &[
                uniform(0, vf, false),
                texture_entry(1, vf, float, d2),
                sampler_entry(2, vf, wgpu::SamplerBindingType::Filtering),
                texture_entry(3, vf, wgpu::TextureSampleType::Depth, wgpu::TextureViewDimension::D2Array),
                sampler_entry(4, vf, wgpu::SamplerBindingType::Comparison),
                texture_entry(5, vf, float, d2),
                sampler_entry(6, vf, wgpu::SamplerBindingType::Filtering),
                texture_entry(7, vf, wgpu::TextureSampleType::Float { filterable: false }, d2),
                texture_entry(8, vf, float, d2),
                texture_entry(9, vf, float, d2),
                sampler_entry(10, vf, wgpu::SamplerBindingType::Filtering),
            ],
        });
        let draw_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-draw"),
            entries: &[
                uniform(0, vf, true),
                // The frame's material stacks (renderer/stack.rs).
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: fs,
                    ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None },
                    count: None,
                },
            ],
        });
        let shadow_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-shadow"),
            entries: &[uniform(0, wgpu::ShaderStages::VERTEX, true)],
        });
        let map_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-map"),
            entries: &[
                texture_entry(0, fs, float, d2),
                sampler_entry(1, fs, wgpu::SamplerBindingType::Filtering),
                texture_entry(2, fs, float, d2),
                sampler_entry(3, fs, wgpu::SamplerBindingType::Filtering),
            ],
        });
        let maps_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-maps"),
            entries: &(0..MAP_SLOTS as u32)
                .flat_map(|i| {
                    // The last slot, the displacement map, moves vertices.
                    let stage = if i as usize == MAP_SLOTS - 1 { wgpu::ShaderStages::VERTEX } else { fs };
                    [texture_entry(i * 2, stage, float, d2), sampler_entry(i * 2 + 1, stage, wgpu::SamplerBindingType::Filtering)]
                })
                .collect::<Vec<_>>(),
        });
        let mip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("r3d-mip"),
            entries: &[texture_entry(0, fs, float, d2), sampler_entry(1, fs, wgpu::SamplerBindingType::Filtering)],
        });
        let pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d"),
            bind_group_layouts: &[Some(&frame_layout), Some(&draw_layout), Some(&maps_layout)],
            immediate_size: 0,
        });
        let shadow_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-shadow"),
            bind_group_layouts: &[Some(&shadow_layout)],
            immediate_size: 0,
        });
        let mip_pipe_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("r3d-mip"),
            bind_group_layouts: &[Some(&mip_layout)],
            immediate_size: 0,
        });
        let mip_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-mip"),
            layout: Some(&mip_pipe_layout),
            vertex: wgpu::VertexState { module: &mip_module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module: &mip_module,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: HDR_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let dfg = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-dfg"),
            size: wgpu::Extent3d { width: 16, height: 16, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rg16Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &dfg, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            bytemuck::cast_slice(&DFG_LUT),
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(16 * 4), rows_per_image: Some(16) },
            wgpu::Extent3d { width: 16, height: 16, depth_or_array_layers: 1 },
        );
        let linear = |label, mipmap: bool| {
            device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some(label),
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: if mipmap { wgpu::MipmapFilterMode::Linear } else { wgpu::MipmapFilterMode::Nearest },
                ..Default::default()
            })
        };
        let shadow_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("r3d-shadow-cmp"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            compare: Some(wgpu::CompareFunction::LessEqual),
            ..Default::default()
        });
        Shared3D {
            device: device.clone(),
            queue: queue.clone(),
            module,
            shadow_module,
            frame_layout,
            draw_layout,
            shadow_layout,
            maps_layout,
            map_layout,
            mip_layout,
            pipe_layout,
            shadow_pipe_layout,
            mip_pipeline,
            dfg_view: dfg.create_view(&Default::default()),
            sampler: linear("r3d-linear", false),
            shadow_sampler,
            mip_sampler: linear("r3d-trilinear", true),
            deform: Default::default(),
            atlas: Default::default(),
            displaced_layout: Default::default(),
            displaced_pipelines: Default::default(),
            id_module: Default::default(),
            id_pipelines: Default::default(),
            // A panorama's left edge meets its right one.
            sky_sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("r3d-sky"),
                address_mode_u: wgpu::AddressMode::Repeat,
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: wgpu::MipmapFilterMode::Linear,
                ..Default::default()
            }),
            white: upload_rgba(device, queue, &[255; 4], 1, 1, false, false),
            clear: upload_rgba(device, queue, &[0; 4], 1, 1, false, false),
            far: {
                let t = device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-far"),
                    size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::R32Float,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                queue.write_texture(
                    t.as_image_copy(),
                    bytemuck::cast_slice(&[FAR]),
                    wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(4), rows_per_image: Some(1) },
                    wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                );
                t.create_view(&Default::default())
            },
            no_shadow: device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-no-shadow"),
                    size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: DEPTH_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&wgpu::TextureViewDescriptor { dimension: Some(wgpu::TextureViewDimension::D2Array), ..Default::default() }),
            white_color: init_buffer(device, queue, "r3d-white-color", bytemuck::cast_slice(&[1.0f32; 3]), wgpu::BufferUsages::VERTEX),
            passes: Passes::new(device),
            pipelines: Mutex::new(HashMap::new()),
            shadow_pipelines: Mutex::new(HashMap::new()),
            samplers: Mutex::new(HashMap::new()),
        }
    }

    fn sampler(&self, key: u8) -> wgpu::Sampler {
        let mut samplers = self.samplers.lock().unwrap();
        samplers
            .entry(key)
            .or_insert_with(|| {
                let wrap = |w: u8| match w {
                    1 => wgpu::AddressMode::Repeat,
                    2 => wgpu::AddressMode::MirrorRepeat,
                    _ => wgpu::AddressMode::ClampToEdge,
                };
                let filter = |nearest: bool| if nearest { wgpu::FilterMode::Nearest } else { wgpu::FilterMode::Linear };
                self.device.create_sampler(&wgpu::SamplerDescriptor {
                    label: Some("r3d-map"),
                    address_mode_u: wrap(key & 3),
                    address_mode_v: wrap((key >> 2) & 3),
                    mag_filter: filter(key & 16 != 0),
                    // three: minFilter "nearest" is NearestFilter (no mips),
                    // else LinearMipmapLinearFilter.
                    min_filter: filter(key & 32 != 0),
                    mipmap_filter: if key & 32 != 0 { wgpu::MipmapFilterMode::Nearest } else { wgpu::MipmapFilterMode::Linear },
                    lod_max_clamp: if key & 32 != 0 { 0.0 } else { 32.0 },
                    // WebGPU takes anisotropy only with every filter linear.
                    anisotropy_clamp: if key & 48 != 0 { 1 } else { [1, 4, 8, 16][(key >> 6) as usize & 3] },
                    ..Default::default()
                })
            })
            .clone()
    }
}

impl Renderer3D {
    /// `format` is the target views' format; output is three's canvas
    /// content: sRGB-encoded, premultiplied by coverage (blending happens on
    /// encoded values, as in three), so use a UNORM (not `*Srgb`) format.
    /// Builds its own [`Shared3D`] (or reuses the device's live one).
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Renderer3D {
        Renderer3D::with_shared(&Shared3D::get(device, queue), format)
    }

    /// A renderer on `shared`'s device that compiles nothing it already has:
    /// one per 3D scene, all drawing with the same pipelines.
    pub fn with_shared(shared: &Arc<Shared3D>, format: wgpu::TextureFormat) -> Renderer3D {
        let device = &shared.device;
        let frame_size = std::mem::size_of::<FrameU>() as u64;
        let frame_buf = buffer(device, "r3d-frame", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let trans_frame_buf = buffer(device, "r3d-frame-trans", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let mirror_frame_buf = buffer(device, "r3d-frame-mirror", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let post_frame_buf = buffer(device, "r3d-frame-post", frame_size, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let user_cap = 4 * UNIFORM_STRIDE;
        let user_buf = buffer(device, "r3d-user", user_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let no_order = buffer(device, "r3d-no-order", 16, wgpu::BufferUsages::STORAGE);
        let draw_cap = 64 * UNIFORM_STRIDE;
        let draw_buf = buffer(device, "r3d-draws", draw_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        let inst_cap = 256 * std::mem::size_of::<InstanceU>() as u64;
        let inst_buf = buffer(device, "r3d-instances", inst_cap, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST);
        let shadow_pass_buf = buffer(
            device,
            "r3d-shadow-pass",
            MAX_SHADOW_LAYERS as u64 * UNIFORM_STRIDE,
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let stacks = Stacks::new(device);
        let draw_group = stack::draw_group(device, &shared.draw_layout, &draw_buf, &stacks.buf);
        let shadow_group = make_dyn_group(device, &shared.shadow_layout, &shadow_pass_buf, "r3d-shadow", 64);
        let mut textures = HashMap::new();
        textures.insert(WHITE.0, shared.white.clone());
        Renderer3D {
            shared: shared.clone(),
            device: device.clone(),
            queue: shared.queue.clone(),
            format,
            pipelines: HashMap::new(),
            shadow_pipelines: HashMap::new(),
            textures,
            map_groups: HashMap::new(),
            user_map_groups: HashMap::new(),
            frame_buf,
            trans_frame_buf,
            mirror_frame_buf,
            post_frame_buf,
            draw_buf,
            draw_cap,
            inst_buf,
            inst_cap,
            shadow_pass_buf,
            shadow_tex: None,
            draw_group,
            shadow_group,
            targets: None,
            transmission: None,
            gpu: GpuPrograms::default(),
            user_buf,
            user_cap,
            no_order,
            orders: HashMap::new(),
            sky: None,
            env_maps: HashMap::new(),
            mirror: None,
            hdr: None,
            ids: None,
            deformed: HashMap::new(),
            depth_copy: None,
            bloom: None,
            issues: Vec::new(),
            geoms: HashMap::new(),
            spare: Vec::new(),
            defs: HashMap::new(),
            frame_no: 0,
            scene: Scene::default(),
            stats: Stats::default(),
            sample: Default::default(),
            stacks,
        }
    }

    /// Uploads straight-alpha RGBA8 rows (first row at v = 0) as texture `id`,
    /// with a full mip chain filtered as WebGL's `generateMipmap` does (in
    /// linear light for sRGB). `srgb` decodes on sampling, as three's
    /// `SRGBColorSpace` textures do. The test entry's path; the 2D graph uses
    /// [`set_texture_view`](Self::set_texture_view).
    pub fn upload_texture(&mut self, id: u32, rgba: &[u8], width: u32, height: u32, srgb: bool) {
        let view = upload_rgba(&self.device, &self.queue, rgba, width, height, srgb, true);
        self.set_texture_view(id, view);
    }

    /// Binds a caller-owned view (an image, or a 2D layer region for
    /// `Tex.surface`) as texture `id`: the zero-copy seam. An sRGB map wants
    /// an `*Srgb` view so sampling decodes, and a mip chain if its sampler
    /// minifies with mipmaps.
    pub fn set_texture_view(&mut self, id: u32, view: wgpu::TextureView) {
        self.textures.insert(id, view);
        let gone = self.stacks.retire(self.frame_no, Some(id), &mut self.textures);
        self.forget_textures(&gone);
        self.forget_textures(&[id]);
    }

    pub fn remove_texture(&mut self, id: u32) {
        if id == WHITE.0 {
            return;
        }
        self.textures.remove(&id);
        let gone = self.stacks.retire(self.frame_no, Some(id), &mut self.textures);
        self.forget_textures(&gone);
        self.forget_textures(&[id]);
    }

    /// Drops the bind groups that bind any of `ids`.
    fn forget_textures(&mut self, ids: &[u32]) {
        if ids.is_empty() {
            return;
        }
        self.map_groups.retain(|k, _| k.iter().all(|m| !ids.contains(&m.0)));
        self.user_map_groups.retain(|k, _| k.iter().all(|m| !ids.contains(&m.0)));
    }

    fn map_group(&mut self, key: MapKey, user: bool) {
        let groups = if user { &self.user_map_groups } else { &self.map_groups };
        if groups.contains_key(&key) {
            return;
        }
        let used = if user { &key[..2] } else { &key[..] };
        let views: Vec<&wgpu::TextureView> = used.iter().filter_map(|m| self.textures.get(&m.0)).collect();
        if views.len() != used.len() {
            return;
        }
        let samplers: Vec<wgpu::Sampler> = used.iter().map(|m| self.shared.sampler(m.1)).collect();
        let entries: Vec<wgpu::BindGroupEntry> = views
            .iter()
            .zip(&samplers)
            .enumerate()
            .flat_map(|(i, (view, sampler))| {
                [
                    wgpu::BindGroupEntry { binding: i as u32 * 2, resource: wgpu::BindingResource::TextureView(view) },
                    wgpu::BindGroupEntry { binding: i as u32 * 2 + 1, resource: wgpu::BindingResource::Sampler(sampler) },
                ]
            })
            .collect();
        let layout = if user { &self.shared.map_layout } else { &self.shared.maps_layout };
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-map"), layout, entries: &entries });
        if user { &mut self.user_map_groups } else { &mut self.map_groups }.insert(key, group);
    }

    /// Replaces the scene drawn by the next [`render`](Self::render), taking
    /// its geometry defs and dropping the defs it no longer refers to.
    pub fn set_scene(&mut self, mut scene: Scene) {
        self.defs.extend(scene.geometry_defs.drain(..));
        let live: std::collections::HashSet<u32> = scene.geometry_refs.iter().copied().collect();
        self.defs.retain(|id, _| live.contains(id));
        self.scene = scene;
    }

    pub fn scene(&self) -> &Scene {
        &self.scene
    }

    // ─── Geometry ────────────────────────────────────────────────────────────

    fn geometry_key(desc: &GeometryDesc, mode: Mode) -> u64 {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        mode.hash(&mut h);
        Self::hash_geometry(desc, &mut h);
        h.finish()
    }

    fn hash_geometry(desc: &GeometryDesc, h: &mut std::collections::hash_map::DefaultHasher) {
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

    fn build_mesh(desc: &GeometryDesc) -> MeshData {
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

    fn line_indices(m: &MeshData, mode: Mode) -> Vec<u32> {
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
    fn line_distances(m: &mut MeshData, mode: Mode) {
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
    fn point_quads(m: &MeshData) -> MeshData {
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

    fn ensure_geometry(&mut self, desc: &GeometryDesc, mode: Mode) -> u64 {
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

    // ─── Pipelines ───────────────────────────────────────────────────────────

    fn pipeline(&mut self, key: PipeKey) {
        if !self.pipelines.contains_key(&key) {
            let format = if key.hdr { HDR_FORMAT } else { self.format };
            let p = self.shared.pipeline(key, format);
            self.pipelines.insert(key, p);
        }
    }

    fn blend_state(blend: u8) -> Option<wgpu::BlendState> {
        use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as Op};
        let c = |s, d| C { src_factor: s, dst_factor: d, operation: Op::Add };
        match blend {
            // three: blendFuncSeparate(SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA)
            1 => Some(wgpu::BlendState { color: c(F::SrcAlpha, F::OneMinusSrcAlpha), alpha: c(F::One, F::OneMinusSrcAlpha) }),
            2 => Some(wgpu::BlendState { color: c(F::SrcAlpha, F::One), alpha: c(F::SrcAlpha, F::One) }),
            3 => Some(wgpu::BlendState { color: c(F::Zero, F::OneMinusSrc), alpha: c(F::Zero, F::One) }),
            4 => Some(wgpu::BlendState { color: c(F::Zero, F::Src), alpha: c(F::Zero, F::SrcAlpha) }),
            _ => None,
        }
    }

    // ─── Targets ─────────────────────────────────────────────────────────────

    /// `read_depth`: a pass reads the depth buffer after it is drawn (`scene_depth`).
    fn ensure_targets(&mut self, w: u32, h: u32, read_depth: bool) {
        if matches!(&self.targets, Some((tw, th, .., readable)) if *tw == w && *th == h && (*readable || !read_depth)) {
            return;
        }
        if let Some((.., old, _)) = self.targets.take() {
            old.iter().for_each(wgpu::Texture::destroy);
        }
        let make = |format, label, usage| {
            self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: SAMPLE_COUNT,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage,
                view_formats: &[],
            })
        };
        let none = wgpu::TextureUsages::empty();
        let color = make(self.format, "r3d-msaa", none);
        let depth = make(DEPTH_FORMAT, "r3d-depth", if read_depth { wgpu::TextureUsages::TEXTURE_BINDING } else { none });
        self.targets = Some((w, h, color.create_view(&Default::default()), depth.create_view(&Default::default()), [color, depth], read_depth));
    }

    fn ensure_shadow_maps(&mut self, layers: u32, size: u32) {
        let layers = layers.max(1);
        let size = size.max(1);
        if matches!(&self.shadow_tex, Some((_, _, l, s, _)) if *l == layers && *s == size) {
            return;
        }
        if let Some((t, ..)) = self.shadow_tex.take() {
            t.destroy();
        }
        let tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-shadow-maps"),
            size: wgpu::Extent3d { width: size, height: size, depth_or_array_layers: layers },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = tex.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        });
        let layer_views = (0..layers)
            .map(|k| {
                tex.create_view(&wgpu::TextureViewDescriptor {
                    dimension: Some(wgpu::TextureViewDimension::D2),
                    base_array_layer: k,
                    array_layer_count: Some(1),
                    ..Default::default()
                })
            })
            .collect();
        self.shadow_tex = Some((tex, view, layers, size, layer_views));
    }

    /// three's transmission render target at the viewport size: 4x MSAA,
    /// half float, resolved into a full mip chain.
    fn ensure_transmission(&mut self, w: u32, h: u32) {
        if matches!(&self.transmission, Some(t) if t.w == w && t.h == h) {
            return;
        }
        if let Some(old) = self.transmission.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.transmission = Some(self.mip_target("r3d-transmission", w, h));
    }

    /// The mirror's picture: the same kind of target as the transmission's.
    fn ensure_mirror(&mut self, w: u32, h: u32) {
        if matches!(&self.mirror, Some(t) if t.w == w && t.h == h) {
            return;
        }
        if let Some(old) = self.mirror.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.mirror = Some(self.mip_target("r3d-mirror", w, h));
    }

    fn mip_target(&self, label: &str, w: u32, h: u32) -> TransmissionTarget {
        let levels = 32 - w.max(h).leading_zeros();
        let tex = |samples, levels, usage| {
            self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: levels,
                sample_count: samples,
                dimension: wgpu::TextureDimension::D2,
                format: HDR_FORMAT,
                usage,
                view_formats: &[],
            })
        };
        let msaa_tex = tex(SAMPLE_COUNT, 1, wgpu::TextureUsages::RENDER_ATTACHMENT);
        let msaa = msaa_tex.create_view(&Default::default());
        let resolved = tex(1, levels, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING);
        let mips: Vec<wgpu::TextureView> = (0..levels)
            .map(|l| {
                resolved.create_view(&wgpu::TextureViewDescriptor {
                    base_mip_level: l,
                    mip_level_count: Some(1),
                    ..Default::default()
                })
            })
            .collect();
        let sh = &self.shared;
        let blits = mips[..mips.len() - 1]
            .iter()
            .map(|src| {
                self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("r3d-mip"),
                    layout: &sh.mip_layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&sh.sampler) },
                    ],
                })
            })
            .collect();
        let view = resolved.create_view(&Default::default());
        TransmissionTarget { w, h, msaa, view, mips, blits, textures: [msaa_tex, resolved] }
    }

    /// Fills a resolved target's mips, each level from the one above.
    fn draw_mips(&self, encoder: &mut wgpu::CommandEncoder, t: &TransmissionTarget) {
        for (level, src) in t.blits.iter().enumerate() {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("r3d-mip"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.mips[level + 1],
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.shared.mip_pipeline);
            pass.set_bind_group(0, src, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    // ─── Frame ───────────────────────────────────────────────────────────────

    /// Records the scene into `encoder`: shadow passes, then one MSAA pass
    /// resolved into `target` (a `width` x `height` view of the format given
    /// to [`new`](Self::new)). Buffer uploads go through the queue now, so
    /// submit `encoder` before the next `render`.
    /// `programs` are the host's compiled user shaders, by id; a draw whose program isn't there yet is skipped. The
    /// scene's GPU programs run first, in submissions of their own.
    pub fn render(&mut self, encoder: &mut wgpu::CommandEncoder, target: &wgpu::TextureView, width: u32, height: u32, programs: &Programs3D) {
        let (width, height) = (width.max(1), height.max(1));
        self.frame_no += 1;
        let scene = std::mem::take(&mut self.scene);
        let mut stats = Stats::default();
        self.issues.clear();
        self.stacks.staged.clear();
        let gone = self.stacks.retire(self.frame_no, None, &mut self.textures);
        self.forget_textures(&gone);
        {
            let mut gpu = std::mem::take(&mut self.gpu);
            let (textures, shared) = (&self.textures, &self.shared);
            gpu.update(
                &self.device,
                &self.queue,
                programs,
                &scene.programs,
                &|id| textures.get(&id).cloned(),
                &|key| shared.sampler(key),
                &shared.white,
                &|t, e| Renderer3D::fill_mips(shared, t, e),
            );
            self.issues.append(&mut gpu.issues);
            self.gpu = gpu;
        }

        // Geometry first: the bounds frame the camera and the shadow frustums.
        struct Resolved {
            draw: usize,
            geom: u64,
            instances: Vec<Mat4>,
        }
        let mut resolved = Vec::with_capacity(scene.draws.len());
        let mut bounds: Option<(Vec3, Vec3)> = None;
        for (i, d) in scene.draws.iter().enumerate() {
            let mode = match d.kind {
                DrawKind::Points => Mode::Points,
                DrawKind::Line(0) => Mode::LineStrip,
                DrawKind::Line(1) => Mode::LineSegments,
                DrawKind::Line(_) => Mode::LineLoop,
                DrawKind::Sprite | DrawKind::Particles | DrawKind::Volume => Mode::Tri,
                DrawKind::Mesh => {
                    if d.materials.first().is_some_and(|m| m.wireframe) {
                        Mode::Wire
                    } else {
                        Mode::Tri
                    }
                }
            };
            let geom = self.ensure_geometry(&d.geometry, mode);
            let instances: Vec<Mat4> =
                if d.instances.is_empty() { vec![d.world] } else { d.instances.iter().map(|l| d.world * *l).collect() };
            let reach = d.materials.iter().map(|m| m.surface.as_ref().map_or(0.0, |s| s.reach).max(layers::displacement_reach(m))).fold(0.0, f32::max);
            let moved = d.deform.as_ref().and_then(|p| p.bounds);
            if let Some((lo, hi)) = moved.or(self.geoms[&geom].bounds).map(|(lo, hi)| (lo - Vec3::splat(reach), hi + Vec3::splat(reach))) {
                for m in &instances {
                    for c in 0..8 {
                        let p = Vec3::new(
                            if c & 1 == 0 { lo.x } else { hi.x },
                            if c & 2 == 0 { lo.y } else { hi.y },
                            if c & 4 == 0 { lo.z } else { hi.z },
                        );
                        let w = m.transform_point3(p);
                        bounds = Some(match bounds {
                            Some((a, b)) => (a.min(w), b.max(w)),
                            None => (w, w),
                        });
                    }
                }
            }
            resolved.push(Resolved { draw: i, geom, instances });
        }
        let span = bounds.map(|(a, b)| {
            let s = b - a;
            s.x.max(s.y).max(s.z)
        });

        // Camera (handlers/camera.ts).
        let aspect = width as f32 / height as f32;
        let (cam_world, proj, ortho) = match &scene.camera {
            None => {
                let eye = Vec3::new(0.0, 0.0, 5.0);
                let world = Mat4::from_rotation_translation(look_rotation(eye, Vec3::ZERO, Vec3::Y), eye);
                (world, perspective_reversed(50f32.to_radians(), aspect, 0.1, 1000.0), false)
            }
            Some(c) => {
                let (near, far) = if !c.near.is_nan() && !c.far.is_nan() {
                    (c.near, c.far)
                } else {
                    let span = span.unwrap_or(10.0);
                    let distance = if c.distance.is_nan() { span.max(1.0) * 2.0 } else { c.distance };
                    let reach = span.max(distance).max(1.0);
                    (
                        if c.near.is_nan() { (reach / 1000.0).max(0.01) } else { c.near },
                        if c.far.is_nan() { reach * 10.0 } else { c.far },
                    )
                };
                match c.kind {
                    CameraKind::Perspective => {
                        let fov = 2.0 * ((c.fov.to_radians() * 0.5).tan() / c.zoom).atan();
                        // A derived far plane only guards against clipping, and
                        // any finite one costs depth precision (~10x at reach·10).
                        let far = if c.far.is_nan() { f32::INFINITY } else { far };
                        (c.world, perspective_reversed(fov, aspect, near, far), false)
                    }
                    CameraKind::Orthographic => {
                        let hh = c.frustum_height / 2.0 / c.zoom;
                        let hw = c.frustum_height / 2.0 * aspect / c.zoom;
                        (c.world, orthographic_reversed(-hw, hw, -hh, hh, near, far), true)
                    }
                }
            }
        };
        let view = cam_world.inverse();
        let dof = scene.settings.post.iter().find_map(|p| match p {
            PostDesc::Dof { focus, aperture, .. } => Some((if focus.is_nan() { cam_world.w_axis.truncate().length() } else { *focus }, *aperture)),
            _ => None,
        });
        let view = dof.map_or(view, |(focus, aperture)| self.sample.lens(view, proj.y_axis.y, focus, aperture));
        let proj = self.sample.jitter(proj, width, height);
        let view_proj = proj * view;

        // Lights and shadow cameras (handlers/light.ts).
        let settings = &scene.settings;
        let ssr_on = settings.post.iter().any(|p| matches!(p, PostDesc::Ssr { strength, .. } if *strength > 0.0));
        let mut lights = [LightU::default(); MAX_LIGHTS];
        let mut shadows = [ShadowU::default(); MAX_SHADOWS];
        // One view-projection per shadow-map layer.
        let mut shadow_view_projs: Vec<Mat4> = Vec::new();
        let mut n_shadows = 0usize;
        let mut ambient = Vec3::ZERO;
        let mut n_lights = 0usize;
        let map_size = settings.shadow_map_size;
        for l in &scene.lights {
            if l.kind == LightKind::Ambient {
                ambient += l.color;
                continue;
            }
            if n_lights >= MAX_LIGHTS {
                continue;
            }
            let mut u = LightU::default();
            let to_light = (l.position - l.target).normalize_or_zero();
            let mut slot = -1.0;
            match l.kind {
                LightKind::Hemisphere => {
                    u.info[0] = 1.0;
                    u.position = v4(l.position.normalize_or_zero(), 0.0);
                    u.ground = v4(l.ground, 0.0);
                }
                LightKind::Directional => {
                    u.info[0] = 2.0;
                    u.position = v4(to_light, 0.0);
                }
                LightKind::Point | LightKind::Spot => {
                    u.info[0] = if l.kind == LightKind::Point { 3.0 } else { 4.0 };
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(to_light, 0.0);
                    u.params = [l.distance, l.decay, l.angle.cos(), (l.angle * (1.0 - l.penumbra)).cos()];
                }
                LightKind::Area => {
                    // RectAreaLight: centre and half extents (world space).
                    u.info[0] = 5.0;
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(l.half_width, 0.0);
                    u.ground = v4(l.half_height, 0.0);
                }
                _ => {}
            }
            if settings.shadows
                && let Some(sh) = l.shadow
                && matches!(l.kind, LightKind::Directional | LightKind::Spot | LightKind::Point)
                && n_shadows < MAX_SHADOWS
            {
                let extent = if sh.extent.is_nan() { span.map(|s| (s * 0.75).max(1.0)).unwrap_or(10.0) } else { sh.extent };
                let near = (extent * 0.05).max(0.05);
                let far = (extent * 8.0).max(near + 1.0);
                let sfar = if l.kind != LightKind::Directional && l.distance > 0.0 { l.distance } else { far };
                // A sampled frame moves the light across its area instead of filtering one hard shadow.
                let lp = self.sample.light(l.position, l.target, sh.softness);
                let layer = shadow_view_projs.len() as f32;
                let matrix: Mat4;
                if l.kind == LightKind::Point {
                    // PointLightShadow: six 90-degree faces around the light.
                    let proj = Mat4::perspective_rh(std::f32::consts::FRAC_PI_2, 1.0, near, sfar);
                    // The shader reads the light position from the translation.
                    matrix = Mat4::from_translation(lp);
                    for (f, up) in CUBE_FACES {
                        shadow_view_projs.push(proj * Mat4::look_to_rh(lp, f, up));
                    }
                } else {
                    let sproj = if l.kind == LightKind::Directional {
                        Mat4::orthographic_rh(-extent, extent, -extent, extent, near, far)
                    } else {
                        Mat4::perspective_rh(2.0 * l.angle, 1.0, near, sfar)
                    };
                    let sworld = Mat4::from_rotation_translation(look_rotation(lp, l.target, Vec3::Y), lp);
                    let svp = sproj * sworld.inverse();
                    let bias_m = Mat4::from_cols(
                        Vec4::new(0.5, 0.0, 0.0, 0.0),
                        Vec4::new(0.0, -0.5, 0.0, 0.0),
                        Vec4::new(0.0, 0.0, 1.0, 0.0),
                        Vec4::new(0.5, 0.5, 0.0, 1.0),
                    );
                    matrix = bias_m * svp;
                    shadow_view_projs.push(svp);
                }
                shadows[n_shadows] = ShadowU {
                    matrix: mat(matrix),
                    params: [-(sfar - near) / (map_size as f32 * 512.0), extent * 0.01, if self.sample.active { 1.0 } else { 1.0 + sh.softness * 8.0 }, map_size as f32],
                    extra: [if l.kind == LightKind::Point { 1.0 } else { 0.0 }, near, sfar, layer],
                };
                slot = n_shadows as f32;
                n_shadows += 1;
            }
            u.info[1] = slot;
            u.color = v4(l.color, 0.0);
            lights[n_lights] = u;
            n_lights += 1;
        }
        self.ensure_shadow_maps(shadow_view_projs.len() as u32, if shadow_view_projs.is_empty() { 1 } else { map_size });

        let sky_view = match &settings.sky {
            Some(sky) => self.draw_sky(encoder, sky, programs),
            None => settings.env_map.and_then(|id| self.env_map(encoder, id)),
        };
        let has_sky = sky_view.is_some();
        let sky_view = sky_view.unwrap_or_else(|| self.shared.white.clone());
        let turn = settings.env_rotation.transpose();
        let env = if has_sky { Vec3::splat(settings.env_intensity) } else { settings.environment.unwrap_or(Vec3::ZERO) };
        let lit_by_env = has_sky || settings.environment.is_some();
        let backdrop = if settings.fog > 0 { settings.fog_color.to_array().map(srgb_to_linear) } else { [0.0; 3] };
        let frame = FrameU {
            view: mat(view),
            proj: mat(proj),
            camera: v4(cam_world.w_axis.truncate(), if ortho { 1.0 } else { 0.0 }),
            camera_dir: v4(cam_world.z_axis.truncate().normalize_or_zero(), settings.env_blur),
            ambient: v4(ambient, 0.0),
            env: v4(env, if has_sky { 2.0 } else if settings.environment.is_some() { 1.0 } else { 0.0 }),
            fog: v4(settings.fog_color, settings.fog as f32),
            fog_params: [settings.fog_near, settings.fog_far, settings.fog_density, 0.0],
            tone: [settings.tone as u32 as f32, settings.exposure, if settings.shadows { 1.0 } else { 0.0 }, n_lights as f32],
            viewport: [width as f32, height as f32, 1.0 / width as f32, 1.0 / height as f32],
            trans: [width as f32, height as f32, 0.0, 0.0],
            backdrop: [backdrop[0], backdrop[1], backdrop[2], Renderer3D::sky_levels()],
            clip_plane: [0.0; 4],
            reflections: [0.0; 4],
            env_turn: [v4(turn.x_axis, 0.0), v4(turn.y_axis, 0.0), v4(turn.z_axis, 0.0)],
            lights,
            shadows,
        };
        let mut frame = frame;

        // Draw items, instance data and per-draw uniforms.
        let mut instances: Vec<InstanceU> = Vec::new();
        let mut uniforms: Vec<DrawU> = Vec::new();
        let mut opaque: Vec<Item> = Vec::new();
        let mut transparent: Vec<Item> = Vec::new();
        // three's transmissive list: drawn after the opaque pass rendered
        // into the transmission target, before transparent.
        let mut transmissive: Vec<Item> = Vec::new();
        let mut casters: Vec<ShadowCaster> = Vec::new();
        // User shaders: their uniforms staged first, their groups made once the buffer's size is known.
        let mut staged_user = UserUniforms { data: Vec::new() };
        let mut pending: Vec<(Rc<user_programs::Program3D>, &ShaderUse, u32, u32, Option<u32>)> = Vec::new();
        let mut meshes: Vec<GpuMesh> = Vec::new();
        let mut uses = 0u32;

        if settings.env_background && lit_by_env {
            uniforms.push(DrawU {
                color: [0.0; 4],
                emissive: [0.0; 4],
                pbr: [0.0; 4],
                flags: [4, F_TONE_MAPPED | F_OPAQUE, 0, 0],
                spec: [0.0; 4],
                map0: [0.0; 4],
                map1: [0.0; 4],
                layer0: [0.0; 4],
                layer1: [0.0; 4],
                layer2: [0.0; 4],
                maps: [[0.0; 4]; 6],
                layers: LayersU::zeroed(),
            });
            opaque.push(Item {
                maps: NO_MAPS,
                geom: 0,
                pipe: PipeKey {
                    lines: false,
                    cull: 0,
                    cw: false,
                    blend: 0,
                    depth_write: false,
                    depth_test: false,
                    background: true,
                    hdr: false,
                    bias: (0, 0),
                    shape: MESH_SHAPE,
                    reflections: false,
                },
                uniform: 0,
                first_instance: 0,
                instances: 0,
                range: (0, 3),
                z: f32::NEG_INFINITY,
                render_order: f32::NEG_INFINITY,
                order: 0,
                user: None,
                mesh: None,
                indirect: None,
                uses: 0,
                mirror: None,
                mirrored: None,
                solid: false,
            });
        }

        let mut models: HashMap<u32, u32> = HashMap::new();
        for r in &resolved {
            let d = &scene.draws[r.draw];
            let g = &self.geoms[&r.geom];
            let first = instances.len() as u32;
            // A model's parts are one object: its first part's place in the frame, from 1.
            let object = d.model.map_or(0, |m| *models.entry(m).or_insert(first + 1));
            let colored = !d.instance_colors.is_empty();
            for (k, m) in r.instances.iter().enumerate() {
                let nm = Mat3::from_mat4(*m).inverse().transpose();
                let c = d.instance_colors.get(k).copied().unwrap_or(Vec3::ONE);
                instances.push(InstanceU {
                    model: mat(*m),
                    normal: [v4(nm.x_axis, 0.0), v4(nm.y_axis, 0.0), v4(nm.z_axis, 0.0)],
                    color: v4(c, 1.0),
                });
            }
            let n_inst = r.instances.len() as u32;
            stats.instances += n_inst;
            let center = d.world.transform_point3(g.sphere.0);
            let clip = view_proj * center.extend(1.0);
            // Standard-Z NDC depth (reversed flipped back), the key three sorts by.
            let z = if clip.w != 0.0 { 1.0 - clip.z / clip.w } else { 0.0 };
            let cw = Mat3::from_mat4(d.world).determinant() < 0.0;
            let lines = matches!(d.kind, DrawKind::Line(_)) || d.materials.first().is_some_and(|m| m.wireframe);

            // A mesh a GPU program fills, or copies of one it places.
            let mut shape = MESH_SHAPE;
            let mut mesh = None;
            let mut mesh_count = 0;
            if let GeometryDesc::Gpu { vertices, indices, count } = &d.geometry {
                let Some((m, s, n)) = self.gpu_mesh(programs, *vertices, *indices, d.indirect) else { continue };
                shape = s;
                mesh_count = if *count > 0 { *count } else { n };
                mesh = Some(meshes.len());
                meshes.push(m);
            }
            if let Some(pose) = &d.deform
                && let Some(vertices) = self.deform(encoder, r.geom, d.order, pose)
            {
                let g = &self.geoms[&r.geom];
                mesh_count = g.count;
                mesh = Some(meshes.len());
                meshes.push(GpuMesh { vertices, indices: Some(g.ibuf.clone()), indirect: None, colored: true });
            }
            for m in d.materials.iter().filter(|m| !m.stack.is_empty()) {
                self.stack_atlas(encoder, m);
            }
            let g = &self.geoms[&r.geom];
            let mut copies = n_inst;
            let mut indirect = None;
            if let Some(p) = &d.particles {
                shape.shared_instance = true;
                copies = p.count;
                if let Some(at) = p.indirect {
                    match self.gpu.buffer(at) {
                        Some(b) => indirect = Some(b.0),
                        None => continue,
                    }
                }
            }

            // (material, index range): a material array draws by groups.
            let mut parts: Vec<(usize, (u32, u32))> = Vec::new();
            if d.material_array && !lines {
                for grp in &g.groups {
                    if (grp.material as usize) < d.materials.len() {
                        parts.push((grp.material as usize, (grp.start, grp.count.min(g.count.saturating_sub(grp.start)))));
                    }
                }
            } else if !d.materials.is_empty() {
                parts.push((0, (0, if mesh.is_some() { mesh_count } else { g.count })));
            }

            for (mi, range) in parts {
                let m = &d.materials[mi];
                if !m.visible || range.1 == 0 {
                    continue;
                }
                let kind = match m.kind {
                    MaterialKind::Standard => 1,
                    MaterialKind::Normal => 2,
                    MaterialKind::Shadow => 3,
                    MaterialKind::Phong => 5,
                    MaterialKind::Toon => 6,
                    MaterialKind::Depth => 7,
                    MaterialKind::User => 1,
                    _ => 0,
                };
                let mut item_uses = 0;
                let mut user = None;
                let mut mirror = None;
                if let Some(surface) = &m.surface {
                    let Some(program) = programs.get(&surface.shader.program) else { continue };
                    let soft = d.particles.as_ref().map_or(0.0, |p| p.soft);
                    item_uses = program.source.uses | if soft > 0.0 { user_programs::USES_DEPTH } else { 0 };
                    uses |= item_uses;
                    if surface.mirror {
                        let normal = d.world.transform_vector3(Vec3::Z).normalize_or_zero();
                        mirror = Some([normal.x, normal.y, normal.z, normal.dot(d.world.w_axis.truncate())]);
                    }
                    let sorted = match &d.particles {
                        Some(p) if p.sort && p.from.is_some() => Some(d.order),
                        _ => None,
                    };
                    let mut engine = EngineU {
                        shadow_vp: mat(Mat4::IDENTITY),
                        model: mat(d.world),
                        inv_model: mat(d.world.inverse()),
                        time: surface.shader.time,
                        soft,
                        first_instance: if shape.shared_instance { 0 } else { first },
                        steps: surface.steps,
                        size: [d.size.x, d.size.y, d.size.z, if sorted.is_some() { 1.0 } else { 0.0 }],
                    };
                    let params = staged_user.push(bytemuck::cast_slice(&surface.shader.params), program.source.params_size.max(16) as u64);
                    let at = staged_user.push(user::engine_bytes(&engine), ENGINE_SIZE);
                    // One block per shadow layer follows, with that layer's projection.
                    for svp in &shadow_view_projs {
                        engine.shadow_vp = mat(*svp);
                        staged_user.push(user::engine_bytes(&engine), ENGINE_SIZE);
                    }
                    user = Some(pending.len());
                    pending.push((program.clone(), &surface.shader, params, at, sorted));
                }
                // A lit surface that mirrors the scene, in the plane its flat mesh lies in.
                let mut mirror_strength = 0.0;
                if m.surface.is_none() && m.mirror > 0.0 && kind == 1 && !lines && d.kind == DrawKind::Mesh && r.instances.len() == 1 {
                    match flat_plane(r.instances[0], g.bounds, cam_world.w_axis.truncate()) {
                        Some(plane) => {
                            mirror = Some(plane);
                            mirror_strength = m.mirror.min(1.0);
                        }
                        None => self.issues.push("`mirror` needs a flat mesh (a plane, a disc, a thin box): this one reflects the environment".into()),
                    }
                }
                let blend = match (m.blend, m.transparent) {
                    (Blend::None, _) => 0,
                    (Blend::Normal, false) => 0,
                    (Blend::Normal, true) => 1,
                    (Blend::Additive, _) => 2,
                    (Blend::Subtractive, _) => 3,
                    (Blend::Multiply, _) => 4,
                };
                let mut flags = 0;
                if (m.vertex_colors && g.has_color) || user.is_some() {
                    flags |= F_VERTEX_COLORS;
                }
                if m.flat && kind != 0 && kind != 3 {
                    flags |= F_FLAT;
                }
                if m.tone_mapped {
                    flags |= F_TONE_MAPPED;
                }
                if d.receive_shadow {
                    flags |= F_RECEIVE_SHADOW;
                }
                if m.fog && m.kind != MaterialKind::Normal {
                    flags |= F_FOG;
                }
                if colored {
                    flags |= F_INSTANCE_COLOR;
                }
                if !m.transparent && m.blend == Blend::Normal {
                    flags |= F_OPAQUE;
                }
                if d.kind == DrawKind::Sprite {
                    flags |= F_BILLBOARD;
                }
                if d.kind == DrawKind::Points {
                    flags |= F_POINTS;
                }
                // A map whose texture the host hasn't provided draws untextured
                // (three draws nothing until the image decodes; ours keeps the colour).
                let map = match &m.map {
                    Some(md) if d.kind != DrawKind::Points && self.textures.contains_key(&md.texture) => {
                        flags |= F_MAP;
                        if md.flip_y {
                            flags |= F_MAP_FLIP_Y;
                        }
                        Some((md.texture, sampler_key(md), md.transform))
                    }
                    _ => None,
                };
                if m.size_attenuation {
                    flags |= F_SIZE_ATTENUATION;
                }
                if m.dash.is_some() && lines {
                    flags |= F_DASHED;
                }
                let grad = match &m.gradient_map {
                    Some(gm) if self.textures.contains_key(&gm.texture) => {
                        flags |= F_GRADIENT;
                        if gm.flip_y {
                            flags |= F_GRADIENT_FLIP_Y;
                        }
                        (gm.texture, sampler_key(gm))
                    }
                    _ => WHITE,
                };
                // The other maps: what is loaded, as a flag, a uv offset and scale, and a flip.
                let mut keys = NO_MAPS;
                keys[0] = map.map(|(t, k, _)| (t, k)).unwrap_or(WHITE);
                keys[1] = grad;
                let mut others = [[0.0f32; 4]; 6];
                let mut flips = 0u32;
                for (i, o) in m.maps.iter().enumerate() {
                    let Some(o) = o.as_ref().filter(|o| user.is_none() && self.textures.contains_key(&o.texture)) else { continue };
                    flags |= F_NORMAL_MAP << i;
                    flips |= (o.flip_y as u32) << i;
                    others[i] = [o.transform[2], o.transform[5], o.transform[0], o.transform[4]];
                    keys[2 + i] = (o.texture, sampler_key(o));
                }
                let mut ext = self.layers(m, kind == 1 && user.is_none(), user.is_none() && !lines && d.kind == DrawKind::Mesh, &mut keys, &mut flags);
                if kind == 1 && user.is_none() && !lines {
                    let (at, count) = stack::stack_block(&mut self.stacks, &self.textures, m, g.bounds, &mut keys);
                    ext.set_stack(at, count);
                }
                let dash = m.dash.unwrap_or([0.0; 3]);
                let sides: &[(Side, u32)] = match (m.side, m.transparent && !lines) {
                    (Side::Both, true) => &[(Side::Back, F_DOUBLE_SIDED), (Side::Front, F_DOUBLE_SIDED)],
                    (Side::Both, false) => &[(Side::Both, F_DOUBLE_SIDED)],
                    (Side::Back, _) => &[(Side::Back, F_FLIP_SIDED)],
                    (Side::Front, _) => &[(Side::Front, 0)],
                };
                for (side, side_flag) in sides {
                    let uniform = uniforms.len() as u32;
                    uniforms.push(DrawU {
                        color: v4(m.color, m.opacity),
                        emissive: v4(m.emissive, m.env_intensity),
                        pbr: [m.roughness, m.metalness, m.alpha_test, m.size],
                        flags: [kind, flags | side_flag, flips | object << 8, m.map_scale[2].to_bits()],
                        spec: v4(m.specular, m.shininess),
                        map0: map.map(|(_, _, t)| [t[0], t[1], t[2], m.map_scale[0]]).unwrap_or([1.0, 0.0, 0.0, m.map_scale[0]]),
                        map1: map.map(|(_, _, t)| [t[3], t[4], t[5], m.map_scale[1]]).unwrap_or([0.0, 1.0, 0.0, m.map_scale[1]]),
                        layer0: [m.clearcoat, m.clearcoat_roughness, m.transmission, m.thickness],
                        layer1: [
                            m.ior,
                            if m.attenuation_distance.is_finite() { m.attenuation_distance } else { -1.0 },
                            if mirror_strength > 0.0 { mirror_strength } else { dash[0] },
                            dash[1],
                        ],
                        layer2: v4(m.attenuation_color, dash[2]),
                        maps: others,
                        layers: ext,
                    });
                    let cull = if lines {
                        0
                    } else {
                        match side {
                            Side::Front => 1,
                            Side::Back => 2,
                            Side::Both => 0,
                        }
                    };
                    let item = Item {
                        maps: keys,
                        geom: r.geom,
                        pipe: PipeKey {
                            lines,
                            cull,
                            cw,
                            blend,
                            depth_write: m.depth_write,
                            // A volume ends where the scene does by itself; its far side alone would be hidden whole.
                            depth_test: m.depth_test && d.kind != DrawKind::Volume,
                            background: false,
                            hdr: false,
                            // WebGPU refuses depth bias on line topology.
                            bias: match m.polygon_offset {
                                Some((factor, units)) if !lines => (-(units.round() as i32), (-factor).to_bits()),
                                _ => (0, 0),
                            },
                            shape,
                            reflections: mirror_strength > 0.0 || ssr_on,
                        },
                        uniform,
                        first_instance: first,
                        instances: copies,
                        range,
                        z,
                        render_order: d.render_order,
                        order: d.order,
                        user,
                        mesh,
                        indirect: indirect.clone(),
                        uses: item_uses,
                        mirror,
                        mirrored: (mirror_strength > 0.0).then_some((uniform, m.mirror_fade)),
                        solid: !lines && matches!(d.kind, DrawKind::Mesh | DrawKind::Sprite),
                    };
                    stats.draws += 1;
                    if !lines {
                        stats.triangles += (range.1 / 3) as u64 * copies as u64;
                    }
                    // What reads the scene behind it is drawn after it, as three's transmissive list is.
                    let reads = item.uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH) != 0;
                    if m.transmission > 0.0 || (reads && !m.transparent) {
                        transmissive.push(item)
                    } else if m.transparent {
                        transparent.push(item)
                    } else {
                        opaque.push(item)
                    }
                }
                if d.cast_shadow && !lines && matches!(d.kind, DrawKind::Mesh | DrawKind::Particles) && !shadow_view_projs.is_empty() {
                    // three renders the opposite side into the shadow map.
                    let cull = match m.side {
                        Side::Front => 2,
                        Side::Back => 1,
                        Side::Both => 0,
                    };
                    let moves = user.filter(|u| pending[*u].0.uses(user_programs::HAS_VERTEX) || d.particles.is_some());
                    casters.push(ShadowCaster {
                        geom: r.geom,
                        cull,
                        cw,
                        first_instance: first,
                        instances: copies,
                        range,
                        user: moves.map(|u| (u, pending[u].3 + UNIFORM_STRIDE as u32)),
                        displaced: (ext.displaced() && moves.is_none()).then(|| (uniforms.len() as u32 - 1, keys)),
                        shape,
                        indirect: indirect.clone(),
                        mesh,
                    });
                }
            }
        }
        let cmp = |a: &f32, b: &f32| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal);
        opaque.sort_by(|a, b| cmp(&a.render_order, &b.render_order).then(cmp(&a.z, &b.z)).then(a.order.cmp(&b.order)));
        let back_to_front = |a: &Item, b: &Item| cmp(&a.render_order, &b.render_order).then(cmp(&b.z, &a.z)).then(a.order.cmp(&b.order));
        transparent.sort_by(back_to_front);
        transmissive.sort_by(back_to_front);
        // A user shader whose inputs aren't there draws nothing.
        let user_bytes = (staged_user.data.len() as u64).max(UNIFORM_STRIDE);
        if user_bytes > self.user_cap {
            self.user_cap = user_bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-user", self.user_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.user_buf, grown).destroy();
        }
        if !staged_user.data.is_empty() {
            self.queue.write_buffer(&self.user_buf, 0, &staged_user.data);
        }
        self.sort_particles(encoder, &scene, programs, cam_world);
        let user_draws: Vec<Option<UserDraw>> = pending
            .iter()
            .map(|(program, shader, params, engine, sorted)| {
                let order = sorted.and_then(|o| self.orders.get(&o)).unwrap_or(&self.no_order);
                let group = self.user_group(program, shader, &self.user_buf, ENGINE_SIZE, order)?;
                Some(UserDraw { program: program.clone(), group, params: *params, engine: *engine })
            })
            .collect();
        let drawable = |it: &Item| it.user.is_none_or(|u| user_draws[u].is_some());
        for list in [&mut opaque, &mut transmissive, &mut transparent] {
            list.retain(drawable);
        }

        // Post and volumetric fog draw the scene into an HDR image first; everything else stays on the direct path.
        let air = settings.air.as_ref().filter(|a| programs.contains_key(&a.shader.program));
        // Screen-space reflections are shading, read off the opaque pre-pass: they need no HDR image of their own.
        let ssr = settings
            .post
            .iter()
            .find_map(|p| match p {
                PostDesc::Ssr { strength, reach, thickness } => Some((*strength, *reach, *thickness)),
                _ => None,
            })
            .filter(|s| s.0 > 0.0);
        let hdr_main = settings.post.iter().any(|p| !matches!(p, PostDesc::Ssr { .. })) || settings.air.is_some();
        let post_reads_depth = air.is_some()
            || settings.post.iter().any(|p| matches!(p, PostDesc::Ssao { .. } | PostDesc::Dof { .. }))
            || settings.post.iter().any(|p| matches!(p, PostDesc::Shader(sh) if programs.get(&sh.program).is_some_and(|q| q.uses(user_programs::USES_DEPTH))));
        let read_color = uses & user_programs::USES_COLOR != 0;
        let read_depth = uses & user_programs::USES_DEPTH != 0 || ssr.is_some();
        let has_transmission = !transmissive.is_empty() || read_color || read_depth;
        if let Some((strength, reach, thickness)) = ssr {
            let reach = if reach.is_nan() { span.unwrap_or(10.0).max(1.0) } else { reach };
            let thickness = if thickness.is_nan() { (reach * 0.02).max(0.01) } else { thickness };
            frame.reflections = [reach.max(0.0), thickness.max(1e-4), strength.min(1.0), 0.0];
        }
        let refracts = scene.draws.iter().any(|d| d.materials.iter().any(|m| m.transmission > 0.0));
        self.ensure_targets(width, height, read_depth || post_reads_depth);
        if read_depth || post_reads_depth {
            self.ensure_depth_copy(width, height);
        }
        if has_transmission {
            self.ensure_transmission(width, height);
            frame.trans[2] = 1.0;
            // The pre-pass: three sets NoToneMapping and renders into a
            // linear (working colour space) target.
            let mut tf = frame;
            tf.tone[0] = 0.0;
            tf.reflections = [0.0; 4];
            // What a user shader reads has no fog: it is fogged with what reads it.
            tf.trans[3] = if read_color { 3.0 } else { 1.0 };
            self.queue.write_buffer(&self.trans_frame_buf, 0, bytemuck::bytes_of(&tf));
        }
        // The first mirror's plane; a scene has one. Another plane's shader reads it all the same; another plane's
        // standard surface reflects the environment instead.
        let mirrors: Vec<&Item> = opaque.iter().chain(&transmissive).chain(&transparent).filter(|it| it.mirror.is_some() && (it.mirrored.is_some() || it.uses & user_programs::USES_MIRROR != 0)).collect();
        let mirror_plane = mirrors.first().and_then(|it| it.mirror);
        let mut mirror_fade = 0.0;
        if let Some(first) = mirror_plane {
            let mut others = false;
            for it in &mirrors {
                let same = same_plane(it.mirror.unwrap(), first);
                others |= !same;
                if let Some((uniform, fade)) = it.mirrored {
                    if same {
                        mirror_fade = if mirror_fade > 0.0 { mirror_fade } else { fade };
                    } else {
                        uniforms[uniform as usize].layer1[2] = 0.0;
                    }
                }
            }
            if others {
                self.issues.push("a scene has one mirror plane: the first is used, and surfaces in other planes reflect the environment (a shader's `reflection` reads the first)".into());
            }
            let n = Vec3::new(first[0], first[1], first[2]);
            let d = first[3];
            let reflect = Mat4::from_cols(
                Vec4::new(1.0 - 2.0 * n.x * n.x, -2.0 * n.x * n.y, -2.0 * n.x * n.z, 0.0),
                Vec4::new(-2.0 * n.x * n.y, 1.0 - 2.0 * n.y * n.y, -2.0 * n.y * n.z, 0.0),
                Vec4::new(-2.0 * n.x * n.z, -2.0 * n.y * n.z, 1.0 - 2.0 * n.z * n.z, 0.0),
                Vec4::new(2.0 * n.x * d, 2.0 * n.y * d, 2.0 * n.z * d, 1.0),
            );
            let mut mf = frame;
            mf.view = mat(view * reflect);
            let eye = reflect.transform_point3(cam_world.w_axis.truncate());
            mf.camera = v4(eye, frame.camera[3]);
            mf.camera_dir = v4(reflect.transform_vector3(cam_world.z_axis.truncate()).normalize_or_zero(), settings.env_blur);
            // Everything on the eye's side of the mirror.
            let side = if n.dot(cam_world.w_axis.truncate()) >= d { 1.0 } else { -1.0 };
            mf.clip_plane = [n.x * side, n.y * side, n.z * side, d * side];
            mf.tone[0] = 0.0;
            mf.trans[2] = 0.0;
            mf.trans[3] = 2.0;
            mf.reflections = [0.0, 0.0, 0.0, mirror_fade.max(0.0)];
            self.queue.write_buffer(&self.mirror_frame_buf, 0, bytemuck::bytes_of(&mf));
            self.ensure_mirror(width, height);
        }
        if hdr_main {
            self.queue.write_buffer(&self.post_frame_buf, 0, bytemuck::bytes_of(&frame));
            let count = if settings.post.iter().any(|p| matches!(p, PostDesc::Ssao { .. })) { 3 } else { 2 };
            Renderer3D::ensure_hdr(&mut self.hdr, &self.device, width, height, count);
            frame.tone[0] = 0.0;
            frame.trans[3] = 2.0;
        }
        self.queue.write_buffer(&self.frame_buf, 0, bytemuck::bytes_of(&frame));

        // Uploads.
        let draw_bytes = uniforms.len().max(1) as u64 * DRAW_STRIDE;
        if draw_bytes > self.draw_cap {
            self.draw_cap = draw_bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-draws", self.draw_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.draw_buf, grown).destroy();
            self.draw_group =
                stack::draw_group(&self.device, &self.shared.draw_layout, &self.draw_buf, &self.stacks.buf);
        }
        let mut staged = vec![0u8; draw_bytes as usize];
        for (i, u) in uniforms.iter().enumerate() {
            let o = i * DRAW_STRIDE as usize;
            staged[o..o + std::mem::size_of::<DrawU>()].copy_from_slice(bytemuck::bytes_of(u));
        }
        self.queue.write_buffer(&self.draw_buf, 0, &staged);
        if self.stacks.upload(&self.device, &self.queue) {
            self.draw_group = stack::draw_group(&self.device, &self.shared.draw_layout, &self.draw_buf, &self.stacks.buf);
        }
        let inst_bytes = (instances.len().max(1) * std::mem::size_of::<InstanceU>()) as u64;
        if inst_bytes > self.inst_cap {
            self.inst_cap = inst_bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-instances", self.inst_cap, wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.inst_buf, grown).destroy();
        }
        if !instances.is_empty() {
            self.queue.write_buffer(&self.inst_buf, 0, bytemuck::cast_slice(&instances));
        }
        let mut svp_bytes = vec![0u8; MAX_SHADOW_LAYERS * UNIFORM_STRIDE as usize];
        for (i, m) in shadow_view_projs.iter().enumerate() {
            let o = i * UNIFORM_STRIDE as usize;
            svp_bytes[o..o + 64].copy_from_slice(bytemuck::cast_slice(&m.to_cols_array()));
        }
        self.queue.write_buffer(&self.shadow_pass_buf, 0, &svp_bytes);

        // Pipelines and bind groups are created before the passes borrow them.
        self.map_group(NO_MAPS, true);
        for it in opaque.iter().chain(transmissive.iter()).chain(transparent.iter()) {
            self.map_group(it.maps, it.user.is_some());
            if it.user.is_some() {
                continue;
            }
            self.pipeline(PipeKey { hdr: hdr_main, ..it.pipe });
            if mirror_plane.is_some() {
                self.pipeline(PipeKey { hdr: true, cw: !it.pipe.cw, reflections: it.pipe.reflections || mirror_fade > 0.0, ..it.pipe });
            }
        }
        if has_transmission {
            for it in opaque.iter().filter(|it| it.user.is_none()) {
                self.pipeline(PipeKey { hdr: true, ..it.pipe });
            }
        }
        for c in casters.iter().filter(|c| c.user.is_none() && c.displaced.is_none()) {
            let key = (c.cull, c.cw, c.shape);
            if !self.shadow_pipelines.contains_key(&key) {
                let p = self.shared.shadow_pipeline(key);
                self.shadow_pipelines.insert(key, p);
            }
        }
        let shadow_view = self.shadow_tex.as_ref().unwrap().1.clone();
        let trans_view = if has_transmission { self.transmission.as_ref().unwrap().view.clone() } else { self.shared.white.clone() };
        let depth_view = match &self.depth_copy {
            Some(d) if read_depth => d.2.clone(),
            _ => self.shared.far.clone(),
        };
        let mirror_view = match (&self.mirror, mirror_plane) {
            (Some(m), Some(_)) => m.view.clone(),
            _ => self.shared.clear.clone(),
        };
        // A pass can't sample what it draws into: each stands something else in its place.
        let frame_group = self.frame_group_for(&self.frame_buf, &shadow_view, &trans_view, &depth_view, &mirror_view, &sky_view);
        let trans_frame_group = self.frame_group_for(&self.trans_frame_buf, &shadow_view, &self.shared.white, &self.shared.far, &mirror_view, &sky_view);
        let mirror_frame_group = self.frame_group_for(&self.mirror_frame_buf, &shadow_view, &self.shared.clear, &self.shared.far, &self.shared.clear, &sky_view);

        // Shadow passes.
        if let Some((_, _, _, _, layer_views)) = &self.shadow_tex {
            let user_frame = casters.iter().any(|c| c.user.is_some() || c.displaced.is_some()).then(|| self.frame_group_for(&self.frame_buf, &self.shared.no_shadow, &self.shared.white, &self.shared.far, &self.shared.clear, &sky_view));
            for (k, view) in layer_views.iter().enumerate().take(shadow_view_projs.len()) {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("r3d-shadow"),
                    color_attachments: &[],
                    depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                        view,
                        depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Store }),
                        stencil_ops: None,
                    }),
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                for c in &casters {
                    let g = &self.geoms[&c.geom];
                    let mesh = c.mesh.map(|m| &meshes[m]);
                    let vbuf = mesh.map_or(&g.vbuf, |m| &m.vertices);
                    let inst = if c.shape.shared_instance { c.first_instance as u64 * std::mem::size_of::<InstanceU>() as u64 } else { 0 };
                    match c.user {
                        Some((u, engine)) => {
                            let Some(d) = &user_draws[u] else { continue };
                            pass.set_pipeline(&self.user_shadow_pipeline(&d.program, c.cull, c.cw, c.shape));
                            pass.set_bind_group(0, user_frame.as_ref().unwrap(), &[]);
                            pass.set_bind_group(1, &self.draw_group, &[0]);
                            pass.set_bind_group(2, &self.user_map_groups[&NO_MAPS], &[]);
                            pass.set_bind_group(3, &d.group, &[d.params, engine + k as u32 * UNIFORM_STRIDE as u32]);
                            pass.set_vertex_buffer(0, vbuf.slice(..));
                            pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                            pass.set_vertex_buffer(2, self.inst_buf.slice(inst..));
                        }
                        None if c.displaced.is_some() => {
                            let (uniform, maps) = c.displaced.unwrap();
                            pass.set_pipeline(&self.shared.displaced_shadow_pipeline(c.cull, c.cw, c.shape));
                            pass.set_bind_group(0, user_frame.as_ref().unwrap(), &[]);
                            pass.set_bind_group(1, &self.draw_group, &[(uniform as u64 * DRAW_STRIDE) as u32]);
                            pass.set_bind_group(2, &self.map_groups[&maps], &[]);
                            pass.set_bind_group(3, &self.shadow_group, &[(k as u64 * UNIFORM_STRIDE) as u32]);
                            pass.set_vertex_buffer(0, vbuf.slice(..));
                            pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                            pass.set_vertex_buffer(2, self.inst_buf.slice(inst..));
                        }
                        None => {
                            pass.set_pipeline(&self.shadow_pipelines[&(c.cull, c.cw, c.shape)]);
                            pass.set_bind_group(0, &self.shadow_group, &[(k as u64 * UNIFORM_STRIDE) as u32]);
                            pass.set_vertex_buffer(0, vbuf.slice(..));
                            pass.set_vertex_buffer(1, self.inst_buf.slice(inst..));
                        }
                    }
                    draw_geometry(&mut pass, g, mesh, c.range, if c.shape.shared_instance { 0 } else { c.first_instance }, c.instances, c.indirect.as_ref());
                }
                stats.shadow_maps += 1;
            }
        }

        let (_, _, color, depth, _, _) = self.targets.as_ref().unwrap();
        let draw_items = |pass: &mut wgpu::RenderPass, items: &[&Item], hdr: bool, flip: bool| {
            for it in items {
                let key = PipeKey { hdr, cw: it.pipe.cw != flip, reflections: it.pipe.reflections || (flip && mirror_fade > 0.0), ..it.pipe };
                match it.user {
                    Some(u) => {
                        let Some(d) = &user_draws[u] else { continue };
                        pass.set_pipeline(&self.user_pipeline(&d.program, key, if hdr { HDR_FORMAT } else { self.format }));
                        pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                    }
                    None => pass.set_pipeline(&self.pipelines[&key]),
                }
                pass.set_bind_group(2, if it.user.is_some() { &self.user_map_groups[&it.maps] } else { &self.map_groups[&it.maps] }, &[]);
                pass.set_bind_group(1, &self.draw_group, &[(it.uniform as u64 * DRAW_STRIDE) as u32]);
                if it.pipe.background {
                    pass.draw(0..3, 0..1);
                    continue;
                }
                let g = &self.geoms[&it.geom];
                let mesh = it.mesh.map(|m| &meshes[m]);
                pass.set_vertex_buffer(0, mesh.map_or(&g.vbuf, |m| &m.vertices).slice(..));
                pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                let shared = it.pipe.shape.shared_instance;
                pass.set_vertex_buffer(2, self.inst_buf.slice(if shared { it.first_instance as u64 * std::mem::size_of::<InstanceU>() as u64 } else { 0 }..));
                draw_geometry(pass, g, mesh, it.range, if shared { 0 } else { it.first_instance }, it.instances, it.indirect.as_ref());
            }
        };
        let scene_pass = |encoder: &mut wgpu::CommandEncoder, label: &str, view: &wgpu::TextureView, resolve: &wgpu::TextureView, clear: wgpu::Color, depth_store: wgpu::StoreOp, group: &wgpu::BindGroup, items: &[&Item], hdr: bool, flip: bool| {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some(label),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view,
                    depth_slice: None,
                    resolve_target: Some(resolve),
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(clear), store: wgpu::StoreOp::Discard },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: depth,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: depth_store }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_bind_group(0, group, &[]);
            draw_items(&mut pass, items, hdr, flip);
        };
        let keep = |on: bool| if on { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard };
        let depth_terms = [proj.z_axis.z, proj.w_axis.z, if ortho { 1.0 } else { 0.0 }, FAR];

        // What the mirror sees: everything that doesn't read the scene itself, from the eye's reflection (glass
        // refracting the environment there), then its mips, which a rough surface reads it blurred through.
        if let Some(first) = mirror_plane {
            let m = self.mirror.as_ref().unwrap();
            // A standard mirror in another plane reflects the environment, so it can be in the picture.
            let plain = |it: &&Item| it.mirror.is_none_or(|p| it.mirrored.is_some() && !same_plane(p, first)) && it.uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH | user_programs::USES_MIRROR) == 0;
            let items: Vec<&Item> = opaque.iter().chain(transmissive.iter()).chain(transparent.iter()).filter(plain).collect();
            scene_pass(encoder, "r3d-mirror", &m.msaa, &m.mips[0], wgpu::Color::TRANSPARENT, wgpu::StoreOp::Discard, &mirror_frame_group, &items, true, true);
            self.draw_mips(encoder, m);
        }

        // Transmission pre-pass (renderTransmissionPass): the opaque list into
        // the half-float target, cleared to white at half alpha (three's
        // stand-in for a transparent clear, premultiplied), then its mips. What
        // user shaders read (`scene_color`, `scene_depth`) is the same pass,
        // cleared to nothing unless a material refracts too.
        if has_transmission {
            let t = self.transmission.as_ref().unwrap();
            let clear = if refracts { wgpu::Color { r: 0.5, g: 0.5, b: 0.5, a: 0.5 } } else { wgpu::Color::TRANSPARENT };
            scene_pass(encoder, "r3d-transmission", &t.msaa, &t.mips[0], clear, keep(read_depth), &trans_frame_group, &opaque.iter().collect::<Vec<_>>(), true, false);
            if read_depth {
                self.shared.passes.copy_depth(&self.queue, encoder, depth, &self.depth_copy.as_ref().unwrap().2, depth_terms);
            }
            self.draw_mips(encoder, t);
        }

        // Main pass.
        {
            let items: Vec<&Item> = opaque.iter().chain(transmissive.iter()).chain(transparent.iter()).collect();
            let (view, resolve) = match (&self.hdr, hdr_main) {
                (Some(h), true) => (&h.msaa, &h.views[0]),
                _ => (color, target),
            };
            scene_pass(encoder, "r3d-main", view, resolve, wgpu::Color::TRANSPARENT, keep(post_reads_depth), &frame_group, &items, hdr_main, false);
        }
        if hdr_main {
            if post_reads_depth {
                self.shared.passes.copy_depth(&self.queue, encoder, depth, &self.depth_copy.as_ref().unwrap().2, depth_terms);
            }
            let focus = cam_world.w_axis.truncate().length();
            self.run_post(encoder, target, &PostFrame { width, height, proj, ortho, focus, air, shadow: &shadow_view, sky: &sky_view }, &settings.post, programs);
            for p in &settings.post {
                let PostDesc::Outline { color, thickness } = p else { continue };
                let items: Vec<&Item> = opaque.iter().chain(&transmissive).chain(&transparent).filter(|it| it.solid).collect();
                self.draw_outline(encoder, target, width, height, &frame_group, &items, &meshes, &user_draws, *color, *thickness);
            }
        }

        // Sweep geometry nothing drew this frame (the reconciler's sweep); it
        // stays spare for one frame.
        for g in self.spare.drain(..) {
            g.vbuf.destroy();
            g.cbuf.destroy();
            g.ibuf.destroy();
            g.deform.iter().for_each(DeformSource::destroy);
        }
        let frame_no = self.frame_no;
        let swept: Vec<u64> = self.geoms.iter().filter(|(_, g)| g.used != frame_no).map(|(k, _)| *k).collect();
        for k in swept {
            let g = self.geoms.remove(&k).unwrap();
            self.spare.push(g);
        }
        self.sweep_deformed();
        stats.geometries = self.geoms.len() as u32;
        stats.pipelines = (self.pipelines.len() + self.shadow_pipelines.len()) as u32;
        self.stats = stats;
        self.scene = scene;
    }
}

/// The plane a flat mesh lies in, from its own bounds: across its thinnest side, on the face toward `eye`, as (normal,
/// offset). `None` for a mesh that isn't flat (its thinnest side more than a tenth of the next).
pub fn flat_plane(world: Mat4, bounds: Option<(Vec3, Vec3)>, eye: Vec3) -> Option<[f32; 4]> {
    let (lo, hi) = bounds?;
    let size = (hi - lo).to_array();
    let k = (0..3).min_by(|a, b| size[*a].total_cmp(&size[*b]))?;
    if size[k] > size[(k + 1) % 3].min(size[(k + 2) % 3]) * 0.1 {
        return None;
    }
    let axis = Vec3::AXES[k];
    let normal = (Mat3::from_mat4(world).inverse().transpose() * axis).normalize_or_zero();
    if normal == Vec3::ZERO {
        return None;
    }
    let center = (lo + hi) * 0.5;
    let side = if normal.dot(eye - world.transform_point3(center)) >= 0.0 { 1.0 } else { -1.0 };
    let n = normal * side;
    let p = world.transform_point3(center + axis * (size[k] * 0.5 * side));
    Some([n.x, n.y, n.z, n.dot(p)])
}

/// Whether two (normal, offset) planes are one, either way round.
fn same_plane(a: [f32; 4], b: [f32; 4]) -> bool {
    let close = |s: f32| a.iter().zip(&b).all(|(x, y)| (x - s * y).abs() <= 1e-3);
    close(1.0) || close(-1.0)
}

/// Draws a geometry's range, or the mesh a GPU program filled in its place.
fn draw_geometry(pass: &mut wgpu::RenderPass, g: &GpuGeom, mesh: Option<&GpuMesh>, range: (u32, u32), first: u32, copies: u32, indirect: Option<&wgpu::Buffer>) {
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

impl Shared3D {
    fn pipeline(&self, key: PipeKey, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
        let mut cache = self.pipelines.lock().unwrap();
        cache.entry((key, format)).or_insert_with(|| self.make_pipeline(key, format)).clone()
    }

    fn shadow_pipeline(&self, key: (u8, bool, VertexShape)) -> wgpu::RenderPipeline {
        let mut cache = self.shadow_pipelines.lock().unwrap();
        cache.entry(key).or_insert_with(|| self.make_shadow_pipeline(key.0, key.1, key.2)).clone()
    }

    fn make_pipeline(&self, key: PipeKey, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
        self.make_pipeline_with(key, format, &self.pipe_layout, &self.module, if key.background { "vs_background" } else { "vs_main" }, "fs_main", "REFLECTIONS")
    }

    /// `reflections`: the module's name for `REFLECTIONS`, set from the key.
    fn make_pipeline_with(&self, key: PipeKey, format: wgpu::TextureFormat, layout: &wgpu::PipelineLayout, module: &wgpu::ShaderModule, vs: &str, fs: &str, reflections: &str) -> wgpu::RenderPipeline {
        let layouts = user::vertex_layouts(key.shape);
        let buffers: &[Option<wgpu::VertexBufferLayout>] = if key.background { &[] } else { &layouts };
        self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-mesh"),
            layout: Some(layout),
            vertex: wgpu::VertexState {
                module,
                entry_point: Some(vs),
                compilation_options: Default::default(),
                buffers,
            },
            primitive: wgpu::PrimitiveState {
                topology: if key.lines { wgpu::PrimitiveTopology::LineList } else { wgpu::PrimitiveTopology::TriangleList },
                front_face: if key.cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                cull_mode: match key.cull {
                    1 => Some(wgpu::Face::Back),
                    2 => Some(wgpu::Face::Front),
                    _ => None,
                },
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(key.depth_write),
                // Reversed Z; equal passes, so a depth-only copy of a mesh
                // followed by the mesh itself still draws.
                depth_compare: Some(if key.depth_test { wgpu::CompareFunction::GreaterEqual } else { wgpu::CompareFunction::Always }),
                stencil: Default::default(),
                bias: wgpu::DepthBiasState { constant: key.bias.0, slope_scale: f32::from_bits(key.bias.1), clamp: 0.0 },
            }),
            multisample: wgpu::MultisampleState { count: SAMPLE_COUNT, mask: !0, alpha_to_coverage_enabled: false },
            fragment: Some(wgpu::FragmentState {
                module,
                entry_point: Some(fs),
                compilation_options: wgpu::PipelineCompilationOptions {
                    constants: &[(reflections, if key.reflections { 1.0 } else { 0.0 })],
                    ..Default::default()
                },
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Renderer3D::blend_state(key.blend),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        })
    }

    /// What draws `key` into the object ids: opaque, unsampled.
    fn make_id_pipeline(&self, key: PipeKey, layout: &wgpu::PipelineLayout, module: &wgpu::ShaderModule, vs: &str, fs: &str) -> wgpu::RenderPipeline {
        let layouts = user::vertex_layouts(key.shape);
        self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("r3d-ids"),
            layout: Some(layout),
            vertex: wgpu::VertexState { module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &layouts },
            primitive: wgpu::PrimitiveState {
                front_face: if key.cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                cull_mode: match key.cull {
                    1 => Some(wgpu::Face::Back),
                    2 => Some(wgpu::Face::Front),
                    _ => None,
                },
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                stencil: Default::default(),
                bias: wgpu::DepthBiasState { constant: key.bias.0, slope_scale: f32::from_bits(key.bias.1), clamp: 0.0 },
            }),
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module,
                entry_point: Some(fs),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: wgpu::TextureFormat::R32Float, blend: None, write_mask: wgpu::ColorWrites::ALL })],
            }),
            multiview_mask: None,
            cache: None,
        })
    }

    fn id_pipeline(&self, key: PipeKey) -> wgpu::RenderPipeline {
        let module = self.id_module.get_or_init(|| {
            self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-ids"), source: wgpu::ShaderSource::Wgsl(crate::hooks::identified().into()) })
        });
        self.id_pipelines
            .borrow_mut()
            .entry(PipeKey { blend: 0, depth_write: true, depth_test: true, hdr: false, ..key })
            .or_insert_with(|| self.make_id_pipeline(key, &self.pipe_layout, module, "vs_main", "fs_id"))
            .clone()
    }

    fn make_shadow_pipeline(&self, cull: u8, cw: bool, shape: VertexShape) -> wgpu::RenderPipeline {
        {
            let (stride, position) = shape.gpu.map_or((32, 0), |g| (g.0 as u64, g.1 as u64));
            let geom = [wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x3, offset: position, shader_location: 0 }];
            const INST: [wgpu::VertexAttribute; 4] =
                wgpu::vertex_attr_array![4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4];
            self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("r3d-shadow"),
                layout: Some(&self.shadow_pipe_layout),
                vertex: wgpu::VertexState {
                    module: &self.shadow_module,
                    entry_point: Some("vs_shadow"),
                    compilation_options: Default::default(),
                    buffers: &[
                        Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Vertex, attributes: &geom }),
                        Some(wgpu::VertexBufferLayout {
                            array_stride: if shape.shared_instance { 0 } else { std::mem::size_of::<InstanceU>() as u64 },
                            step_mode: wgpu::VertexStepMode::Instance,
                            attributes: &INST,
                        }),
                    ],
                },
                primitive: wgpu::PrimitiveState {
                    front_face: if cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                    cull_mode: match cull {
                        1 => Some(wgpu::Face::Back),
                        2 => Some(wgpu::Face::Front),
                        _ => None,
                    },
                    ..Default::default()
                },
                depth_stencil: Some(wgpu::DepthStencilState {
                    format: DEPTH_FORMAT,
                    depth_write_enabled: Some(true),
                    depth_compare: Some(wgpu::CompareFunction::LessEqual),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                fragment: None,
                multiview_mask: None,
                cache: None,
            })
        }
    }

}

/// RGBA8 rows at half the size, each texel the rounded mean of four; an odd
/// last row or column is left out, as a box filter does.
fn halved(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
    let mut out = vec![0u8; nw * nh * 4];
    let across = if w > 1 { 4 } else { 0 };
    for (y, row) in out.chunks_exact_mut(nw * 4).enumerate() {
        let a = &src[y * 2 * w * 4..][..w * 4];
        let b = &src[(y * 2 + 1).min(h - 1) * w * 4..][..w * 4];
        for (x, texel) in row.chunks_exact_mut(4).enumerate() {
            let i = x * 8;
            for (c, v) in texel.iter_mut().enumerate() {
                let (l, r) = (i + c, i + c + across);
                *v = ((a[l] as u16 + a[r] as u16 + b[l] as u16 + b[r] as u16 + 2) / 4) as u8;
            }
        }
    }
    out
}

/// Creates an RGBA8 texture from straight-alpha rows, with a box-filtered mip
/// chain when `mips` (in linear light when `srgb`, like WebGL's
/// `generateMipmap` on an sRGB texture).
fn upload_rgba(device: &wgpu::Device, queue: &wgpu::Queue, rgba: &[u8], w: u32, h: u32, srgb: bool, mips: bool) -> wgpu::TextureView {
    let (w, h) = (w.max(1), h.max(1));
    let levels = if mips { 32 - w.max(h).leading_zeros() } else { 1 };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("r3d-texture"),
        size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: levels,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: if srgb { wgpu::TextureFormat::Rgba8UnormSrgb } else { wgpu::TextureFormat::Rgba8Unorm },
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let linear: [f32; 256] = std::array::from_fn(|c| srgb_to_linear(c as f32 / 255.0));
    let to_lin = |c: u8| linear[c as usize];
    let to_byte = |v: f32| {
        let v = v.clamp(0.0, 1.0);
        let e = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (e * 255.0 + 0.5) as u8
    };
    let mut level: Vec<u8> = rgba[..(w * h * 4) as usize].to_vec();
    let (mut lw, mut lh) = (w, h);
    for mip in 0..levels {
        queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: mip, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            &level,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(lw * 4), rows_per_image: Some(lh) },
            wgpu::Extent3d { width: lw, height: lh, depth_or_array_layers: 1 },
        );
        if mip + 1 == levels {
            break;
        }
        let (nw, nh) = ((lw / 2).max(1), (lh / 2).max(1));
        if !srgb {
            level = halved(&level, lw as usize, lh as usize);
            lw = nw;
            lh = nh;
            continue;
        }
        let mut next = vec![0u8; (nw * nh * 4) as usize];
        for y in 0..nh {
            for x in 0..nw {
                let mut acc = [0f32; 4];
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let sx = (x * 2 + dx).min(lw - 1);
                    let sy = (y * 2 + dy).min(lh - 1);
                    let i = ((sy * lw + sx) * 4) as usize;
                    for c in 0..3 {
                        acc[c] += to_lin(level[i + c]);
                    }
                    acc[3] += level[i + 3] as f32 / 255.0;
                }
                let o = ((y * nw + x) * 4) as usize;
                for c in 0..3 {
                    next[o + c] = to_byte(acc[c] / 4.0);
                }
                next[o + 3] = ((acc[3] / 4.0).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            }
        }
        level = next;
        lw = nw;
        lh = nh;
    }
    tex.create_view(&Default::default())
}

#[cfg(test)]
mod tests {
    use super::halved;

    #[test]
    fn halves_a_picture_to_the_mean_of_each_four_texels() {
        let texel = |v: u8| [v, v, 0, 255];
        let src: Vec<u8> = [0, 1, 9, 2, 1, 9, 9, 9, 9].iter().flat_map(|&v| texel(v)).collect();
        assert_eq!(halved(&src, 3, 3), [1, 1, 0, 255]);
        assert_eq!(halved(&src[..24], 1, 6).len(), 12);
        assert_eq!(halved(&src[..8], 2, 1), [1, 1, 0, 255]);
        assert_eq!(halved(&src[..8], 1, 2), [1, 1, 0, 255]);
    }
}
