//! What a drawable's material asks of its pipelines. It is read off the material alone, whether or not its pictures are
//! in, so a frame draws with what [`Shared3D::prepare`] compiled before there was anything to draw.

use std::rc::Weak;

use super::compiled::{Of, Program, Stage};
use super::*;
use crate::passes;
use crate::programs::Program3D;
use crate::scene::{read_looks, COLORED};

/// The roughness at which a traced reflection has faded out (`trace_reflection`).
const SSR_ROUGHEST: f32 = 0.7;

/// What drawing with a material takes, but for what only a frame knows: the pass, and whether it reflects something.
pub(super) struct Look {
    pub(super) blend: u8,
    /// Reads what is behind it, so it is drawn after that, and over it.
    pub(super) reads: bool,
    pub(super) prepass: bool,
    /// Covers all it is in front of, without holes, so that its depth can come before its light.
    pub(super) firm: bool,
    /// Leaves no depth for the passes after, and has one: it may be what is seen (`fs_through`).
    pub(super) through: bool,
    /// Smooth enough, somewhere, for a screen-space reflection to show.
    pub(super) glossy: bool,
    /// Its colour is one the tone curve leaves alone.
    pub(super) marked: bool,
    /// The faces it draws, and their flag; both of a blended surface's one after the other.
    pub(super) sides: &'static [(Side, u32)],
    pipe: PipeKey,
}

impl Look {
    /// `own`: what its shaders read of the frame and do (`programs::USES_*`), if it has any. `colored`: its mesh or its copies
    /// have colours of their own.
    pub(super) fn new(m: &MaterialDesc, kind: DrawKind, lines: bool, shape: VertexShape, own: u32, colored: bool) -> Look {
        let shading = shader_kind(m.kind);
        let blend = match (m.blend, m.transparent) {
            (Blend::None, _) | (Blend::Normal, false) => 0,
            (Blend::Normal, true) => 1,
            (Blend::Additive, _) => 2,
            (Blend::Subtractive, _) => 3,
            (Blend::Multiply, _) => 4,
        };
        let reads = m.glassy() || (!m.transparent && own & (user_programs::USES_COLOR | user_programs::USES_DEPTH) != 0);
        let thin = lines || kind == DrawKind::Line;
        let prepass = !reads && !m.transparent && blend == 0 && !thin && m.depth_write && m.depth_test;
        let mirrors = own & (user_programs::BOUNCES | user_programs::RELIGHTS) == 0;
        let smooth = mirrors && if m.surface.is_some() { own & user_programs::IS_LIT != 0 } else { m.varies() || m.roughness < SSR_ROUGHEST };
        Look {
            blend,
            reads,
            prepass,
            firm: prepass && !m.cuts() && own & user_programs::DISCARDS == 0,
            through: !m.depth_write && kind != DrawKind::Volume && blend < 3,
            // A ray is looked for from the depth and normals pass, which an opaque item without depth isn't in.
            glossy: shading == 1 && !thin && (prepass || reads || m.transparent) && smooth,
            marked: blend < 3 && (!m.tone_mapped || matches!(shading, 2 | 6)),
            sides: match (m.side, m.transparent && !lines) {
                // A band faces whoever looks.
                _ if kind == DrawKind::Line => &[(Side::Both, 0)],
                (Side::Both, true) => &[(Side::Back, F_DOUBLE_SIDED), (Side::Front, F_DOUBLE_SIDED)],
                (Side::Both, false) => &[(Side::Both, F_DOUBLE_SIDED)],
                (Side::Back, _) => &[(Side::Back, F_FLIP_SIDED)],
                (Side::Front, _) => &[(Side::Front, 0)],
            },
            pipe: PipeKey {
                lines,
                cull: 0,
                cw: false,
                blend,
                depth_write: m.depth_write,
                // A volume ends where the scene does by itself; its far side alone would be hidden whole.
                depth_test: m.depth_test && kind != DrawKind::Volume,
                background: false,
                into: Into::Scene,
                // WebGPU refuses depth bias on line topology.
                bias: match m.polygon_offset {
                    Some((factor, units)) if !lines => (-(units.round() as i32), (-factor).to_bits()),
                    _ => (0, 0),
                },
                shape,
                reflections: false,
                // A normal, a depth or a colour of its own takes no light.
                shadows: matches!(shading, 1 | 3 | 5),
                areas: matches!(shading, 1 | 3 | 5),
                many: matches!(shading, 1 | 3 | 5),
                lit: shading == 1,
                toon: shading == 5,
                ground: shading == 3,
                moved: kind == DrawKind::Mesh && m.moves(lines),
                sunk: kind == DrawKind::Mesh && m.sunk(lines),
                mapped: m.mapped(lines),
                pictured: m.pictured(),
                colored: colored || m.surface.is_some(),
                noisy: m.noisy(lines),
                projected: m.projected(),
                coated: m.has(lines, |m| m.coat.amount > 0.0),
                glassy: m.has(lines, |m| m.glass.amount > 0.0),
                sheened: m.has(lines, |m| m.sheen.color != Vec3::ZERO),
                brushed: m.has(lines, |m| m.brushed.amount != 0.0),
                filmed: m.has(lines, |m| m.film.amount > 0.0),
                stacked: m.stacked(lines),
                rich: m.rich(lines),
                worn: m.worn(lines),
                masked: m.masked(lines),
                broken: m.broken(),
                second: m.second(),
                scatter: m.scatters(lines),
                cuts: m.cuts(),
            },
        }
    }

