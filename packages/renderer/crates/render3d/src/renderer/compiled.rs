//! The pipelines scenes are drawn with, by what they draw. A frame that lacks one is never shown: natively it waits while the
//! pipeline is made. In a page that would hold up all the page draws, so there the frame is left for when the host has compiled it.

use std::cell::Cell;
use std::collections::HashSet;

use super::*;
use crate::passes::Over;
use crate::programs::Program3D;
use crate::recipe::{Making, Pipeline};
use super::ray_passes::RayPass;

/// Or why there is none.
type Made = Result<Pipeline, String>;

/// What a pipeline draws.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum Program {
    Draw(PipeKey),
    Shadow(VertexShape),
    /// Of a mesh its heights move, or one that is cut out (true).
    DressedShadow(bool, VertexShape),
    /// What is where, for outlines, marks and picking.
    Told(Told, PipeKey),
    Over(Over),
    /// One of indirect light's (`indirect::PASSES`).
    Indirect(usize),
    Ray(RayPass),
    /// With an author's shader.
    User(Of, Stage),
}

impl Program {
    /// What lays down the depth of `key`: an author's shader that moves nothing leaves that to the renderer's own.
    pub(super) fn first(own: Option<&Of>, key: PipeKey) -> Program {
        match own.filter(|p| p.0.uses(user_programs::HAS_VERTEX)) {
            Some(p) => Program::User(p.clone(), Stage::Draw(key)),
            None => Program::Draw(key),
        }
    }

    /// How long it takes to compile beside the others: shading with the scene's lights is most of the work, and depth alone next to none.
    pub(super) fn cost(&self) -> u8 {
        match self {
            // The built-in shader answers for every kind of material at once: the longest there is.
            Program::Draw(key) if matches!(key.into, Into::Scene | Into::Marked) && !key.background => 6,
            Program::Draw(key) | Program::User(_, Stage::Draw(key)) => match key.into {
                Into::Scene | Into::Marked if !key.background => 5,
                Into::Hit | Into::HitThrough => 5,
                Into::WideLit | Into::HitMatt | Into::Facing | Into::FacingGlass => 4,
                Into::First | Into::Through | Into::Stand => 1,
                _ => 3,
            },
            Program::Indirect(_) | Program::Ray(_) => 4,
            Program::User(_, Stage::Sky | Stage::Post(_) | Stage::Hazed(_)) => 3,
            Program::Over(_) | Program::User(_, Stage::End(_)) => 2,
            Program::Shadow(_) | Program::DressedShadow(..) | Program::User(_, Stage::Shadow(_)) => 1,
            // Few pictures wait for these.
            Program::Told(..) | Program::User(_, Stage::Told(..)) => 0,
        }
    }
}

/// What of a frame an author's shader draws.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Stage {
    Draw(PipeKey),
    /// The shadow of what it moves.
    Shadow(VertexShape),
    Told(Told, PipeKey),
    Sky,
    /// Over the picture, with what `PipeKey.many` says.
    Post(bool),
    /// What is in the air before what rays met, the same.
    Hazed(bool),
    /// The end of a frame, by its tone curve.
    End(Over),
}

/// An author's shader, itself.
#[derive(Clone)]
pub(super) struct Of(pub(super) Rc<Program3D>);

impl PartialEq for Of {
    fn eq(&self, other: &Of) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for Of {}

impl Hash for Of {
    fn hash<H: Hasher>(&self, h: &mut H) {
        Rc::as_ptr(&self.0).hash(h);
    }
}

#[derive(Default)]
pub(super) struct Compiled {
    /// But for those of an author's shader, which go with it.
    made: RefCell<HashMap<Program, Made>>,
    hosted: Cell<bool>,
    /// Whether what drawing lacks is only told, for `compile_lacking`.
    gathers: Cell<bool>,
    lacking: RefCell<HashSet<Program>>,
    /// What the host has drawn, for one that keeps it.
    pub(super) drawn: RefCell<Drawn>,
    /// What frames lacked, or are known to be drawn with, that the host has yet to be asked for; whether a frame waits for it.
    wanted: RefCell<Vec<(Program, bool)>>,
    /// What the host is told of and has yet to begin, last what it begins next; and whether a frame waits for it.
    queued: RefCell<Vec<(Program, bool)>>,
    /// What the host is compiling, by ticket.
    asked: RefCell<HashMap<u32, Program>>,
}

thread_local! {
    /// Of every device: a ticket of one that is gone is none of another's.
    static TICKETS: Cell<u32> = const { Cell::new(0) };
}

/// What a frame went without.
#[derive(Default)]
pub struct Lacking(HashSet<Program>);

impl Lacking {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn add(&mut self, more: Lacking) {
        self.0.extend(more.0);
    }

