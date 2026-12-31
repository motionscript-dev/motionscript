//! From a recipe to solids.
//!
//! The steps are first laid out as a tree of shapes with their places, all in floating point. The tree is taken apart
//! into pieces that don't touch, going by their boxes, and only what is left inside a piece is really cut or joined,
//! in one pass. What `Copies` repeats is such a piece in a space of its own, made once.
//!
//! One grid serves the whole recipe. Its step is 1, 2 or 5 times a power of ten, so the numbers people write are on it
//! exactly, and faces they mean to be flush are.

use crate::detail::surface::{Corner, Corners, Looks, Style};
#[cfg(feature = "boolean")]
use crate::detail::surface::Surface;
#[cfg(feature = "boolean")]
use crate::cache::{Cache, Cost, Costs, Key, Made};
use crate::decimal::{decimal, short};
use crate::fast::{FastMap, Fnv, sort_ids};
use crate::fields::Issue;
use crate::math::*;
use crate::recipe::{Copy, Look, Op, Recipe, Step, Uv};
use crate::shapes::Source;
use crate::solid::{Body, Solid};
use std::cell::OnceCell;
use std::rc::Rc;

/// A shape's surface, and its corners shared once something needs them.
pub struct Shaped {
    pub source: Source,
    pub bounds: Bounds,
    /// Why it can't be cut.
    pub open: Option<&'static str>,
    /// Of what a detail step made. `Body::faces` are numbers into it.
    pub styles: Vec<Style>,
    /// Its source is how it is drawn, though it has styles.
    whole: bool,
    body: OnceCell<Body>,
    drawn: OnceCell<Source>,
}

impl Shaped {
    pub fn body(&self) -> &Body {
        self.body.get_or_init(|| self.source.body())
    }

    #[cfg(feature = "boolean")]
    fn of(s: Surface) -> Shaped {
        let bounds = Bounds::of(&s.body.points);
        Shaped { bounds, open: s.open, styles: s.styles, whole: false, source: s.source, body: OnceCell::from(s.body), drawn: OnceCell::new() }
    }

    /// Bytes it holds, roughly, once it is drawn too.
    #[cfg(feature = "boolean")]
    pub(crate) fn room(&self) -> usize {
        let (corners, tris) = (self.source.positions.len(), self.source.indices.len() / 3);
        let corner = size_of::<D3>() * 2 + size_of::<D2>();
        // What wasn't asked for as a body may be yet, and one without a flat face takes most.
        let (tris, points, facets) = self.body.get().map_or((tris, corners, tris), |b| (b.tris.len(), b.points.len(), b.normals.len()));
        2 * corners * corner + tris * 28 + points * size_of::<D3>() + facets * 31
    }

    /// Its vertices as they are drawn. A detail step's facets only say how their triangles look.
    pub fn drawn(&self) -> &Source {
        if self.styles.is_empty() || self.whole { &self.source } else { self.drawn.get_or_init(|| draw(&self.source, self.body(), self.styles.len())) }
    }

    /// The same with its styles' parts under other numbers.
    #[cfg(feature = "boolean")]
    fn with_parts(&self, parts: &[Option<u32>]) -> Shaped {
        let styles = self.styles.iter().zip(parts).map(|(s, p)| Style { part: *p, ..*s }).collect();
        Shaped { source: self.source.clone(), bounds: self.bounds, open: self.open, whole: self.whole, styles, body: self.body.clone(), drawn: self.drawn.clone() }
    }

    /// Whether its steps have said all there is to say about how it looks.
    pub fn settled(&self) -> bool {
        !self.styles.is_empty() && self.styles.iter().all(|s| s.uv && s.crease)
    }
}

fn draw(source: &Source, body: &Body, styles: usize) -> Source {
    let mut corners = Corners::new(body.points.len());
    let mut runs: Vec<Vec<u32>> = vec![Vec::new(); styles];
    for (t, tri) in body.tris.iter().enumerate() {
        let f = body.facets[t] as usize;
        for v in tri {
            let at = body.points[*v as usize];
            let (n, uv) = source.normal_and_uv(body, f, at);
            runs[body.faces[f] as usize].push(corners.id(*v, Corner { at, normal: unit_or(n, body.normals[f]), uv }));
        }
    }
    let mut out = Source::default();
    for (style, run) in runs.iter().enumerate().filter(|r| !r.1.is_empty()) {
        out.faces.push((out.indices.len() as u32 / 3, style as u16));
        out.indices.extend(run);
    }
    out.positions = corners.list.iter().map(|c| c.at).collect();
    out.normals = corners.list.iter().map(|c| c.normal).collect();
    out.uvs = corners.list.iter().map(|c| c.uv).collect();
    out
}

/// One shape in its place. Triangles name the leaf they came from through their surface number.
#[derive(Clone)]
pub struct Leaf {
    /// Into `Model::shapes`.
    pub shape: usize,
    /// The recipe's step.
    pub step: usize,
    pub place: Affine,
    /// Its facet n is surface `base + n`.
    pub base: u32,
    pub look: Seen,
}

impl Leaf {
    /// The part of its facets in that style.
    fn styled(&self, s: &Style) -> Option<u32> {
        if self.look.all[0] { self.look.part } else { s.part.or(self.look.part) }
    }
}

/// How a leaf looks, by all the steps around it.
#[derive(Clone, Copy, Default)]
pub struct Seen {
    /// Into `Model::parts`.
    pub part: Option<u32>,
    /// With the space it is laid out in.
    pub uv: Option<(Uv, Affine)>,
    pub crease: Option<f64>,
    /// Whether `part`, `uv` and `crease` hold where the steps inside said something else as well.
    pub all: [bool; 3],
}

impl Seen {
    fn or(self, o: &Seen) -> Seen {
        let own = [self.part.is_some(), self.uv.is_some(), self.crease.is_some()];
        let all = [0, 1, 2].map(|i| if own[i] { self.all[i] } else { o.all[i] });
        Seen { part: self.part.or(o.part), uv: self.uv.or(o.uv), crease: self.crease.or(o.crease), all }
    }
}

/// A closed surface that came out of a boolean.
#[derive(Clone)]
pub struct Shell {
    pub solid: Solid,
    /// From the grid, times `Model::unit`, to the model. It only turns, mirrors and moves unless a copy was scaled.
    pub place: Affine,
}

pub enum Piece {
    /// A shape nothing touched: into `Model::leaves`.
    Whole(usize),
    Cut(Shell),
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Report {
    /// Booleans run, and how many needed the slower method.
    pub booleans: usize,
    pub fallbacks: usize,
    /// Why the last of those did.
    pub because: Option<&'static str>,
    /// Pieces of triangles they made, which is what they cost.
    pub cut: usize,
    /// Places where a bevel left a fin that no narrower one could mend.
    pub fins: usize,
}

/// What a recipe makes: pieces side by side, and what their surfaces are.
pub struct Model {
    pub pieces: Vec<Piece>,
    pub leaves: Vec<Leaf>,
    pub shapes: Vec<Rc<Shaped>>,
    pub parts: Vec<String>,
    /// Names for a shape's faces, by step.
    pub faces: FastMap<usize, Vec<(u8, u32)>>,
    /// The grid's step.
    pub unit: f64,
    pub report: Report,
    pub notes: Vec<Issue>,
    /// What is left of them for `mesh::finish`.
    #[cfg(feature = "boolean")]
    pub limits: crate::boolean::Limits,
}

impl Model {
    pub fn looks(&self) -> Looks<'_> {
        Looks { leaves: &self.leaves, shapes: &self.shapes, faces: &self.faces }
    }

    /// For what `step` alone makes in this model: the same key is the same mesh. A step's hash isn't enough, as the grid
    /// it is cut on is the whole model's.
    pub fn key(&self, step: &Step) -> u128 {
        let mut hash = Fnv(step.hash);
        hash.number(self.unit);
        hash.0
    }