    /// As `Item::bends` has it, of a mesh.
    fn bends(&self, uses: u32) -> bool {
        self.pipe.glassy && self.pipe.lit && self.blend == 1 && !self.pipe.lines && !self.pipe.shape.copies && uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH) == 0
    }

    /// The pipeline of one of its `sides`; `cw`: its triangles wind the other way.
    pub(super) fn pipe(&self, side: Side, cw: bool) -> PipeKey {
        let cull = match side {
            _ if self.pipe.lines => 0,
            Side::Front => 1,
            Side::Back => 2,
            Side::Both => 0,
        };
        PipeKey { cull, cw, ..self.pipe }
    }
}

pub(super) const BACKGROUND: PipeKey = PipeKey {
    lines: false,
    cull: 0,
    cw: false,
    blend: 0,
    depth_write: false,
    depth_test: false,
    background: true,
    into: Into::Scene,
    bias: (0, 0),
    shape: MESH_SHAPE,
    reflections: false,
    shadows: false,
    areas: false,
    many: false,
    lit: false,
    toon: false,
    ground: false,
    moved: false,
    sunk: false,
    mapped: false,
    pictured: false,
    colored: false,
    noisy: false,
    projected: false,
    coated: false,
    glassy: false,
    sheened: false,
    brushed: false,
    filmed: false,
    stacked: false,
    rich: false,
    worn: false,
    masked: false,
    broken: false,
    second: false,
    scatter: false,
    cuts: false,
};

/// What frames do with all they draw, which decides how it is compiled.
pub(super) mod does {
    /// The bits `web/src/r3d/looks.ts` writes, below `PLAIN` and from `UNSHADOWED` on.
    pub const FOG: u32 = 1;
    pub const INDIRECT: u32 = 2;
    pub const REFLECTIONS: u32 = 4;
    pub const BACKGROUND: u32 = 8;
    pub const SHADOWS: u32 = 16;
    /// Learned from the frames themselves.
    pub const PLAIN: u32 = 32;
    pub const MARKS: u32 = 64;
    /// Draws without shadows, which matters where something else draws with them.
    pub const UNSHADOWED: u32 = 128;
    pub const LENS_BLUR: u32 = 256;
    pub const BLOOM: u32 = 512;
    /// Lights with a soft box, and without one.
    pub const AREAS: u32 = 1024;
    pub const NO_AREAS: u32 = 2048;
    /// Indirect light with a bounce.
    pub const BOUNCE: u32 = 4096;
    pub const MOTION_BLUR: u32 = 8192;
    /// The first or the second is found by rays.
    pub const LIT_BY_RAYS: u32 = 16384;
    pub const MIRRORED_BY_RAYS: u32 = 32768;
    /// Has more than sixteen lights, and no more than that.
    pub const MANY: u32 = 65536;
    pub const FEW: u32 = 131072;
    /// Has air a script says; learned from the frames, too.
    pub const AIR: u32 = 262144;
    pub const DATA: u32 = 524288;
}

