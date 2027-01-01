//! What a drawable is made of: the one lit material, unlit and toon as ways of shading it, lines, points, sprites,
//! shadows, two debug views and user shaders, decoded from the block `web/src/r3d/materials.ts` writes.

use crate::programs::{Programs3D, Uses};
use crate::scene::{Reader, ShaderUse, SurfaceDesc, linear_rgb, or, read_shader};
use glam::{Vec3, Vec4};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum MaterialKind {
    #[default]
    Lit,
    /// Its own colour, whatever the light.
    Unlit,
    /// Flat bands of light, from a ramp or two of them.
    Toon,
    Normal,
    /// Nearer is whiter.
    Depth,
    Points,
    Line,
    Sprite,
    /// Only the shadows that fall on it.
    Shadow,
    /// A user shader's surface or volume (`MaterialDesc::surface`).
    User,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Side {
    #[default]
    Front,
    Back,
    Both,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Blend {
    #[default]
    Normal,
    Additive,
    Subtractive,
    Multiply,
    None,
}

/// A picture: which texture (an id the host binds with `Renderer3D::upload_texture` or `set_texture_view`) and how it
/// is sampled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct MapDesc {
    pub texture: u32,
    /// 0 clamp, 1 repeat, 2 mirror.
    pub wrap_s: u8,
    pub wrap_t: u8,
    /// Its first row is the top: sampled at `1 - v`.
    pub flip_y: bool,
    pub mag_nearest: bool,
    pub min_nearest: bool,
    /// Anisotropic filtering: 0 off, then 4x, 8x, 16x.
    pub anisotropy: u8,
    /// It lies where the mesh's second uvs say, whatever place the material's other pictures have.
    pub second: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Projection {
    #[default]
    Uv,
    /// From three sides, along the mesh's own axes.
    Object,
    /// The same along the world's, so neighbouring meshes run on from one another.
    World,
}

/// Where all of a material's pictures lie.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub projection: Projection,
    /// Rows of a 3x2, from uvs (or metres, where [`metres`](Self::metres) says so) to tiles.
    pub rows: [f32; 6],
    /// The uvs are wanted in metres on the mesh's surface.
    pub metres: bool,
    /// How sharply a projection's sides hand over.
    pub sharpness: f32,
    /// How many places in a tile, across and up, patches of the surface are read from, so its repeat doesn't show.
    pub breakup: Option<[u32; 2]>,
    /// Where the colour picture lies, when not with the others.
    pub fill: Option<FillPlace>,
}

/// A colour picture laid by itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FillPlace {
    /// Over the mesh's box, seen from the front; else by the mesh's own uvs.
    pub object: bool,
    /// Rows of a 3x2, from the box's 0 to 1 or from uvs.
    pub rows: [f32; 6],
}

impl Default for Placement {
    fn default() -> Self {
        Placement { projection: Projection::Uv, rows: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0], metres: false, sharpness: 4.0, breakup: None, fill: None }
    }
}

/// The pictures of a lit material, by what they hold.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Maps {
    pub color: Option<MapDesc>,
    pub normal: Option<MapDesc>,
    pub emission: Option<MapDesc>,
    /// Red.
    pub height: Option<MapDesc>,
    /// Red, green, blue as glTF packs them: one texture may be all three.
    pub occlusion: Option<MapDesc>,
    pub roughness: Option<MapDesc>,
    pub metalness: Option<MapDesc>,
    /// Green.
    pub opacity: Option<MapDesc>,
    /// Red and green a direction, blue how much.
    pub brushed: Option<MapDesc>,
    /// Green.
    pub film: Option<MapDesc>,
}

impl Maps {
    fn any(&self) -> bool {
        [&self.color, &self.normal, &self.emission, &self.height, &self.occlusion, &self.roughness, &self.metalness, &self.opacity, &self.brushed, &self.film].iter().any(|m| m.is_some())
    }
}