    /// The leaf a surface belongs to, and which of its facets it is.
    pub fn leaf_of(&self, surface: u32) -> (usize, u32) {
        let l = self.leaves.partition_point(|l| l.base <= surface) - 1;
        (l, surface - self.leaves[l].base)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Union,
    Subtract,
    Intersect,
}

#[derive(Clone)]
struct Item {
    bounds: Bounds,
    what: What,
}

#[derive(Clone)]
enum What {
    Leaf(usize),
    /// A piece of another space, whose leaves were copied to this one from `leaves` on.
    Copied { space: usize, piece: usize, place: Affine, hops: Vec<(f64, D3)>, surfaces: u32 },
    Op { kind: Kind, step: usize, of: Vec<Rc<Item>> },
    Apart(Vec<Rc<Item>>),
}

/// What laying out steps may take before anything is made, so that a few copies of copies don't fill the memory. A shape
/// costs `LAID` for every step whose inside it is laid out in.
struct Room(usize);

const MOST_LAID: usize = 100_000_000;
const LAID: usize = 50;
const PAIRED: usize = 10;
const COMPARED: usize = 1;

impl Room {
    fn take(&mut self, cost: usize) -> bool {
        let left = self.0.checked_sub(cost);
        self.0 = left.unwrap_or(0);
        left.is_some()
    }
}

fn bounds_of(items: &[Rc<Item>]) -> Bounds {
    items.iter().fold(Bounds::EMPTY, |mut b, i| {
        b.join(&i.bounds);
        b
    })
}

/// The inside of a step that is copied, or of the root.
struct Space {
    #[cfg_attr(not(feature = "boolean"), expect(dead_code))]
    step: usize,
    pieces: Vec<Rc<Item>>,
    leaves: Vec<Leaf>,
    surfaces: u32,
    joins: bool,
    /// Those inside others first.
    #[cfg_attr(not(feature = "boolean"), expect(dead_code))]
    cuts: Vec<Cut>,
    /// The leaves that take a name from what they cut: in which of `cuts`, and the how manieth cutter there.
    #[cfg_attr(not(feature = "boolean"), expect(dead_code))]
    asking: FastMap<usize, Vec<(usize, usize)>>,
}

/// A subtraction from parts with several names, whose cutters without one take that of what they cut into. Each such
/// cutter has a leaf for every name, which only the surfaces it leaves there belong to.
#[cfg_attr(not(feature = "boolean"), expect(dead_code))]
struct Cut {
    from: std::ops::Range<usize>,
    /// Per leaf of `from`, which name it has; one for each of its styles, if a detail step made it.
    names: Vec<Vec<u32>>,
    count: usize,
    #[cfg_attr(not(feature = "boolean"), allow(dead_code))]
    cutters: Vec<usize>,
    /// The first leaf of those for the second name and on, cutter by cutter.
    others: usize,
}

struct Maker<'a> {
    recipe: &'a Recipe,
    shapes: Vec<Rc<Shaped>>,
    shape_of: FastMap<usize, usize>,
    parts: Vec<String>,
    part_of: FastMap<String, u32>,
    faces: FastMap<usize, Vec<(u8, u32)>>,
    spaces: Vec<Space>,
    space_of: FastMap<usize, usize>,
    /// Of the space being laid out.
    cuts: Vec<Cut>,
    room: Room,
    unit: f64,
    report: Report,
    notes: Vec<Issue>,
    /// By space, piece and the grid's step.
    #[cfg(feature = "boolean")]
    made: FastMap<(usize, usize, u64), Rc<Shell>>,
    /// What a detail step made of a piece, by step, space and piece: a shape, and where it goes.
    #[cfg(feature = "boolean")]
    worked: FastMap<(usize, usize, usize), (usize, Affine)>,
    /// How long triangles of sculptures are at least, and by step how large it is in the model.
    #[cfg(feature = "boolean")]
    sculptures: Option<(f64, Vec<f64>)>,
    /// How much longer than usual those of sculptures that start from a solid are, as there are many.
    #[cfg(feature = "boolean")]
    starts: f64,
    #[cfg(feature = "boolean")]
    limits: crate::boolean::Limits,
    /// Triangles that finished pieces may still have.
    #[cfg(feature = "boolean")]
    left: usize,
    #[cfg(feature = "boolean")]
    cache: Option<&'a mut Cache>,
    /// The pieces whose costs were taken off the limits.
    #[cfg(feature = "boolean")]
    counted: FastMap<Key, Rc<Costs>>,
    /// Per piece that is being made, what those it is made of took.
    #[cfg(feature = "boolean")]
    making: Vec<Costs>,
}

pub fn make(recipe: &Recipe) -> Result<Model, Issue> {
    make_with(
        recipe,
        #[cfg(feature = "boolean")]
        None,
    )
}

pub fn make_with<'a>(recipe: &'a Recipe, #[cfg(feature = "boolean")] cache: Option<&'a mut Cache>) -> Result<Model, Issue> {
    let mut m = Maker {
        recipe,
        shapes: Vec::new(),
        shape_of: FastMap::default(),
        parts: Vec::new(),
        part_of: FastMap::default(),
        faces: FastMap::default(),
        spaces: Vec::new(),
        space_of: FastMap::default(),
        cuts: Vec::new(),
        room: Room(MOST_LAID),
        unit: 0.0,
        report: Report::default(),
        notes: recipe.notes.clone(),
        #[cfg(feature = "boolean")]
        made: FastMap::default(),
        #[cfg(feature = "boolean")]
        worked: FastMap::default(),
        #[cfg(feature = "boolean")]
        sculptures: None,
        #[cfg(feature = "boolean")]
        starts: 0.0,
        #[cfg(feature = "boolean")]
        limits: Default::default(),
        #[cfg(feature = "boolean")]
        left: MOST_MADE,
        #[cfg(feature = "boolean")]
        cache,
        #[cfg(feature = "boolean")]
        counted: FastMap::default(),
        #[cfg(feature = "boolean")]
        making: Vec::new(),
    };
    let root = m.space(recipe.steps.len() - 1)?;
    m.unit = grid_step(m.spaces.iter().flat_map(|s| s.pieces.iter().map(|p| m.reach(s, p))).fold(0.0, f64::max));
    let mut pieces = Vec::new();
    for i in 0..m.spaces[root].pieces.len() {
        pieces.push(match &m.spaces[root].pieces[i].what {
            What::Leaf(l) => Piece::Whole(*l),
            _ => {
                let shell = m.shell(root, i)?;
                #[cfg(feature = "boolean")]
                m.made.remove(&(root, i, m.unit.to_bits()));
                Piece::Cut(Rc::try_unwrap(shell).unwrap_or_else(|s| s.as_ref().clone()))
            }
        });
    }
    let leaves = std::mem::take(&mut m.spaces[root].leaves);
    // What a sculpture comes to isn't known before it is made.
    let count: usize = pieces.iter().map(|p| if let Piece::Whole(l) = p { m.shapes[leaves[*l].shape].source.indices.len() / 3 } else { 0 }).sum();
    if count > MOST_DRAWN {
        return Err(Issue { step: None, message: format!("the model comes to {count} triangles, and the most is {MOST_DRAWN}; use fewer copies, or a larger `detail` in a `sculpt`") });
    }
    pieces.retain(|p| !matches!(p, Piece::Cut(s) if s.solid.tris.is_empty()));
    if pieces.is_empty() {
        m.notes.push(Issue { step: Some(recipe.root().name.clone()), message: "nothing is left of the model; check where its parts are, and for a size, scale or count of 0".into() });
    }
    Ok(Model {
        pieces,
        leaves,
        shapes: m.shapes,
        parts: m.parts,
        faces: m.faces,
        unit: m.unit,
        report: m.report,
        notes: m.notes,
        #[cfg(feature = "boolean")]
        limits: m.limits,
    })
}

/// Triangles a detail step may make.
#[cfg(feature = "boolean")]
pub const MOST_WORKED: u64 = 2_000_000;
const MOST_DRAWN: usize = 8_000_000;
/// The most and, for what scales come to, the least a model may reach. Vertices are drawn in 32 bits.
const FARTHEST: f64 = 1e9;

#[cfg(feature = "boolean")]
const MOST_MADE: usize = 8_000_000;

/// The finest that keeps `size` within the grid: 1, 2 or 5 times a power of ten.
fn grid_step(size: f64) -> f64 {
    let least = size / (crate::exact::LIMIT as f64 * 0.98);
    (-30..10)
        .flat_map(|k| [1, 2, 5].map(|m| decimal(m, k)))
        .find(|u: &f64| *u >= least)
        .unwrap_or(1e10)
}

impl<'a> Maker<'a> {
    /// Where the frame it is cut in has its origin: that of the first shape in it.
    fn origin(&self, space: &Space, item: &Item) -> D3 {
        match &item.what {
            What::Leaf(l) => space.leaves[*l].place.at,
            What::Copied { space: from, piece, place, .. } => {
                let from = &self.spaces[*from];
                place.point(self.origin(from, &from.pieces[*piece]))
            }
            What::Op { of, .. } | What::Apart(of) => self.origin(space, &of[0]),
        }
    }

    /// How far a corner can lie from that origin, in any direction, while this is being cut.
    fn reach(&self, space: &Space, item: &Item) -> f64 {
        fn all(item: &Item, b: &mut Bounds) {
            b.join(&item.bounds);
            if let What::Op { of, .. } | What::Apart(of) = &item.what {
                of.iter().for_each(|i| all(i, b));
            }
        }
        if !matches!(item.what, What::Op { .. }) {
            return 0.0;
        }
        let mut b = Bounds::EMPTY;
        all(item, &mut b);
        b.add(self.origin(space, item));
        b.size()
    }

