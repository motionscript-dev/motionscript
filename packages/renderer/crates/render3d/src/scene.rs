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

pub const MAGIC: u32 = 0x5233_4431; // "R3D1"
pub const VERSION: u32 = 44;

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
    pub material: Option<MaterialDesc>,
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
    pub materials: Vec<MaterialDesc>,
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

pub fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

pub(crate) fn linear_rgb(c: Vec4) -> Vec3 {
    Vec3::new(srgb_to_linear(c.x), srgb_to_linear(c.y), srgb_to_linear(c.z))
}

/// three's `Quaternion.setFromEuler`: order "ABC" composes qA·qB·qC.
/// `turned` for many one after another: most of a crowd is turned alike about one axis or two, and those are worked out once.
#[derive(Default)]
struct Turning {
    by: Vec3,
    x: Quat,
    y: Quat,
    xy: Quat,
    z: Quat,
}

impl Turning {
    fn by(&mut self, by: Vec3) -> Quat {
        let d = std::f32::consts::PI / 180.0;
        let (x, y) = (by.x != self.by.x, by.y != self.by.y);
        if x {
            self.x = Quat::from_rotation_x(by.x * d);
        }
        if y {
            self.y = Quat::from_rotation_y(by.y * d);
        }
        if x || y {
            self.xy = self.x * self.y;
        }
        if by.z != self.by.z {
            self.z = Quat::from_rotation_z(by.z * d);
        }
        self.by = by;
        self.xy * self.z
    }
}

/// By degrees about x, y and z.
fn turned(by: Vec3, order: u32) -> Quat {
    let d = std::f32::consts::PI / 180.0;
    euler_quat(by.x * d, by.y * d, by.z * d, order)
}

pub fn euler_quat(x: f32, y: f32, z: f32, order: u32) -> Quat {
    let (qx, qy, qz) = (Quat::from_rotation_x(x), Quat::from_rotation_y(y), Quat::from_rotation_z(z));
    match order {
        1 => qy * qx * qz, // YXZ
        2 => qz * qx * qy, // ZXY
        3 => qz * qy * qx, // ZYX
        4 => qy * qz * qx, // YZX
        5 => qx * qz * qy, // XZY
        _ => qx * qy * qz, // XYZ
    }
}

/// three's `Matrix4.lookAt(eye, target, up)` rotation (+Z points from
/// target to eye).
pub fn look_rotation(eye: Vec3, target: Vec3, up: Vec3) -> Quat {
    let mut z = eye - target;
    if z.length_squared() == 0.0 {
        z.z = 1.0;
    }
    z = z.normalize();
    let mut x = up.cross(z);
    if x.length_squared() == 0.0 {
        if up.z.abs() == 1.0 {
            z.x += 0.0001;
        } else {
            z.z += 0.0001;
        }
        z = z.normalize();
        x = up.cross(z);
    }
    x = x.normalize();
    let y = z.cross(x);
    Quat::from_mat3(&Mat3::from_cols(x, y, z)).normalize()
}

/// How much of what a matt surface sees a `width` x `height` rectangle is, square on and `away` from it: its light there
/// is this times the rectangle's own.
pub fn rectangle_share(width: f32, height: f32, away: f32) -> f32 {
    let (x, y) = (width * 0.5 / away.max(1e-6), height * 0.5 / away.max(1e-6));
    let (sx, sy) = ((1.0 + x * x).sqrt(), (1.0 + y * y).sqrt());
    std::f32::consts::FRAC_2_PI * (x / sx * (y / sx).atan() + y / sy * (x / sy).atan())
}

fn rotation_of(m: &Mat4) -> Quat {
    let c = |v: Vec4| {
        let v = v.truncate();
        let l = v.length();
        if l > 0.0 { v / l } else { v }
    };
    Quat::from_mat3(&Mat3::from_cols(c(m.x_axis), c(m.y_axis), c(m.z_axis))).normalize()
}

// ─── Decoder ─────────────────────────────────────────────────────────────────

pub(crate) struct Reader<'a> {
    refs: Vec<u32>,
    w: &'a [u32],
    i: usize,
}

impl Reader<'_> {
    pub(crate) fn at(&self) -> usize {
        self.i
    }

    /// What was read from there on.
    pub(crate) fn since(&self, at: usize) -> &[u32] {
        &self.w[at..self.i]
    }

    pub(crate) fn u(&mut self) -> Result<u32, String> {
        let v = *self.w.get(self.i).ok_or("scene stream truncated")?;
        self.i += 1;
        Ok(v)
    }
    pub(crate) fn f(&mut self) -> Result<f32, String> {
        Ok(f32::from_bits(self.u()?))
    }
    fn v3(&mut self) -> Result<Vec3, String> {
        Ok(Vec3::new(self.f()?, self.f()?, self.f()?))
    }
    fn v4(&mut self) -> Result<Vec4, String> {
        Ok(Vec4::new(self.f()?, self.f()?, self.f()?, self.f()?))
    }
    fn floats(&mut self, n: usize) -> Result<Vec<f32>, String> {
        let s = self.w.get(self.i..self.i + n).ok_or("scene stream truncated")?;
        self.i += n;
        Ok(bytemuck::cast_slice(s).to_vec())
    }
    fn words(&mut self, n: usize) -> Result<Vec<u32>, String> {
        let s = self.w.get(self.i..self.i + n).ok_or("scene stream truncated")?;
        self.i += n;
        Ok(s.to_vec())
    }
    /// A colour slot: flag, then gamma-encoded RGBA.
    pub(crate) fn color(&mut self) -> Result<Option<Vec4>, String> {
        let has = self.u()? != 0;
        let c = self.v4()?;
        Ok(has.then_some(c))
    }
    fn resource(&mut self) -> Result<Option<ResourceRef>, String> {
        let (program, resource) = (self.u()?, self.u()?);
        Ok((program != NONE).then_some(ResourceRef { program, resource }))
    }
    pub(crate) fn list<T>(&mut self, mut read: impl FnMut(&mut Self) -> Result<T, String>) -> Result<Vec<T>, String> {
        let n = self.u()? as usize;
        // Every entry is at least a word, so a count past the stream is a broken one, not an allocation.
        if n > self.w.len() - self.i.min(self.w.len()) {
            return Err("scene stream truncated".into());
        }
        (0..n).map(|_| read(self)).collect()
    }
    fn text(&mut self) -> Result<String, String> {
        let n = self.u()? as usize;
        let words = self.words(n.div_ceil(4))?;
        let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).take(n).collect();
        String::from_utf8(bytes).map_err(|_| "scene stream: a name is no text".into())
    }
    fn n<const N: usize>(&mut self) -> Result<[f64; N], String> {
        let mut out = [0.0; N];
        for v in &mut out {
            *v = self.f()? as f64;
        }
        Ok(out)
    }
    fn counts<const N: usize>(&mut self) -> Result<[u32; N], String> {
        let mut out = [0; N];
        for v in &mut out {
            *v = self.u()?;
        }
        Ok(out)
    }
    fn flag(&mut self) -> Result<bool, String> {
        Ok(self.u()? != 0)
    }
    fn turn(&mut self) -> Result<Turn, String> {
        let [start, sweep] = self.n()?;
        Ok(Turn { start, sweep })
    }
    fn affine(&mut self) -> Result<Affine, String> {
        let columns = [self.n()?, self.n()?, self.n()?, self.n()?];
        Ok(Affine::columns(columns[0], columns[1], columns[2], columns[3]))
    }
}

