//! The decoded scene: a flat list of draws with world matrices, lights,
//! camera and settings, decoded from the word stream `web/src/r3d/encode.ts`
//! writes (format in docs-3d-renderer.md). Hierarchy is resolved here, with
//! three.js's `Object3D` rules (`applyTransform`, `lookAt`, Euler orders,
//! inherited visibility), so the GPU side never sees a tree.

use crate::gather::Gather;
use crate::geometry::Group;
use crate::lines::{Cap, Join, LineDesc};
use crate::programs::KIND_SCENE;
pub use crate::material::*;
use std::sync::Arc;

use glam::{Mat3, Mat4, Quat, Vec3, Vec4};
use ms_model::math::Affine;
use ms_model::shapes::{Bevel, Outline, Shape, Turn};

mod turn;
mod read;

use turn::{Turning, turned, rotation_of};
pub(crate) use turn::linear_rgb;
pub(crate) use read::{Reader, or, read_shader, COLORED, read_looks, decode_geometry};
pub use turn::{srgb_to_linear, euler_quat, look_rotation, rectangle_share};
pub use read::decode;

pub const MAGIC: u32 = 0x5233_4431; // "R3D1"
pub const VERSION: u32 = 45;

/// No program, or no resource.
pub const NONE: u32 = u32::MAX;

// ─── Descriptors ─────────────────────────────────────────────────────────────

/// A plain shape, which the renderer makes itself. Anything cut, joined or worked on comes as a buffer.
#[derive(Clone, Debug, PartialEq)]
pub struct ShapeDesc {
    pub shape: Shape,
    /// Where it lies in the geometry's own space.
    pub place: Option<Affine>,
    /// The part its surface belongs to, and those of single faces, by number in `ms_model::shapes::FACES`. A face
    /// neither names goes by its own name.
    pub part: String,
    pub faces: Vec<(u32, String)>,
    /// As it came in the stream: what it is known by.
    pub words: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum GeometryDesc {
    Shape(Box<ShapeDesc>),
    /// The box a volume is marched in, by its whole size.
    Volume(Vec3),
    Buffer(BufferDesc),
    /// `EdgesGeometry(source, threshold degrees)`.
    Edges { source: Box<GeometryDesc>, threshold: f32 },
    /// `WireframeGeometry(source)`.
    Wireframe { source: Box<GeometryDesc> },
    /// A line along the points of another.
    Line { source: Box<GeometryDesc>, line: LineDesc },
    /// The unit quad three's `Sprite` shares.
    SpriteQuad,
    /// The buffer def `of` with its vertices elsewhere (v35), which the renderer puts together (`Renderer3D::take_defs`).
    Moved { of: u32, positions: Vec<f32>, normals: Option<Vec<f32>> },
    /// A geometry def the renderer keeps across frames (v3), by id.
    Ref(u32),
    /// A buffer a GPU program fills (v5), drawn as it lies, and the box its author says it stays in (v14).
    Gpu { vertices: ResourceRef, indices: Option<ResourceRef>, count: u32, bounds: Option<(Vec3, Vec3)> },
    /// A type this renderer doesn't build yet (drawn as nothing).
    Unsupported(u32),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct BufferDesc {
    pub positions: Vec<f32>,
    pub normals: Option<Vec<f32>>,
    pub uvs: Option<Vec<f32>>,
    /// Where the pictures that say so lie instead ([`crate::material::MapDesc::second`]).
    pub seconds: Option<Vec<f32>>,
    pub colors: Option<Vec<f32>>,
    pub indices: Option<Vec<u32>>,
    /// Which indices are which named part.
    pub parts: Vec<Group>,
    pub compute_normals: bool,
    /// A skinned geometry's: four joints a vertex, as two words, and their weights.
    pub joints: Vec<u32>,
    pub weights: Vec<f32>,
    pub morphs: Vec<MorphDesc>,
    /// It is of a kind that never changes: a model file's or a solid's.
    pub stays: bool,
    /// Its clusters came with it, in its model file.
    pub prepared: bool,
}

/// What a morph target adds, empty where it adds nothing.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MorphDesc {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
}

/// How a draw's vertices are moved before it is drawn.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DeformDesc {
    /// Three rows a joint.
    pub joints: Vec<f32>,
    /// A weight a morph target.
    pub weights: Vec<f32>,
    /// The box the moved vertices fill.
    pub bounds: Option<(Vec3, Vec3)>,
}