/// Whether a mesh comes as scattered copies, whether by its clusters, and whether in colours of its own.
type Comes = (bool, bool, bool);

fn comes(words: &[u32]) -> Comes {
    let first = words.first().copied().unwrap_or(0);
    let kind = first & !COLORED;
    (kind == 5, kind == 6, first & COLORED != 0)
}

/// Something that is going to be drawn with an author's shader. The renderer that added the shader lets go of it.
struct UserLook {
    words: Vec<u32>,
    kind: DrawKind,
    material: MaterialDesc,
    comes: Comes,
    program: Weak<Program3D>,
}

/// What is known to be drawn before it is.
#[derive(Default)]
pub(super) struct Ahead {
    looks: Vec<(DrawKind, MaterialDesc, Comes)>,
    user_looks: Vec<UserLook>,
    /// The tone curves of authors.
    tones: Vec<std::rc::Weak<user_programs::Program3D>>,
    said: std::collections::HashSet<Vec<u32>>,
    does: u32,
    /// Something new is known since `take_news`.
    pub(super) news: bool,
    /// What frames end up in.
    pub(super) canvas: Option<wgpu::TextureFormat>,
}

impl Ahead {
    pub(super) fn new(canvas: wgpu::TextureFormat) -> Ahead {
        Ahead { canvas: Some(canvas), ..Default::default() }
    }

    /// Whether anything is known that is going to be drawn.
    pub(super) fn told(&self) -> bool {
        !self.looks.is_empty() || !self.user_looks.is_empty()
    }

    /// All that takes, if there is any news. `first`: a frame may lay its depth down before its light (`Shared3D::depth_first`).
    pub(super) fn take_news(&mut self, first: bool) -> Vec<Program> {
        if std::mem::take(&mut self.news) { self.programs(first) } else { Vec::new() }
    }