pub(crate) fn or(v: f32, d: f32) -> f32 {
    if v.is_nan() { d } else { v }
}

/// A `Transform3D` as recorded; applied by [`Transform::local`].
#[derive(Clone, Debug, Default)]
struct Transform {
    position: Option<Vec3>,
    rotation: Option<(Vec3, u32)>,
    quaternion: Option<Quat>,
    scale: Option<Vec3>,
    look_at: Option<Vec3>,
    hidden: bool,
    /// (casts, receives); `None` means unset (casts and receives).
    shadow: Option<(bool, bool)>,
    render_order: Option<f32>,
    /// Where it was a frame ago, unless it stayed, and a motion blur of its own.
    was: Option<Box<Transform>>,
    blur: Option<MotionBlur>,
}

impl Transform {
    fn read(r: &mut Reader) -> Result<Transform, String> {
        let flags = r.u()?;
        let mut t = Transform::default();
        if flags & 1 != 0 {
            t.position = Some(r.v3()?);
        }
        if flags & 2 != 0 {
            let v = r.v3()?;
            t.rotation = Some((v, r.u()?));
        }
        if flags & 4 != 0 {
            let q = r.v4()?;
            t.quaternion = Some(Quat::from_xyzw(q.x, q.y, q.z, q.w));
        }
        if flags & 8 != 0 {
            t.scale = Some(r.v3()?);
        }
        if flags & 16 != 0 {
            t.look_at = Some(r.v3()?);
        }
        t.hidden = flags & 32 != 0;
        if flags & 64 != 0 {
            t.shadow = Some(match r.u()? {
                0 => (false, false),
                2 => (true, false),
                3 => (false, true),
                _ => (true, true),
            });
        }
        if flags & 128 != 0 {
            t.render_order = Some(r.f()?);
        }
        if flags & 256 != 0 {
            t.was = Some(Box::new(Transform::read(r)?));
        }
        if flags & 512 != 0 {
            t.blur = Some(read_blur(r)?);
        }
        Ok(t)
    }

    fn shadows(&self) -> (Casts, bool) {
        self.shadow.map_or((Casts::Default, true), |(casts, receives)| (if casts { Casts::Asked } else { Casts::No }, receives))
    }

    /// three's `applyTransform` then `updateMatrix`: `lookAt` wins over
    /// `quaternion`, which wins over `rotation`. `aims_neg_z` is true for
    /// cameras and lights, which three aims down -Z.
    fn local(&self, parent: &Mat4, aims_neg_z: bool) -> Mat4 {
        let pos = self.position.unwrap_or(Vec3::ZERO);
        let scale = self.scale.unwrap_or(Vec3::ONE);
        let rot = if let Some(at) = self.look_at {
            let world_pos = parent.transform_point3(pos);
            let q = if aims_neg_z {
                look_rotation(world_pos, at, Vec3::Y)
            } else {
                look_rotation(at, world_pos, Vec3::Y)
            };
            rotation_of(parent).inverse() * q
        } else if let Some(q) = self.quaternion {
            q
        } else if let Some((r, order)) = self.rotation {
            turned(r, order)
        } else {
            Quat::IDENTITY
        };
        Mat4::from_scale_rotation_translation(scale, rot, pos)
    }
}

fn read_outline(r: &mut Reader) -> Result<Outline, String> {
    Ok(match r.u()? {
        0 => {
            let [smooth, segments] = r.counts()?;
            Outline::Points { points: r.list(|r| r.n())?, smooth: smooth != 0, segments }
        }
        1 => Outline::Circle { radius: r.n()?, segments: r.u()? },
        _ => {
            let [w, h, corner_radius] = r.n()?;
            Outline::Rect { size: [w, h], corner_radius, segments: r.u()? }
        }
    })
}