/// A buffer or grid of a GPU program in the same stream: (program slot, resource).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ResourceRef {
    pub program: u32,
    pub resource: u32,
}

/// A texture a shader names: a map, or what a GPU program writes.
#[derive(Clone, Debug, PartialEq)]
pub enum TextureUse {
    None,
    Map(MapDesc),
    Gpu { at: ResourceRef, sampler: u8 },
}

/// A user shader as one draw uses it: the program, and what it is given.
#[derive(Clone, Debug, PartialEq)]
pub struct ShaderUse {
    /// `NONE` while it doesn't compile: then it draws nothing.
    pub program: u32,
    pub time: f32,
    /// `Params`, packed.
    pub params: Vec<u32>,
    pub textures: Vec<TextureUse>,
    pub buffers: Vec<Option<ResourceRef>>,
}

impl ShaderUse {
    /// With its clock before its values, for a script that isn't the draw's own (`programs::uses_at_once`).
    pub(crate) fn timed(mut self) -> ShaderUse {
        self.params.splice(0..0, [self.time.to_bits(), 0, 0, 0]);
        self
    }
}

/// An environment, and how it is seen.
#[derive(Clone, Debug, PartialEq)]
pub struct EnvDesc {
    pub source: EnvSource,
    pub intensity: f32,
    /// Its share of the light, less than one only beside another.
    pub weight: f32,
    pub rotation: Mat3,
    /// How much of its shadow a studio's main panel casts, 0..1.
    pub shadow: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum EnvSource {
    /// The photo studio, painted from its panels.
    Studio(StudioDesc),
    /// The id of a panorama the host uploads.
    Image(u32),
    Shader(ShaderUse),
}

/// Rectangles of light around a subject at the origin, in linear radiance; a later one hides those before it.
#[derive(Clone, Debug, PartialEq)]
pub struct StudioDesc {
    pub floor: Vec3,
    pub backdrop: Vec3,
    pub panels: Vec<PanelDesc>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PanelDesc {
    /// Its centre. It faces the origin.
    pub position: Vec3,
    pub width: f32,
    pub height: f32,
    /// How much of it fades out toward its edge, 0..1.
    pub softness: f32,
    pub color: Vec3,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SurfaceDesc {
    pub shader: ShaderUse,
    pub mirror: bool,
    /// How far the vertex function may move a point.
    pub reach: f32,
    /// A volume's march (0 for a surface).
    pub steps: u32,
    pub volume: bool,
}

/// What of the light from all around stands in its own way, and what comes back off it instead.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IndirectDesc {
    /// How far off things are looked for, and how much of the renderer's own reach comes on top.
    pub reach: f32,
    pub own_reach: f32,
    pub strength: f32,
    /// How much of the light that falls on them comes back, 0 for none.
    pub bounce: f32,
    /// Found by rays through the whole scene, however far off, and not in what the picture shows of it.
    pub rays: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum PostDesc {
    Shader(ShaderUse),
    Bloom { threshold: f32, strength: f32, radius: f32 },
    /// Screen-space reflections, shaded with the surfaces: `reach` and `thickness` NaN for the renderer's own.
    Ssr { strength: f32, reach: f32, thickness: f32, rays: bool },
    Outline(OutlineDesc),
}

/// Lines where an object ends, and at the folds within one: the colour as the screen shows it, and the width in pixels, 0 for none.
#[derive(Clone, Debug, PartialEq)]
pub struct OutlineDesc {
    pub edge: (Vec4, f32),
    pub crease: (Vec4, f32),
    /// The ops it is of, in order.
    pub only: Option<Arc<Vec<u32>>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AirDesc {
    pub shader: ShaderUse,
    pub steps: u32,
    /// NaN for as far as the scene goes.
    pub reach: f32,
}

/// What a kernel input of a pass is bound to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PassInput {
    /// A buffer or grid of this program, by place.
    Own(u32),
    /// A texture or buffer from outside, by place in the program's own lists.
    Texture(u32),
    Buffer(u32),
    /// One of its surfaces, by place (v42).
    Surface(u32),
}

/// A surface a program's kernels ask about (v42).
#[derive(Clone, Debug, PartialEq)]
pub struct SurfaceUse {
    /// Which of [`Scene::surfaces`]; `None` for one that isn't there.
    pub id: Option<u32>,
    /// Three rows that take its own space to the program's: one place, or one per step. All 0 where it isn't there.
    pub places: Vec<[u32; 12]>,
}

impl SurfaceUse {
    /// Where it was at step `k`; the last there is for any after.
    pub(crate) fn place(&self, k: u32) -> [u32; 12] {
        self.places.get(k as usize).or(self.places.last()).copied().unwrap_or_default()
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Over {
    Resource(u32),
    Groups([u32; 3]),
}

#[derive(Clone, Debug, PartialEq)]
pub struct PassDesc {
    /// The shader's kind (`KIND_TEXEL`, `KIND_ELEMENT`, `KIND_KERNEL`, `KIND_DRAW`), or `KIND_SCENE`, which has none.
    pub kind: u32,
    pub program: u32,
    pub over: Over,
    pub repeat: u32,
    /// `Params`, packed: one row, or one per step.
    pub params: Vec<Vec<u32>>,
    pub inputs: Vec<PassInput>,
    /// A raw draw: vertices, blend, its targets (grids), cleared or kept.
    pub draw: Option<PassDraw>,
    /// The scene's own objects, drawn into the grid it is `over` (v36).
    pub scene: Option<Box<SceneUse>>,
}

/// What of a scene a pass draws.
#[derive(Clone, Debug)]
pub struct SceneUse {
    /// The ops that draw what it shows; `None` for all of them.
    pub ops: Option<Vec<u32>>,
    /// What its meshes are made of there, in place of what they are.
    pub material: Option<Arc<MaterialDesc>>,
}

impl PartialEq for SceneUse {
    fn eq(&self, other: &SceneUse) -> bool {
        self.ops == other.ops && self.material.as_ref().map(|m| m.told) == other.material.as_ref().map(|m| m.told)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PassDraw {
    pub count: u32,
    pub instances: u32,
    /// 0 none, 1 alpha, 2 additive, 3 multiply, 4 subtractive.
    pub blend: u32,
    /// 0 triangles, 1 points, 2 lines, 3 triangle strip, 4 line strip.
    pub topology: u32,
    pub clear: bool,
    pub targets: Vec<u32>,
    pub indirect: Option<u32>,
    /// Tests and writes a depth buffer the targets' size, cleared first.
    pub depth: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ResourceDesc {
    Buffer { count: u32, init: Vec<u32> },
    /// A `size` of 0 by 0 is the picture's.
    Grid { size: [u32; 3], three_d: bool, format: u32 },
}

/// A GPU program: the resources it keeps and the passes that fill them (v5).
#[derive(Clone, Debug, PartialEq)]
pub struct GpuProgramDesc {
    /// Stable while the program's structure is.
    pub slot: u32,
    pub resources: Vec<ResourceDesc>,
    pub textures: Vec<TextureUse>,
    pub buffers: Vec<Option<ResourceRef>>,
    pub surfaces: Vec<SurfaceUse>,
    pub init: Vec<PassDesc>,
    pub passes: Vec<PassDesc>,
    pub time: f32,
    /// Seconds a step, 0 for a program that only depends on its time.
    pub step: f32,
    /// Steps between checkpoints.
    pub checkpoint: u32,
    pub target: u32,
    pub seed: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DrawKind {
    Mesh,
    Points,
    /// One whose width is in pixels: any other is a mesh.
    Line,
    Sprite,
    /// Copies placed by the material's vertex function (v5).
    Particles,
    /// A box a volume material marches through (v5).
    Volume,
}

/// How many copies, in what order, and how they meet the scene.
#[derive(Clone, Debug, PartialEq)]
pub struct ParticlesDesc {
    pub count: u32,
    pub sort: bool,
    pub soft: f32,
    /// The buffer whose `position` sorting reads.
    pub from: Option<ResourceRef>,
    /// Draw arguments from a buffer, in place of `count`.
    pub indirect: Option<ResourceRef>,
}

#[derive(Clone, Debug)]
pub struct Draw {
    pub kind: DrawKind,
    /// Which of `MotionDesc::moves` it moves by, from 1; 0 stands still.
    pub motion: u32,
    pub geometry: GeometryDesc,
    /// The mesh's own, then one for each of `parts`.
    pub materials: Vec<Arc<MaterialDesc>>,
    /// The named parts of the geometry with a material of their own.
    pub parts: Vec<String>,
    pub world: Mat4,
    /// How many metres a unit of the geometry's own space is along each axis, by the file it came from: a scene's scale
    /// is its author's, and isn't in it.
    pub unit: Vec3,
    /// Per-instance local matrices (an `InstancedMesh`), or empty.
    pub instances: Vec<Mat4>,
    /// Per-instance linear colours.
    pub instance_colors: Vec<Vec3>,
    /// The list its copies are in, in place of the two above, where the renderer keeps it (v27).
    pub list: Option<u32>,
    /// Where its `instances` were draws of their own (`gather.rs`), each a body by itself: the op and the order of each.
    pub members: Vec<(u32, u32)>,
    pub cast_shadow: Casts,
    pub receive_shadow: bool,
    pub render_order: f32,
    /// Index in recording order (three's object id tiebreak).
    pub order: u32,
    /// Which op of the stream drew it, and which of that op's materials is its first.
    pub made: (u32, u32),
    pub particles: Option<ParticlesDesc>,
    /// A volume's box.
    pub size: Vec3,
    /// Draw arguments from a buffer, in place of the geometry's count.
    pub indirect: Option<ResourceRef>,
    pub deform: Option<DeformDesc>,
    /// The first draw of the model this is a part of: an outline goes around it whole.
    pub model: Option<u32>,
    /// It is drawn once for each copy of a set.
    pub copies: Option<CopiesDesc>,
    /// It is not in the picture, though its shadow may be: a pass draws others (`renderer/aside.rs`).
    pub unseen: bool,
}

impl Draw {
    /// Whether its heights move its vertices, for which it is cut up finer. A body that moves keeps those it was weighted by.
    pub fn pushed(&self) -> bool {
        self.deform.is_none() && self.materials.iter().any(|m| m.moves(false))
    }
}

/// A list of copies as an author gives it: where each stands, and its linear colour where they have one.
#[derive(Clone, Debug, Default)]
pub struct ListDesc {
    pub places: Places,
    pub colors: Vec<Vec3>,
}

impl ListDesc {
    /// Puts copy `from[k]` at `k`.
    pub fn arrange(&mut self, from: &[u32]) {
        fn by<T: Copy>(all: &[T], from: &[u32], each: usize) -> Vec<T> {
            from.iter().flat_map(|f| &all[*f as usize * each..][..each]).copied().collect()
        }
        if !self.colors.is_empty() {
            self.colors.resize(from.len(), Vec3::ONE);
            self.colors = by(&self.colors, from, 1);
        }
        match &mut self.places {
            Places::Each(all) => *all = by(all, from, 1),
            Places::Flat { at, turns, scales } => {
                for all in [at, turns, scales] {
                    *all = by(all, from, all.len() / from.len());
                }
            }
        }
    }
}

/// Where the copies of a list stand.
#[derive(Clone, Debug)]
pub enum Places {
    Each(Vec<Mat4>),
    /// As flat numbers (v35): three a copy, but for `scales`, which are none, one or three. No `turns` is none turned; they are degrees about x, y and z.
    Flat { at: Vec<f32>, turns: Vec<f32>, scales: Vec<f32> },
}

impl Default for Places {
    fn default() -> Self {
        Places::Each(Vec::new())
    }
}

impl Places {
    pub fn len(&self) -> usize {
        match self {
            Places::Each(all) => all.len(),
            Places::Flat { at, .. } => at.len() / 3,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The copies, those near each other close together.
    pub fn by_place(&self) -> Vec<u32> {
        let at = |k: usize| match self {
            Places::Each(all) => all[k].w_axis.truncate(),
            Places::Flat { at, .. } => Vec3::new(at[k * 3], at[k * 3 + 1], at[k * 3 + 2]),
        };
        let (lo, hi) = (0..self.len()).map(at).filter(|p| p.is_finite()).fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), p| (lo.min(p), hi.max(p)));
        let fine = 1023.0 / (hi - lo).max_element().max(1e-9);
        // Every third bit of a number is one way's (a Z-order curve).
        let spread = |v: u32| [(16, 0x30000ff), (8, 0x300f00f), (4, 0x30c30c3), (2, 0x9249249)].iter().fold(v, |v, (by, keep)| (v | v << by) & keep);
        let mut all: Vec<u64> = (0..self.len())
            .map(|k| {
                let cell = ((at(k) - lo) * fine).as_uvec3();
                let along = spread(cell.x) | spread(cell.y) << 1 | spread(cell.z) << 2;
                (along as u64) << 32 | k as u64
            })
            .collect();
        all.sort_unstable();
        all.into_iter().map(|k| k as u32).collect()
    }

    /// Every copy's place in `world`.
    pub fn within(&self, world: Mat4) -> Vec<Mat4> {
        let moved = world != Mat4::IDENTITY;
        match self {
            Places::Each(all) if !moved => all.clone(),
            Places::Each(all) => all.iter().map(|at| world * *at).collect(),
            Places::Flat { at, turns, scales } => {
                let three = |of: &[f32], k: usize| Vec3::new(of[k * 3], of[k * 3 + 1], of[k * 3 + 2]);
                let mut turning = Turning::default();
                (0..self.len())
                    .map(|k| {
                        let scale = match scales.len() {
                            0 => Vec3::ONE,
                            n if n == at.len() => three(scales, k),
                            _ => Vec3::splat(scales[k]),
                        };
                        let turn = if turns.is_empty() { Quat::IDENTITY } else { turning.by(three(turns, k)) };
                        let own = Mat4::from_scale_rotation_translation(scale, turn, three(at, k));
                        if moved { world * own } else { own }
                    })
                    .collect()
            }
        }
    }
}

/// Scattered copies: twelve numbers each (position, size, a quaternion, a linear colour, a rank from 0 to 1), those that
/// stand together one after another and by rank.
#[derive(Clone, Debug, Default)]
pub struct CopySetDesc {
    pub data: Vec<f32>,
    pub cells: Vec<CopyCell>,
    /// The box around them all as they stand, where the cells' have room to spare.
    pub bounds: (Vec3, Vec3),
}

/// Copies of a set that stand together, and the box they are inside, each whole.
#[derive(Clone, Copy, Debug)]
pub struct CopyCell {
    pub first: u32,
    pub count: u32,
    pub lo: Vec3,
    pub hi: Vec3,
}

/// How a draw's copies stand (`web/src/r3d/scatter.ts`). Lengths are in its set's space, those of the mesh in the mesh's own.
#[derive(Clone, Debug)]
pub struct CopiesDesc {
    pub set: u32,
    /// How far this mesh is off the one it stands for, 0 for that one; and the next simpler one, 0 where there is none.
    pub error: f32,
    pub simpler: f32,
    /// The mesh's lowest point, which goes on the surface, and how high it reaches over that.
    pub base: f32,
    pub height: f32,
    /// The same height, and the width of the finest thing in it, at the copies' mean size.
    pub high: f32,
    pub fine: f32,
    /// Far taller than its finest part is wide: only wider where few of many are left.
    pub tall: bool,
    /// Of a tuft of grass, how wide a blade is at its foot against how high the tuft is; 0 for anything else.
    pub blades: f32,
    /// How far they have all grown, 0 to 1.
    pub grow: f32,
    pub wind: WindDesc,
}

/// Wind over copies: the way it blows (degrees around y, from +x to -z), how far it bends them (0 to 1), how fast its gusts
/// go and how long they are, and the time.
#[derive(Clone, Copy, Debug)]
pub struct WindDesc {
    pub way: f32,
    pub strength: f32,
    pub speed: f32,
    pub gust: f32,
    pub time: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LightKind {
    Ambient,
    Hemisphere,
    Directional,
    Point,
    Spot,
    Area,
    /// A panel of a photo studio as what it would be alone: light the environment has already, that a shadow takes away.
    Studio,
}

#[derive(Clone, Debug)]
pub struct Light {
    pub kind: LightKind,
    /// Linear. A lamp's or a spot's is its light on what faces it from one unit away, a sun's, a sky's and an even light's
    /// that on anything, all times π (what a white surface sends back is a π-th of it); a rectangle's is its radiance.
    pub color: Vec3,
    /// How far off a lamp or a spot is as strong as it says, squared; what a rectangle's radiance is that much more by.
    pub measured: f32,
    pub ground: Vec3,
    pub position: Vec3,
    pub target: Vec3,
    pub distance: f32,
    pub angle: f32,
    pub penumbra: f32,
    pub shadow: Casts,
    /// How wide it is: a sun's angle in degrees, any other's in the scene's units.
    pub size: f32,
    /// Area light: half extents along the light's world X and Y (three's
    /// `halfWidth`/`halfHeight`, rotation only).
    pub half_width: Vec3,
    pub half_height: Vec3,
    /// An author's `fn light`, and `fn shadow` of its shadow.
    pub script: Option<ShaderUse>,
    pub shade: Option<ShaderUse>,
    /// How much of the light that was written this is.
    pub share: f32,
    /// The ops it lights, sorted, or everything.
    pub only: Option<Arc<Vec<u32>>>,
}

impl Light {
    /// Whether it lights what the op at `op` draws.
    pub fn lights(&self, op: u32) -> bool {
        self.only.as_ref().is_none_or(|only| only.binary_search(&op).is_ok())
    }

    /// The sun of a sky, `color` its light on a surface that faces it.
    fn sky_sun(direction: Vec3, color: Vec3) -> Light {
        Light {
            kind: LightKind::Directional,
            color,
            ground: Vec3::ZERO,
            position: direction,
            target: Vec3::ZERO,
            distance: 0.0,
            measured: 1.0,
            angle: 0.0,
            penumbra: 0.0,
            shadow: Casts::Default,
            size: 0.53,
            half_width: Vec3::ZERO,
            half_height: Vec3::ZERO,
            script: None,
            shade: None,
            share: 1.0,
            only: None,
        }
    }
}

/// Whether a light or a mesh casts a shadow, and who says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Casts {
    No,
    /// Nobody said: a sky's sun, and most meshes.
    Default,
    Asked,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CameraKind {
    Perspective,
    Orthographic,
}

#[derive(Clone, Debug)]
pub struct CameraDesc {
    pub kind: CameraKind,
    pub world: Mat4,
    /// In degrees, over the focal length where it isn't NaN.
    pub fov: f32,
    /// Millimetres, as the sensor's width.
    pub lens: f32,
    pub sensor: f32,
    /// 0 for a pinhole.
    pub f_stop: f32,
    pub focus: Focus,
    pub frustum_height: f32,
    pub near: f32,
    pub far: f32,
    pub distance: f32,
}

/// What a lens is focused on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Focus {
    At(f32),
    On(Vec3),
}

impl CameraDesc {
    /// The height of the part of the sensor a picture `aspect` times as wide as high is on, in millimetres: core's
    /// `sensorHeight3D`.
    pub fn sensor_height(&self, aspect: f32) -> f32 {
        let (long, short) = (self.sensor, self.sensor * 2.0 / 3.0);
        let (w, h) = if aspect >= 1.0 { (long, short) } else { (short, long) };
        h.min(w / aspect)
    }

    /// The vertical field of view over such a picture, in radians.
    pub fn fov(&self, aspect: f32) -> f32 {
        if self.fov.is_nan() { 2.0 * (self.sensor_height(aspect) * 0.5 / self.lens).atan() } else { self.fov.to_radians() }
    }

    /// How far a point's blur reaches on the picture, as a share of its height, for each `|d - focus| / d`: half the
    /// circle of confusion of a thin lens, `f/N · f/(s - f)`, over the sensor's height. `None` where all is sharp.
    pub fn blur(&self, aspect: f32, focus: f32) -> Option<f32> {
        if self.kind != CameraKind::Perspective || !(self.f_stop > 0.0) || !(focus > 0.0) {
            return None;
        }
        let height = self.sensor_height(aspect) / 1000.0;
        let f = height * 0.5 / (self.fov(aspect) * 0.5).tan();
        // Nearer than twice its focal length a lens needs a bellows.
        Some(f / self.f_stop * f / (focus - f).max(f) / height * 0.5)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToneMapping {
    None = 0,
    Linear = 1,
    Reinhard = 2,
    Cineon = 3,
    Aces = 4,
    AgX = 5,
    Neutral = 6,
}

#[derive(Clone, Debug)]
pub struct Settings {
    /// How many drawn pixels one of the picture's is wide: what scripts and lines count in.
    pub pixel: f32,
    /// A pixel shows one place of the scene: none of its samples are mixed.
    pub single: bool,
    pub tone: ToneMapping,
    /// An author's curve in its place, wherever its program is there.
    pub toned: Option<ShaderUse>,
    pub exposure: f32,
    pub shadows: bool,
    pub shadow_map_size: u32,
    /// 0 none, 1 linear, 2 exp2.
    pub fog: u32,
    pub fog_color: Vec3,
    pub fog_near: f32,
    pub fog_far: f32,
    pub fog_density: f32,
    /// What lights the scene from all around (v9): two while one gives way to another.
    pub environments: Vec<EnvDesc>,
    pub env_background: bool,
    /// Blurs the background only, 0..1.
    pub env_blur: f32,
    /// Something invisible to stand on that shows the shadows on it: how high, or NaN for under all there is.
    pub ground: Option<f32>,
    pub indirect: Option<IndirectDesc>,
    /// Volumetric fog (v5).
    pub air: Option<AirDesc>,
    pub post: Vec<PostDesc>,
    /// A preview's `rays`: larger spots of light, and one ray a pixel.
    pub fewer_rays: bool,
    /// The plain colour the host paints under the scene, encoded: glass looks through to it, edges are mixed with it.
    pub under: Option<Vec4>,
}

impl Settings {
    /// The light that bounces is found by rays.
    pub fn lit_by_rays(&self) -> bool {
        self.indirect.as_ref().is_some_and(|i| i.rays && i.strength > 0.0)
    }

    /// How deep in the picture fog hides all light and shade: infinite where it never does, or something else than the surfaces there
    /// shows them.
    pub fn fogged_past(&self) -> f32 {
        let told = self.air.is_some() || self.indirect.is_some() || self.ground.is_some() || self.post.iter().any(|p| matches!(p, PostDesc::Shader(_)));
        match self.fog {
            1 if !told && self.fog_far > self.fog_near => self.fog_far.max(0.0),
            _ => f32::INFINITY,
        }
    }

    /// Fog ends in the very colour that is under the scene: what it hides all of is as good as not there.
    pub fn fades_away(&self) -> bool {
        self.post.is_empty() && !self.env_background && self.under.is_some_and(|u| u.w == 1.0 && u.truncate() == self.fog_color)
    }

    /// So are reflections, looked for as far as this.
    pub fn mirrored_by_rays(&self) -> Option<f32> {
        self.post.iter().find_map(|p| match p {
            PostDesc::Ssr { rays: true, strength, reach, .. } if *strength > 0.0 => Some(if reach.is_nan() { 1e9 } else { *reach }),
            _ => None,
        })
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            pixel: 1.0,
            single: false,
            tone: ToneMapping::Neutral,
            toned: None,
            exposure: 1.0,
            shadows: false,
            shadow_map_size: 2048,
            fog: 0,
            fog_color: Vec3::ZERO,
            fog_near: 1.0,
            fog_far: 1000.0,
            fog_density: 0.0,
            environments: Vec::new(),
            env_background: false,
            env_blur: 0.0,
            ground: None,
            indirect: None,
            air: None,
            post: Vec::new(),
            fewer_rays: false,
            under: None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Scene {
    pub draws: Vec<Draw>,
    pub lights: Vec<Light>,
    pub camera: Option<CameraDesc>,
    /// What a motion blur goes by (v28).
    pub motion: Option<MotionDesc>,
    /// The shot's own camera, and its picture's width over its height, where `camera` is another view of it: shadows are
    /// made for the shot.
    pub shot: Option<(CameraDesc, f32)>,
    pub settings: Settings,
    /// Op kinds recorded but not drawn (models, unsupported geometry), for
    /// the page's coverage readout.
    pub skipped: Vec<&'static str>,
    /// Geometry defs this frame introduces (id, geometry), and every def id the
    /// stream refers to (hidden draws included): what the renderer keeps.
    pub geometry_defs: Vec<(u32, GeometryDesc)>,
    pub geometry_refs: Vec<u32>,
    /// The same for sets of copies (v18).
    pub copy_sets: Vec<(u32, CopySetDesc)>,
    pub copy_refs: Vec<u32>,
    /// And for lists of copies (v27).
    pub lists: Vec<(u32, ListDesc)>,
    pub list_refs: Vec<u32>,
    /// The ops of lines that are no node's, a floor grid's: there is nothing of them to pick.
    pub scenery: Vec<u32>,
    /// Textures the host will not draw with again.
    pub dropped_textures: Vec<u32>,
    /// What the scene's GPU programs keep (v5).
    pub programs: Vec<GpuProgramDesc>,
    /// Surfaces its programs ask about that the renderer hasn't got yet (v42): four words for each corner of each triangle, its place and its normal.
    pub surfaces: Vec<(u32, Vec<u32>)>,
}

/// How a scene is smeared by its movement since the frame before.
#[derive(Clone, Debug, Default)]
pub struct MotionDesc {
    pub blur: MotionBlur,
    /// Where the camera stood; `None` where there was none.
    pub camera: Option<CameraDesc>,
    /// What moved by itself, or is smeared otherwise than the scene, by `Draw::motion` less one.
    pub moves: Vec<Movement>,
    /// The host's picture for what moves, where it goes apart (`Renderer3D::render_apart`).
    pub ghosts: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Movement {
    /// From where it is in the world to where it was.
    pub back: Mat4,
    pub blur: MotionBlur,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct MotionBlur {
    /// How much of a frame's movement it smears across.
    pub amount: f32,
    /// How much of that goes across the picture, and up it.
    pub x: f32,
    pub y: f32,
    /// -1 behind what moves, 0 about it, 1 ahead of it.
    pub phase: f32,
}

// ─── three.js math ───────────────────────────────────────────────────────────

// ─── Decoder ─────────────────────────────────────────────────────────────────