/// Procedural: scale, octaves, seed, kind (0 fbm, 1 ridged, 2 turbulence, 3 cells).
pub type Noise = [f32; 4];

/// What noise takes a picture's place: colour, roughness, normal, height.
#[derive(Clone, Debug, PartialEq)]
pub struct Noises {
    pub of: [Option<Noise>; 4],
    /// A noise colour's ends, linear, with alpha.
    pub colors: [Vec4; 2],
}

impl Default for Noises {
    fn default() -> Self {
        Noises { of: [None; 4], colors: [Vec4::new(0.0, 0.0, 0.0, 1.0), Vec4::ONE] }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Relief {
    /// How strongly the normal map tilts the surface, and the occlusion darkens it.
    pub normal: f32,
    pub occlusion: f32,
    /// How much higher the height picture's white stands than its black, and the brightness that stays.
    pub height: f32,
    pub level: f32,
    /// Whether each pixel looks for the heights, which leave the mesh as it is.
    pub by_pixels: bool,
}

impl Default for Relief {
    fn default() -> Self {
        Relief { normal: 1.0, occlusion: 1.0, height: 0.0, level: 0.5, by_pixels: false }
    }
}

/// A layer that covers `amount` of the surface.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Coat {
    pub amount: f32,
    pub roughness: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sheen {
    /// Linear, times its amount; black is none.
    pub color: Vec3,
    pub roughness: f32,
}

/// Light that goes in and comes out elsewhere.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Subsurface {
    pub amount: f32,
    /// Linear: the tint of what comes through.
    pub color: Vec3,
    /// How far the farthest of red, green and blue goes, in metres.
    pub radius: f32,
}

impl Subsurface {
    /// How far each of red, green and blue goes.
    pub fn reach(&self) -> Vec3 {
        (self.color / self.color.max_element().max(1e-6)).max(Vec3::splat(0.05)) * self.radius.max(1e-6)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Glass {
    pub amount: f32,
    pub thickness: f32,
    /// What white light is (linear) after `depth` of it.
    pub tint: Vec3,
    pub depth: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Brushed {
    pub amount: f32,
    /// Radians.
    pub angle: f32,
    /// 1 where green in its map points the way v runs, -1 where it points against it.
    pub up: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Film {
    pub amount: f32,
    pub ior: f32,
    /// Nanometres, where its picture is black and white.
    pub thickness: [f32; 2],
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Reflect {
    /// How much of the scene it mirrors in its plane, and the height over the plane a reflection fades out by (0 never).
    pub amount: f32,
    pub fade: f32,
}

#[derive(Clone, Debug)]
pub struct MaterialDesc {
    pub kind: MaterialKind,
    /// Linear.
    pub color: Vec3,
    pub opacity: f32,
    /// How solid it is where no layer lies on it.
    pub strength: f32,
    /// Blended, and sorted back to front.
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
    /// Factor, units; positive pushes away.
    pub polygon_offset: Option<(f32, f32)>,
    /// Points.
    pub size: f32,
    pub size_attenuation: bool,
    /// Sprites, in radians.
    pub turn: f32,
    /// Lines: dash, gap, scale.
    pub dash: Option<[f32; 3]>,
    pub surface: Option<SurfaceDesc>,
    /// What an author has it do with light, in place of what it does by itself.
    pub lighting: Option<ShaderUse>,

    pub roughness: f32,
    pub metalness: f32,
    /// Linear, times its strength.
    pub emission: Vec3,
    /// How much of the environment's light it takes.
    pub environment: f32,
    pub ior: f32,
    pub maps: Maps,
    pub place: Placement,
    pub noise: Noises,
    pub relief: Relief,
    pub coat: Coat,
    pub sheen: Sheen,
    pub subsurface: Subsurface,
    pub glass: Glass,
    pub brushed: Brushed,
    pub film: Film,
    pub mirror: Reflect,
    /// Materials laid over this one, bottom first.
    pub layers: Vec<StackLayer>,
    /// The scripts of where they lie, each with the values of all that have it (`gather_masks`).
    pub masks: Vec<ShaderUse>,
    /// Toon: its light from dark to bright, in red.
    pub ramp: Option<MapDesc>,
    /// The same for all that were told the same.
    pub told: u64,
}

impl Default for MaterialDesc {
    fn default() -> Self {
        MaterialDesc {
            kind: MaterialKind::Lit,
            color: Vec3::ONE,
            opacity: 1.0,
            strength: 1.0,
            transparent: false,
            depth_write: true,
            depth_write_set: false,
            depth_test: true,
            side: Side::Front,
            blend: Blend::Normal,
            wireframe: false,
            vertex_colors: false,
            flat: false,
            tone_mapped: true,
            visible: true,
            alpha_test: 0.0,
            polygon_offset: None,
            size: 1.0,
            size_attenuation: true,
            turn: 0.0,
            dash: None,
            surface: None,
            lighting: None,
            roughness: 1.0,
            metalness: 0.0,
            emission: Vec3::ZERO,
            environment: 1.0,
            ior: 1.5,
            maps: Maps::default(),
            place: Placement::default(),
            noise: Noises::default(),
            relief: Relief::default(),
            coat: Coat::default(),
            sheen: Sheen::default(),
            subsurface: Subsurface::default(),
            glass: Glass::default(),
            brushed: Brushed::default(),
            film: Film::default(),
            mirror: Reflect::default(),
            layers: Vec::new(),
            masks: Vec::new(),
            ramp: None,
            told: 0,
        }
    }
}

impl MaterialDesc {
    /// Whether it is lit as the real thing: by what it says itself or by an author's `fn surface`.
    pub fn lit(&self, lines: bool) -> bool {
        !lines && (self.kind == MaterialKind::Lit || self.surface.as_ref().is_some_and(|s| !s.volume))
    }

    /// Whether its pictures lie by metres on the mesh's own uvs.
    pub fn in_metres(&self) -> bool {
        self.place.metres && self.place.projection == Projection::Uv && self.maps.any()
    }

    /// Whether it asks how the mesh's uvs lie on it (`charts`).
    pub fn reads_lay(&self) -> bool {
        self.in_metres() || (self.lit(false) && self.brushed.amount != 0.0) || self.layers.iter().any(|l| l.material.reads_lay())
    }

    fn shades(&self, lines: bool) -> bool {
        !lines && matches!(self.kind, MaterialKind::Lit | MaterialKind::Toon)
    }

    /// Whether some of what it covers may not be drawn.
    pub fn cuts(&self) -> bool {
        self.alpha_test > 0.0 || self.dash.is_some()
    }

    /// Whether a picture is read beside its colour's.
    pub fn mapped(&self, lines: bool) -> bool {
        let m = &self.maps;
        m.opacity.is_some() || (self.shades(lines) && [&m.normal, &m.emission, &m.occlusion, &m.roughness, &m.metalness].iter().any(|m| m.is_some()))
    }

    /// Whether any picture is read, or an author's shader may ask where one would lie.
    pub fn pictured(&self) -> bool {
        self.surface.is_some() || self.any(|m| m.maps.any())
    }

    /// Whether a noise is read, of its heights too.
    pub fn noisy(&self, lines: bool) -> bool {
        let [color, roughness, normal, height] = self.noise.of.each_ref().map(|n| n.is_some());
        color || (self.shades(lines) && (roughness || normal)) || (height && (self.moves(lines) || self.sunk(lines)))
    }

    /// Whether its pictures are projected from three sides.
    pub fn projected(&self) -> bool {
        self.place.projection != Projection::Uv
    }

    /// Whether a part of its light, beside its own sheen, is there, on it or on a material laid over it.
    pub fn has(&self, lines: bool, part: impl Fn(&MaterialDesc) -> bool) -> bool {
        self.lit(lines) && self.any(part)
    }

    fn layered(&self) -> bool {
        self.has(false, |m| m.sheen.color != Vec3::ZERO || m.brushed.amount != 0.0 || m.film.amount > 0.0 || m.coat.amount > 0.0 || m.glass.amount > 0.0)
    }

    /// Whether it, or a material laid over it, is so.
    pub fn any(&self, is: impl Fn(&MaterialDesc) -> bool) -> bool {
        is(self) || self.layers.iter().any(|l| is(&l.material))
    }

    /// Whether light goes through some of it.
    pub fn glassy(&self) -> bool {
        self.any(|m| m.glass.amount > 0.0)
    }

    /// How far light gets into it, and how much, where most does: a mesh has one reach.
    pub fn inside(&self) -> Subsurface {
        let all = || std::iter::once(self).chain(self.layers.iter().map(|l| &*l.material)).map(|m| m.subsurface).filter(|s| s.amount > 0.0 && s.radius > 0.0);
        let deepest = all().max_by(|a, b| a.radius.total_cmp(&b.radius)).unwrap_or(self.subsurface);
        Subsurface { amount: all().map(|s| s.amount).fold(0.0, f32::max), ..deepest }
    }

    /// Whether its layers take more than a colour, a roughness and a metalness: `RICH` in `mesh/frame.wgsl`.
    pub fn rich(&self, lines: bool) -> bool {
        let more = |m: &MaterialDesc| {
            m.layered() || m.scatters(false) || m.maps.any() || m.noise.of.iter().any(|n| n.is_some()) || m.emission != Vec3::ZERO || m.ior != 1.5
        };
        self.stacked(lines) && (self.strength < 1.0 || more(self) || self.layers.iter().any(|l| more(&l.material)))
    }

    /// Whether anything is painted over it.
    pub fn stacked(&self, lines: bool) -> bool {
        self.lit(lines) && !self.layers.is_empty()
    }

    /// Whether something lies on its edges, in its creases or on top.
    pub fn worn(&self, lines: bool) -> bool {
        self.stacked(lines) && self.layers.iter().flat_map(StackLayer::masks).any(|k| k.place.steps())
    }

    /// Whether a layer lies under many masks, or an author's, or stands out where one that has no step of its own ends.
    pub fn masked(&self, lines: bool) -> bool {
        self.stacked(lines) && self.layers.iter().any(|l| !l.also.is_empty() || l.masks().any(|k| k.pattern == LayerPattern::Written || l.height != 0.0 && !k.place.steps()))
    }

    /// Finds which scripts say where its layers lie, and hands each the values of all that have it; `once`: those of one source are
    /// one. A layer whose script isn't there lies nowhere.
    pub(crate) fn gather_masks(&mut self, programs: &Programs3D, once: bool) {
        let mut uses = Uses::default();
        for k in self.layers.iter_mut().flat_map(|l| std::iter::once(&mut l.mask).chain(&mut l.also)) {
            k.written = (0, 0);
            let Some((shader, program)) = k.script.as_ref().and_then(|s| Some((s, programs.get(&s.program)?))) else { continue };
            let (i, at) = if once {
                uses.add(shader, program)
            } else {
                uses.0.push((shader.clone(), program.clone()));
                (uses.0.len() - 1, 0)
            };
            k.written = (i + 1, at);
        }
        self.masks = uses.0.into_iter().map(|(shader, _)| shader).collect();
    }

    /// Whether that takes the mesh's own folds.
    pub fn folds(&self, lines: bool) -> bool {
        self.stacked(lines) && self.layers.iter().flat_map(StackLayer::masks).any(|k| matches!(k.place, LayerWhere::Edges | LayerWhere::Creases))
    }

    /// Whether its pictures hide that they repeat.
    pub fn broken(&self) -> bool {
        self.any(|m| m.place.breakup.is_some())
    }

    /// Whether a picture of its own lies by the mesh's second uvs.
    pub fn second(&self) -> bool {
        let m = &self.maps;
        [m.color, m.normal, m.occlusion, m.roughness, m.metalness, m.opacity, m.emission].iter().flatten().any(|o| o.second)
    }

    /// Whether light gets into it.
    pub fn scatters(&self, lines: bool) -> bool {
        self.lit(lines) && self.any(|m| m.subsurface.amount > 0.0 && m.subsurface.radius > 0.0)
    }

    /// Whether a picture, noise or layer makes it smoother in places than its own roughness says.
    pub fn varies(&self) -> bool {
        self.maps.roughness.is_some() || self.noise.of[1].is_some() || !self.layers.is_empty()
    }

    fn has_heights(&self) -> bool {
        self.relief.height != 0.0 && (self.maps.height.is_some() || self.noise.of[3].is_some())
    }

    /// Whether its heights move a mesh's vertices.
    pub fn moves(&self, lines: bool) -> bool {
        !lines && !self.relief.by_pixels && self.has_heights()
    }

    /// Whether each pixel looks for them instead: `SUNK` in `mesh/frame.wgsl`.
    pub fn sunk(&self, lines: bool) -> bool {
        !lines && self.relief.by_pixels && self.has_heights()
    }

    /// Whether what it has cut away is missing from its shadow too.
    pub fn cut_out(&self) -> bool {
        self.alpha_test > 0.0 && self.surface.is_none()
    }

    /// How far its height may move a vertex, for bounds.
    pub fn reach(&self) -> f32 {
        let moved = if self.moves(false) { self.relief.height.abs() * self.relief.level.max(1.0 - self.relief.level) } else { 0.0 };
        self.surface.as_ref().map_or(moved, |s| s.reach)
    }
}

/// The most layers a material's stack holds.
pub const MAX_STACK: usize = 64;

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
    /// What faces up in the scene.
    Top,
    /// Where the mesh folds out, and in (`folds`).
    Edges,
    Creases,
}

impl LayerWhere {
    /// Whether a layer that ends there may stand out by itself, on what the mesh is before it moves.
    fn steps(self) -> bool {
        matches!(self, LayerWhere::Top | LayerWhere::Edges | LayerWhere::Creases)
    }
}

/// How a stack layer breaks up inside its region.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LayerPattern {
    #[default]
    Even,
    Noise,
    /// The picture's luminance times its alpha.
    Picture,
    /// As an author's script says.
    Written,
}

/// Where a layer is: a region, and a pattern in it.
#[derive(Clone, Debug, Default)]
pub struct LayerMask {
    pub place: LayerWhere,
    pub pattern: LayerPattern,
    /// A written one's script, and which of the material's that is, from 1 on, with where its values are.
    pub script: Option<ShaderUse>,
    pub written: (usize, usize),
    /// 0–1: how far the region reaches.
    pub spread: f32,
    /// Noise: features per unit of the mesh's own space; picture: tiles across the UVs.
    /// Below 0, features about as large as `width`.
    pub scale: f32,
    pub seed: f32,
    /// A picture, and rows of the 3x2 that place it.
    pub picture: Option<(MapDesc, [f32; 6])>,
    /// Edges and creases: how far from them it reaches, in metres, and how much of what suits the thing's size it does besides.
    pub width: f32,
    pub sized: f32,
    /// How wide its border is, as a share of what it covers.
    pub softness: f32,
}

/// A material over another: at each point there is `strength` × all of its masks of it.
#[derive(Clone, Debug, Default)]
pub struct StackLayer {
    pub strength: f32,
    /// How far it stands above the surface, in metres.
    pub height: f32,
    pub mask: LayerMask,
    /// More of them.
    pub also: Vec<LayerMask>,
    /// It has a colour, and with it all that `material` is; else what `states` says of it, and its bumps.
    pub whole: bool,
    /// `STATES_*`.
    pub states: u32,
    pub material: Box<MaterialDesc>,
}

impl StackLayer {
    pub fn masks(&self) -> impl Iterator<Item = &LayerMask> {
        std::iter::once(&self.mask).chain(&self.also)
    }
}

pub const STATES_ROUGHNESS: u32 = 1;
pub const STATES_METALNESS: u32 = 2;
pub const STATES_IOR: u32 = 4;
pub const STATES_EMISSION: u32 = 8;
pub const STATES_COAT: u32 = 16;
pub const STATES_SHEEN: u32 = 32;
pub const STATES_GLASS: u32 = 64;
pub const STATES_BRUSHED: u32 = 128;
pub const STATES_FILM: u32 = 256;
pub const STATES_SUBSURFACE: u32 = 512;

/// A picture: its texture, and its sampler's bits.
pub(crate) fn read_picture(r: &mut Reader) -> Result<MapDesc, String> {
    let texture = r.u()?;
    let bits = r.u()?;
    Ok(MapDesc {
        texture,
        wrap_s: (bits & 3) as u8,
        wrap_t: ((bits >> 2) & 3) as u8,
        flip_y: bits & 16 != 0,
        mag_nearest: bits & 32 != 0,
        min_nearest: bits & 64 != 0,
        anisotropy: ((bits >> 7) & 3) as u8,
        second: bits & 512 != 0,
    })
}

fn read_rows(r: &mut Reader) -> Result<[f32; 6], String> {
    Ok([r.f()?, r.f()?, r.f()?, r.f()?, r.f()?, r.f()?])
}

fn read_mask(r: &mut Reader) -> Result<LayerMask, String> {
    let kinds = r.u()?;
    let place = match kinds & 15 {
        0 => LayerWhere::All,
        1 => LayerWhere::Rim,
        2 => LayerWhere::Facing,
        3 => LayerWhere::Bottom,
        4 => LayerWhere::Top,
        5 => LayerWhere::Edges,
        6 => LayerWhere::Creases,
        k => return Err(format!("material layer region {k}")),
    };
    let pattern = match kinds >> 4 {
        0 => LayerPattern::Even,
        1 => LayerPattern::Noise,
        2 => LayerPattern::Picture,
        3 => LayerPattern::Written,
        k => return Err(format!("material layer pattern {k}")),
    };
    let (spread, scale, seed) = (r.f()?, r.f()?, r.f()?);
    let picture = if r.u()? != 0 { Some((read_picture(r)?, read_rows(r)?)) } else { None };
    let (width, sized, softness) = (r.f()?, r.f()?, r.f()?);
    let script = if pattern == LayerPattern::Written { Some(read_shader(r)?.timed()) } else { None };
    Ok(LayerMask { place, pattern, script, written: (0, 0), spread, scale, seed, picture, width, sized, softness })
}

fn read_layer(r: &mut Reader) -> Result<StackLayer, String> {
    let (strength, height) = (r.f()?, r.f()?);
    let mask = read_mask(r)?;
    let also = r.list(read_mask)?;
    let states = r.u()?;
    let mut material = MaterialDesc::default();
    if let Some(color) = r.color()? {
        material.color = linear_rgb(color);
        material.opacity = color.w;
    }
    read_lit(r, &mut material)?;
    Ok(StackLayer { strength, height, mask, also, whole: states & 1 != 0, states: states >> 1, material: Box::new(material) })
}

/// What a lit material has beyond its first values, each behind its bit.
fn read_lit(r: &mut Reader, m: &mut MaterialDesc) -> Result<(), String> {
    m.strength = r.f()?;
    m.roughness = r.f()?;
    m.metalness = r.f()?;
    let emission = r.color()?;
    m.emission = emission.map(linear_rgb).unwrap_or(Vec3::ZERO) * r.f()?;
    m.environment = r.f()?;
    m.ior = r.f()?;
    let groups = r.u()?;
    let has = |bit: u32| groups & 1 << bit != 0;
    if has(0) {
        read_maps(r, m)?;
    }
    if has(1) {
        m.relief = Relief { normal: r.f()?, occlusion: r.f()?, height: r.f()?, level: r.f()?, by_pixels: r.u()? != 0 };
    }
    if has(2) {
        m.coat = Coat { amount: r.f()?, roughness: r.f()? };
    }
    if has(3) {
        let color = r.color()?.map(linear_rgb).unwrap_or(Vec3::ONE);
        m.sheen = Sheen { color: color * r.f()?, roughness: r.f()?.clamp(0.0001, 1.0) };
    }
    if has(4) {
        m.glass = Glass { amount: r.f()?, thickness: r.f()?, tint: r.color()?.map(linear_rgb).unwrap_or(Vec3::ONE), depth: r.f()? };
    }
    if has(5) {
        m.brushed = Brushed { amount: r.f()?, angle: r.f()?.to_radians(), up: r.f()? };
    }
    if has(6) {
        m.film = Film { amount: r.f()?, ior: r.f()?, thickness: [r.f()?, r.f()?] };
    }
    if has(7) {
        m.mirror = Reflect { amount: r.f()?, fade: r.f()? };
    }
    if has(8) {
        let n = r.u()? as usize;
        if n > MAX_STACK {
            return Err(format!("a material has {n} layers, at most {MAX_STACK}"));
        }
        m.layers = (0..n).map(|_| read_layer(r)).collect::<Result<_, _>>()?;
    }
    if has(9) {
        m.ramp = Some(read_picture(r)?);
    }
    if has(10) {
        m.subsurface = Subsurface { amount: r.f()?.clamp(0.0, 1.0), color: r.color()?.map(linear_rgb).unwrap_or(Vec3::ONE).clamp(Vec3::ZERO, Vec3::ONE), radius: r.f()? };
    }
    if has(11) {
        m.lighting = Some(read_shader(r)?.timed());
    }
    Ok(())
}

/// Where the pictures lie, which there are, and what is noise.
fn read_maps(r: &mut Reader, m: &mut MaterialDesc) -> Result<(), String> {
    let how = r.u()?;
    m.place = Placement {
        projection: match how & 15 {
            0 => Projection::Uv,
            1 => Projection::Object,
            2 => Projection::World,
            k => return Err(format!("material projection {k}")),
        },
        metres: how & 16 != 0,
        rows: read_rows(r)?,
        sharpness: r.f()?.max(1.0),
        breakup: if how & 32 != 0 { Some([r.f()?, r.f()?].map(|n| n.clamp(1.0, 1000.0) as u32)) } else { None },
        fill: if how & 64 != 0 { Some(FillPlace { object: r.u()? != 0, rows: read_rows(r)? }) } else { None },
    };
    let pictures = r.u()?;
    let maps = &mut m.maps;
    let slots = [
        &mut maps.color,
        &mut maps.normal,
        &mut maps.emission,
        &mut maps.height,
        &mut maps.occlusion,
        &mut maps.roughness,
        &mut maps.metalness,
        &mut maps.opacity,
        &mut maps.brushed,
        &mut maps.film,
    ];
    for (i, slot) in slots.into_iter().enumerate() {
        if pictures & 1 << i != 0 {
            *slot = Some(read_picture(r)?);
        }
    }
    let noises = r.u()?;
    for (i, of) in m.noise.of.iter_mut().enumerate() {
        if noises & 1 << i != 0 {
            *of = Some([r.f()?, r.f()?, r.f()?, r.f()?]);
        }
    }
    if noises & 1 != 0 {
        for end in &mut m.noise.colors {
            *end = r.color()?.map_or(*end, |c| linear_rgb(c).extend(c.w));
        }
    }
    Ok(())
}

pub(crate) fn read_material(r: &mut Reader) -> Result<MaterialDesc, String> {
    let from = r.at();
    let m = material(r)?;
    let told = r.since(from).iter().fold(0xcbf2_9ce4_8422_2325, |h: u64, w| (h ^ *w as u64).wrapping_mul(0x100_0000_01b3));
    Ok(MaterialDesc { told, ..m })
}

fn material(r: &mut Reader) -> Result<MaterialDesc, String> {
    let ty = r.u()?;
    let flags = r.u()?;
    let has = |bit: u32| flags & 1 << bit != 0;
    let mut m = MaterialDesc {
        kind: match ty {
            0 => MaterialKind::Lit,
            1 => MaterialKind::Unlit,
            2 => MaterialKind::Toon,
            3 => MaterialKind::Normal,
            4 => MaterialKind::Depth,
            5 => MaterialKind::Points,
            6 => MaterialKind::Line,
            7 => MaterialKind::Sprite,
            8 => MaterialKind::Shadow,
            9 | 10 => MaterialKind::User,
            _ => return Err(format!("unknown material {ty}")),
        },
        ..Default::default()
    };
    let volume = ty == 10;
    let color = r.color()?;
    let opacity = r.f()?;
    let style = r.u()?;
    m.alpha_test = or(r.f()?, 0.0);
    if has(9) {
        m.polygon_offset = Some((or(r.f()?, 0.0), or(r.f()?, 0.0)));
    }
    m.color = color.map(linear_rgb).unwrap_or(if m.kind == MaterialKind::Shadow { Vec3::ZERO } else { Vec3::ONE });
    // A colour's alpha stands in for `opacity` when that is unset.
    let color_alpha = color.map_or(1.0, |c| c.w);
    m.opacity = or(opacity, color_alpha);
    m.wireframe = has(1);
    m.vertex_colors = has(2);
    m.flat = has(3);
    m.tone_mapped = !has(4);
    m.visible = !has(5);
    m.depth_test = !has(6);
    m.size_attenuation = !has(10);
    m.side = match style & 15 {
        // A volume draws its far side, so a camera inside it still sees it.
        _ if volume => Side::Back,
        1 => Side::Back,
        2 => Side::Both,
        _ => Side::Front,
    };
    m.blend = match style >> 4 {
        1 => Blend::Additive,
        2 => Blend::Subtractive,
        3 => Blend::Multiply,
        4 => Blend::None,
        _ => Blend::Normal,
    };
    match m.kind {
        MaterialKind::Lit | MaterialKind::Unlit | MaterialKind::Toon => read_lit(r, &mut m)?,
        MaterialKind::Line if has(11) => m.dash = Some([or(r.f()?, 3.0), or(r.f()?, 1.0), or(r.f()?, 1.0)]),
        MaterialKind::Points | MaterialKind::Sprite => {
            if m.kind == MaterialKind::Points {
                m.size = or(r.f()?, 1.0);
            } else {
                m.turn = or(r.f()?, 0.0).to_radians();
            }
            if r.u()? != 0 {
                read_maps(r, &mut m)?;
            }
        }
        MaterialKind::User => {
            m.surface = Some(SurfaceDesc { shader: read_shader(r)?, mirror: r.u()? != 0, reach: or(r.f()?, 0.0), steps: r.u()?, volume });
            if !volume {
                read_lit(r, &mut m)?;
            }
        }
        _ => {}
    }
    let blends = has(0)
        || volume
        || matches!(m.blend, Blend::Additive | Blend::Subtractive | Blend::Multiply)
        || (m.kind == MaterialKind::User && m.blend != Blend::Normal)
        || m.maps.opacity.is_some()
        || (!opacity.is_nan() && opacity < 1.0)
        || color_alpha < 1.0
        || m.strength < 1.0
        || m.glassy();
    // A shadow is always blended over what it falls on.
    m.transparent = blends || m.kind == MaterialKind::Shadow;
    m.depth_write_set = has(7);
    // Where something solid lies on it, what is behind that is hidden.
    let covers = m.blend == Blend::Normal && m.lit(false) && m.any(|m| m.glass.amount == 0.0) && (m.strength < 1.0 || m.glassy()) && !m.layers.is_empty();
    m.depth_write = if has(7) { has(8) } else { !blends || covers };
    Ok(m)
}