/// All filled in: what a shape has unset is the encoder's to say.
fn read_shape(r: &mut Reader, kind: u32) -> Result<Shape, String> {
    Ok(match kind {
        0 => {
            let [w, h, d, corner_radius] = r.n()?;
            Shape::Box { size: [w, h, d], corner_radius, segments: r.counts()? }
        }
        1 => Shape::Sphere { radius: r.n()?, segments: r.counts()?, turn: r.turn()?, latitude: r.turn()?, capped: r.flag()? },
        2 => Shape::Plane { size: r.n()?, segments: r.counts()? },
        3 => {
            let [top, bottom, height] = r.n()?;
            Shape::Cylinder { top, bottom, height, segments: r.counts()?, turn: r.turn()?, capped: r.flag()? }
        }
        5 => {
            let [radius, thickness] = r.n()?;
            Shape::Torus { radius, thickness, segments: r.counts()?, turn: r.turn()?, capped: r.flag()? }
        }
        6 => {
            let [radius, thickness] = r.n()?;
            Shape::TorusKnot { radius, thickness, segments: r.counts()?, windings: r.n()? }
        }
        7 => {
            let [radius] = r.n()?;
            Shape::Circle { radius, segments: r.u()?, turn: r.turn()? }
        }
        8 => {
            let [radius, inner] = r.n()?;
            Shape::Ring { radius, inner, segments: r.counts()?, turn: r.turn()? }
        }
        10 => {
            let [radius, height] = r.n()?;
            Shape::Capsule { radius, height, segments: r.counts()? }
        }
        11 => {
            let [shape, detail] = r.counts()?;
            let [radius] = r.n()?;
            Shape::Polyhedron { shape, radius, detail }
        }
        12 => {
            let [smooth, steps, segments] = r.counts()?;
            Shape::Lathe { smooth: smooth != 0, steps, segments, turn: r.turn()?, capped: r.flag()?, points: r.list(|r| r.n())? }
        }
        13 => {
            let [closed, even, capped, along, around] = r.counts()?;
            let [radius] = r.n()?;
            Shape::Tube { points: r.list(|r| r.n())?, closed: closed != 0, radius, segments: [along, around], even: even != 0, capped: capped != 0 }
        }
        _ => {
            let [depth] = r.n()?;
            let bevel = match r.flag()? {
                true => {
                    let [size, thickness, offset] = r.n()?;
                    Some(Bevel { size, thickness, offset, segments: r.u()? })
                }
                false => None,
            };
            Shape::Extrude { depth, bevel, outline: r.list(read_outline)? }
        }
    })
}

/// v34: how a line is stroked.
fn read_line(r: &mut Reader) -> Result<LineDesc, String> {
    fn cap(r: &mut Reader) -> Result<Cap, String> {
        Ok(match r.u()? {
            1 => Cap::Round,
            2 => Cap::Square,
            _ => Cap::Butt,
        })
    }
    Ok(LineDesc {
        mode: r.u()?,
        solid: r.flag()?,
        width: or(r.f()?, 1.0),
        cap: cap(r)?,
        start_cap: cap(r)?,
        end_cap: cap(r)?,
        join: match r.u()? {
            1 => Join::Round,
            2 => Join::Bevel,
            _ => Join::Miter,
        },
        miter_limit: or(r.f()?, 4.0).max(1.0),
        dash_offset: or(r.f()?, 0.0),
        dash: r.list(|r| r.f())?,
    })
}

/// A line's own geometry, unless a GPU program draws it: that is a pixel wide.
fn lined(source: GeometryDesc, line: LineDesc) -> GeometryDesc {
    if matches!(source, GeometryDesc::Gpu { .. } | GeometryDesc::Unsupported(_)) { source } else { GeometryDesc::Line { source: Box::new(source), line } }
}

fn read_places(r: &mut Reader) -> Result<Places, String> {
    if r.u()? == 0 {
        return Ok(Places::Each(r.list(|r| Ok(Transform::read(r)?.local(&Mat4::IDENTITY, false)))?));
    }
    let (n, scale, turned) = (r.u()? as usize, r.u()? as usize, r.flag()?);
    let at = r.floats(n * 3)?;
    let turns = if turned { r.floats(n * 3)? } else { Vec::new() };
    Ok(Places::Flat { at, turns, scales: r.floats(n * scale)? })
}

fn read_geometry(r: &mut Reader) -> Result<GeometryDesc, String> {
    let from = r.i;
    let ty = r.u()?;
    Ok(match ty {
        0..=3 | 5..=8 | 10..=13 | 18 => {
            let flags = r.u()?;
            let shape = read_shape(r, ty)?;
            let place = if flags & 1 != 0 { Some(r.affine()?) } else { None };
            let part = if flags & 2 != 0 { r.text()? } else { String::new() };
            let faces = if flags & 4 != 0 { r.list(|r| Ok((r.u()?, r.text()?)))? } else { Vec::new() };
            GeometryDesc::Shape(Box::new(ShapeDesc { shape, place, part, faces, words: r.w[from..r.i].to_vec() }))
        }
        9 => {
            let flags = r.u()?;
            let n = r.u()? as usize;
            let ni = r.u()? as usize;
            let mut b = BufferDesc { positions: r.floats(n * 3)?, compute_normals: flags & 16 != 0, ..Default::default() };
            if flags & 1 != 0 {
                b.normals = Some(r.floats(n * 3)?);
            }
            if flags & 2 != 0 {
                b.uvs = Some(r.floats(n * 2)?);
            }
            if flags & 4 != 0 {
                b.colors = Some(r.floats(n * 3)?);
            }
            if flags & 256 != 0 {
                b.seconds = Some(r.floats(n * 2)?);
            }
            if flags & 8 != 0 {
                b.indices = Some(r.words(ni)?);
            }
            // v5: what moves the vertices.
            if flags & 32 != 0 {
                b.joints = r.words(n * 2)?;
                b.weights = r.floats(n * 4)?;
            }
            if flags & 64 != 0 {
                for _ in 0..r.u()? {
                    let has = r.u()?;
                    b.morphs.push(MorphDesc {
                        positions: if has & 1 != 0 { r.floats(n * 3)? } else { Vec::new() },
                        normals: if has & 2 != 0 { r.floats(n * 3)? } else { Vec::new() },
                    });
                }
            }
            if flags & 128 != 0 {
                b.parts = r.list(|r| Ok(Group { start: r.u()?, count: r.u()?, part: r.text()? }))?;
            }
            b.stays = flags & 512 != 0;
            b.prepared = flags & 1024 != 0;
            GeometryDesc::Buffer(b)
        }
        14 => {
            let threshold = or(r.f()?, 1.0);
            GeometryDesc::Edges { source: Box::new(read_geometry(r)?), threshold }
        }
        15 => GeometryDesc::Wireframe { source: Box::new(read_geometry(r)?) },
        16 => {
            let id = r.u()?;
            r.refs.push(id);
            GeometryDesc::Ref(id)
        }
        17 => {
            let vertices = r.resource()?;
            let indices = r.resource()?;
            let count = r.u()?;
            let bounds = if r.flag()? { Some((r.v3()?, r.v3()?)) } else { None };
            match vertices {
                Some(vertices) => GeometryDesc::Gpu { vertices, indices, count, bounds },
                None => GeometryDesc::Unsupported(17),
            }
        }
        19 => {
            let (of, n, facing) = (r.u()?, r.u()? as usize, r.flag()?);
            GeometryDesc::Moved { of, positions: r.floats(n * 3)?, normals: if facing { Some(r.floats(n * 3)?) } else { None } }
        }
        other => GeometryDesc::Unsupported(other),
    })
}

