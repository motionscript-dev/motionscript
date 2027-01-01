//! Render pipelines, by what a draw needs of one.

use super::drawn::flags;
use super::*;
use crate::programs::{Program3D, SENDS_DATA};
use crate::trimmed::trimmed_later;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PipeKey {
    pub(super) lines: bool,
    /// 0 none, 1 back, 2 front.
    pub(super) cull: u8,
    pub(super) cw: bool,
    /// 0 none, 1 normal, 2 additive, 3 subtractive, 4 multiply.
    pub(super) blend: u8,
    pub(super) depth_write: bool,
    pub(super) depth_test: bool,
    pub(super) background: bool,
    pub(super) into: Into,
    /// `polygonOffset` as depth bias: (constant, slope scale's bits), signs
    /// flipped for reversed Z; (0, 0) when unset.
    pub(super) bias: (i32, u32),
    pub(super) shape: VertexShape,
    /// The frame reflects something here (mirror or `ssr`): off, `REFLECTIONS` compiles that shading out.
    pub(super) reflections: bool,
    /// The scene has shadows; off, `SHADOWS` compiles them out.
    pub(super) shadows: bool,
    /// The scene has soft boxes; off, `AREA` compiles them out.
    pub(super) areas: bool,
    /// There are more lights than a frame has places for; off, `MANY` compiles the grid of the others out.
    pub(super) many: bool,
    /// What its materials have, compiled out where they don't, each a switch in `mesh/frame.wgsl`: which light they take,
    pub(super) lit: bool,
    pub(super) toon: bool,
    pub(super) ground: bool,
    /// what their pictures and noises do,
    pub(super) moved: bool,
    pub(super) sunk: bool,
    pub(super) mapped: bool,
    /// Any picture at all, or what lies by the mesh's uvs as one does; off, they aren't handed on.
    pub(super) pictured: bool,
    /// Its mesh or its copies have colours of their own.
    pub(super) colored: bool,
    pub(super) noisy: bool,
    pub(super) projected: bool,
    /// and each part of their light.
    pub(super) coated: bool,
    pub(super) glassy: bool,
    pub(super) sheened: bool,
    pub(super) brushed: bool,
    pub(super) filmed: bool,
    pub(super) stacked: bool,
    pub(super) rich: bool,
    pub(super) worn: bool,
    /// Some layer lies under many masks, or an author\'s, or stands out where one that has no step of its own ends.
    pub(super) masked: bool,
    pub(super) broken: bool,
    pub(super) second: bool,
    pub(super) scatter: bool,
    /// Some of what it covers may not be drawn: a cutout, a dash, the far side of a mirror. Off, `CUTS` compiles that out, and a GPU
    /// can tell before it shades which surface is in front.
    pub(super) cuts: bool,
}

/// What the mesh module's `override`s are told, in every pipeline made of it: they have no defaults, and a switch added here is one
/// that each of them must name.
pub(super) struct Switches {
    pub reflections: bool,
    pub shadows: bool,
    pub areas: bool,
    pub many: bool,
    pub lit: bool,
    pub toon: bool,
    pub ground: bool,
    pub moved: bool,
    pub sunk: bool,
    pub mapped: bool,
    pub pictured: bool,
    pub colored: bool,
    pub noisy: bool,
    pub projected: bool,
    pub coated: bool,
    pub glassy: bool,
    pub sheened: bool,
    pub brushed: bool,
    pub filmed: bool,
    pub stacked: bool,
    pub rich: bool,
    pub worn: bool,
    pub masked: bool,
    pub broken: bool,
    pub second: bool,
    pub scatter: bool,
    pub cuts: bool,
    pub copies: bool,
    pub hit: bool,
    pub facing: bool,
    pub clustered: bool,
}

impl Switches {
    /// For what is drawn for its place alone, or for where its colour lets light through (`base_color`), whichever material it has.
    pub fn colour(shape: VertexShape) -> Switches {
        Switches { reflections: false, shadows: false, areas: false, many: false, lit: false, toon: false, ground: false, moved: true, sunk: false, mapped: true, pictured: true, colored: true, noisy: true, projected: true, coated: false, glassy: false, sheened: false, brushed: false, filmed: false, stacked: false, rich: false, worn: false, masked: false, broken: true, second: true, scatter: false, cuts: true, copies: shape.copies, hit: false, facing: false, clustered: shape.clustered }
    }