    /// The same for all that is cut before it, each on the grid it gets.
    #[cfg(feature = "boolean")]
    fn reach_inside(&self, space: &Space, item: &Item, seen: &mut FastMap<(usize, usize), ()>) -> f64 {
        let own = self.reach(space, item);
        match &item.what {
            What::Leaf(_) => own,
            What::Copied { space, piece, .. } if seen.insert((*space, *piece), ()).is_none() => {
                let from = &self.spaces[*space];
                self.reach_inside(from, &from.pieces[*piece], seen)
            }
            What::Copied { .. } => own,
            What::Op { of, .. } | What::Apart(of) => of.iter().map(|i| self.reach_inside(space, i, seen)).fold(own, f64::max),
        }
    }

    fn issue(&self, step: usize, message: impl Into<String>) -> Issue {
        Issue { step: Some(self.recipe.steps[step].name.clone()), message: self.recipe.advise(Some(step), message.into()) }
    }

    fn take(&mut self, step: usize, cost: usize) -> Result<(), Issue> {
        if self.room.take(cost) { Ok(()) } else { Err(self.crowded(step)) }
    }

    fn crowded(&self, step: usize) -> Issue {
        self.issue(step, "too many shapes to lay out, counting them again in every step that repeats, joins or cuts them; use fewer copies, or cut each part before it is repeated")
    }

    fn part(&mut self, name: &str) -> u32 {
        *self.part_of.entry(name.into()).or_insert_with(|| {
            self.parts.push(name.into());
            self.parts.len() as u32 - 1
        })
    }

    fn shape(&mut self, step: usize) -> Result<usize, Issue> {
        if let Some(s) = self.shape_of.get(&step) {
            return Ok(*s);
        }
        let recipe = self.recipe;
        let shape = match &recipe.steps[step].op {
            Op::Shape(shape) => shape,
            #[cfg(feature = "boolean")]
            Op::Sculpt(s) => {
                let made = self.sculpted(step, s)?;
                self.shape_of.insert(step, made);
                return Ok(made);
            }
            _ => return Err(self.issue(step, "this build only has plain shapes, and this is a `sculpt`")),
        };
        let source = shape.source().map_err(|e| self.issue(step, e))?;
        let bounds = Bounds::of(&source.positions);
        self.shapes.push(Rc::new(Shaped { source, bounds, open: shape.open(), styles: Vec::new(), whole: true, body: OnceCell::new(), drawn: OnceCell::new() }));
        self.shape_of.insert(step, self.shapes.len() - 1);
        Ok(self.shapes.len() - 1)
    }

    fn seen(&mut self, look: &'a Look, place: &Affine) -> Seen {
        Seen { part: look.part.as_ref().map(|p| self.part(p)), uv: look.uv.map(|u| (u, *place)), crease: look.crease, all: [false; 3] }
    }

    fn check_scale(&self, step: usize, place: &Affine) -> Result<(), Issue> {
        for i in 0..3 {
            let long = len(place.column(i));
            if !(1.0 / FARTHEST..=FARTHEST).contains(&long) {
                let least = 1.0 / FARTHEST;
                return Err(self.issue(step, format!("its `scale` and those of the steps it is in come to {}; together they must stay between {least} and {FARTHEST}", short(long))));
            }
        }
        Ok(())
    }

    /// Only what has an inside can be cut, wherever it is.
    fn check_solid(&self, leaves: &[Leaf]) -> Result<(), Issue> {
        let open = leaves.iter().find_map(|l| Some((l, self.shapes[l.shape].open?)));
        open.map_or(Ok(()), |(l, why)| Err(self.issue(l.step, format!("this can't be cut or joined: {why}"))))
    }

    fn space(&mut self, step: usize) -> Result<usize, Issue> {
        if let Some(s) = self.space_of.get(&step) {
            return Ok(*s);
        }
        let mut leaves = Vec::new();
        let mut surfaces = 0;
        let outer = std::mem::take(&mut self.cuts);
        let item = self.lay_out(step, &Affine::HOME, Seen::default(), &mut leaves, &mut surfaces)?;
        let cuts = std::mem::replace(&mut self.cuts, outer);
        let slack = item.bounds.size() * 1e-6;
        let joins = !matches!(item.what, What::Apart(_));
        let pieces = take_apart(&Rc::new(item), slack, &mut self.room).map_err(|s| self.crowded(s))?;
        let mut asking: FastMap<usize, Vec<(usize, usize)>> = FastMap::default();
        for (c, cut) in cuts.iter().enumerate() {
            cut.cutters.iter().enumerate().for_each(|(n, l)| asking.entry(*l).or_default().push((c, n)));
        }
        self.spaces.push(Space { step, pieces, leaves, surfaces, joins, cuts, asking });
        self.space_of.insert(step, self.spaces.len() - 1);
        Ok(self.spaces.len() - 1)
    }