fn read_texture_use(r: &mut Reader) -> Result<TextureUse, String> {
    Ok(match r.u()? {
        1 => TextureUse::Map(read_picture(r)?),
        2 => {
            let at = r.resource()?;
            let sampler = r.u()? as u8;
            at.map_or(TextureUse::None, |at| TextureUse::Gpu { at, sampler })
        }
        _ => TextureUse::None,
    })
}

/// A user shader and what it is given (v5).
/// An environment, and the sun taken out of its picture as the light it is.
fn read_environment(r: &mut Reader) -> Result<(EnvDesc, Option<Light>), String> {
    let kind = r.u()?;
    let intensity = or(r.f()?, 1.0).max(0.0);
    let weight = or(r.f()?, 1.0);
    let turn = Vec3::from_array(r.v3()?.to_array().map(|v| or(v, 0.0).to_radians()));
    let rotation = Mat3::from_euler(glam::EulerRot::XYZ, turn.x, turn.y, turn.z);
    let shadow = or(r.f()?, 1.0).clamp(0.0, 1.0);
    let mut sun = None;
    let source = match kind {
        0 => {
            fn light(r: &mut Reader) -> Result<Vec3, String> {
                Ok(r.color()?.map(linear_rgb).unwrap_or(Vec3::ZERO))
            }
            let (floor, backdrop) = (light(r)?, light(r)?);
            let panels = r.list(|r| {
                Ok(PanelDesc { position: r.v3()?, width: r.f()?, height: r.f()?, softness: or(r.f()?, 0.0).clamp(0.0, 1.0), color: light(r)? * or(r.f()?, 1.0).max(0.0) })
            })?;
            EnvSource::Studio(StudioDesc { floor, backdrop, panels })
        }
        1 => {
            let id = r.u()?;
            if r.u()? != 0 {
                let (direction, color) = (r.v3()?, r.v3()?);
                sun = Some(Light::sky_sun(rotation * direction, color * intensity * weight));
            }
            EnvSource::Image(id)
        }
        _ => EnvSource::Shader(read_shader(r)?),
    };
    Ok((EnvDesc { source, intensity, weight, rotation, shadow }, sun))
}

pub(crate) fn read_shader(r: &mut Reader) -> Result<ShaderUse, String> {
    Ok(ShaderUse {
        program: r.u()?,
        time: r.f()?,
        params: r.list(|r| r.u())?,
        textures: r.list(read_texture_use)?,
        buffers: r.list(|r| r.resource())?,
    })
}

fn read_pass(r: &mut Reader) -> Result<PassDesc, String> {
    let kind = r.u()?;
    let program = r.u()?;
    let over = match r.u()? {
        0 => Over::Resource(r.u()?),
        _ => Over::Groups([r.u()?, r.u()?, r.u()?]),
    };
    let repeat = r.u()?;
    let params = r.list(|r| r.list(|r| r.u()))?;
    let inputs = r.list(|r| {
        let kind = r.u()?;
        let at = r.u()?;
        Ok(match kind {
            0 => PassInput::Own(at),
            1 => PassInput::Texture(at),
            2 => PassInput::Buffer(at),
            _ => PassInput::Surface(at),
        })
    })?;
    let draw = if r.u()? != 0 {
        Some(PassDraw {
            count: r.u()?,
            instances: r.u()?,
            blend: r.u()?,
            topology: r.u()?,
            clear: r.u()? != 0,
            targets: r.list(|r| r.u())?,
            indirect: Some(r.u()?).filter(|v| *v != NONE),
            depth: r.u()? != 0,
        })
    } else {
        None
    };
    let scene = if kind == KIND_SCENE {
        let ops = if r.flag()? { Some(r.list(|r| r.u())?) } else { None };
        let material = if r.flag()? { Some(read_material(r)?) } else { None };
        Some(Box::new(SceneUse { ops, material }))
    } else {
        None
    };
    Ok(PassDesc { kind, program, over, repeat, params, inputs, draw, scene })
}

fn read_program(r: &mut Reader) -> Result<GpuProgramDesc, String> {
    Ok(GpuProgramDesc {
        slot: r.u()?,
        time: r.f()?,
        step: r.f()?,
        checkpoint: r.u()?,
        target: r.u()?,
        seed: r.f()?,
        resources: r.list(|r| {
            Ok(match r.u()? {
                0 => ResourceDesc::Buffer { count: r.u()?, init: r.list(|r| r.u())? },
                _ => ResourceDesc::Grid { size: [r.u()?, r.u()?, r.u()?], three_d: r.u()? != 0, format: r.u()? },
            })
        })?,
        textures: r.list(read_texture_use)?,
        buffers: r.list(|r| r.resource())?,
        surfaces: r.list(|r| {
            let id = Some(r.u()?).filter(|v| *v != NONE);
            let places = r.list(|r| {
                let mut rows = [0; 12];
                for v in &mut rows {
                    *v = r.u()?;
                }
                Ok(rows)
            })?;
            Ok(SurfaceUse { id, places })
        })?,
        init: r.list(read_pass)?,
        passes: r.list(read_pass)?,
    })
}