    /// The same for what an author draws, who says its colour.
    pub fn place(shape: VertexShape) -> Switches {
        Switches { moved: false, mapped: false, noisy: false, projected: false, broken: false, second: false, ..Switches::colour(shape) }
    }

    /// For an author's pass over the picture, which may light what it likes.
    pub fn all() -> Switches {
        Switches { reflections: true, shadows: true, areas: true, many: false, lit: true, toon: true, ground: true, moved: true, sunk: false, mapped: true, pictured: true, colored: true, noisy: true, projected: true, coated: true, glassy: true, sheened: true, brushed: true, filmed: true, stacked: true, rich: true, worn: true, masked: true, broken: true, second: true, scatter: true, cuts: true, copies: false, hit: false, facing: false, clustered: false }
    }

    /// `prefix`: what the module's names begin with (`ms_` in a user shader's).
    pub fn told(&self, prefix: &str) -> [(String, bool); 31] {
        [
            ("REFLECTIONS", self.reflections),
            ("SHADOWS", self.shadows),
            ("AREA", self.areas),
            ("MANY", self.many),
            ("LIT", self.lit),
            ("TOON", self.toon),
            ("GROUND", self.ground),
            ("MOVED", self.moved),
            ("SUNK", self.sunk),
            ("MAPPED", self.mapped),
            ("PICTURED", self.pictured),
            ("COLORED", self.colored),
            ("NOISY", self.noisy),
            ("PROJECTED", self.projected),
            ("COATED", self.coated),
            ("GLASSY", self.glassy),
            ("SHEENED", self.sheened),
            ("BRUSHED", self.brushed),
            ("FILMED", self.filmed),
            ("STACKED", self.stacked),
            ("RICH", self.rich),
            ("WORN", self.worn),
            ("MASKED", self.masked),
            ("BROKEN", self.broken),
            ("SECOND", self.second),
            ("SCATTER", self.scatter),
            ("CUTS", self.cuts),
            ("COPIES", self.copies),
            ("HIT", self.hit),
            ("FACING", self.facing),
            ("CLUSTERED", self.clustered),
        ]
        .map(|(name, on)| (format!("{prefix}{name}"), on))
    }
}

/// Beside the slots, that fragments read the heights too.
pub(super) const HEIGHTS_BY_PIXELS: u16 = 1 << 15;

/// The pictures every material of an author's shader binds.
pub(super) const OWN_SLOTS: u16 = 1 << S_COLOR | 1 << S_RAMP;

/// The pass a pipeline draws in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Into {
    /// The scene's depth alone, before any of its light: no fragment runs.
    First,
    /// Linear light, multisampled.
    Scene,
    /// The same, with what of it the tone curve leaves alone in a second target.
    Marked,
    /// The same, with what scripts pass on in a third.
    Data,
    /// Distance, one sample.
    Prepass,
    /// The wide view's shapes (`Indirect`), and with the light they send; one sample.
    Wide,
    WideLit,
    /// How far back the wide view's solids go: the distances of the faces turned away.
    FarSides,
    /// Depth alone, multisampled: of what left none.
    Through,
    /// Where rays met it (`rays.rs`), and there with the light it sends; one sample, no depth.
    Hit,
    HitMatt,
    /// As the first, of what light goes through, over what is behind it.
    HitThrough,
    /// Where on each triangle it isn't cut away (`stood.rs`).
    Cells,
    /// Where each vertex of it is.
    Stand,
    /// Which way what rays are sent off faces, and how rough it is; and what only stands before that. One sample.
    Facing,
    Hides,
    /// The same for glass, with what it is made of.
    FacingGlass,
    HidesGlass,
    /// Nothing, as much as it covers of what is behind it: its light then comes on top.
    Clears,
    ClearsMarked,
    ClearsData,
}

impl Into {
    /// It draws the picture itself, as light.
    pub(super) fn pictures(self) -> bool {
        matches!(self, Into::Scene | Into::Marked | Into::Data)
    }