    fn lay_out(&mut self, step: usize, around: &Affine, outer: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Item, Issue> {
        self.take(step, LAID)?;
        let first = leaves.len();
        let item = self.laid_out(step, around, outer, leaves, surfaces)?;
        if matches!(self.recipe.steps[step].op, Op::Union(_) | Op::Subtract(_) | Op::Intersect(_)) {
            self.check_solid(&leaves[first..])?;
        }
        let far = item.bounds.lo.iter().chain(&item.bounds.hi).fold(0.0, |m: f64, v| m.max(v.abs()));
        if !item.bounds.is_empty() && !(far <= FARTHEST) {
            return Err(self.issue(step, format!("it reaches {} from the origin, and the most is {FARTHEST}", short(far))));
        }
        Ok(item)
    }

    fn laid_out(&mut self, step: usize, around: &Affine, outer: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Item, Issue> {
        let recipe = self.recipe;
        let s = &recipe.steps[step];
        if s.nothing {
            return Ok(Item { bounds: Bounds::EMPTY, what: What::Apart(vec![]) });
        }
        let place = around.after(&s.place);
        self.check_scale(step, &place)?;
        let own = self.seen(&s.look, &place);
        let look = own.or(&outer);
        Ok(match &s.op {
            Op::Shape(_) | Op::Sculpt(_) => {
                if !s.look.faces.is_empty() && !self.faces.contains_key(&step) {
                    let named = s.look.faces.iter().map(|(f, p)| (*f, self.part(p))).collect();
                    self.faces.insert(step, named);
                }
                let shape = self.shape(step)?;
                leaves.push(Leaf { shape, step, place, base: *surfaces, look });
                *surfaces += self.shapes[shape].source.indices.len() as u32 / 3;
                Item { bounds: self.shapes[shape].bounds.through(&place), what: What::Leaf(leaves.len() - 1) }
            }
            Op::Union(of) => {
                let of = self.lay_out_all(of, &place, look, leaves, surfaces)?;
                Item { bounds: bounds_of(&of), what: What::Op { kind: Kind::Union, step, of } }
            }
            Op::Subtract(of) => {
                let first = leaves.len();
                // Without this step's look or any around it, which only name what has no name after the cut.
                let bare = Seen::default();
                let mut items = vec![Rc::new(self.lay_out(of[0], &place, bare, leaves, surfaces)?)];
                let cutters = leaves.len();
                for c in &of[1..] {
                    items.push(Rc::new(self.lay_out(*c, &place, bare, leaves, surfaces)?));
                }
                self.name_cutters(step, first..cutters, leaves, surfaces)?;
                leaves[first..].iter_mut().for_each(|l| l.look = l.look.or(&look));
                let of = items;
                Item { bounds: of[0].bounds, what: What::Op { kind: Kind::Subtract, step, of } }
            }
            Op::Intersect(of) => {
                let of = self.lay_out_all(of, &place, look, leaves, surfaces)?;
                Item { bounds: of[1..].iter().fold(of[0].bounds, |b, i| b.meet(&i.bounds)), what: What::Op { kind: Kind::Intersect, step, of } }
            }
            Op::Group(of) => {
                let of = self.lay_out_all(of, &place, look, leaves, surfaces)?;
                Item { bounds: bounds_of(&of), what: What::Apart(of) }
            }
            Op::Detail { of, .. } => {
                let made = self.detail(step)?;
                let mut items: Vec<Rc<Item>> = made
                    .into_iter()
                    .map(|(shape, a)| {
                        let place = place.after(&a);
                        leaves.push(Leaf { shape, step, place, base: *surfaces, look });
                        *surfaces += self.shapes[shape].source.indices.len() as u32 / 3;
                        Rc::new(Item { bounds: self.shapes[shape].bounds.through(&place), what: What::Leaf(leaves.len() - 1) })
                    })
                    .collect();
                if items.len() == 1 {
                    return Ok(items.pop().unwrap().as_ref().clone());
                }
                let space = self.space(*of)?;
                let bounds = bounds_of(&items);
                Item { bounds, what: if self.spaces[space].joins && !items.is_empty() { What::Op { kind: Kind::Union, step, of: items } } else { What::Apart(items) } }
            }
            Op::Copies { at, .. } if at.count == 0 => Item { bounds: Bounds::EMPTY, what: What::Apart(vec![]) },
            Op::Copies { of, at, join, restyle } => {
                let space = self.space(*of)?;
                let each = self.spaces[space].leaves.len() + self.spaces[space].pieces.len();
                self.take(step, LAID * at.count as usize * (1 + each))?;
                let at = at.list();
                let inner = &self.spaces[space];
                let mut items = Vec::with_capacity(at.len() * inner.pieces.len());
                let own = restyle.then_some(Seen { all: [own.part.is_some(), own.uv.is_some(), own.crease.is_some()], ..own });
                let from = leaves.len();
                for c in &at {
                    copy(space, inner, c, &place, (&look, own.as_ref()), leaves, surfaces, &mut items);
                }
                leaves[from..].iter().try_for_each(|l| self.check_scale(step, &l.place))?;
                let open = inner.leaves.iter().any(|l| self.shapes[l.shape].open.is_some());
                let solid = inner.joins && !open;
                let bounds = bounds_of(&items);
                if *join && !solid && !inner.pieces.is_empty() && copies_touch(&items, inner.pieces.len(), bounds.size() * 1e-6, &mut self.room).ok_or_else(|| self.crowded(step))? {
                    let name = &recipe.steps[*of].name;
                    let (why, instead) = if open { ("has no inside", "") } else { ("is things side by side and not one solid", "make that a `union`, or ") };
                    self.notes.push(self.issue(step, format!("its copies touch but aren't joined, as `{name}` {why}; {instead}say `\"join\": false` here")));
                }
                Item { bounds, what: if *join && solid { What::Op { kind: Kind::Union, step, of: items } } else { What::Apart(items) } }
            }
        })
    }

    #[cfg(not(feature = "boolean"))]
    fn detail(&mut self, step: usize) -> Result<Vec<(usize, Affine)>, Issue> {
        Err(self.issue(step, PLAIN))
    }

    /// Steel that is cut shows steel, unless the cutter says what it shows.
    fn name_cutters(&mut self, step: usize, from: std::ops::Range<usize>, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<(), Issue> {
        let mut looks: Vec<Seen> = Vec::new();
        let mut look_of: FastMap<Option<u32>, u32> = FastMap::default();
        let names = leaves[from.clone()]
            .iter()
            .map(|l| {
                let mut name = |part| {
                    *look_of.entry(part).or_insert_with(|| {
                        looks.push(Seen { part, crease: None, all: [false; 3], ..l.look });
                        looks.len() as u32 - 1
                    })
                };
                let styles = &self.shapes[l.shape].styles;
                if styles.is_empty() { vec![name(l.look.part)] } else { styles.iter().map(|s| name(l.styled(s))).collect() }
            })
            .collect();
        let Some(first) = looks.first() else { return Ok(()) };
        let others = leaves.len();
        let cutters: Vec<usize> = (from.end..others).filter(|l| leaves[*l].look.part.is_none()).collect();
        if looks.len() > 1 {
            self.take(step, LAID * cutters.len() * (looks.len() - 1))?;
            for &l in &cutters {
                for look in &looks[1..] {
                    leaves.push(Leaf { base: *surfaces, look: leaves[l].look.or(look), ..leaves[l].clone() });
                    *surfaces += self.shapes[leaves[l].shape].source.indices.len() as u32 / 3;
                }
            }
            self.cuts.push(Cut { from: from.clone(), names, count: looks.len(), cutters, others });
        }
        leaves[from.end..others].iter_mut().for_each(|l| l.look = l.look.or(first));
        Ok(())
    }

    fn lay_out_all(&mut self, of: &[usize], place: &Affine, look: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Vec<Rc<Item>>, Issue> {
        of.iter().map(|c| self.lay_out(*c, place, look, leaves, surfaces).map(Rc::new)).collect()
    }

    #[cfg(not(feature = "boolean"))]
    fn shell(&mut self, space: usize, piece: usize) -> Result<Rc<Shell>, Issue> {
        let step = match &self.spaces[space].pieces[piece].what {
            What::Op { step, .. } => *step,
            _ => self.recipe.steps.len() - 1,
        };
        Err(self.issue(step, PLAIN))
    }
}

#[cfg(not(feature = "boolean"))]
const PLAIN: &str = "this build only has plain shapes, and here some are cut, joined or worked on";

/// One copy of a space's pieces and leaves.
#[allow(clippy::too_many_arguments)]
fn copy(space: usize, inner: &Space, c: &Copy, around: &Affine, (look, over): (&Seen, Option<&Seen>), leaves: &mut Vec<Leaf>, surfaces: &mut u32, items: &mut Vec<Rc<Item>>) {
    let place = around.after(&c.place);
    let from = leaves.len();
    leaves.extend(inner.leaves.iter().map(|l| Leaf {
        place: place.after(&l.place),
        base: l.base + *surfaces,
        look: over.copied().unwrap_or_default().or(&Seen { uv: l.look.uv.map(|(u, a)| (u, place.after(&a))), ..l.look }).or(look),
        ..l.clone()
    }));
    let hop = (c.hop.1 != [0.0; 3]).then(|| (c.hop.0, around.dir(c.hop.1)));
    items.extend(inner.pieces.iter().enumerate().map(|(piece, p)| {
        let bounds = p.bounds.through(&place);
        let what = match &p.what {
            What::Leaf(l) => What::Leaf(l + from),
            What::Copied { space, piece, place: a, hops, surfaces: s } => What::Copied {
                space: *space,
                piece: *piece,
                place: place.after(a),
                hops: hops.iter().map(|(n, d)| (*n, place.dir(*d))).chain(hop).collect(),
                surfaces: s + *surfaces,
            },
            _ => What::Copied { space, piece, place, hops: hop.into_iter().collect(), surfaces: *surfaces },
        };
        Rc::new(Item { bounds, what })
    }));
    *surfaces += inner.surfaces;
}

/// Whether the boxes of two copies do, which have so many items each.
fn copies_touch(items: &[Rc<Item>], each: usize, slack: f64, room: &mut Room) -> Option<bool> {
    let boxes: Vec<Bounds> = items.chunks(each).map(bounds_of).collect();
    let mut all = Bounds::EMPTY;
    boxes.iter().for_each(|b| all.join(b));
    let k = all.widest();
    let mut order: Vec<u32> = (0..boxes.len() as u32).collect();
    sort_ids(&mut order, &mut |a, b| boxes[a as usize].lo[k].total_cmp(&boxes[b as usize].lo[k]));
    let mut open: Vec<&Bounds> = Vec::new();
    for b in order.iter().map(|i| &boxes[*i as usize]) {
        open.retain(|o| o.hi[k] + slack >= b.lo[k]);
        if open.iter().any(|o| o.touches(b, slack)) {
            return Some(true);
        }
        if !room.take(COMPARED * open.len()) {
            return None;
        }
        open.push(b);
    }
    Some(false)
}

/// Into pieces that share nothing, each with only the parts that touch it. The error is the step where that is too much.
fn take_apart(item: &Rc<Item>, slack: f64, room: &mut Room) -> Result<Vec<Rc<Item>>, usize> {
    let all = |of: &[Rc<Item>], room: &mut Room| {
        let mut out = Vec::new();
        for i in of {
            out.extend(take_apart(i, slack, room)?);
        }
        Ok(out)
    };
    // Those that touch it.
    let near = |i: &Item, among: &[Rc<Item>], room: &mut Room, step: usize| {
        let near: Vec<Rc<Item>> = among.iter().filter(|c| c.bounds.touches(&i.bounds, slack)).cloned().collect();
        if room.take(COMPARED * among.len() + PAIRED * near.len()) { Ok(near) } else { Err(step) }
    };
    match &item.what {
        What::Leaf(_) | What::Copied { .. } => Ok(vec![item.clone()]),
        What::Apart(of) => all(of, room),
        What::Op { kind: Kind::Union, step, of } => {
            let parts = all(of, room)?;
            let clusters = clusters(parts, slack, room).ok_or(*step)?;
            Ok(clusters
                .into_iter()
                .map(|mut c| {
                    if c.len() == 1 {
                        return c.pop().unwrap();
                    }
                    Rc::new(Item { bounds: bounds_of(&c), what: What::Op { kind: Kind::Union, step: *step, of: c } })
                })
                .collect())
        }
        What::Op { kind: Kind::Subtract, step, of } => {
            let from = take_apart(&of[0], slack, room)?;
            let cuts = all(&of[1..], room)?;
            from.into_iter()
                .map(|f| {
                    let near = near(&f, &cuts, room, *step)?;
                    if near.is_empty() {
                        return Ok(f);
                    }
                    Ok(Rc::new(Item { bounds: f.bounds, what: What::Op { kind: Kind::Subtract, step: *step, of: std::iter::once(f).chain(near).collect() } }))
                })
                .collect()
        }
        What::Op { kind: Kind::Intersect, step, of } => {
            let from = take_apart(&of[0], slack, room)?;
            let others: Vec<Vec<Rc<Item>>> = of[1..].iter().map(|i| take_apart(i, slack, room)).collect::<Result<_, _>>()?;
            let mut out = Vec::new();
            'pieces: for f in from {
                let mut all = vec![f];
                for o in &others {
                    let mut near = near(&all[0], o, room, *step)?;
                    all.push(match near.len() {
                        0 => continue 'pieces,
                        1 => near.pop().unwrap(),
                        _ => Rc::new(Item { bounds: bounds_of(&near), what: What::Op { kind: Kind::Union, step: *step, of: near } }),
                    });
                }
                out.push(Rc::new(Item { bounds: item.bounds, what: What::Op { kind: Kind::Intersect, step: *step, of: all } }));
            }
            Ok(out)
        }
    }
}

/// Groups of items whose boxes touch, directly or through others, in the order of their first.
fn clusters(items: Vec<Rc<Item>>, slack: f64, room: &mut Room) -> Option<Vec<Vec<Rc<Item>>>> {
    let n = items.len();
    let mut root: Vec<usize> = (0..n).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    // Along the axis they are spread most, so that few are open at a time.
    let mut all = Bounds::EMPTY;
    items.iter().for_each(|i| all.join(&i.bounds));
    let k = all.widest();
    let mut order: Vec<u32> = (0..n as u32).collect();
    sort_ids(&mut order, &mut |a, b| items[a as usize].bounds.lo[k].total_cmp(&items[b as usize].bounds.lo[k]));
    let mut open: Vec<usize> = Vec::new();
    for i in order.into_iter().map(|i| i as usize) {
        let b = &items[i].bounds;
        open.retain(|o| items[*o].bounds.hi[k] + slack >= b.lo[k]);
        if !room.take(COMPARED * open.len()) {
            return None;
        }
        for o in &open {
            if items[*o].bounds.touches(b, slack) {
                let (x, y) = (find(&mut root, *o), find(&mut root, i));
                root[x.max(y)] = x.min(y);
            }
        }
        open.push(i);
    }
    let mut at: FastMap<usize, usize> = FastMap::default();
    let mut out: Vec<Vec<Rc<Item>>> = Vec::new();
    for (i, item) in items.into_iter().enumerate() {
        let r = find(&mut root, i);
        let slot = *at.entry(r).or_insert_with(|| {
            out.push(Vec::new());
            out.len() - 1
        });
        out[slot].push(item);
    }
    Some(out)
}

#[cfg(feature = "boolean")]
mod cutting {
    use super::*;
    use crate::boolean::{Cutters, Expr, PER_TRIANGLE, TOO_MANY, evaluate_for};
    use crate::detail::{Detail, Job, Scope, apply};
    use crate::fast::sort_numbers;
    use crate::fields::{list, nearest};
    use crate::sculpt::Start;
    use crate::solid::{round, snap};
    use ms_solid::sculpt::tris::Tris;

    impl Space {
        fn leaf_of(&self, surface: u32) -> usize {
            self.leaves.partition_point(|l| l.base <= surface) - 1
        }
    }

    /// A space's leaves and what they are made of.
    struct Inside<'a> {
        space: &'a Space,
        shapes: &'a [Rc<Shaped>],
    }

    impl Inside<'_> {
        /// Into the styles of the leaf's shape, if it has any.
        fn style(&self, leaf: &Leaf, surface: u32) -> Option<usize> {
            let shape = &self.shapes[leaf.shape];
            (!shape.styles.is_empty()).then(|| shape.body().faces[(surface - leaf.base) as usize] as usize)
        }
    }

    impl Cutters for Inside<'_> {
        fn asks(&self, surface: u32) -> bool {
            self.space.asking.contains_key(&self.space.leaf_of(surface))
        }

        fn settle(&self, surface: u32, into: &[u32]) -> u32 {
            let s = self.space;
            let mut l = s.leaf_of(surface);
            let facet = surface - s.leaves[l].base;
            let mut next = 0;
            while let Some(&(at, n)) = s.asking.get(&l).and_then(|a| a.iter().find(|a| a.0 >= next)) {
                next = at + 1;
                let c = &s.cuts[at];
                if let Some((cut, met)) = into.iter().map(|m| (s.leaf_of(*m), *m)).find(|m| c.from.contains(&m.0)) {
                    let name = c.names[cut - c.from.start][self.style(&s.leaves[cut], met).unwrap_or(0)] as usize;
                    l = if name == 0 { l } else { c.others + n * (c.count - 1) + name - 1 };
                }
            }
            s.leaves[l].base + facet
        }

        fn look(&self, surface: u32) -> usize {
            let l = &self.space.leaves[self.space.leaf_of(surface)];
            let part = self.style(l, surface).map_or(l.look.part, |s| l.styled(&self.shapes[l.shape].styles[s]));
            part.map_or(0, |p| p as usize + 1)
        }
    }