    /// How much of it there still isn't.
    pub fn left(&mut self, shared: &Shared3D) -> usize {
        self.0.retain(|p| shared.known(p).is_none());
        self.0.len()
    }
}

/// Compiling several at once is over soonest when the longest is begun first.
fn dearest_first(mut programs: Vec<(Program, bool)>) -> Vec<(Program, bool)> {
    programs.sort_by_key(|(p, waited)| std::cmp::Reverse((*waited, p.cost())));
    programs
}

impl Shared3D {
    /// Whether the host compiles what drawing lacks from now on, rather than the draw that lacks it.
    pub fn leave_to_host(&self, on: bool) {
        self.compiled.hosted.set(on);
    }

    /// Whether a draw goes without what it lacks from now on, rather than make it: the whole of that is compiled at once with
    /// [`compile_lacking`](Self::compile_lacking), and what was drawn is drawn again.
    pub fn gather(&self, on: bool) {
        self.compiled.gathers.set(on);
    }

    pub(super) fn hosted(&self) -> bool {
        self.compiled.hosted.get()
    }

    /// What has been drawn without since the last call: that picture isn't whole.
    pub fn lacked(&self) -> Lacking {
        let lacking = std::mem::take(&mut *self.compiled.lacking.borrow_mut());
        for (program, waited) in self.compiled.queued.borrow_mut().iter_mut() {
            *waited |= lacking.contains(program);
        }
        self.compiled.wanted.borrow_mut().extend(lacking.iter().map(|p| (p.clone(), true)));
        Lacking(lacking)
    }

    /// How many pipelines there are for drawing scenes with, but for user shaders' own.
    pub fn compiled(&self) -> usize {
        self.compiled.made.borrow().len()
    }

    /// Whether there may be something to compile for what is going to be drawn.
    pub fn unprepared(&self) -> bool {
        self.ahead.borrow().news || !self.compiled.wanted.borrow().is_empty()
    }

    /// How many pipelines there are for the host to compile beside those it was told of: what is known to be drawn and what frames
    /// lacked. It has each with [`begin`](Self::begin).
    pub fn ask(&self) -> usize {
        let missing = self.missing();
        let count = missing.len();
        let mut queued = self.compiled.queued.borrow_mut();
        queued.extend(missing);
        queued.sort_by_key(|(program, waited)| (*waited, program.cost()));
        count
    }

    /// Makes the pipeline that is wanted soonest, for the host to take its descriptor from the device: its ticket. What is made is
    /// dropped; see [`take`](Self::take).
    pub fn begin(&self) -> Option<u32> {
        let (program, _) = self.compiled.queued.borrow_mut().pop()?;
        // One an author's shader can't have is refused by the host's compile, not here.
        let _ = self.make(&program);
        let ticket = TICKETS.replace(TICKETS.get().wrapping_add(1));
        self.compiled.asked.borrow_mut().insert(ticket, program);
        Some(ticket)
    }

    /// The host has compiled what `ticket` is for, and the device answers with it now; or it is `refused`. False where the ticket
    /// isn't of this device.
    pub fn take(&self, ticket: u32, refused: Option<String>) -> bool {
        let Some(program) = self.compiled.asked.borrow_mut().remove(&ticket) else { return false };
        let made = refused.map_or_else(|| self.make(&program), |why| Err(self.refusal(&program, &why)));
        self.keep(&program, made);
        true
    }

    /// Compiles all that is known to be drawn, ahead of it.
    pub fn compile(&self) {
        // What frames do alone tells little: a frame says itself what it lacks.
        if self.ahead.borrow().told() {
            self.compile_all(self.missing());
        }
    }

    /// Compiles what the last draw lacked; `spare`: what it was whole without, too.
    pub fn compile_lacking(&self, spare: bool) {
        let (now, later) = self.compiled.wanted.take().into_iter().partition(|(_, waited)| *waited || spare);
        self.compiled.wanted.replace(later);
        let mut seen = HashSet::new();
        self.compile_all(Vec::into_iter(now).filter(|(p, _)| seen.insert(p.clone()) && self.known(p).is_none()).collect());
    }

    fn compile_all(&self, programs: Vec<(Program, bool)>) {
        if programs.is_empty() {
            return;
        }
        let told: Vec<(Program, Result<Making, String>)> = dearest_first(programs).into_iter().map(|(p, _)| (p.clone(), self.told(&p))).collect();
        let device = &self.device;
        let made = at_once(&told.iter().map(|t| (t.1.as_ref().ok(), matches!(t.0, Program::User(..)))).collect::<Vec<_>>(), |(recipe, authored)| recipe.map(|r| r.made(device, *authored)));
        for ((program, told), made) in told.iter().zip(made) {
            self.keep(program, match told {
                Ok(_) => made.unwrap().map_err(|why| self.refusal(program, &why)),
                Err(why) => Err(why.clone()),
            });
        }
    }

    fn missing(&self) -> Vec<(Program, bool)> {
        let mut seen: HashSet<Program> = self.compiled.asked.borrow().values().chain(self.compiled.queued.borrow().iter().map(|q| &q.0)).cloned().collect();
        let wanted = std::mem::take(&mut *self.compiled.wanted.borrow_mut());
        let ahead = self.ahead.borrow_mut().take_news(self.depth_first).into_iter().map(|p| (p, false));
        wanted.into_iter().chain(ahead).filter(|(p, _)| seen.insert(p.clone()) && self.known(p).is_none()).collect()
    }