#[derive(Clone, Copy)]
struct Frame {
    world: Mat4,
    visible: bool,
    /// Where it was a frame ago, and what moves it so (`Draw::motion`).
    was: Mat4,
    motion: u32,
}

impl Frame {
    /// The space of `t` in this one. What moves as this does keeps its movement.
    fn within(&self, t: &Transform, motion: &mut Option<MotionDesc>) -> Frame {
        let world = self.world * t.local(&self.world, false);
        let visible = self.visible && !t.hidden;
        let Some(m) = motion else { return Frame { world, visible, was: world, motion: 0 } };
        let was = self.was * t.was.as_deref().unwrap_or(t).local(&self.was, false);
        if t.was.is_none() && t.blur.is_none() && (t.look_at.is_none() || self.was == self.world) {
            return Frame { world, visible, was, motion: self.motion };
        }
        let blur = t.blur.unwrap_or(if self.motion > 0 { m.moves[self.motion as usize - 1].blur } else { m.blur });
        let back = was * world.inverse();
        m.moves.push(Movement { back: if back.is_finite() { back } else { Mat4::IDENTITY }, blur });
        Frame { world, visible, was, motion: m.moves.len() as u32 }
    }
}

fn read_blur(r: &mut Reader) -> Result<MotionBlur, String> {
    Ok(MotionBlur { amount: r.f()?, x: r.f()?, y: r.f()?, phase: r.f()? })
}

fn read_camera(r: &mut Reader, parent: &Mat4) -> Result<CameraDesc, String> {
    let kind = if r.u()? == 1 { CameraKind::Orthographic } else { CameraKind::Perspective };
    let t = Transform::read(r)?;
    let (fov, lens, sensor, f_stop) = (r.f()?, r.f()?, r.f()?, r.f()?);
    let focus = if r.u()? == 1 { Focus::On(r.v3()?) } else { Focus::At(r.v3()?.x) };
    let (fh, near, far, distance) = (r.f()?, r.f()?, r.f()?, r.f()?);
    Ok(CameraDesc {
        kind,
        world: *parent * t.local(parent, true),
        fov,
        lens: lens.max(0.1),
        sensor: sensor.max(0.1),
        f_stop,
        focus,
        frustum_height: or(fh, 10.0),
        near,
        far,
        distance,
    })
}

/// Decodes a scene stream (see `docs-3d-renderer.md`).
/// What is going to be drawn (`Shared3D::prepare`): each kind of drawable with a material, and what the frame does with them all.
/// `lights`: the scripts of the scene's lights, in the order a frame has them.
/// On the kind of a look whose mesh or copies have colours of their own.
pub(crate) const COLORED: u32 = 16;

pub(crate) fn read_looks(words: &[u32], each: &mut dyn FnMut(&[ShaderUse], &[u32], DrawKind, MaterialDesc)) -> Result<(u32, Vec<ShaderUse>), String> {
    let mut r = Reader { refs: Vec::new(), w: words, i: 0 };
    let does = r.u()?;
    let lights = r.list(|r| Ok(read_shader(r)?.timed()))?;
    let tones = r.list(read_shader)?;
    for _ in 0..r.u()? {
        let from = r.i;
        let kind = match r.u()? & !COLORED {
            0 => DrawKind::Mesh,
            1 => DrawKind::Points,
            2 => DrawKind::Line,
            3 => DrawKind::Sprite,
            4 => DrawKind::Particles,
            // Copies of a mesh, as the shape they come in says.
            5 => DrawKind::Mesh,
            // One drawn by its clusters.
            6 => DrawKind::Mesh,
            k => return Err(format!("look {k}")),
        };
        let material = read_material(&mut r)?;
        each(&lights, &words[from..r.i], kind, material);
    }
    Ok((does, tones))
}

/// One geometry by itself.
pub(crate) fn decode_geometry(words: &[u32]) -> Result<GeometryDesc, String> {
    read_geometry(&mut Reader { refs: Vec::new(), w: words, i: 0 })
}