    impl<'a> Maker<'a> {
        /// A piece of a space, in that space.
        pub(super) fn shell(&mut self, space: usize, piece: usize) -> Result<Rc<Shell>, Issue> {
            let key = (space, piece, self.unit.to_bits());
            if let Some(s) = self.made.get(&key).cloned() {
                self.uses_made((self.recipe.steps[self.spaces[space].step].hash, 0, piece, self.unit.to_bits()));
                return Ok(s);
            }
            let item = self.spaces[space].pieces[piece].clone();
            let kept = (self.recipe.steps[self.spaces[space].step].hash, 0, piece, self.unit.to_bits());
            // A copy costs little to make again.
            let cut = matches!(item.what, What::Op { .. });
            if cut && let Some(Made::Shell(s)) = self.kept(kept) {
                self.made.insert(key, s.clone());
                return Ok(s);
            }
            self.making.push(Costs::default());
            let mut before = self.taken();
            let mut notes = Vec::new();
            let shell = Rc::new(match &item.what {
                What::Copied { space: from, piece, place, surfaces, .. } => {
                    let s = self.shell(*from, *piece)?;
                    let mut solid = s.solid.clone();
                    solid.surface.iter_mut().for_each(|f| *f += surfaces);
                    if place.det() < 0.0 {
                        solid.tris.iter_mut().for_each(|t| t.swap(1, 2));
                    }
                    Shell { solid, place: place.after(&s.place) }
                }
                What::Op { step, .. } => {
                    let frame = self.frame(space, &item)?;
                    let mut room = self.limits.room / PER_TRIANGLE;
                    let expr = self.expr(space, &item, &frame.inverse(), (*step, &mut room))?;
                    let inside = Inside { space: &self.spaces[space], shapes: &self.shapes };
                    let cutters = (!inside.space.cuts.is_empty()).then_some(&inside as &dyn Cutters);
                    before = self.taken();
                    let (solid, stats) = evaluate_for(&expr, cutters, &mut self.limits).map_err(|e| self.issue(*step, e))?;
                    self.report.booleans += 1;
                    self.report.fallbacks += stats.resolved.is_some() as usize;
                    self.report.because = stats.resolved.or(self.report.because);
                    self.report.cut += stats.pieces;
                    if solid.tris.is_empty() {
                        notes.push((*step, "nothing is left here; check where its parts are".to_string()));
                    }
                    Shell { solid, place: frame }
                }
                What::Leaf(_) | What::Apart(_) => unreachable!(),
            });
            if shell.solid.tris.len() > self.left {
                let step = self.made_by(space, &item);
                return Err(self.too_many(step));
            }
            self.left -= shell.solid.tris.len();
            self.made.insert(key, shell.clone());
            self.keep(kept, before, notes, cut.then(|| Made::Shell(shell.clone())));
            Ok(shell)
        }

        fn too_many(&self, step: usize) -> Issue {
            self.issue(step, format!("the model has more than {MOST_MADE} triangles by here, once cut; use fewer `segments` or copies"))
        }

        fn made_by(&self, space: usize, item: &Item) -> usize {
            match &item.what {
                What::Leaf(l) => self.spaces[space].leaves[*l].step,
                What::Copied { space, piece, .. } => self.made_by(*space, &self.spaces[*space].pieces[*piece]),
                What::Op { step, .. } => *step,
                What::Apart(of) => self.made_by(space, &of[0]),
            }
        }

        /// The first solid's own, so that what lies flush on it before a turn does so on the grid.
        fn frame(&mut self, space: usize, item: &Item) -> Result<Affine, Issue> {
            Ok(match &item.what {
                What::Leaf(l) => self.spaces[space].leaves[*l].place.frame(),
                What::Copied { space: from, piece, place, .. } => place.after(&self.shell(*from, *piece)?.place).frame(),
                What::Op { of, .. } | What::Apart(of) => self.frame(space, &of[0])?,
            })
        }