    /// What the tone curve leaves alone has a target of its own.
    pub(super) fn marks(self) -> bool {
        matches!(self, Into::Marked | Into::Data)
    }

    pub(super) fn hit(self) -> bool {
        matches!(self, Into::Hit | Into::HitMatt | Into::HitThrough | Into::Cells)
    }
}

/// What a fragment writes of what it is part of, in the modules that tell (`hooks::identified`, `hooks::traced`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Told {
    /// Which object.
    Object,
    /// Which draw, and which of its material's entries shows the most.
    Material,
    /// How much of the entry asked for shows, times the blend constant; multisampled.
    Share,
    /// That it is there, and how much of the grid over it, times the blend constant; multisampled.
    Shown,
    /// How far it moved on the picture (`motion.rs`), without a depth of its own to go by.
    Motion,
    /// All a pass over the picture may ask about it (`seen.part.txt`).
    Seen,
}

impl Told {
    /// Told by the module that tells objects apart, whatever a material is made of.
    fn plain(self) -> bool {
        matches!(self, Told::Object | Told::Shown)
    }

    /// Weighed by the blend constant, in samples.
    fn weighed(self) -> bool {
        matches!(self, Told::Share | Told::Shown)
    }

    /// What of `key` it is drawn by; `own`: with a material of the renderer's, which says itself what it cuts away.
    pub(super) fn key(self, key: PipeKey, own: bool) -> PipeKey {
        let over = !self.plain() && self != Told::Motion;
        // What is seen through is told by how much of it there is.
        let cuts = key.cuts || self == Told::Motion && key.blend != 0;
        let (stacked, rich, worn, masked) = (key.stacked && over, key.rich && over, key.worn && over, key.masked && over);
        PipeKey { blend: 0, depth_write: true, depth_test: true, into: Into::Scene, reflections: false, shadows: false, areas: false, many: false, lit: false, toon: false, ground: false, moved: false, sunk: false, mapped: false, pictured: false, colored: false, noisy: false, projected: false, coated: false, glassy: false, sheened: false, brushed: false, filmed: false, stacked, rich, worn, masked, broken: false, second: false, scatter: false, cuts: own && cuts && self != Told::Object, ..key }
    }

    pub(super) fn format(self) -> wgpu::TextureFormat {
        match self {
            Told::Object => wgpu::TextureFormat::R32Float,
            Told::Material => wgpu::TextureFormat::Rg32Uint,
            Told::Share => wgpu::TextureFormat::R8Unorm,
            Told::Shown => wgpu::TextureFormat::Rg8Unorm,
            Told::Motion | Told::Seen => HDR_FORMAT,
        }
    }
}

/// What a source is laid over in linear light: premultiplied, except a blend by colour alone.
fn blend_state(blend: u8) -> Option<wgpu::BlendState> {
    use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as Op};
    let c = |s, d| C { src_factor: s, dst_factor: d, operation: Op::Add };
    let both = |c: C| Some(wgpu::BlendState { color: c, alpha: c });
    match blend {
        1 => both(c(F::One, F::OneMinusSrcAlpha)),
        2 => both(c(F::One, F::One)),
        3 => Some(wgpu::BlendState { color: c(F::Zero, F::OneMinusSrc), alpha: c(F::Zero, F::One) }),
        4 => Some(wgpu::BlendState { color: c(F::Zero, F::Src), alpha: c(F::Zero, F::SrcAlpha) }),
        _ => None,
    }
}

/// What is there, less what the source covers.
const LEAVES: wgpu::BlendState = {
    let less = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Zero, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add };
    wgpu::BlendState { color: less, alpha: less }
};

/// The same with what is behind drawn after it: the alpha that is there hides what comes.
fn under_state(blend: u8) -> Option<wgpu::BlendState> {
    use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as Op};
    let c = |s, d| C { src_factor: s, dst_factor: d, operation: Op::Add };
    Some(wgpu::BlendState { color: c(F::OneMinusDstAlpha, F::One), alpha: if blend == 2 { c(F::Zero, F::One) } else { c(F::OneMinusDstAlpha, F::One) } })
}