    fn programs(&self, first: bool) -> Vec<Program> {
        let own = self.looks.iter().map(|(kind, m, comes)| (kind, m, comes, None));
        let users = self.user_looks.iter().filter_map(|u| Some((&u.kind, &u.material, &u.comes, Some(Of(u.program.upgrade()?)))));
        let looks: Vec<(DrawKind, &MaterialDesc, Look, Option<Of>)> = own
            .chain(users)
            .map(|(kind, m, (copies, clustered, colored), program)| {
                let shape = VertexShape { shared_instance: *kind == DrawKind::Particles, laid: !m.wireframe && matches!(kind, DrawKind::Mesh | DrawKind::Sprite | DrawKind::Particles) && m.reads_lay(), within: *kind == DrawKind::Mesh && m.scatters(m.wireframe), copies: *copies, ..MESH_SHAPE };
                let uses = program.as_ref().map_or(0, |p| p.0.source.uses);
                let mut look = Look::new(m, *kind, m.wireframe, shape, uses, *colored || *copies || *kind == DrawKind::Line && m.vertex_colors);
                // As `fits_clusters` has it, where that can be told so early.
                if *clustered && program.is_none() && !look.pipe.lines && look.blend == 0 && m.depth_write && m.depth_test {
                    look.pipe = look.pipe.clustered(true);
                }
                (*kind, m, look, program)
            })
            .collect();
        let on = |what: u32| self.does & what != 0;
        // Each way of a look that takes light: with shadows, without, or both; and so with soft boxes.
        let ways = |with: bool, without: bool| [(with, true), (!with || without, false)].into_iter().filter(|(drawn, _)| *drawn).map(|(_, has)| has);
        let with = |pipe: PipeKey| {
            let areas = ways(on(does::AREAS) && pipe.areas, on(does::NO_AREAS));
            let shadows = (on(does::SHADOWS) && pipe.shadows, on(does::UNSHADOWED));
            let many = (on(does::MANY) && pipe.many, on(does::FEW));
            areas.flat_map(move |areas| ways(shadows.0, shadows.1).flat_map(move |shadows| ways(many.0, many.1).map(move |many| PipeKey { shadows, areas, many, ..pipe })))
        };
        // As `Plan::own` has it, of a scene that brings neither a background nor a ground.
        let own = !on(does::BACKGROUND | does::SHADOWS | does::AIR | does::LENS_BLUR | does::BLOOM | does::MOTION_BLUR) && looks.iter().all(|(_, _, l, _)| l.marked);
        let marks = on(does::MARKS | does::FOG) || !own && looks.iter().any(|(_, _, l, _)| l.marked);
        let mut passes = Vec::new();
        if marks {
            passes.push(Into::Marked);
        }
        if on(does::DATA) {
            passes.push(Into::Data);
        }
        if on(does::PLAIN) || !marks {
            passes.push(Into::Scene);
        }
        let mirrored = |kind: DrawKind, m: &MaterialDesc| kind == DrawKind::Mesh && m.lit(false) && m.mirror.amount > 0.0;
        let uses = |program: &Option<Of>, what: u32| program.as_ref().is_some_and(|p| p.0.uses(what));
        let mirror = looks.iter().find_map(|(kind, m, _, program)| {
            let read = m.surface.as_ref().is_some_and(|s| s.mirror) && uses(program, user_programs::USES_MIRROR);
            mirrored(*kind, m).then_some(m.mirror.fade > 0.0).or(read.then_some(false))
        });
        // As `Plan::marches` has it.
        let bent = |kind: DrawKind, look: &Look, program: &Option<Of>| on(does::MIRRORED_BY_RAYS) && kind == DrawKind::Mesh && look.bends(program.as_ref().map_or(0, |p| p.0.source.uses));
        let bends = looks.iter().any(|(kind, _, look, program)| bent(*kind, look, program));
        let marches = on(does::REFLECTIONS) && (!on(does::MIRRORED_BY_RAYS) || looks.iter().any(|(kind, m, look, program)| look.glossy && (look.reads || m.transparent) && !bent(*kind, look, program)));
        let mut out = Vec::new();
        if on(does::INDIRECT) {
            out.extend(indirect::passes(on(does::BOUNCE)).into_iter().map(Program::Indirect));
        }
        if on(does::LIT_BY_RAYS | does::MIRRORED_BY_RAYS) {
            let any = |is: &dyn Fn(&MaterialDesc, &Look, u32) -> bool| looks.iter().any(|(kind, m, look, p)| *kind == DrawKind::Mesh && is(m, look, p.as_ref().filter(|_| m.surface.is_some()).map_or(0, |p| p.0.source.uses)));
            out.extend(ray_passes::passes(ray_passes::Takes {
                lit: on(does::LIT_BY_RAYS),
                mirrored: on(does::MIRRORED_BY_RAYS),
                smeared: on(does::MOTION_BLUR),
                hazed: on(does::AIR),
                glass: any(&|_, look, uses| look.bends(uses)),
                through: any(&|m, look, _| (look.reads || m.transparent) && look.blend < 3),
                moved: any(&|_, look, uses| look.pipe.moved || uses & user_programs::HAS_VERTEX != 0),
                cut: any(&|_, look, uses| look.pipe.cuts || uses & user_programs::DISCARDS != 0),
            }).into_iter().map(Program::Ray));
        }
        if on(does::BACKGROUND) {
            out.extend(passes.iter().map(|into| Program::Draw(PipeKey { into: *into, ..BACKGROUND })));
        }
        let picture = on(does::LENS_BLUR | does::BLOOM | does::MOTION_BLUR);
        if on(does::LENS_BLUR) {
            out.extend(passes::LENS_BLUR.map(Program::Over));
        }
        if on(does::DATA) {
            out.push(Program::Over(passes::DATA[0]));
        }
        if on(does::MOTION_BLUR) {
            out.extend(passes::MOTION.map(Program::Over));
            out.extend(passes::SLID.map(Program::Over).into_iter().filter(|_| on(does::MIRRORED_BY_RAYS)));
        }
        if on(does::BLOOM) {
            out.extend(passes::BLOOM.map(Program::Over));
        }
        if picture {
            out.push(Program::Over(passes::RESOLVE));
        }
        if let Some(format) = self.canvas.filter(|_| !looks.is_empty()) {
            // An effect may come later than what it is over.
            use passes::Shows::*;
            let from = if on(does::MOTION_BLUR) { &[Samples, Picture, Rest, Ghosts][..] } else if picture { &[Samples, Picture][..] } else { &[Samples] };
            let ends: Vec<_> = from.iter().flat_map(|shows| passes.iter().map(|into| passes::end(*shows, into.marks(), format))).collect();
            out.extend(ends.iter().map(|over| Program::Over(*over)));
            out.extend(self.tones.iter().filter_map(|t| t.upgrade()).flat_map(|t| ends.iter().map(move |over| Program::User(Of(t.clone()), Stage::End(*over)))));
        }
        for (kind, m, look, program) in &looks {
            let own = mirrored(*kind, m);
            // As `Mirror::sees` has it.
            let unseen = own || m.surface.as_ref().is_some_and(|s| s.mirror) || uses(program, user_programs::USES_COLOR | user_programs::USES_DEPTH | user_programs::USES_MIRROR);
            // One that only lights it is in no pass but the picture's.
            let made_of = program.as_ref().filter(|_| m.surface.is_some());
            let drawn = |by: Option<&Of>, key: PipeKey| by.map_or(Program::Draw(key), |p| Program::User(p.clone(), Stage::Draw(key)));
            let draw = |key: PipeKey| drawn(program.as_ref(), key);
            let plain = |key: PipeKey| drawn(made_of, key);
            for (side, _) in look.sides {
                let pipe = look.pipe(*side, false);
                let traces = on(does::REFLECTIONS) && look.glossy && !own;
                let bent = !own && bent(*kind, look, program);
                if bent {
                    out.extend(passes.iter().flat_map(|into| with(pipe).map(|pipe| draw(PipeKey { into: *into, reflections: look.glossy, ..pipe.laid_over() }))));
                    out.extend(passes.iter().flat_map(|into| [true, false].map(|lays| plain(pipe.clears(*into, lays)))));
                    out.push(draw(pipe.facing_glass(false)));
                }
                for into in passes.iter().filter(|_| !bent) {
                    for pipe in with(pipe) {
                        if own || traces {
                            out.push(draw(PipeKey { into: *into, reflections: true, ..pipe }));
                        }
                        // What is traced is in the picture it reads first, unless it is drawn only over it.
                        if !own && !(traces && (look.reads || m.transparent)) {
                            out.push(draw(PipeKey { into: *into, ..pipe }));
                        }
                    }
                }
                if look.firm && first {
                    // One that is mirrored winds the other way, and has its own once it is drawn (`Shared3D::spare`).
                    out.push(Program::first(made_of, look.pipe(*side, false).first()));
                }
                if look.through && on(does::LENS_BLUR) {
                    out.push(plain(pipe.through()));
                }
                if look.prepass && marches {
                    out.push(plain(pipe.prepass()));
                }
                if look.prepass && on(does::LIT_BY_RAYS) {
                    out.push(plain(pipe.wide(false)));
                }
                if look.prepass && on(does::MIRRORED_BY_RAYS) {
                    out.push(if look.glossy { draw(pipe.facing(false)) } else { plain(pipe.facing(true)) });
                }
                if look.prepass && bends {
                    out.push(plain(pipe.facing_glass(true)));
                }
                let opaque = !look.reads && !m.transparent;
                // As `Item::met` has it.
                if on(does::LIT_BY_RAYS | does::MIRRORED_BY_RAYS) && *kind == DrawKind::Mesh && !look.pipe.lines && !look.pipe.shape.copies && (opaque || on(does::MIRRORED_BY_RAYS) && look.blend < 3) {
                    if on(does::MIRRORED_BY_RAYS) {
                        out.extend(with(pipe).map(|pipe| draw(pipe.hit(if opaque { Into::Hit } else { Into::HitThrough }))));
                    }
                    if opaque && on(does::LIT_BY_RAYS) {
                        let told = uses(program, user_programs::SHINES | user_programs::MASKS);
                        out.extend(with(pipe).map(|pipe| if told { draw(pipe.hit(Into::HitMatt)) } else { plain(pipe.hit(Into::HitMatt)) }));
                    }
                    if look.pipe.cuts || made_of.is_some_and(|p| p.0.uses(user_programs::DISCARDS)) {
                        out.push(plain(pipe.hit(Into::Cells)));
                    }
                    if look.pipe.moved || made_of.is_some_and(|p| p.0.uses(user_programs::HAS_VERTEX)) {
                        out.push(plain(pipe.stand()));
                    }
                }
                if look.prepass && on(does::INDIRECT) {
                    let lit = on(does::BOUNCE);
                    let told = lit && uses(program, user_programs::SHINES | user_programs::MASKS);
                    out.extend(with(pipe).map(|pipe| if told { draw(pipe.wide(lit)) } else { plain(pipe.wide(lit)) }));
                    if matches!(kind, DrawKind::Mesh) && !look.pipe.lines && *side != Side::Back {
                        out.push(plain(pipe.far_sides()));
                    }
                }
                if let Some(fades) = mirror.filter(|_| !unseen) {
                    out.extend(with(pipe).map(|pipe| draw(PipeKey { cw: true, reflections: fades, cuts: true, ..pipe })));
                }
            }
            if on(does::SHADOWS) && matches!(kind, DrawKind::Mesh | DrawKind::Particles) && !look.pipe.lines {
                let shape = look.pipe.shape;
                let moved = |p: &&Of| p.0.uses(user_programs::HAS_VERTEX) || *kind == DrawKind::Particles || shape.copies;
                out.push(if let Some(p) = made_of.filter(moved) { Program::User(p.clone(), Stage::Shadow(shape)) } else if m.cut_out() || shape.copies || *kind == DrawKind::Mesh && m.moves(false) { Program::DressedShadow(m.cut_out(), shape) } else { Program::Shadow(shape) });
            }
        }
        out
    }
}