        fn expr(&mut self, space: usize, item: &Item, to: &Affine, (step, room): (usize, &mut usize)) -> Result<Expr, Issue> {
            // Before any is copied.
            let count = match &item.what {
                What::Leaf(l) => self.shapes[self.spaces[space].leaves[*l].shape].source.indices.len() / 3,
                What::Copied { space, piece, .. } => self.shell(*space, *piece)?.solid.tris.len(),
                _ => 0,
            };
            *room = room.checked_sub(count).ok_or_else(|| self.issue(step, TOO_MANY))?;
            Ok(match &item.what {
                What::Leaf(l) => Expr::Solid(self.leaf(space, *l, to)?),
                What::Copied { space: from, piece, place, hops, surfaces } => {
                    let s = self.shell(*from, *piece)?;
                    Expr::Solid(moved(&s, &to.after(place), hops, to, *surfaces, self.unit))
                }
                What::Op { kind, of, .. } => {
                    let of = of.iter().map(|i| self.expr(space, i, to, (step, room))).collect::<Result<Vec<_>, _>>()?;
                    match kind {
                        Kind::Union => Expr::Union(of),
                        Kind::Subtract => Expr::Subtract(of),
                        Kind::Intersect => Expr::Intersect(of),
                    }
                }
                What::Apart(of) => Expr::Union(of.iter().map(|i| self.expr(space, i, to, (step, room))).collect::<Result<Vec<_>, _>>()?),
            })
        }

        fn leaf(&mut self, space: usize, leaf: usize, to: &Affine) -> Result<Solid, Issue> {
            let l = &self.spaces[space].leaves[leaf];
            let body = self.shapes[l.shape].body();
            if !body.is_closed() {
                return Err(self.issue(l.step, "this can't be cut or joined: its surface has a gap; make its thinnest details larger"));
            }
            Ok(Solid::of(body, &to.after(&l.place), self.unit, l.base))
        }

        /// The shapes a detail step makes, one for each piece of what it takes.
        pub(super) fn detail(&mut self, step: usize) -> Result<Vec<(usize, Affine)>, Issue> {
            let recipe = self.recipe;
            let Op::Detail { of, how } = &recipe.steps[step].op else { unreachable!() };
            let space = self.space(*of)?;
            self.check_parts(step, how, *of, space)?;
            let s = &self.spaces[space];
            let mut bounds = Bounds::EMPTY;
            let mut far: f64 = 0.0;
            for p in &s.pieces {
                bounds.join(&p.bounds);
                let mut own = p.bounds;
                own.add(self.origin(s, p));
                // Room for what stands out from it afterwards.
                far = far.max(self.reach_inside(s, p, &mut FastMap::default()).max(own.size()) * 1.05);
                if !how.is_near() {
                    far = (0..3).map(|k| own.lo[k].abs().max(own.hi[k].abs()) * 1.05).fold(far, f64::max);
                }
            }
            let faces: Vec<(u8, u32)> = recipe.steps[step].look.faces.iter().map(|(f, p)| (*f, self.part(p))).collect();
            // The step has a grid of its own, as the whole model's isn't known yet.
            let before = std::mem::replace(&mut self.unit, grid_step(far));
            if how.is_from_end_to_end() {
                let ends = self.extent(space)?;
                // A cut may have left nothing.
                bounds = if ends.lo[0] <= ends.hi[0] { ends } else { bounds };
            }
            let made = (0..self.spaces[space].pieces.len()).map(|p| self.worked(step, how, &faces, bounds, space, p)).collect::<Result<Vec<_>, _>>();
            self.unit = before;
            Ok(made?.into_iter().filter(|(shape, _)| !self.shapes[*shape].body().tris.is_empty()).collect())
        }

        fn check_parts(&mut self, step: usize, how: &'a Detail, of: usize, space: usize) -> Result<(), Issue> {
            let mut has: Vec<u32> = Vec::new();
            for l in &self.spaces[space].leaves {
                let named = self.faces.get(&l.step).into_iter().flatten().map(|f| f.1);
                has.extend(named.chain(self.shapes[l.shape].styles.iter().filter_map(|s| s.part)).chain(l.look.part));
                has.dedup();
            }
            sort_numbers(&mut has);
            has.dedup();
            let has: Vec<String> = has.iter().map(|p| self.parts[*p as usize].clone()).collect();
            let mut given = None;
            for (field, name) in how.parts() {
                if !has.contains(name) {
                    // A size or count of 0 may have ended it, as when a slider is at its end.
                    if given.get_or_insert_with(|| self.names_in(of)).contains(name) {
                        // So that it stands for nothing, and not for a name that isn't known.
                        self.part(name);
                        let note = self.issue(step, format!("`{field}` names the part \"{name}\", and nothing is left of it here"));
                        self.notes.push(note);
                        continue;
                    }
                    let has: Vec<&str> = has.iter().map(String::as_str).collect();
                    let hint = match (nearest(name, has.iter().copied()), has.is_empty()) {
                        _ if crate::shapes::FACES.contains(&name.as_str()) => format!("a face has a name here only if the shape gives it one, such as `\"faces\": {{\"{name}\": \"{name}\"}}`"),
                        (Some(n), _) => format!("did you mean \"{n}\"?"),
                        (_, true) => "no step inside names a `part`".into(),
                        _ => format!("there {} {}", if has.len() > 1 { "are" } else { "is" }, list(&has)),
                    };
                    return Err(self.issue(step, format!("`{field}` names the part \"{name}\", but nothing inside has it; {hint}")));
                }
            }
            Ok(())
        }

        /// What the finished pieces reach. Their own bounds are looser, as those know nothing of a cut.
        fn extent(&mut self, space: usize) -> Result<Bounds, Issue> {
            let mut bounds = Bounds::EMPTY;
            for piece in 0..self.spaces[space].pieces.len() {
                if let What::Leaf(l) = self.spaces[space].pieces[piece].what {
                    let l = &self.spaces[space].leaves[l];
                    self.shapes[l.shape].body().points.iter().for_each(|p| bounds.add(l.place.point(*p)));
                } else {
                    let s = self.shell(space, piece)?;
                    s.solid.verts.iter().for_each(|v| bounds.add(s.place.point(v.map(|v| v as f64 * self.unit))));
                }
            }
            Ok(bounds)
        }

        /// All names that a step and what it is made of give to parts, whether or not something has them.
        fn names_in(&self, step: usize) -> Vec<String> {
            let (mut seen, mut next, mut names) = (vec![false; self.recipe.steps.len()], vec![step], Vec::new());
            while let Some(i) = next.pop() {
                if !std::mem::replace(&mut seen[i], true) {
                    let s = &self.recipe.steps[i];
                    names.extend(s.look.part.iter().chain(s.look.faces.iter().map(|f| &f.1)).cloned());
                    if let Op::Sculpt(s) = &s.op {
                        names.extend(s.parts().into_iter().cloned());
                    }
                    next.extend(s.op.uses());
                }
            }
            names
        }

        /// How long the triangles of a sculpture are at least, by how much there is of all of them in the model.
        fn least(&mut self, step: usize) -> f64 {
            let recipe = self.recipe;
            let all = self.sculptures.get_or_insert_with(|| {
                // How often each step is there, and how much its area counts for in all.
                let mut times = vec![[0.0f64; 2]; recipe.steps.len()];
                *times.last_mut().unwrap() = [1.0, 1.0];
                let (mut area, mut largest, mut starts) = (0.0, vec![0.0; recipe.steps.len()], 0.0);
                for (i, s) in recipe.steps.iter().enumerate().rev() {
                    let size = (0..3).map(|k| len(s.place.column(k))).sum::<f64>() / 3.0;
                    let [n, a] = [times[i][0], times[i][1] * size * size];
                    let copies = if let Op::Copies { at, .. } = &s.op { at.count as f64 } else { 1.0 };
                    s.op.uses().iter().for_each(|u| times[*u] = [times[*u][0] + n * copies, times[*u][1] + a * copies]);
                    if let Op::Sculpt(s) = &s.op {
                        area += a * s.open_area().unwrap_or(0.0);
                        starts += if s.is_open() { n } else { 0.0 };
                        largest[i] = (a / n.max(1.0)).sqrt();
                    }
                }
                self.starts = crate::sculpt::shared_by(starts);
                (crate::sculpt::shared(area), largest)
            });
            all.0 / all.1[step].max(1e-9)
        }