fn marks_blend(blend: u8) -> Option<wgpu::BlendState> {
    use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as Op};
    let keep = C { src_factor: F::Zero, dst_factor: F::One, operation: Op::Add };
    if blend > 2 { Some(wgpu::BlendState { color: keep, alpha: keep }) } else { blend_state(blend) }
}

// Every draw looks its pipeline up by this.
impl std::hash::Hash for PipeKey {
    fn hash<H: std::hash::Hasher>(&self, to: &mut H) {
        (flags(&self.flags()), self.cull, self.blend, self.into, self.bias, self.shape).hash(to);
    }
}

impl PipeKey {
    /// All it says yes or no to, in the order `read_key` has them.
    pub(super) fn flags(&self) -> [bool; 32] {
        let PipeKey { lines, cw, depth_write, depth_test, background, reflections, shadows, areas, many, lit, toon, ground, moved, sunk, mapped, pictured, colored, noisy, projected, coated, glassy, sheened, brushed, filmed, stacked, rich, worn, masked, broken, second, scatter, cuts, cull: _, blend: _, into: _, bias: _, shape: _ } = *self;
        [lines, cw, depth_write, depth_test, background, reflections, shadows, areas, lit, toon, ground, moved, mapped, noisy, projected, coated, glassy, sheened, brushed, filmed, stacked, rich, worn, broken, scatter, cuts, masked, second, sunk, many, pictured, colored]
    }

    fn switches(self) -> Switches {
        let PipeKey { reflections, shadows, areas, many, lit, toon, ground, moved, sunk, mapped, pictured, colored, noisy, projected, coated, glassy, sheened, brushed, filmed, stacked, rich, worn, masked, broken, second, scatter, cuts, shape, into, .. } = self;
        Switches { reflections, shadows, areas, many, lit, toon, ground, moved, sunk, mapped, pictured, colored, noisy, projected, coated, glassy, sheened, brushed, filmed, stacked, rich, worn, masked, broken, second, scatter, cuts, copies: shape.copies, hit: into.hit(), facing: matches!(into, Into::Facing | Into::FacingGlass), clustered: shape.clustered }
    }

    /// The pictures it binds in an author's shader (bits by slot), which has its own beside them: a stage reads sixteen at most.
    pub(super) fn slots(&self) -> u16 {
        let of = |on: bool, slots: &[usize]| if on { slots.iter().map(|s| 1 << s).sum() } else { 0 };
        OWN_SLOTS | of(self.mapped, &[S_NORMAL, S_ORM, S_EMISSION]) | of(self.brushed || self.filmed, &[S_FINISH]) | of(self.moved || self.sunk, &[S_HEIGHT]) | of(self.sunk || self.moved && self.into.hit(), &[HEIGHTS_BY_PIXELS.trailing_zeros() as usize]) | of(self.rich, &[S_COVER_COLOR, S_COVER_DATA])
    }

    pub(super) fn clustered(self, is: bool) -> PipeKey {
        PipeKey { shape: self.shape.by_clusters(is), ..self }
    }

    /// Without what only the scene's own light asks.
    pub(super) fn unlit(self) -> PipeKey {
        PipeKey { lit: false, toon: false, ground: false, coated: false, glassy: false, sheened: false, brushed: false, filmed: false, ..self }
    }

    /// What lays its depth down first: one for all that stand alike, whatever they are made of.
    pub(super) fn first(self) -> PipeKey {
        // The faces that wind the other way are the other faces.
        let cull = if self.cw && self.cull != 0 { 3 - self.cull } else { self.cull };
        // By what the heights that move it are read.
        let (moved, noisy, projected, broken) = (self.moved, self.moved && self.noisy, self.moved && self.projected, self.moved && self.broken);
        PipeKey { into: Into::First, cull, depth_write: true, depth_test: true, background: false, bias: self.bias, shape: VertexShape { within: false, ..self.shape }, moved, noisy, projected, broken, ..BACKGROUND }
    }

    /// What draws how far off it is, for reflections.
    pub(super) fn prepass(self) -> PipeKey {
        PipeKey { into: Into::Prepass, sunk: self.sunk && self.cuts, reflections: false, shadows: false, areas: false, many: false, stacked: false, rich: false, worn: false, masked: false, scatter: false, ..self.unlit() }
    }

