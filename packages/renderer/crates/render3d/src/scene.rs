//! The decoded scene: a flat list of draws with world matrices, lights,
//! camera and settings, decoded from the word stream `web/src/r3d/encode.ts`
//! writes (format in docs-3d-renderer.md). Hierarchy is resolved here, with
//! three.js's `Object3D` rules (`applyTransform`, `lookAt`, Euler orders,
//! inherited visibility), so the GPU side never sees a tree.

use crate::geometry::Group;
use glam::{Mat3, Mat4, Quat, Vec3, Vec4};
use ms_model::math::Affine;
use ms_model::shapes::{Bevel, Outline, Shape, Turn};

pub const MAGIC: u32 = 0x5233_4431; // "R3D1"
pub const VERSION: u32 = 10;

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
    /// The unit quad three's `Sprite` shares.
    SpriteQuad,
    /// A geometry def the renderer keeps across frames (v3), by id.
    Ref(u32),
    /// A buffer a GPU program fills (v5), drawn as it lies.
    Gpu { vertices: ResourceRef, indices: Option<ResourceRef>, count: u32 },
    /// A type this renderer doesn't build yet (drawn as nothing).
    Unsupported(u32),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct BufferDesc {
    pub positions: Vec<f32>,
    pub normals: Option<Vec<f32>>,
    pub uvs: Option<Vec<f32>>,
    pub colors: Option<Vec<f32>>,
    pub indices: Option<Vec<u32>>,
    /// Which indices are which named part.
    pub parts: Vec<Group>,
    pub compute_normals: bool,
    /// A skinned geometry's: four joints a vertex, as two words, and their weights.
    pub joints: Vec<u32>,
    pub weights: Vec<f32>,
    pub morphs: Vec<MorphDesc>,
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

/// An environment, and how it is seen.
#[derive(Clone, Debug, PartialEq)]
pub struct EnvDesc {
    pub source: EnvSource,
    pub intensity: f32,
    /// Its share of the light, less than one only beside another.
    pub weight: f32,
    pub rotation: Mat3,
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

#[derive(Clone, Debug, PartialEq)]
pub enum PostDesc {
    Shader(ShaderUse),
    Bloom { threshold: f32, strength: f32, radius: f32 },
    Ssao { radius: f32, intensity: f32 },
    /// `focus` is NaN for the camera's distance to what it looks at; `max_blur` a share of the height.
    Dof { focus: f32, aperture: f32, max_blur: f32 },
    /// Screen-space reflections, shaded with the surfaces: `reach` and `thickness` NaN for the renderer's own.
    Ssr { strength: f32, reach: f32, thickness: f32 },
    /// The colour as the screen shows it; `thickness` in pixels.
    Outline { color: Vec4, thickness: f32 },
}

#[derive(Clone, Debug, PartialEq)]
pub struct AirDesc {
    pub shader: ShaderUse,
    pub steps: u32,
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
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Over {
    Resource(u32),
    Groups([u32; 3]),
}

#[derive(Clone, Debug, PartialEq)]
pub struct PassDesc {
    /// The shader's kind (`KIND_TEXEL`, `KIND_ELEMENT`, `KIND_KERNEL`, `KIND_DRAW`).
    pub kind: u32,
    pub program: u32,
    pub over: Over,
    pub repeat: u32,
    /// `Params`, packed: one row, or one per step.
    pub params: Vec<Vec<u32>>,
    pub inputs: Vec<PassInput>,
    /// A raw draw: vertices, blend, its targets (grids), cleared or kept.
    pub draw: Option<PassDraw>,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MaterialKind {
    Basic,
    Standard,
    /// Blinn-Phong (`phong`), and `lambert` as Phong without specular.
    Phong,
    Normal,
    Points,
    Line,
    Sprite,
    Shadow,
    /// `MeshToonMaterial`: Lambert with a stepped (gradient map or two-tone) cosine.
    Toon,
    /// `MeshDepthMaterial` (basic packing): `1 - gl_FragCoord.z`, raw.
    Depth,
    /// A user shader's surface or volume (`MaterialDesc::surface`).
    User,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Side {
    Front,
    Back,
    Both,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Blend {
    Normal,
    Additive,
    Subtractive,
    Multiply,
    None,
}

/// A colour `map`: which texture (an id the host binds with
/// `Renderer3D::upload_texture` or `set_texture_view`) and how it is sampled.
#[derive(Clone, Debug, PartialEq)]
pub struct MapDesc {
    pub texture: u32,
    /// three's `Texture.matrix` (offset, repeat, rotation, center), rows of a 3x2.
    pub transform: [f32; 6],
    /// 0 clamp, 1 repeat, 2 mirror.
    pub wrap_s: u8,
    pub wrap_t: u8,
    /// three's `flipY` (images and surfaces): sample at `1 - v`.
    pub flip_y: bool,
    pub mag_nearest: bool,
    pub min_nearest: bool,
    /// Anisotropic filtering: 0 off, then 4x, 8x, 16x.
    pub anisotropy: u8,
}

#[derive(Clone, Debug)]
pub struct MaterialDesc {
    pub kind: MaterialKind,
    /// Linear RGB (decoded from core's gamma-encoded colour, as three's
    /// `setRGB(.., SRGBColorSpace)` does).
    pub color: Vec3,
    pub opacity: f32,
    pub roughness: f32,
    pub metalness: f32,
    pub emissive: Vec3,
    pub env_intensity: f32,
    /// Phong specular colour (linear) and shininess.
    pub specular: Vec3,
    pub shininess: f32,
    pub map: Option<MapDesc>,
    /// three's latched `transparent`: blended and sorted back to front.
    pub transparent: bool,
    pub depth_write: bool,
    /// Whether the author said so.
    pub depth_write_set: bool,
    pub depth_test: bool,
    pub side: Side,
    pub blend: Blend,
    pub wireframe: bool,
    pub vertex_colors: bool,
    pub flat: bool,
    pub tone_mapped: bool,
    pub visible: bool,
    pub alpha_test: f32,
    pub size: f32,
    pub size_attenuation: bool,
    pub fog: bool,
    /// Physical: clearcoat layer (0 off) and its roughness.
    pub clearcoat: f32,
    pub clearcoat_roughness: f32,
    /// Physical: transmission (0 off), thickness, ior, attenuation distance
    /// (infinite when unset) and colour (linear).
    pub transmission: f32,
    pub thickness: f32,
    pub ior: f32,
    pub attenuation_distance: f32,
    pub attenuation_color: Vec3,
    /// `lineDashed`: (dashSize, gapSize, scale).
    pub dash: Option<[f32; 3]>,
    /// Toon: `gradientMap` (sampled at `(dotNL * 0.5 + 0.5, 0)`, red channel).
    pub gradient_map: Option<MapDesc>,
    /// `polygonOffset`: (factor, units), GL's sense (positive pushes away).
    pub polygon_offset: Option<(f32, f32)>,
    /// A user shader (v5).
    pub surface: Option<SurfaceDesc>,
    /// The maps beside `map` (v5): normal, roughness, metalness, emission, ao, alpha.
    pub maps: [Option<MapDesc>; 6],
    /// `normalScale` (x, y), ao intensity.
    pub map_scale: [f32; 3],
    /// Standard and physical: how much of the scene it mirrors in its plane (0 none), and the height over the plane
    /// a reflection fades out by (0 never).
    pub mirror: f32,
    pub mirror_fade: f32,
    /// The layers beyond three's core set (v6).
    pub layers: Layers,
    /// Standard and physical: partial changes painted over the material, bottom first (v8).
    pub stack: Vec<StackLayer>,
}

/// The most layers a material's stack holds.
pub const MAX_STACK: usize = 8;

/// Where on a surface a stack layer lands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LayerWhere {
    #[default]
    All,
    /// The rim the camera sees edge-on (N·V low).
    Rim,
    /// What faces the camera (N·V high).
    Facing,
    /// The lower part of the mesh, by its own bounds.
    Bottom,
}

/// How a stack layer breaks up inside its region.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LayerPattern {
    #[default]
    Even,
    Noise,
    /// The picture's luminance times its alpha.
    Picture,
}

/// One partial change over a material: each slot moves by `strength` × region × pattern × its amount.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StackLayer {
    pub place: LayerWhere,
    pub pattern: LayerPattern,
    pub strength: f32,
    /// 0–1: how far the region reaches.
    pub spread: f32,
    /// Noise: features per unit of the mesh's own space; picture: tiles across the UVs.
    pub scale: f32,
    pub seed: f32,
    pub picture: Option<MapDesc>,
    /// Linear colour and how far toward it; `None` leaves the colour.
    pub color: Option<(Vec3, f32)>,
    /// How far toward fully rough and fully metal, 0 none.
    pub roughness: f32,
    pub metal: f32,
}

fn read_stack(r: &mut Reader) -> Result<Vec<StackLayer>, String> {
    let n = r.u()? as usize;
    if n > MAX_STACK {
        return Err(format!("a material's stack has {n} layers, at most {MAX_STACK}"));
    }
    let unit = |v: f32, fallback: f32| or(v, fallback).clamp(0.0, 1.0);
    (0..n)
        .map(|_| {
            let kinds = r.u()?;
            let place = match kinds & 15 {
                0 => LayerWhere::All,
                1 => LayerWhere::Rim,
                2 => LayerWhere::Facing,
                3 => LayerWhere::Bottom,
                k => return Err(format!("stack layer region {k}")),
            };
            let pattern = match kinds >> 4 {
                0 => LayerPattern::Even,
                1 => LayerPattern::Noise,
                2 => LayerPattern::Picture,
                k => return Err(format!("stack layer pattern {k}")),
            };
            let strength = unit(r.f()?, 1.0);
            let spread = unit(r.f()?, 0.5);
            let scale = or(r.f()?, if pattern == LayerPattern::Picture { 1.0 } else { 4.0 }).max(0.0);
            let seed = or(r.f()?, 0.0);
            let picture = read_map(r)?;
            let color = r.color()?;
            let amount = unit(r.f()?, 1.0);
            Ok(StackLayer {
                place,
                pattern,
                strength,
                spread,
                scale,
                seed,
                picture: if pattern == LayerPattern::Picture { picture } else { None },
                color: color.map(|c| (linear_rgb(c), amount)),
                roughness: unit(r.f()?, 0.0),
                metal: unit(r.f()?, 0.0),
            })
        })
        .collect()
}

/// Where a map, roughness, normal or displacement source reads from.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Source {
    #[default]
    Uv,
    /// The texture, projected along the mesh's own axes.
    Triplanar,
    /// Procedural: scale, octaves, seed, kind (0 fbm, 1 ridged, 2 turbulence, 3 cells).
    Noise([f32; 4]),
}

/// Physical: sheen, anisotropy, iridescence; any lit material: displacement and the sources.
#[derive(Clone, Debug, Default)]
pub struct Layers {
    /// Linear, times its weight; black is none.
    pub sheen: Vec3,
    pub sheen_roughness: f32,
    /// Strength (0 off) and rotation in radians.
    pub anisotropy: f32,
    pub anisotropy_rotation: f32,
    pub anisotropy_map: Option<MapDesc>,
    /// Strength (0 off), the film's ior, its thickness range in nm.
    pub iridescence: f32,
    pub iridescence_ior: f32,
    pub iridescence_thickness: [f32; 2],
    pub iridescence_map: Option<MapDesc>,
    pub displacement_map: Option<MapDesc>,
    /// Scale, bias.
    pub displacement: [f32; 2],
    /// Map, roughness, normal, displacement.
    pub sources: [Source; 4],
    pub triplanar_sharpness: f32,
    /// A noise map's colours at 0 and 1, linear, with alpha.
    pub noise_colors: [Vec4; 2],
}

fn read_layers(r: &mut Reader, physical: bool) -> Result<Layers, String> {
    let sheen_color = r.color()?;
    let sheen = r.f()?;
    let sheen_roughness = or(r.f()?, 1.0);
    let anisotropy = or(r.f()?, 0.0);
    let anisotropy_rotation = or(r.f()?, 0.0).to_radians();
    let anisotropy_map = read_map(r)?;
    let iridescence = or(r.f()?, 0.0);
    let iridescence_ior = or(r.f()?, 1.3);
    let iridescence_thickness = [or(r.f()?, 100.0), or(r.f()?, 400.0)];
    let iridescence_map = read_map(r)?;
    let displacement_map = read_map(r)?;
    let displacement = [or(r.f()?, 1.0), or(r.f()?, 0.0)];
    let mut sources = [Source::Uv; 4];
    for s in &mut sources {
        let kind = r.u()?;
        let v = [r.f()?, r.f()?, r.f()?, r.f()?];
        *s = match kind {
            1 => Source::Triplanar,
            2 => Source::Noise(v),
            _ => Source::Uv,
        };
    }
    let triplanar_sharpness = or(r.f()?, 4.0);
    let lo = r.color()?.unwrap_or(Vec4::new(0.0, 0.0, 0.0, 1.0));
    let hi = r.color()?.unwrap_or(Vec4::ONE);
    // three's `sheen` weighs `sheenColor`; either alone turns it on.
    let sheen = match (sheen_color, sheen.is_nan()) {
        (None, true) => Vec3::ZERO,
        (c, _) => c.map(linear_rgb).unwrap_or(Vec3::ONE) * or(sheen, 1.0).max(0.0),
    };
    Ok(Layers {
        sheen: if physical { sheen } else { Vec3::ZERO },
        sheen_roughness: sheen_roughness.clamp(0.0001, 1.0),
        anisotropy: if physical { anisotropy } else { 0.0 },
        anisotropy_rotation,
        anisotropy_map,
        iridescence: if physical { iridescence.clamp(0.0, 1.0) } else { 0.0 },
        iridescence_ior,
        iridescence_thickness,
        iridescence_map,
        displacement_map,
        displacement,
        sources,
        triplanar_sharpness: triplanar_sharpness.max(1.0),
        noise_colors: [lo, hi].map(|c| linear_rgb(c).extend(c.w)),
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DrawKind {
    Mesh,
    Points,
    /// 0 strip, 1 segments, 2 loop.
    Line(u32),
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
    pub geometry: GeometryDesc,
    /// The mesh's own, then one for each of `parts`.
    pub materials: Vec<MaterialDesc>,
    /// The named parts of the geometry with a material of their own.
    pub parts: Vec<String>,
    pub world: Mat4,
    /// Per-instance local matrices (an `InstancedMesh`), or empty.
    pub instances: Vec<Mat4>,
    /// Per-instance linear colours.
    pub instance_colors: Vec<Vec3>,
    pub cast_shadow: bool,
    pub receive_shadow: bool,
    pub render_order: f32,
    /// Index in recording order (three's object id tiebreak).
    pub order: u32,
    pub particles: Option<ParticlesDesc>,
    /// A volume's box.
    pub size: Vec3,
    /// Draw arguments from a buffer, in place of the geometry's count.
    pub indirect: Option<ResourceRef>,
    pub deform: Option<DeformDesc>,
    /// The first draw of the model this is a part of: an outline goes around it whole.
    pub model: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LightKind {
    Ambient,
    Hemisphere,
    Directional,
    Point,
    Spot,
    Area,
}

#[derive(Clone, Debug)]
pub struct Light {
    pub kind: LightKind,
    /// Linear colour times intensity (×4π for point and spot).
    pub color: Vec3,
    pub ground: Vec3,
    pub position: Vec3,
    pub target: Vec3,
    pub distance: f32,
    pub decay: f32,
    pub angle: f32,
    pub penumbra: f32,
    pub shadow: Option<ShadowDesc>,
    /// Area light: half extents along the light's world X and Y (three's
    /// `halfWidth`/`halfHeight`, rotation only).
    pub half_width: Vec3,
    pub half_height: Vec3,
    /// A sky's sun: infinitely far, so its shadow is placed around the scene; `position` is only the way to it.
    pub distant: bool,
}

impl Light {
    /// The sun of a sky, `color` its light on a surface that faces it. A real one is half a degree wide: a sharp shadow.
    fn sky_sun(direction: Vec3, color: Vec3) -> Light {
        Light {
            kind: LightKind::Directional,
            color,
            ground: Vec3::ZERO,
            position: direction,
            target: Vec3::ZERO,
            distance: 0.0,
            decay: 2.0,
            angle: 0.0,
            penumbra: 0.0,
            shadow: Some(ShadowDesc { softness: 0.1, extent: f32::NAN }),
            half_width: Vec3::ZERO,
            half_height: Vec3::ZERO,
            distant: true,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ShadowDesc {
    pub softness: f32,
    /// NaN when unset (derived from the scene bounds).
    pub extent: f32,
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
    pub fov: f32,
    pub zoom: f32,
    pub frustum_height: f32,
    pub near: f32,
    pub far: f32,
    pub distance: f32,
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
    pub tone: ToneMapping,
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
    /// Volumetric fog (v5).
    pub air: Option<AirDesc>,
    pub post: Vec<PostDesc>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            tone: ToneMapping::Aces,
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
            air: None,
            post: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Scene {
    pub draws: Vec<Draw>,
    pub lights: Vec<Light>,
    pub camera: Option<CameraDesc>,
    pub settings: Settings,
    /// Op kinds recorded but not drawn (models, unsupported geometry), for
    /// the page's coverage readout.
    pub skipped: Vec<&'static str>,
    /// Geometry defs this frame introduces (id, geometry), and every def id the
    /// stream refers to (hidden draws included): what the renderer keeps.
    pub geometry_defs: Vec<(u32, GeometryDesc)>,
    pub geometry_refs: Vec<u32>,
    /// What the scene's GPU programs keep (v5).
    pub programs: Vec<GpuProgramDesc>,
}

// ─── three.js math ───────────────────────────────────────────────────────────

pub fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn linear_rgb(c: Vec4) -> Vec3 {
    Vec3::new(srgb_to_linear(c.x), srgb_to_linear(c.y), srgb_to_linear(c.z))
}

/// three's `Quaternion.setFromEuler`: order "ABC" composes qA·qB·qC.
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

fn rotation_of(m: &Mat4) -> Quat {
    let c = |v: Vec4| {
        let v = v.truncate();
        let l = v.length();
        if l > 0.0 { v / l } else { v }
    };
    Quat::from_mat3(&Mat3::from_cols(c(m.x_axis), c(m.y_axis), c(m.z_axis))).normalize()
}

// ─── Decoder ─────────────────────────────────────────────────────────────────

struct Reader<'a> {
    refs: Vec<u32>,
    w: &'a [u32],
    i: usize,
}

impl Reader<'_> {
    fn u(&mut self) -> Result<u32, String> {
        let v = *self.w.get(self.i).ok_or("scene stream truncated")?;
        self.i += 1;
        Ok(v)
    }
    fn f(&mut self) -> Result<f32, String> {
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
        Ok(s.iter().map(|b| f32::from_bits(*b)).collect())
    }
    fn words(&mut self, n: usize) -> Result<Vec<u32>, String> {
        let s = self.w.get(self.i..self.i + n).ok_or("scene stream truncated")?;
        self.i += n;
        Ok(s.to_vec())
    }
    /// A colour slot: flag, then gamma-encoded RGBA.
    fn color(&mut self) -> Result<Option<Vec4>, String> {
        let has = self.u()? != 0;
        let c = self.v4()?;
        Ok(has.then_some(c))
    }
    fn resource(&mut self) -> Result<Option<ResourceRef>, String> {
        let (program, resource) = (self.u()?, self.u()?);
        Ok((program != NONE).then_some(ResourceRef { program, resource }))
    }
    fn list<T>(&mut self, read: impl Fn(&mut Self) -> Result<T, String>) -> Result<Vec<T>, String> {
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

fn or(v: f32, d: f32) -> f32 {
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
        Ok(t)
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
            let d = std::f32::consts::PI / 180.0;
            euler_quat(r.x * d, r.y * d, r.z * d, order)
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
            match vertices {
                Some(vertices) => GeometryDesc::Gpu { vertices, indices, count },
                None => GeometryDesc::Unsupported(17),
            }
        }
        other => GeometryDesc::Unsupported(other),
    })
}

fn read_texture_use(r: &mut Reader) -> Result<TextureUse, String> {
    Ok(match r.u()? {
        1 => read_map(r)?.map_or(TextureUse::None, TextureUse::Map),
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
    Ok((EnvDesc { source, intensity, weight, rotation }, sun))
}

fn read_shader(r: &mut Reader) -> Result<ShaderUse, String> {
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
            _ => PassInput::Buffer(at),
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
    Ok(PassDesc { kind, program, over, repeat, params, inputs, draw })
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
        init: r.list(read_pass)?,
        passes: r.list(read_pass)?,
    })
}

/// A texture slot: flag, id, three's uv matrix (2 rows), sampler flags.
fn read_map(r: &mut Reader) -> Result<Option<MapDesc>, String> {
    let has_map = r.u()? != 0;
    let texture = r.u()?;
    let transform = [r.f()?, r.f()?, r.f()?, r.f()?, r.f()?, r.f()?];
    let map_flags = r.u()?;
    Ok(has_map.then_some(MapDesc {
        texture,
        transform,
        wrap_s: (map_flags & 3) as u8,
        wrap_t: ((map_flags >> 2) & 3) as u8,
        flip_y: map_flags & 16 != 0,
        mag_nearest: map_flags & 32 != 0,
        min_nearest: map_flags & 64 != 0,
        anisotropy: ((map_flags >> 7) & 3) as u8,
    }))
}

fn read_material(r: &mut Reader) -> Result<MaterialDesc, String> {
    let ty = r.u()?;
    let color = r.color()?;
    let opacity = r.f()?;
    let roughness = r.f()?;
    let metalness = r.f()?;
    let emission = r.color()?;
    let emission_strength = or(r.f()?, 1.0);
    let env_intensity = or(r.f()?, 1.0);
    let flags = r.u()?;
    let faces = r.u()?;
    let blend = r.u()?;
    let alpha_test = or(r.f()?, 0.0);
    let size = r.f()?;
    let specular = r.color()?;
    let shininess = or(r.f()?, 30.0);
    let map = read_map(r)?;
    let clearcoat = or(r.f()?, 0.0);
    let clearcoat_roughness = or(r.f()?, 0.0);
    let transmission = or(r.f()?, 0.0);
    let thickness = or(r.f()?, 0.0);
    let ior = or(r.f()?, 1.5);
    let attenuation_distance = or(r.f()?, f32::INFINITY);
    let attenuation_color = r.color()?.map(linear_rgb).unwrap_or(Vec3::ONE);
    let dash = [or(r.f()?, 3.0), or(r.f()?, 1.0), or(r.f()?, 1.0)];
    let gradient_map = read_map(r)?;
    let polygon_offset = (or(r.f()?, 0.0), or(r.f()?, 0.0));
    // v5: the other maps, and a user shader.
    let mut maps: [Option<MapDesc>; 6] = Default::default();
    let mut map_scale = [1.0; 3];
    if r.u()? != 0 {
        for m in &mut maps {
            *m = read_map(r)?;
        }
        map_scale = [or(r.f()?, 1.0), or(r.f()?, 1.0), or(r.f()?, 1.0)];
    }
    let mirror = or(r.f()?, 0.0);
    let mirror_fade = or(r.f()?, 0.0);
    let surface = if matches!(ty, 15 | 16) {
        Some(SurfaceDesc { shader: read_shader(r)?, mirror: r.u()? != 0, reach: or(r.f()?, 0.0), steps: r.u()?, volume: ty == 16 })
    } else {
        None
    };
    // v6: sheen, anisotropy, iridescence, displacement, triplanar and noise sources.
    let layers = if r.u()? != 0 { read_layers(r, ty == 2)? } else { Layers::default() };
    // v8: the stack, behind its flag.
    let stack = if flags & 4096 != 0 { read_stack(r)? } else { Vec::new() };

    let kind = match ty {
        0 => MaterialKind::Basic,
        3 | 4 => MaterialKind::Phong,
        5 => MaterialKind::Normal,
        6 => MaterialKind::Points,
        7 | 8 => MaterialKind::Line,
        9 => MaterialKind::Sprite,
        10 => MaterialKind::Shadow,
        11 => MaterialKind::Toon,
        13 => MaterialKind::Depth,
        15 | 16 => MaterialKind::User,
        _ => MaterialKind::Standard,
    };
    // A colour's alpha stands in for `opacity` when that is unset.
    let color_alpha = color.map(|c| c.w).unwrap_or(1.0);
    let opacity_v = if opacity.is_nan() { color_alpha } else { opacity };
    // three's `needsBlending`: explicit flag, opacity < 1, a translucent colour.
    let explicit_transparent = flags & 1 != 0;
    let physical = ty == 2;
    let transmission = if physical { transmission } else { 0.0 };
    let blends =
        explicit_transparent || ty == 16 || (ty == 15 && blend != 0) || maps[5].is_some() || (!opacity.is_nan() && opacity < 1.0) || color_alpha < 1.0 || transmission > 0.0;
    let default_color = match kind {
        MaterialKind::Shadow => Vec3::ZERO,
        _ => Vec3::ONE,
    };
    Ok(MaterialDesc {
        kind,
        color: color.map(linear_rgb).unwrap_or(default_color),
        opacity: opacity_v,
        roughness: or(roughness, 1.0),
        metalness: or(metalness, 0.0),
        emissive: emission.map(linear_rgb).unwrap_or(Vec3::ZERO) * emission_strength,
        env_intensity,
        specular: match ty {
            3 => Vec3::ZERO,
            _ => specular.map(linear_rgb).unwrap_or(Vec3::splat(srgb_to_linear(0x11 as f32 / 255.0))),
        },
        // Lambert has no specular lobe at all (not even Phong's Fresnel
        // with a black specular colour); -1 marks it.
        shininess: if ty == 3 { -1.0 } else { shininess.max(1e-4) },
        map,
        // A shadow material is always transparent in three.
        transparent: blends || kind == MaterialKind::Shadow,
        depth_write: if flags & 256 != 0 { flags & 512 != 0 } else { !blends },
        depth_write_set: flags & 256 != 0,
        depth_test: flags & 128 == 0,
        // A volume draws its far side, so a camera inside it still sees it.
        side: match faces {
            _ if ty == 16 => Side::Back,
            1 => Side::Back,
            2 => Side::Both,
            _ => Side::Front,
        },
        blend: match blend {
            1 => Blend::Additive,
            2 => Blend::Subtractive,
            3 => Blend::Multiply,
            4 => Blend::None,
            _ => Blend::Normal,
        },
        wireframe: flags & 4 != 0,
        vertex_colors: flags & 8 != 0,
        flat: flags & 16 != 0,
        tone_mapped: flags & 32 == 0,
        visible: flags & 64 == 0,
        alpha_test,
        size: or(size, 1.0),
        size_attenuation: flags & 1024 == 0,
        fog: true,
        clearcoat: if physical { clearcoat.clamp(0.0, 1.0) } else { 0.0 },
        clearcoat_roughness,
        transmission,
        thickness,
        // Standard's fixed F0 of 0.04 is ior 1.5.
        ior: if physical { ior } else { 1.5 },
        attenuation_distance,
        attenuation_color,
        dash: (ty == 8).then_some(dash),
        gradient_map: if ty == 11 { gradient_map } else { None },
        polygon_offset: (flags & 2048 != 0).then_some(polygon_offset),
        surface,
        maps,
        map_scale,
        mirror: if matches!(ty, 1 | 2) { mirror.max(0.0) } else { 0.0 },
        mirror_fade: mirror_fade.max(0.0),
        layers,
        stack: if matches!(ty, 1 | 2) { stack } else { Vec::new() },
    })
}

struct Frame {
    world: Mat4,
    visible: bool,
}

/// Decodes a scene stream (see `docs-3d-renderer.md`).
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
    s.tone = match r.u()? {
        0 => ToneMapping::None,
        1 => ToneMapping::Linear,
        2 => ToneMapping::Reinhard,
        3 => ToneMapping::Cineon,
        5 => ToneMapping::AgX,
        6 => ToneMapping::Neutral,
        _ => ToneMapping::Aces,
    };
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
    // v5: volumetric fog, post.
    if r.u()? != 0 {
        s.air = Some(AirDesc { shader: read_shader(&mut r)?, steps: r.u()?, reach: r.f()? });
    }
    s.post = r.list(|r| {
        Ok(match r.u()? {
            0 => PostDesc::Shader(read_shader(r)?),
            1 => PostDesc::Bloom { threshold: or(r.f()?, 1.0), strength: or(r.f()?, 0.6), radius: or(r.f()?, 0.6) },
            2 => PostDesc::Ssao { radius: or(r.f()?, 0.5), intensity: or(r.f()?, 1.0) },
            3 => PostDesc::Dof { focus: r.f()?, aperture: or(r.f()?, 0.02), max_blur: or(r.f()?, 0.02) },
            4 => PostDesc::Outline { color: r.color()?.unwrap_or(Vec4::W), thickness: r.f()? },
            _ => PostDesc::Ssr { strength: or(r.f()?, 1.0), reach: r.f()?, thickness: r.f()? },
        })
    })?;

    let count = r.u()? as usize;
    let mut stack = vec![Frame { world: Mat4::IDENTITY, visible: true }];
    // Shadow flags ride on each drawable's own transform (core copies the
    // scope's onto ops that state none), so groups don't pass them down.
    let mut order = 0u32;
    for _ in 0..count {
        let op = r.u()?;
        let top = stack.last().map(|f| (f.world, f.visible)).unwrap_or((Mat4::IDENTITY, true));
        match op {
            1 => {
                let t = Transform::read(&mut r)?;
                let world = top.0 * t.local(&top.0, false);
                stack.push(Frame { world, visible: top.1 && !t.hidden });
            }
            2 => {
                if stack.len() > 1 {
                    stack.pop();
                }
            }
            3 => {
                let ty = r.u()?;
                let color = r.color()?;
                let intensity = or(r.f()?, 1.0);
                let sky = r.color()?;
                let ground = r.color()?;
                let distance = or(r.f()?, 0.0);
                let decay = or(r.f()?, 2.0);
                let angle = r.f()?;
                let penumbra = or(r.f()?, 0.0);
                let has_target = r.u()? != 0;
                let target = r.v3()?;
                let casts = r.u()? != 0;
                let softness = or(r.f()?, 0.5);
                let extent = r.f()?;
                let width = or(r.f()?, 10.0);
                let height = or(r.f()?, 10.0);
                let t = Transform::read(&mut r)?;
                if !(top.1 && !t.hidden) {
                    continue;
                }
                let world = top.0 * t.local(&top.0, true);
                let kind = match ty {
                    0 => LightKind::Ambient,
                    1 => LightKind::Hemisphere,
                    2 => LightKind::Directional,
                    3 => LightKind::Point,
                    4 => LightKind::Spot,
                    _ => LightKind::Area,
                };
                let scale = if matches!(kind, LightKind::Point | LightKind::Spot) { 4.0 * std::f32::consts::PI } else { 1.0 };
                let (c, g) = if kind == LightKind::Hemisphere {
                    (sky.map(linear_rgb).unwrap_or(Vec3::ONE), ground.map(linear_rgb).unwrap_or(Vec3::ONE))
                } else {
                    (color.map(linear_rgb).unwrap_or(Vec3::ONE), Vec3::ZERO)
                };
                scene.lights.push(Light {
                    kind,
                    color: c * intensity * scale,
                    ground: g * intensity,
                    position: world.w_axis.truncate(),
                    target: if has_target { target } else { Vec3::ZERO },
                    distance,
                    decay,
                    angle: if angle.is_nan() { std::f32::consts::PI / 3.0 } else { angle.to_radians() },
                    penumbra,
                    shadow: casts.then_some(ShadowDesc { softness, extent }),
                    half_width: rotation_of(&world) * Vec3::new(width * 0.5, 0.0, 0.0),
                    half_height: rotation_of(&world) * Vec3::new(0.0, height * 0.5, 0.0),
                    distant: false,
                });
            }
            4 => {
                let kind = if r.u()? == 1 { CameraKind::Orthographic } else { CameraKind::Perspective };
                let t = Transform::read(&mut r)?;
                let (fov, zoom, fh, near, far, distance) = (r.f()?, r.f()?, r.f()?, r.f()?, r.f()?, r.f()?);
                scene.camera = Some(CameraDesc {
                    kind,
                    world: top.0 * t.local(&top.0, true),
                    fov: or(fov, 50.0),
                    zoom: or(zoom, 1.0),
                    frustum_height: or(fh, 10.0),
                    near,
                    far,
                    distance,
                });
            }
            5..=9 => {
                let geometry = if op == 9 { GeometryDesc::SpriteQuad } else { read_geometry(&mut r)? };
                let mut materials = vec![read_material(&mut r)?];
                let mut parts = Vec::new();
                if matches!(op, 5 | 6) {
                    for _ in 0..r.u()? {
                        parts.push(r.text()?);
                        materials.push(read_material(&mut r)?);
                    }
                }
                let mode = if op == 8 { r.u()? } else { 0 };
                // A GPU geometry's own draw arguments (v5).
                let indirect = if matches!(geometry, GeometryDesc::Gpu { .. }) { r.resource()? } else { None };
                let t = Transform::read(&mut r)?;
                let mut instances = Vec::new();
                let mut instance_colors = Vec::new();
                if op == 6 {
                    let n = r.u()?;
                    for _ in 0..n {
                        let it = Transform::read(&mut r)?;
                        instances.push(it.local(&Mat4::IDENTITY, false));
                    }
                    let nc = r.u()?;
                    for _ in 0..nc {
                        instance_colors.push(linear_rgb(r.v4()?));
                    }
                }
                if !(top.1 && !t.hidden) {
                    continue;
                }
                if let GeometryDesc::Unsupported(ty) = geometry {
                    let _ = ty;
                    scene.skipped.push("geometry");
                    continue;
                }
                let world = top.0 * t.local(&top.0, false);
                let (cast, receive) = t.shadow.unwrap_or((true, true));
                scene.draws.push(Draw {
                    kind: match op {
                        7 => DrawKind::Points,
                        8 => DrawKind::Line(mode),
                        9 => DrawKind::Sprite,
                        _ => DrawKind::Mesh,
                    },
                    geometry,
                    materials,
                    parts,
                    world,
                    instances,
                    instance_colors,
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    particles: None,
                    size: Vec3::ONE,
                    indirect,
                    deform: None,
                    model: None,
                });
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
                if !(top.1 && !t.hidden) {
                    continue;
                }
                let (cast, receive) = t.shadow.unwrap_or((true, true));
                scene.draws.push(Draw {
                    kind: DrawKind::Particles,
                    geometry,
                    materials: vec![material],
                    parts: Vec::new(),
                    world: top.0 * t.local(&top.0, false),
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    cast_shadow: cast,
                    receive_shadow: receive,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    indirect: particles.indirect,
                    particles: Some(particles),
                    size: Vec3::ONE,
                    deform: None,
                    model: None,
                });
                order += 1;
            }
            12 => {
                let size = Vec3::new(or(r.f()?, 1.0), or(r.f()?, 1.0), or(r.f()?, 1.0));
                let material = read_material(&mut r)?;
                let t = Transform::read(&mut r)?;
                if !(top.1 && !t.hidden) {
                    continue;
                }
                scene.draws.push(Draw {
                    kind: DrawKind::Volume,
                    geometry: GeometryDesc::Volume(size),
                    materials: vec![material],
                    parts: Vec::new(),
                    world: top.0 * t.local(&top.0, false),
                    instances: Vec::new(),
                    instance_colors: Vec::new(),
                    cast_shadow: false,
                    receive_shadow: false,
                    render_order: t.render_order.unwrap_or(0.0),
                    order,
                    particles: None,
                    size,
                    indirect: None,
                    deform: None,
                    model: None,
                });
                order += 1;
            }
            10 => {
                let t = Transform::read(&mut r)?;
                let shown = top.1 && !t.hidden;
                let world = top.0 * t.local(&top.0, false);
                let (cast, receive) = t.shadow.unwrap_or((true, true));
                let first = order;
                for _ in 0..r.u()? {
                    let kind = match r.u()? {
                        1 => DrawKind::Points,
                        2 => DrawKind::Line(1),
                        _ => DrawKind::Mesh,
                    };
                    let geometry = read_geometry(&mut r)?;
                    let material = read_material(&mut r)?;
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
                    scene.draws.push(Draw {
                        kind,
                        geometry,
                        materials: vec![material],
                        parts: Vec::new(),
                        world: if places.len() == 1 { world * places[0] } else { world },
                        instances: if places.len() == 1 { Vec::new() } else { places },
                        instance_colors: Vec::new(),
                        cast_shadow: cast,
                        receive_shadow: receive,
                        render_order: t.render_order.unwrap_or(0.0),
                        order,
                        particles: None,
                        size: Vec3::ONE,
                        indirect: None,
                        deform: (flags != 0).then_some(deform),
                        model: Some(first),
                    });
                    order += 1;
                }
            }
            other => return Err(format!("unknown scene op {other}")),
        }
    }
    let n = r.u()?;
    for _ in 0..n {
        let id = r.u()?;
        scene.geometry_defs.push((id, read_geometry(&mut r)?));
    }
    scene.programs = r.list(read_program)?;
    scene.geometry_refs = r.refs;
    Ok(scene)
}