        pub(super) fn sculpted(&mut self, step: usize, s: &crate::sculpt::Sculpt) -> Result<usize, Issue> {
            let least = if s.is_open() {
                self.least(step);
                self.starts
            } else {
                s.open_area().map_or(0.0, |_| self.least(step))
            };
            let key = (self.recipe.steps[step].hash, 0, usize::MAX, least.to_bits());
            if let Some(Made::Worked(shaped, parts, _)) = self.kept(key) {
                let now: Vec<Option<u32>> = parts.iter().map(|p| p.as_ref().map(|p| self.part(p))).collect();
                self.push_with(shaped, &now);
                return Ok(self.shapes.len() - 1);
            }
            self.making.push(Costs::default());
            let start = s.of.map_or(Ok(Default::default()), |of| self.start(step, of))?;
            let before = self.taken();
            let mut own = crate::sculpt::Kept::default();
            let kept = self.cache.as_mut().map_or(&mut own, |c| &mut c.sculpts);
            let made = crate::sculpt::sculpt_among(s, &start, least, kept, &mut self.limits).map_err(|e| self.issue(step, e))?;
            let styles = made.parts.iter().map(|p| Style { part: p.as_ref().map(|p| self.part(p)), ..Style::default() }).collect();
            let bounds = Bounds::of(&made.source.positions);
            let shaped = Rc::new(Shaped { source: made.source, bounds, open: None, whole: true, styles, body: OnceCell::new(), drawn: OnceCell::new() });
            self.shapes.push(shaped.clone());
            let notes = made.notes.into_iter().map(|n| (step, n)).collect();
            // One that had to do with less than it wanted may come out better another time.
            self.keep(key, before, notes, (!made.short).then(|| Made::Worked(shaped, Rc::new(made.parts), Affine::HOME)));
            Ok(self.shapes.len() - 1)
        }

        /// The finished pieces of a step, for a sculpture to start from.
        fn start(&mut self, step: usize, of: usize) -> Result<Rc<Start>, Issue> {
            let space = self.space(of)?;
            let s = &self.spaces[space];
            let far = s.pieces.iter().map(|p| self.reach_inside(s, p, &mut FastMap::default()).max(p.bounds.size())).fold(0.0, f64::max);
            let before = std::mem::replace(&mut self.unit, grid_step(far));
            let made = self.started(step, of, space);
            self.unit = before;
            made
        }

        fn started(&mut self, step: usize, of: usize, space: usize) -> Result<Rc<Start>, Issue> {
            let key = (self.recipe.steps[of].hash, 1, usize::MAX, self.unit.to_bits());
            if let Some(Made::Start(s)) = self.kept(key) {
                return Ok(s);
            }
            self.making.push(Costs::default());
            let mut out = Start { pieces: Vec::new(), parts: vec![None] };
            let count = self.spaces[space].pieces.len();
            let grown = if count > 1 { 8.0 * self.unit.max(self.spaces[space].pieces.iter().map(|p| p.bounds.size()).fold(0.0, f64::max) * 1e-6) } else { 0.0 };
            let mut own = Vec::new();
            for piece in 0..count {
                let (points, tris, surface) = if let What::Leaf(l) = self.spaces[space].pieces[piece].what {
                    let l = &self.spaces[space].leaves[l];
                    let shape = &self.shapes[l.shape];
                    let body = shape.body();
                    let open = shape.open.or_else(|| (!body.is_closed()).then_some("its surface has a gap; make its thinnest details larger"));
                    if let Some(why) = open {
                        return Err(self.issue(step, format!("it needs a solid, and `{}` is none: {why}", self.recipe.steps[l.step].name)));
                    }
                    let turned = l.place.det() < 0.0;
                    let tris: Vec<[u32; 3]> = body.tris.iter().map(|&[a, b, c]| if turned { [a, c, b] } else { [a, b, c] }).collect();
                    (body.points.iter().map(|p| l.place.point(*p)).collect::<Vec<D3>>(), tris, body.facets.iter().map(|f| f + l.base).collect::<Vec<u32>>())
                } else {
                    let s = self.shell(space, piece)?;
                    (s.solid.verts.iter().map(|v| s.place.point(v.map(|v| v as f64 * self.unit))).collect(), s.solid.tris.clone(), s.solid.surface.clone())
                };
                if tris.is_empty() {
                    continue;
                }
                let looks = Looks { leaves: &self.spaces[space].leaves, shapes: &self.shapes, faces: &self.faces };
                let parts: Vec<u16> = surface
                    .iter()
                    .map(|s| {
                        let (l, f) = looks.leaf_of(s & !crate::solid::FLIPPED);
                        let leaf = &looks.leaves[l];
                        let part = looks.part(leaf, self.shapes[leaf.shape].body().faces[f as usize]);
                        part.map_or(0, |p| {
                            let i = own.iter().position(|o| *o == p).unwrap_or_else(|| {
                                own.push(p);
                                own.len() - 1
                            });
                            i as u16 + 1
                        })
                    })
                    .collect();
                let mut h = Fnv::default();
                [key.0, piece as u128].iter().for_each(|v| h.bytes(&v.to_le_bytes()));
                h.number(self.unit);
                out.pieces.push((std::sync::Arc::new(Tris::new(points, &tris, &parts, grown)), h.0));
            }
            out.parts.extend(own.iter().map(|p| Some(self.parts[*p as usize].clone())));
            let out = Rc::new(out);
            self.keep(key, self.taken(), Vec::new(), Some(Made::Start(out.clone())));
            Ok(out)
        }

        fn push_with(&mut self, shaped: Rc<Shaped>, parts: &[Option<u32>]) {
            let same = shaped.styles.iter().map(|s| s.part).eq(parts.iter().copied());
            self.shapes.push(if same { shaped } else { Rc::new(shaped.with_parts(parts)) });
        }

        fn worked(&mut self, step: usize, how: &Detail, faces: &[(u8, u32)], bounds: Bounds, space: usize, piece: usize) -> Result<(usize, Affine), Issue> {
            let kept = (self.recipe.steps[self.spaces[space].step].hash, self.recipe.steps[step].hash, piece, self.unit.to_bits());
            if let Some(w) = self.worked.get(&(step, space, piece)).copied() {
                self.uses_made(kept);
                return Ok(w);
            }
            if how.is_local()
                && let What::Copied { space: from, piece: p, place, surfaces, .. } = self.spaces[space].pieces[piece].what.clone()
                && place.is_rigid()
                && self.looks_alike(space, surfaces, from)
            {
                let (shape, a) = self.worked(step, how, faces, bounds, from, p)?;
                return Ok((shape, place.after(&a)));
            }
            if let Some(Made::Worked(shaped, parts, frame)) = self.kept(kept) {
                let now: Vec<Option<u32>> = parts.iter().map(|p| p.as_ref().and_then(|p| self.parts.iter().position(|q| q == p)).map(|p| p as u32)).collect();
                self.push_with(shaped, &now);
                let out = (self.shapes.len() - 1, frame);
                self.worked.insert((step, space, piece), out);
                return Ok(out);
            }
            self.making.push(Costs::default());
            let (surface, frame) = self.surface(step, how, space, piece)?;
            let before = self.taken();
            let scope = Scope { parts: &self.parts, bounds, frame, unit: self.unit, faces };
            let mut job = Job { scope, report: &mut self.report, limits: &mut self.limits, notes: Vec::new() };
            let done = apply(how, surface, &mut job);
            let notes = std::mem::take(&mut job.notes).into_iter().map(|n| (step, n)).collect();
            let shaped = Shaped::of(done.map_err(|e| self.issue(step, e))?);
            if shaped.body().tris.len() as u64 > MOST_WORKED {
                return Err(self.issue(step, format!("this makes {} triangles, and the most is {MOST_WORKED}", shaped.body().tris.len())));
            }
            self.left = self.left.checked_sub(shaped.body().tris.len()).ok_or_else(|| self.too_many(step))?;
            self.limits.room = self.limits.room.saturating_sub(shaped.room());
            let shaped = Rc::new(shaped);
            let parts = Rc::new(shaped.styles.iter().map(|s| s.part.map(|p| self.parts[p as usize].clone())).collect::<Vec<_>>());
            self.keep(kept, before, notes, Some(Made::Worked(shaped.clone(), parts, frame)));
            self.shapes.push(shaped);
            let out = (self.shapes.len() - 1, frame);
            self.worked.insert((step, space, piece), out);
            Ok(out)
        }

        /// What the limits and the report are at, to see what one piece takes.
        fn taken(&self) -> Cost {
            Cost { work: self.limits.work, room: self.limits.room, tris: self.left, report: self.report, notes: Vec::new() }
        }