    /// Has `program` compiled, which no frame waits for yet.
    pub(super) fn want(&self, program: Program) {
        self.compiled.wanted.borrow_mut().push((program, false));
    }

    /// What draws `program`, if it is there. A frame is whole without it, so none waits for it; it is there for later ones.
    pub(super) fn spare(&self, program: Program) -> Option<wgpu::RenderPipeline> {
        self.note(&program);
        let known = self.known(&program);
        if known.is_none() {
            self.want(program);
        }
        known?.ok()?.draws()
    }

    fn note(&self, program: &Program) {
        if self.compiled.hosted.get() {
            self.compiled.drawn.borrow_mut().note(program);
        }
    }

    pub(super) fn known(&self, program: &Program) -> Option<Made> {
        match program {
            Program::User(of, stage) => of.0.kept(user::key_of(stage)).map(|made| made.map(Pipeline::Draws)),
            own => self.compiled.made.borrow().get(own).cloned(),
        }
    }

    fn keep(&self, program: &Program, made: Made) {
        match program {
            Program::User(of, stage) => of.0.keep(user::key_of(stage), made.map(|p| match p {
                Pipeline::Draws(p) => p,
                Pipeline::Works(_) => unreachable!(),
            })),
            own => drop(self.compiled.made.borrow_mut().insert(own.clone(), made)),
        }
    }

    fn refusal(&self, program: &Program, why: &str) -> String {
        match program {
            Program::User(of, _) => of.0.refusal(why),
            _ => format!("the GPU refuses a pipeline 3D is drawn with, so what it draws is left out. It says: {why}"),
        }
    }

    fn find(&self, program: &Program) -> Option<Made> {
        self.note(program);
        if let Some(made) = self.known(program) {
            return Some(made);
        }
        if self.compiled.hosted.get() || self.compiled.gathers.get() {
            self.compiled.lacking.borrow_mut().insert(program.clone());
            return None;
        }
        let made = self.make(program);
        self.keep(program, made.clone());
        Some(made)
    }

    fn make(&self, program: &Program) -> Made {
        self.told(program)?.made(&self.device, matches!(program, Program::User(..))).map_err(|why| self.refusal(program, &why))
    }

    fn told(&self, program: &Program) -> Result<Making, String> {
        Ok(Making::Draws(match program {
            Program::Ray(pass) => return Ok(self.make_ray_pass(*pass)),
            Program::User(Of(p), stage) => {
                if let Stage::Draw(key) = stage {
                    p.fits(&self.device, FRAME_TEXTURES + (key.slots() & !(1 << S_HEIGHT)).count_ones())?;
                }
                if !matches!(stage, Stage::Sky | Stage::End(_)) {
                    p.has_room(&self.device, matches!(stage, Stage::Draw(key) if key.into.hit()))?;
                }
                match *stage {
                    Stage::Draw(key) => self.make_user_pipeline(p, key),
                    Stage::Shadow(shape) => self.make_user_shadow(p, shape),
                    Stage::Told(asked, key) => self.make_id_pipeline(asked, key, &self.user_pipe_layout(p, key.slots()), Some(p)),
                    Stage::Sky => self.make_full(p, "ms_fs_sky", None),
                    Stage::Post(many) => self.make_full(p, "ms_fs_post", Some(many)),
                    Stage::Hazed(many) => self.make_full(p, "ms_fs_hazed", Some(many)),
                    Stage::End(over) => self.passes.make_toned(over, p),
                }
            }
            Program::Draw(key) => self.make_pipeline(*key, if key.into.hit() { &self.hit_pipe_layout } else { &self.pipe_layout }, None),
            Program::Shadow(shape) => self.make_shadow_pipeline(*shape),
            Program::DressedShadow(cut, shape) => self.make_dressed_shadow(*cut, *shape),
            Program::Told(asked, key) => self.make_id_pipeline(*asked, *key, &self.pipe_layout, None),
            Program::Over(over) => self.passes.make(*over),
            Program::Indirect(i) => self.make_indirect(*i),
        }))
    }
}

impl Renderer3D {
    /// The pipeline that draws `program`, or none: the GPU refuses it, which `issues` says, or this frame is one that is drawn again
    /// once there is one ([`Shared3D::lacked`]).
    pub(super) fn pipe(&self, program: Program) -> Option<wgpu::RenderPipeline> {
        self.made(program)?.draws()
    }

    pub(super) fn made(&self, program: Program) -> Option<Pipeline> {
        match self.shared.find(&program)? {
            Ok(pipeline) => Some(pipeline),
            Err(why) => {
                let mut refusals = self.refusals.borrow_mut();
                if !refusals.contains(&why) {
                    refusals.push(why);
                }
                None
            }
        }
    }

    /// [`pipe`](Self::pipe) of what `program` draws, where it is an author's.
    pub(super) fn user_pipe(&self, program: &Rc<Program3D>, stage: Stage) -> Option<wgpu::RenderPipeline> {
        self.pipe(Program::User(Of(program.clone()), stage))
    }
}