pub fn decode(words: &[u32]) -> Result<Scene, String> {
    let mut r = Reader { refs: Vec::new(), w: words, i: 0 };
    if r.u()? != MAGIC {
        return Err("not a scene stream (bad magic)".into());
    }
    let version = r.u()?;
    if version != VERSION {
        return Err(format!("scene stream version {version}, expected {VERSION}"));
    }
    let mut scene = Scene::default();
    let s = &mut scene.settings;
    s.pixel = or(r.f()?, 1.0).max(1e-3);
    let tone = r.u()?;
    s.tone = match tone {
        0 => ToneMapping::None,
        1 => ToneMapping::Linear,
        2 => ToneMapping::Reinhard,
        3 => ToneMapping::Cineon,
        4 => ToneMapping::Aces,
        5 => ToneMapping::AgX,
        _ => ToneMapping::Neutral,
    };
    if tone == 7 {
        s.toned = Some(read_shader(&mut r)?);
    }
    s.exposure = or(r.f()?, 1.0);
    s.shadows = r.u()? != 0;
    s.shadow_map_size = match r.u()? {
        0 => 512,
        2 => 4096,
        _ => 2048,
    };
    s.fog = r.u()?;
    // three uploads fogColor in the output space (getUnlitUniformColorSpace)
    // and mixes after encoding, so the gamma-encoded colour is used as is.
    s.fog_color = r.color()?.map(|c| c.truncate()).unwrap_or(Vec3::ZERO);
    s.fog_near = or(r.f()?, 1.0);
    s.fog_far = or(r.f()?, 1000.0);
    s.fog_density = or(r.f()?, 0.0);
    s.env_background = r.u()? != 0;
    s.env_blur = or(r.f()?, 0.0).clamp(0.0, 1.0);
    for _ in 0..r.u()? {
        let (env, sun) = read_environment(&mut r)?;
        s.environments.push(env);
        scene.lights.extend(sun);
    }
    s.ground = if r.u()? != 0 { Some(r.f()?) } else { None };
    // v17: indirect light from what stands near.
    let kind = r.u()?;
    if kind != 0 {
        s.indirect = Some(IndirectDesc { reach: r.f()?, own_reach: r.f()?, strength: or(r.f()?, 1.0), bounce: or(r.f()?, 1.0), rays: kind >= 2 });
        s.fewer_rays = kind == 3;
    }
    // v5: volumetric fog, post.
    if r.u()? != 0 {
        s.air = Some(AirDesc { shader: read_shader(&mut r)?, steps: r.u()?, reach: r.f()? });
    }
    let mut fewer = false;
    s.post = r.list(|r| {
        Ok(match r.u()? {
            0 => PostDesc::Shader(read_shader(r)?),
            1 => PostDesc::Bloom { threshold: or(r.f()?, 1.0), strength: or(r.f()?, 0.6), radius: or(r.f()?, 0.6) },
            4 => {
                let mut line = || Ok::<_, String>((r.color()?.unwrap_or(Vec4::W), r.f()?));
                PostDesc::Outline(OutlineDesc { edge: line()?, crease: line()?, only: None })
            }
            kind => {
                fewer |= kind == 7;
                PostDesc::Ssr { strength: or(r.f()?, 1.0), reach: r.f()?, thickness: r.f()?, rays: kind >= 6 }
            }
        })
    })?;
    s.fewer_rays |= fewer;

    // v28: motion blur.
    if r.u()? != 0 {
        scene.motion = Some(MotionDesc { blur: read_blur(&mut r)?, ghosts: r.u()?.checked_sub(1), ..Default::default() });
    }

    let count = r.u()? as usize;
    let mut stack = vec![Frame { world: Mat4::IDENTITY, visible: true, was: Mat4::IDENTITY, motion: 0 }];
    let mut gather = Gather::default();
    // Which of the written lights each of the scene's is.
    let (mut lights_seen, mut written_lights) = (0u32, Vec::new());
    // Shadow flags ride on each drawable's own transform (core copies the
    // scope's onto ops that state none), so groups don't pass them down.
    let mut order = 0u32;
    for at in 0..count as u32 {
        let op = r.u()?;
        let scope = *stack.last().unwrap();
        let top = (scope.world, scope.visible);
        match op {
            1 => {
                let t = Transform::read(&mut r)?;
                stack.push(scope.within(&t, &mut scene.motion));
            }
            2 => {
                if stack.len() > 1 {
                    stack.pop();
                }
            }
            3 => {
                let ty = r.u()?;
                let (color, ground) = (r.v3()?, r.v3()?);
                let (position, target) = (r.v3()?, r.v3()?);
                let (distance, angle, penumbra) = (r.f()?, r.f()?, r.f()?);
                let casts = r.u()? != 0;
                let (size, width, height) = (r.f()?, r.f()?, r.f()?);
                let mut written = || Ok::<_, String>(if r.u()? != 0 { Some(read_shader(&mut r)?.timed()) } else { None });
                let (script, shade) = (written()?, written()?);
                let nth = lights_seen;
                lights_seen += 1;
                if !top.1 {
                    continue;
                }
                let kind = match ty {
                    0 => LightKind::Ambient,
                    1 => LightKind::Hemisphere,
                    2 => LightKind::Directional,
                    3 => LightKind::Point,
                    4 => LightKind::Spot,
                    _ => LightKind::Area,
                };
                // It is in its node's space, and as large there as all else.
                let unit = Mat3::from_mat4(top.0).determinant().abs().cbrt();
                let way = |v: Vec3| top.0.transform_vector3(v).normalize_or_zero();
                let (at, to) = match kind {
                    LightKind::Hemisphere => (way(Vec3::Y), Vec3::ZERO),
                    LightKind::Directional => (way(position), Vec3::ZERO),
                    _ => (top.0.transform_point3(position), top.0.transform_point3(target)),
                };
                let facing = look_rotation(at, to, Vec3::Y);
                let (width, height) = (width * unit, height * unit);
                let away = at.distance(to);
                let shown = 1.0 / rectangle_share(width, height, away).max(1e-7);
                let (scale, measured) = match kind {
                    LightKind::Point => (std::f32::consts::PI * unit * unit, unit * unit),
                    LightKind::Spot => (std::f32::consts::PI * away * away, away * away),
                    // As much as a white surface at the target sends back, facing its middle.
                    LightKind::Area => (shown, shown),
                    _ => (std::f32::consts::PI, 1.0),
                };
                scene.lights.push(Light {
                    kind,
                    color: color * scale,
                    measured: measured.max(1e-12),
                    ground: ground * scale,
                    position: at,
                    target: to,
                    distance: distance * unit,
                    angle: angle.to_radians(),
                    penumbra,
                    shadow: if casts { Casts::Asked } else { Casts::No },
                    size: match kind {
                        LightKind::Directional => size.max(0.0),
                        // As wide as a disk with as much light.
                        LightKind::Area => 2.0 * (width * height * std::f32::consts::FRAC_1_PI).max(0.0).sqrt(),
                        _ => size.max(0.0) * unit,
                    },
                    half_width: facing * Vec3::new(width * 0.5, 0.0, 0.0),
                    half_height: facing * Vec3::new(0.0, height * 0.5, 0.0),
                    script,
                    shade,
                    share: 1.0,
                    only: None,
                });
                written_lights.push((nth, scene.lights.len() - 1));
            }
            4 => {
                // The picture's shape where it is the shot's camera, and not the one to draw from.
                let shot = r.f()?;
                let camera = read_camera(&mut r, &scope.world)?;
                let was = if scene.motion.is_some() && r.u()? != 0 { Some(read_camera(&mut r, &scope.was)?) } else { None };
                if shot > 0.0 {
                    scene.shot = Some((camera, shot));
                } else {
                    scene.camera = Some(camera);
                    scene.motion.iter_mut().for_each(|m| m.camera = was.clone());
                }
            }
            5..=9 => {
                let geometry = if op == 9 { GeometryDesc::SpriteQuad } else { read_geometry(&mut r)? };
                let (which, material) = match gather.material(&words[r.i..]) {
                    Some((which, len, m)) => {
                        r.i += len;
                        (which, m.clone())
                    }
                    None => {
                        let from = r.i;
                        let m = read_material(&mut r)?;
                        (gather.learn(&words[from..r.i], &m), m)
                    }
                };
                let mut materials = vec![material];
                let mut parts = Vec::new();
                if matches!(op, 5 | 6) {
                    for _ in 0..r.u()? {
                        parts.push(r.text()?);
                        materials.push(read_material(&mut r)?);
                    }
                }
                let line = if op == 8 { Some(read_line(&mut r)?) } else { None };
                if line.is_some() && stack.len() < 2 {
                    scene.scenery.push(at);
                }
                // A GPU geometry's own draw arguments (v5).
                let indirect = if matches!(geometry, GeometryDesc::Gpu { .. }) { r.resource()? } else { None };
                let t = Transform::read(&mut r)?;
                let mut copies = ListDesc::default();
                let mut list = None;
                if op == 6 {
                    // 0 is a list for this frame alone.
                    list = Some(r.u()?).filter(|id| *id != 0);
                    scene.list_refs.extend(list);
                    if r.flag()? {
                        copies.places = read_places(&mut r)?;
                        for _ in 0..r.u()? {
                            copies.colors.push(linear_rgb(r.v4()?));
                        }
                        if list.is_none() && copies.places.is_empty() {
                            continue;
                        }
                        if let Some(id) = list {
                            scene.lists.push((id, std::mem::take(&mut copies)));
                        }
                    }
                }
                let (instances, instance_colors) = (copies.places.within(Mat4::IDENTITY), copies.colors);
                if !(top.1 && !t.hidden) {
                    continue;
                }
                if let GeometryDesc::Unsupported(ty) = geometry {
                    let _ = ty;
                    scene.skipped.push("geometry");
                    continue;
                }
                let Frame { world, motion, .. } = scope.within(&t, &mut scene.motion);
                let (cast, receive) = t.shadows();
                let thin = line.as_ref().is_some_and(|l| !l.solid) || matches!(geometry, GeometryDesc::Gpu { .. });
                let geometry = if let Some(line) = line { lined(geometry, line) } else { geometry };
                scene.draws.push(Draw {
                    kind: match op {
                        7 => DrawKind::Points,
                        8 if thin => DrawKind::Line,
                        9 => DrawKind::Sprite,
                        _ => DrawKind::Mesh,
                    },
                    geometry,
                    materials,
                    parts,
                    world,
                    motion,
                    unit: Vec3::ONE,
                    instances,
                    instance_colors,
                    list,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size: Vec3::ONE,
                    indirect,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                let at = scene.draws.len() - 1;
                gather.note(at, &scene.draws[at], which);
                order += 1;
            }
            11 => {
                let geometry = read_geometry(&mut r)?;
                let mut material = read_material(&mut r)?;
                let particles = ParticlesDesc { count: r.u()?, sort: r.u()? != 0, soft: or(r.f()?, 0.0), from: r.resource()?, indirect: r.resource()? };
                // Sorted or soft, they are blended.
                if particles.sort || particles.soft > 0.0 {
                    material.transparent = true;
                    material.depth_write = material.depth_write && material.depth_write_set;
                }
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible {
                    continue;
                }
                let (cast, receive) = t.shadows();
                // A map holds whole squares, which smoke and sparks have no use for unless their author says `cast`.
                let cast = if material.transparent && receive { Casts::No } else { cast };
                scene.draws.push(Draw {
                    kind: DrawKind::Particles,
                    geometry,
                    materials: vec![material],
                    parts: Vec::new(),
                    world: placed.world,
                    motion: placed.motion,
                    unit: Vec3::ONE,
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    indirect: particles.indirect,
                    particles: Some(particles),
                    size: Vec3::ONE,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                order += 1;
            }
            12 => {
                let size = Vec3::new(or(r.f()?, 1.0), or(r.f()?, 1.0), or(r.f()?, 1.0));
                let material = read_material(&mut r)?;
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible {
                    continue;
                }
                scene.draws.push(Draw {
                    kind: DrawKind::Volume,
                    geometry: GeometryDesc::Volume(size),
                    materials: vec![material],
                    parts: Vec::new(),
                    world: placed.world,
                    motion: placed.motion,
                    unit: Vec3::ONE,
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: Casts::No,
                    receive_shadow: false,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size,
                    indirect: None,
                    deform: None,
                    model: None,
                    copies: None,
                    unseen: false,
                });
                order += 1;
            }
            10 => {
                let t = Transform::read(&mut r)?;
                let shown = top.1 && !t.hidden;
                let Frame { world, motion, .. } = scope.within(&t, &mut scene.motion);
                let (cast, receive) = t.shadows();
                let first = order;
                for nth in 0..r.u()? {
                    let mut width = 1.0;
                    let kind = match r.u()? {
                        1 => DrawKind::Points,
                        2 => {
                            width = r.f()?;
                            DrawKind::Line
                        }
                        _ => DrawKind::Mesh,
                    };
                    let geometry = read_geometry(&mut r)?;
                    let material = read_material(&mut r)?;
                    let unit = r.v3()?;
                    let mut places = Vec::new();
                    for _ in 0..r.u()? {
                        let m: [f32; 16] = r.floats(16)?.try_into().unwrap();
                        places.push(Mat4::from_cols_array(&m));
                    }
                    let flags = r.u()?;
                    let mut deform = DeformDesc::default();
                    if flags & 1 != 0 {
                        let n = r.u()? as usize;
                        deform.joints = r.floats(n * 12)?;
                    }
                    if flags & 2 != 0 {
                        let n = r.u()? as usize;
                        deform.weights = r.floats(n)?;
                    }
                    if flags & 4 != 0 {
                        deform.bounds = Some((r.v3()?, r.v3()?));
                    }
                    if !shown || places.is_empty() {
                        continue;
                    }
                    // Each copy of a line faces the eye by itself. One that moves is a pixel wide.
                    let lines = kind == DrawKind::Line && flags & 3 == 0;
                    let geometry = if lines { lined(geometry, LineDesc { mode: 1, width, ..Default::default() }) } else { geometry };
                    let apart = if lines && places.len() > 1 { std::mem::take(&mut places) } else { Vec::new() };
                    let draw = Draw {
                        kind,
                        geometry,
                        materials: vec![material],
                        parts: Vec::new(),
                        motion,
                        world: if places.len() == 1 { world * places[0] } else { world },
                        unit: if unit.is_finite() && unit.min_element() > 0.0 { unit } else { Vec3::ONE },
                        instances: if places.len() == 1 { Vec::new() } else { places },
                        instance_colors: Vec::new(),
                        list: None,
                        members: Vec::new(),
                        cast_shadow: cast,
                        receive_shadow: receive,
                        render_order: t.render_order.unwrap_or(0.0),
                        order,
                        made: (at, nth),
                        particles: None,
                        size: Vec3::ONE,
                        indirect: None,
                        deform: (flags != 0).then_some(deform),
                        model: Some(first),
                        copies: None,
                        unseen: false,
                    };
                    for place in &apart {
                        scene.draws.push(Draw { world: world * *place, order, ..draw.clone() });
                        order += 1;
                    }
                    if apart.is_empty() {
                        scene.draws.push(draw);
                        order += 1;
                    }
                }
            }
            // v18: copies of a mesh, by a set of them.
            13 => {
                let mut copies = CopiesDesc {
                    set: r.u()?,
                    error: r.f()?,
                    simpler: r.f()?,
                    base: r.f()?,
                    height: r.f()?,
                    high: r.f()?,
                    fine: r.f()?,
                    tall: false,
                    blades: r.f()?,
                    grow: r.f()?,
                    wind: WindDesc { way: r.f()?, strength: r.f()?, speed: r.f()?, gust: r.f()?, time: r.f()? },
                };
                // v19: 0 for what is round, 1 for what is tall, and more for grass.
                copies.tall = copies.blades >= 1.0;
                copies.blades = (copies.blades - 1.0).max(0.0);
                scene.copy_refs.push(copies.set);
                // The first draw of a set the renderer hasn't got brings it.
                if r.u()? != 0 {
                    let bounds = (r.v3()?, r.v3()?);
                    let n = r.u()? as usize;
                    let data = r.floats(n * 12)?;
                    let cells = r.list(|r| Ok(CopyCell { first: r.u()?, count: r.u()?, lo: r.v3()?, hi: r.v3()? }))?;
                    if cells.iter().any(|c| c.first as usize + c.count as usize > n) {
                        return Err("a set of copies has a cell past its end".into());
                    }
                    scene.copy_sets.push((copies.set, CopySetDesc { data, cells, bounds }));
                }
                let unit = r.v3()?;
                let geometry = read_geometry(&mut r)?;
                let mut materials = vec![read_material(&mut r)?];
                let mut parts = Vec::new();
                for _ in 0..r.u()? {
                    parts.push(r.text()?);
                    materials.push(read_material(&mut r)?);
                }
                let t = Transform::read(&mut r)?;
                let placed = scope.within(&t, &mut scene.motion);
                if !placed.visible || !(copies.grow > 0.0) {
                    continue;
                }
                let (cast, receive) = t.shadows();
                scene.draws.push(Draw {
                    kind: DrawKind::Mesh,
                    geometry,
                    materials,
                    parts,
                    world: placed.world,
                    motion: placed.motion,
                    unit: if unit.is_finite() && unit.min_element() > 0.0 { unit } else { Vec3::ONE },
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    list: None,
                    members: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    made: (at, 0),
                    particles: None,
                    size: Vec3::ONE,
                    indirect: None,
                    deform: None,
                    model: None,
                    copies: Some(copies),
                    unseen: false,
                });
                order += 1;
            }
            other => return Err(format!("unknown scene op {other}")),
        }
    }
    let n = r.u()?;
    for _ in 0..n {
        let id = r.u()?;
        scene.geometry_defs.push((id, read_geometry(&mut r)?));
    }
    // v36: the lights that are for some objects only.
    for _ in 0..r.u()? {
        let nth = r.u()?;
        let mut only = r.list(|r| r.u())?;
        only.sort_unstable();
        let Some((_, at)) = written_lights.iter().find(|(n, _)| *n == nth) else { continue };
        let light = &mut scene.lights[*at];
        light.only = Some(Arc::new(only));
        if light.kind == LightKind::Ambient {
            // An even light is one number for the scene: one that isn't for all of it is a sky's, alike all around.
            (light.kind, light.ground, light.position) = (LightKind::Hemisphere, light.color, Vec3::Y);
        }
    }
    // v44: the outlines that are of some objects only.
    for _ in 0..r.u()? {
        let nth = r.u()? as usize;
        let mut only = r.list(|r| r.u())?;
        only.sort_unstable();
        if let Some(PostDesc::Outline(o)) = scene.settings.post.get_mut(nth) {
            o.only = Some(Arc::new(only));
        }
    }
    scene.programs = r.list(read_program)?;
    for _ in 0..r.u()? {
        let id = r.u()?;
        let words = r.u()? as usize;
        scene.surfaces.push((id, r.words(words)?));
    }
    scene.dropped_textures = r.list(|r| r.u())?;
    // v43: whether a pixel shows one place.
    if r.i < words.len() {
        scene.settings.single = r.u()? != 0;
    }
    if r.i < words.len() {
        scene.settings.under = r.color()?;
    }
    scene.geometry_refs = r.refs;
    gather.gather(&mut scene.draws, &scene.lights, &scene.settings.post);
    Ok(scene)
}