    /// What draws it in the wide view, where all is opaque.
    pub(super) fn wide(self, lit: bool) -> PipeKey {
        let into = if lit { Into::WideLit } else { Into::Wide };
        PipeKey { into, sunk: false, blend: 0, depth_write: true, reflections: false, shadows: self.shadows && lit, areas: self.areas && lit, many: self.many && lit, stacked: self.stacked && lit, rich: self.rich && lit, worn: self.worn && lit, masked: self.masked && lit, scatter: self.scatter && lit, ..self.unlit() }
    }

    /// What draws it where rays are sent from: which way it faces if any are sent off it, or that it `hides` what does.
    pub(super) fn facing(self, hides: bool) -> PipeKey {
        if hides {
            return PipeKey { into: Into::Hides, ..self.prepass() };
        }
        PipeKey { into: Into::Facing, lit: true, reflections: false, shadows: false, areas: false, many: false, scatter: false, ..self.unlit() }
    }

    /// What draws glass where rays are sent from, or that something `hides` it.
    pub(super) fn facing_glass(self, hides: bool) -> PipeKey {
        PipeKey { into: if hides { Into::HidesGlass } else { Into::FacingGlass }, blend: 0, depth_write: true, glassy: self.glassy && !hides, ..self.facing(hides) }
    }

    /// What takes away what is behind glass that shows it by rays, or first `lays` that glass's depth alone.
    pub(super) fn clears(self, from: Into, lays: bool) -> PipeKey {
        let into = match from {
            Into::Data => Into::ClearsData,
            Into::Marked => Into::ClearsMarked,
            _ => Into::Clears,
        };
        PipeKey { into, blend: !lays as u8, depth_write: lays, ..self.prepass() }
    }

    /// Its light, on top of what that leaves.
    pub(super) fn laid_over(self) -> PipeKey {
        PipeKey { blend: 2, ..self }
    }

    /// What says where its vertices are.
    pub(super) fn stand(self) -> PipeKey {
        PipeKey { into: Into::Stand, cull: 0, cw: false, bias: (0, 0), ..self.first() }
    }

    /// What draws it where rays met it, or says where they do.
    pub(super) fn hit(self, into: Into) -> PipeKey {
        let key = match into {
            Into::HitMatt => self.wide(true),
            Into::Cells => self.prepass(),
            _ => self,
        };
        PipeKey { into, cull: 0, cw: false, blend: if into == Into::HitThrough { self.blend } else { 0 }, bias: (0, 0), reflections: false, sunk: false, shape: MESH_SHAPE, ..key }
    }

    /// What draws the side of it that is turned away from the wide view.
    pub(super) fn far_sides(self) -> PipeKey {
        PipeKey { into: Into::FarSides, sunk: false, cull: 2, blend: 0, depth_write: true, reflections: false, shadows: false, areas: false, many: false, stacked: false, rich: false, worn: false, masked: false, bias: (0, 0), ..self.unlit() }
    }

    /// What draws it in the pass of what is seen though it left no depth.
    pub(super) fn through(self) -> PipeKey {
        PipeKey { into: Into::Through, sunk: self.sunk && self.cuts, blend: 0, depth_write: true, reflections: false, shadows: false, areas: false, many: false, stacked: false, rich: false, worn: false, masked: false, scatter: false, ..self.unlit() }
    }
}

pub(super) fn shadow_depth() -> wgpu::DepthStencilState {
    wgpu::DepthStencilState { format: DEPTH_FORMAT, depth_write_enabled: Some(true), depth_compare: Some(wgpu::CompareFunction::LessEqual), stencil: Default::default(), bias: Default::default() }
}

/// `told`, and that no script answers for anything.
fn unscripted<'a>(told: &[(&'a str, bool)]) -> Vec<(&'a str, bool)> {
    told.iter().copied().chain(crate::parts::told(0)).collect()
}