impl Shared3D {
    /// Takes in what is going to be drawn, as `web/src/r3d/looks.ts` writes it.
    pub fn prepare(&self, words: &[u32], programs: &Programs3D) -> Result<(), String> {
        let mut ahead = self.ahead.borrow_mut();
        ahead.user_looks.retain(|u| u.program.strong_count() > 0);
        ahead.tones.retain(|t| t.strong_count() > 0);
        let (does, tones) = read_looks(words, &mut |given, words, kind, mut m| {
            if kind == DrawKind::Line {
                self.bands();
            }
            m.gather_masks(programs, false);
            let lights = Uses(given.iter().filter_map(|l| Some((l.clone(), programs.get(&l.program)?.clone()))).collect());
            // Without its program it isn't drawn either.
            let Ok(scripts) = Scripts::of(&self.device, &m, m.wireframe, programs, &lights) else { return };
            if let Some(program) = scripts.map(|s| s.program) {
                if !ahead.user_looks.iter().any(|u| std::ptr::eq(u.program.as_ptr(), Rc::as_ptr(&program)) && u.words == words) {
                    ahead.user_looks.push(UserLook { words: words.to_vec(), kind, material: m, comes: comes(words), program: Rc::downgrade(&program) });
                    ahead.news = true;
                }
            } else if ahead.said.insert(words.to_vec()) {
                ahead.looks.push((kind, m, comes(words)));
                ahead.news = true;
            }
        })?;
        for tone in tones.iter().filter_map(|t| programs.get(&t.program)) {
            if !ahead.tones.iter().any(|t| std::ptr::eq(t.as_ptr(), Rc::as_ptr(tone))) {
                ahead.tones.push(Rc::downgrade(tone));
                ahead.news = true;
            }
        }
        ahead.learn(does);
        Ok(())
    }

    /// A frame has done `what`: the next may do it to something new.
    pub(super) fn learn(&self, what: u32) {
        self.ahead.borrow_mut().learn(what);
    }
}

impl Ahead {
    fn learn(&mut self, what: u32) {
        if self.does | what != self.does {
            self.does |= what;
            self.news = true;
        }
    }
}