        /// What an earlier model left, if there is still room for all it took.
        fn kept(&mut self, key: Key) -> Option<Made> {
            let (made, costs) = self.cache.as_mut()?.get(&key)?;
            let new: Vec<(&Key, &Rc<Cost>)> = costs.iter().filter(|c| !self.counted.contains_key(c.0)).collect();
            let mut order: Vec<u32> = (0..new.len() as u32).collect();
            // One after the other, as if they were made now. Their order is by chance, so what they say is sorted.
            sort_ids(&mut order, &mut |a, b| new[a as usize].0.cmp(new[b as usize].0));
            let new: Vec<_> = order.iter().map(|i| new[*i as usize]).collect();
            let mut all = Cost::default();
            for (_, c) in &new {
                (all.work, all.room, all.tris) = (all.work + c.work, all.room + c.room, all.tris + c.tris);
            }
            if !all.fits(&self.limits, self.left) {
                return None;
            }
            for (k, c) in new {
                c.take(&mut self.limits, &mut self.left, &mut self.report, &mut self.notes, self.recipe);
                self.counted.insert(*k, costs.clone());
            }
            self.counted.insert(key, costs.clone());
            if let Some(outer) = self.making.last_mut() {
                outer.extend(costs.iter().map(|(k, c)| (*k, c.clone())));
            }
            Some(made)
        }

        /// A piece that was made before in this model is made of the same as then.
        fn uses_made(&mut self, key: Key) {
            if let (Some(costs), Some(outer)) = (self.counted.get(&key), self.making.last_mut()) {
                outer.extend(costs.iter().map(|(k, c)| (*k, c.clone())));
            }
        }

        /// Ends what `making` began: says what there is to say and leaves the piece to later models.
        fn keep(&mut self, key: Key, before: Cost, notes: Vec<(usize, String)>, made: Option<Made>) {
            for (step, n) in &notes {
                let note = self.issue(*step, n.clone());
                if !self.notes.contains(&note) {
                    self.notes.push(note);
                }
            }
            let mut costs = self.making.pop().unwrap_or_default();
            let (now, was) = (self.report, before.report);
            let report = Report {
                booleans: now.booleans - was.booleans,
                fallbacks: now.fallbacks - was.fallbacks,
                because: if now.fallbacks > was.fallbacks { now.because } else { None },
                cut: now.cut - was.cut,
                fins: now.fins - was.fins,
            };
            let notes = notes.into_iter().map(|(s, n)| (self.recipe.steps[s].hash, n)).collect();
            let own = Cost { work: before.work - self.limits.work, room: before.room - self.limits.room, tris: before.tris - self.left, report, notes };
            costs.insert(key, Rc::new(own));
            let costs = Rc::new(costs);
            self.counted.insert(key, costs.clone());
            if let (Some(cache), Some(made)) = (&mut self.cache, made) {
                cache.put(key, made, costs.clone());
            }
            if let Some(outer) = self.making.last_mut() {
                outer.extend(costs.iter().map(|(k, c)| (*k, c.clone())));
            }
        }

        /// Whether the copy whose surfaces start there looks as what it is a copy of.
        fn looks_alike(&self, space: usize, surfaces: u32, from: usize) -> bool {
            let copies = &self.spaces[space].leaves;
            let first = copies.partition_point(|l| l.base < surfaces);
            let own = &self.spaces[from].leaves;
            own.iter().zip(&copies[first..]).all(|(a, b)| a.look.part == b.look.part && a.look.crease == b.look.crease && a.look.all == b.look.all && a.look.uv.is_none() && b.look.uv.is_none())
        }

        /// A piece with its looks settled, in a frame of its own if the step works the same anywhere.
        fn surface(&mut self, step: usize, how: &Detail, space: usize, piece: usize) -> Result<(Surface, Affine), Issue> {
            let (points, tris, surface, frame, open) = if let What::Leaf(l) = self.spaces[space].pieces[piece].what {
                let l = &self.spaces[space].leaves[l];
                let shape = &self.shapes[l.shape];
                let body = shape.body();
                let open = shape.open.or_else(|| (!body.is_closed()).then_some("its surface has a gap; make its thinnest details larger"));
                if let Some(why) = open.filter(|_| !how.takes_open()) {
                    return Err(self.issue(step, format!("it needs a solid, and `{}` is none: {why}", self.recipe.steps[l.step].name)));
                }
                let points = body.points.iter().map(|p| l.place.point(*p)).collect();
                let turned = l.place.det() < 0.0;
                let tris = body.tris.iter().map(|&[a, b, c]| if turned { [a, c, b] } else { [a, b, c] }).collect();
                (points, tris, body.facets.iter().map(|f| f + l.base).collect::<Vec<u32>>(), l.place.frame(), open)
            } else {
                let s = self.shell(space, piece)?;
                let points = s.solid.verts.iter().map(|v| s.place.point(v.map(|v| v as f64 * self.unit))).collect();
                (points, s.solid.tris.clone(), s.solid.surface.clone(), s.place.frame(), None)
            };
            let looks = Looks { leaves: &self.spaces[space].leaves, shapes: &self.shapes, faces: &self.faces };
            let mut out = Surface::bake(&looks, points, tris, &surface);
            out.open = open;
            let frame = if how.is_near() { frame } else { Affine::HOME };
            Ok((out.through(&frame.inverse()), frame))
        }
    }

    /// A finished piece put somewhere else on the grid. If it only turns by quarters it keeps its exact form.
    fn moved(s: &Shell, place: &Affine, hops: &[(f64, D3)], to: &Affine, surfaces: u32, unit: f64) -> Solid {
        let all = place.after(&s.place);
        let mut out = s.solid.clone();
        out.surface.iter_mut().for_each(|f| *f += surfaces);
        if all.det() < 0.0 {
            out.tris.iter_mut().for_each(|t| t.swap(1, 2));
        }
        if out.verts.is_empty() {
            return out;
        }
        let Some(m) = all.quarter() else {
            out.verts.iter_mut().for_each(|v| *v = snap(all.point(v.map(|v| v as f64 * unit)), unit));
            return out;
        };
        out.verts.iter_mut().for_each(|v| *v = m.map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2]));
        let hops: Vec<(f64, D3)> = hops.iter().map(|(n, d)| (*n, mul(to.dir(*d), 1.0 / unit))).collect();
        for k in 0..3 {
            let hopped: f64 = hops.iter().map(|(n, d)| n * d[k]).sum();
            let rest = all.at[k] / unit - hopped;
            // Mirrored about a plane, which must itself be on the grid for the halves to meet.
            let rest = if m[k].contains(&-1) { 2.0 * round(rest / 2.0) } else { round(rest) };
            let Some((n, step)) = hops.iter().map(|(n, d)| (*n, d[k])).find(|h| h.1.abs() > 3.0) else {
                out.verts.iter_mut().for_each(|v| v[k] = (v[k] as f64 + rest + round(hopped)) as i32);
                continue;
            };
            let others = hopped - n * step;
            let to = flush(out.verts.iter().map(|v| v[k]).collect(), step);
            for v in &mut out.verts {
                let (level, copies) = to[&v[k]];
                v[k] = (level as f64 + rest + round(others + (n + copies as f64) * step)) as i32;
            }
        }
        out
    }

    /// Which of the levels meet one of the next copy, a step on: that level, and how many copies on it is that none
    /// follows from there. Both copies put it where the last one of those has it, so they meet however it is rounded.
    fn flush(mut levels: Vec<i32>, step: f64) -> FastMap<i32, (i32, u32)> {
        // With the sign turned around they sort as they are.
        let mut order: Vec<u32> = levels.iter().map(|v| *v as u32 ^ 1 << 31).collect();
        sort_numbers(&mut order);
        levels.iter_mut().zip(order).for_each(|(v, o)| *v = (o ^ 1 << 31) as i32);
        levels.dedup();
        if step < 0.0 {
            levels.reverse();
        }
        let mut out: FastMap<i32, (i32, u32)> = FastMap::default();
        let mut from = 0;
        for &c in &levels {
            let off = |a: i32| (c as f64 - a as f64 - step) * step.signum();
            while off(levels[from]) >= 1.5 {
                from += 1;
            }
            let near = levels[from..].iter().take_while(|a| off(**a) > -1.5).min_by(|a, b| off(**a).abs().total_cmp(&off(**b).abs()));
            let on = near.map_or((c, 0), |a| (out[a].0, out[a].1 + 1));
            out.insert(c, on);
        }
        out
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_grid_step_is_a_round_number() {
            assert_eq!(grid_step(8.0), 2e-7);
            assert_eq!(grid_step(60.0), 1e-6);
            assert!(grid_step(0.0) > 0.0);
        }

        #[test]
        fn levels_that_meet_the_next_copy() {
            let of = |levels: &[i32], step: f64| {
                let to = flush(levels.to_vec(), step);
                levels.iter().map(|l| to[l]).collect::<Vec<_>>()
            };
            assert_eq!(of(&[0, 20, 100], 99.4), [(0, 0), (20, 0), (0, 1)]);
            assert_eq!(of(&[0, 20, 100], -100.6), [(100, 1), (20, 0), (100, 0)]);
            assert_eq!(of(&[0, 50, 101], 50.4), [(0, 0), (0, 1), (0, 2)]);
            assert_eq!(of(&[0, 100], 90.0), [(0, 0), (100, 0)]);
        }
    }
}