impl Shared3D {
    /// With `program`'s shader, or the renderer's own.
    pub(super) fn make_pipeline(&self, key: PipeKey, layout: &wgpu::PipelineLayout, program: Option<&Program3D>) -> Recipe {
        let prefix = if program.is_some() { "ms_" } else { "" };
        let layouts = user::vertex_layouts(key.shape);
        let buffers: &[Option<wgpu::VertexBufferLayout<'static>>] = if key.background || key.shape.clustered { &[] } else { &layouts };
        let hit = key.into.hit();
        let buffers = if key.into == Into::Cells { &stood::SQUARES[..] } else if hit { &rays::CORNERS[..] } else { buffers };
        let clustered = key.shape.clustered.then(|| self.clustered_layout(program, key.slots()));
        let target = |format, blend| Some(wgpu::ColorTargetState { format, blend, write_mask: wgpu::ColorWrites::ALL });
        let unwritten = |format| Some(wgpu::ColorTargetState { format, blend: None, write_mask: wgpu::ColorWrites::empty() });
        let cleared = |format| if key.blend == 0 { unwritten(format) } else { target(format, Some(LEAVES)) };
        let color = target(HDR_FORMAT, blend_state(key.blend));
        let (entry, targets) = match key.into {
            Into::First => ("", Vec::new()),
            Into::Scene => ("fs_main", vec![color]),
            Into::Marked => ("fs_marked", vec![color, target(MARKS_FORMAT, marks_blend(key.blend))]),
            Into::Data => {
                let sends = program.is_some_and(|p| p.uses(SENDS_DATA));
                // What is see-through and passes nothing on leaves what is behind it its own.
                let data = if key.blend != 0 && !sends { unwritten(HDR_FORMAT) } else { target(HDR_FORMAT, None) };
                let thin = sends && key.blend != 0 && !key.depth_write;
                (if thin { "fs_data_thin" } else { "fs_data" }, vec![color, target(MARKS_FORMAT, marks_blend(key.blend)), data])
            }
            Into::Prepass | Into::FarSides => ("fs_prepass", vec![target(DISTANCE_FORMAT, None)]),
            Into::Wide => ("fs_wide", vec![target(HDR_FORMAT, None)]),
            Into::WideLit => ("fs_wide_lit", vec![target(HDR_FORMAT, None); 2]),
            Into::Through => ("fs_through", Vec::new()),
            Into::Facing => ("fs_facing", vec![target(reflected::FACING_FORMAT, None)]),
            Into::Hides => ("fs_prepass", vec![target(reflected::FACING_FORMAT, None)]),
            Into::FacingGlass => ("fs_facing_glass", vec![target(reflected::FACING_FORMAT, None); 2]),
            Into::HidesGlass => ("fs_prepass", vec![target(reflected::FACING_FORMAT, None), unwritten(reflected::FACING_FORMAT)]),
            Into::Clears => ("fs_clears", vec![cleared(HDR_FORMAT)]),
            Into::ClearsMarked => ("fs_clears_marked", vec![cleared(HDR_FORMAT), cleared(MARKS_FORMAT)]),
            Into::ClearsData => ("fs_clears_marked", vec![cleared(HDR_FORMAT), cleared(MARKS_FORMAT), unwritten(HDR_FORMAT)]),
            Into::Hit => ("fs_hit", vec![target(HDR_FORMAT, Some(reflected::MEAN))]),
            Into::HitThrough => ("fs_hit", vec![target(HDR_FORMAT, under_state(key.blend))]),
            Into::Cells => ("fs_cells", vec![target(stood::CELLS_FORMAT, None)]),
            Into::Stand => ("fs_stand", vec![target(stood::STOOD_FORMAT, None)]),
            Into::HitMatt => ("fs_hit_matt", vec![target(HDR_FORMAT, None), target(bounced::COLOR_FORMAT, None)]),
        };
        let told = key.switches().told(prefix);
        let told = told.each_ref().map(|(name, v)| (name.as_str(), *v));
        let vertex = format!("{prefix}{}", if key.into == Into::Cells { "vs_cells" } else if key.into == Into::Stand { "vs_stand" } else if hit { "vs_hit" } else if key.background { "vs_background" } else if key.shape.clustered { "vs_clusters" } else { "vs_main" });
        let entry = format!("{prefix}{entry}");
        let entries = [&vertex[..], &entry];
        let module = self.stage(program, &told, &entries[..if key.into == Into::First { 1 } else { 2 }]);
        Recipe {
            label: "r3d-mesh",
            layout: clustered.unwrap_or_else(|| layout.clone()),
            module: module.clone(),
            entry: vertex,
            buffers: buffers.to_vec(),
            primitive: wgpu::PrimitiveState {
                topology: if key.lines { wgpu::PrimitiveTopology::LineList } else if key.into == Into::Stand { wgpu::PrimitiveTopology::PointList } else { wgpu::PrimitiveTopology::TriangleList },
                front_face: if key.cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                cull_mode: match key.cull {
                    1 => Some(wgpu::Face::Back),
                    2 => Some(wgpu::Face::Front),
                    _ => None,
                },
                ..Default::default()
            },
            depth_stencil: (!hit && key.into != Into::Stand).then_some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(key.depth_write),
                // Reversed Z; equal passes, so a depth-only copy of a mesh
                // followed by the mesh itself still draws.
                depth_compare: Some(if key.depth_test { wgpu::CompareFunction::GreaterEqual } else { wgpu::CompareFunction::Always }),
                stencil: Default::default(),
                bias: wgpu::DepthBiasState { constant: key.bias.0, slope_scale: f32::from_bits(key.bias.1), clamp: 0.0 },
            }),
            samples: if matches!(key.into, Into::Prepass | Into::Wide | Into::WideLit | Into::FarSides | Into::Hit | Into::HitMatt | Into::HitThrough | Into::Cells | Into::Stand | Into::Facing | Into::Hides | Into::FacingGlass | Into::HidesGlass) { 1 } else { SAMPLE_COUNT },
            fragment: (key.into != Into::First).then_some(Fragment { module, entry, targets, constants: Vec::new() }),
        }
    }

    /// What `entries` take of `program`'s module, or of the renderer's own.
    fn stage(&self, program: Option<&Program3D>, told: &[(&str, bool)], entries: &[&str]) -> Arc<Module> {
        program.map_or_else(|| self.mesh_module(told, entries), |p| p.module(told, entries))
    }

    pub(super) fn mesh_module(&self, told: &[(&str, bool)], entries: &[&str]) -> Arc<Module> {
        self.modules.get(told, entries, || Module::of("r3d-mesh", trimmed_later(&unscripted(told), entries, || crate::hooks::MESH_WGSL.into())))
    }

    /// What draws `key` as what is `asked` of it: opaque.
    pub(super) fn make_id_pipeline(&self, asked: Told, key: PipeKey, layout: &wgpu::PipelineLayout, program: Option<&Program3D>) -> Recipe {
        let layouts = user::vertex_layouts(key.shape);
        let prefix = if program.is_some() { "ms_" } else { "" };
        // Nothing of the material changes what is written.
        let bare = !matches!(asked, Told::Object | Told::Seen) && (program.is_some() || !key.cuts && !key.stacked);
        let fs = match asked {
            Told::Object => "fs_id",
            Told::Material => "fs_picked",
            Told::Share => "fs_share",
            Told::Shown => "fs_shown",
            Told::Motion => "fs_motion",
            Told::Seen => "fs_seen",
        };
        let colour = if program.is_some() { Switches::place(key.shape) } else { Switches::colour(key.shape) };
        let told = if asked.plain() { colour } else { Switches { stacked: key.stacked, rich: key.rich, worn: key.worn, masked: key.masked, ..colour } }.told(prefix);
        // One where the thing asked about is, 0 where another is in front of it.
        let counted = wgpu::BlendComponent { src_factor: wgpu::BlendFactor::Constant, dst_factor: wgpu::BlendFactor::Zero, operation: wgpu::BlendOperation::Add };
        let told = told.each_ref().map(|(name, v)| (name.as_str(), *v));
        let clustered = key.shape.clustered.then(|| self.clustered_layout(program, key.slots()));
        let (vertex, fragment) = (format!("{prefix}{}", if key.shape.clustered { "vs_clusters" } else { "vs_main" }), format!("{prefix}{fs}"));
        // `told.part.txt` has only that of a vertex.
        let entries: &[&str] = if bare { &[&vertex, "world_pos"] } else { &[&vertex, &fragment] };
        let module = if program.is_some() || bare { self.stage(program, &told, entries) } else { self.telling_module(asked, &told, entries) };
        let written = if bare { (self.told_module.get_or_init(|| Module::of("r3d-told", crate::hooks::told)).clone(), fs.into()) } else { (module.clone(), fragment) };
        Recipe {
            label: "r3d-ids",
            layout: clustered.unwrap_or_else(|| layout.clone()),
            module,
            entry: vertex,
            buffers: if key.shape.clustered { Vec::new() } else { layouts.to_vec() },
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
            depth_stencil: (asked != Told::Motion).then(|| wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::GreaterEqual),
                stencil: Default::default(),
                bias: wgpu::DepthBiasState { constant: key.bias.0, slope_scale: f32::from_bits(key.bias.1), clamp: 0.0 },
            }),
            samples: if asked.weighed() { SAMPLE_COUNT } else { 1 },
            fragment: Some(Fragment {
                module: written.0,
                entry: written.1,
                constants: Vec::new(),
                targets: vec![Some(wgpu::ColorTargetState { format: asked.format(), blend: asked.weighed().then_some(wgpu::BlendState { color: counted, alpha: counted }), write_mask: wgpu::ColorWrites::ALL })],
            }),
        }
    }

    fn telling_module(&self, asked: Told, told: &[(&str, bool)], entries: &[&str]) -> Arc<Module> {
        let (made, label, source): (_, _, fn() -> String) = if asked.plain() { (&self.id_modules, "r3d-ids", crate::hooks::identified) } else { (&self.traced_modules, "r3d-traced", crate::hooks::traced) };
        made.get(told, entries, || Module::of(label, trimmed_later(&unscripted(told), entries, source)))
    }

    pub(super) fn make_shadow_pipeline(&self, shape: VertexShape) -> Recipe {
        const POSITION: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![0 => Float32x3];
        const INST: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4];
        let (stride, geom): (_, &'static [wgpu::VertexAttribute]) = match shape.gpu {
            None => (32, &POSITION),
            // As in `vertex_layouts`.
            Some(g) => (g.0 as u64, Box::leak(Box::new([wgpu::VertexAttribute { offset: g.1 as u64, ..POSITION[0] }]))),
        };
        let (layout, entry) = if shape.clustered { (self.clustered_shadow_layouts().0, "vs_shadow_clusters") } else { (&self.shadow_pipe_layout, "vs_shadow") };
        Recipe {
            label: "r3d-shadow",
            layout: layout.clone(),
            module: Module::made("r3d-shadow", &self.shadow_module),
            entry: entry.into(),
            buffers: if shape.clustered { Vec::new() } else { vec![
                Some(wgpu::VertexBufferLayout { array_stride: stride, step_mode: wgpu::VertexStepMode::Vertex, attributes: geom }),
                Some(wgpu::VertexBufferLayout {
                    array_stride: if shape.shared_instance { 0 } else { std::mem::size_of::<InstanceU>() as u64 },
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &INST,
                }),
            ] },
            // Both sides: what is nearest to the light blocks it, whichever way it faces.
            primitive: Default::default(),
            depth_stencil: Some(shadow_depth()),
            samples: 1,
            fragment: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pipeline_that_leaves_a_switch_out_is_not_made() {
        let of = |line: &str| line.strip_prefix("override ").map(|l| l.split(':').next().unwrap().to_string());
        let mut switches: Vec<String> = crate::hooks::MESH_WGSL.lines().filter_map(of).collect();
        assert!(crate::hooks::MESH_WGSL.lines().filter(|l| l.starts_with("override ")).all(|l| !l.contains('=')), "one has a default");
        let told = Switches::colour(MESH_SHAPE).told("");
        let mut told: Vec<&str> = unscripted(&told.each_ref().map(|t| (t.0.as_str(), t.1))).iter().map(|t| t.0).collect();
        switches.sort();
        told.sort();
        assert_eq!(switches, told);
    }
}
