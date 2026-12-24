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
use crate::fast::{FastMap, sort_ids};
use crate::fields::Issue;
use crate::math::*;
use crate::recipe::{Copy, Look, Op, Recipe, Uv};
use crate::shapes::{Body, Source};
use crate::solid::Solid;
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
        Shaped { bounds, open: s.open, styles: s.styles, source: s.source, body: OnceCell::from(s.body), drawn: OnceCell::new() }
    }

    /// Its vertices as they are drawn. A detail step's facets only say how their triangles look.
    pub fn drawn(&self) -> &Source {
        if self.styles.is_empty() { &self.source } else { self.drawn.get_or_init(|| draw(&self.source, self.body(), self.styles.len())) }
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
            runs[body.faces[f] as usize].push(corners.id(*v, Corner { at, normal: unit(n), uv }));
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
    pub shapes: Vec<Shaped>,
    pub parts: Vec<String>,
    /// Names for a shape's faces, by step.
    pub faces: FastMap<usize, Vec<(u8, u32)>>,
    /// The grid's step.
    pub unit: f64,
    pub report: Report,
    pub notes: Vec<Issue>,
}

impl Model {
    pub fn looks(&self) -> Looks<'_> {
        Looks { leaves: &self.leaves, shapes: &self.shapes, faces: &self.faces }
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
    Op { kind: Kind, step: usize, of: Vec<Item> },
    Apart(Vec<Item>),
}

/// The inside of a step that is copied, or of the root.
struct Space {
    pieces: Vec<Item>,
    leaves: Vec<Leaf>,
    surfaces: u32,
    joins: bool,
}

struct Maker<'a> {
    recipe: &'a Recipe,
    shapes: Vec<Shaped>,
    shape_of: FastMap<usize, usize>,
    parts: Vec<String>,
    faces: FastMap<usize, Vec<(u8, u32)>>,
    spaces: Vec<Space>,
    space_of: FastMap<usize, usize>,
    unit: f64,
    report: Report,
    notes: Vec<Issue>,
    /// By space, piece and the grid's step.
    #[cfg(feature = "boolean")]
    made: FastMap<(usize, usize, u64), Rc<Shell>>,
    /// What a detail step made of a piece, by step, space and piece: a shape, and where it goes.
    #[cfg(feature = "boolean")]
    worked: FastMap<(usize, usize, usize), (usize, Affine)>,
}

pub fn make(recipe: &Recipe) -> Result<Model, Issue> {
    let mut m = Maker {
        recipe,
        shapes: Vec::new(),
        shape_of: FastMap::default(),
        parts: Vec::new(),
        faces: FastMap::default(),
        spaces: Vec::new(),
        space_of: FastMap::default(),
        unit: 0.0,
        report: Report::default(),
        notes: recipe.notes.clone(),
        #[cfg(feature = "boolean")]
        made: FastMap::default(),
        #[cfg(feature = "boolean")]
        worked: FastMap::default(),
    };
    let root = m.space(recipe.steps.len() - 1)?;
    m.unit = grid_step(m.spaces.iter().flat_map(|s| s.pieces.iter().map(|p| reach(p, &s.leaves))).fold(0.0, f64::max));
    let mut pieces = Vec::new();
    for i in 0..m.spaces[root].pieces.len() {
        pieces.push(match &m.spaces[root].pieces[i].what {
            What::Leaf(l) => Piece::Whole(*l),
            _ => Piece::Cut(m.shell(root, i)?.as_ref().clone()),
        });
    }
    let leaves = std::mem::take(&mut m.spaces[root].leaves);
    pieces.retain(|p| !matches!(p, Piece::Cut(s) if s.solid.tris.is_empty()));
    if pieces.is_empty() {
        m.notes.push(Issue { step: Some(recipe.root().name.clone()), message: "nothing is left of the model; check where its parts are".into() });
    }
    Ok(Model { pieces, leaves, shapes: m.shapes, parts: m.parts, faces: m.faces, unit: m.unit, report: m.report, notes: m.notes })
}

/// Triangles a detail step may make.
#[cfg(feature = "boolean")]
pub const MOST_WORKED: u64 = 2_000_000;

/// The finest that keeps `size` within the grid: 1, 2 or 5 times a power of ten.
fn grid_step(size: f64) -> f64 {
    let least = size / (crate::exact::LIMIT as f64 * 0.98);
    (-30..10)
        .flat_map(|k| [1, 2, 5].map(|m| format!("{m}e{k}").parse().unwrap_or(1.0)))
        .find(|u: &f64| *u >= least)
        .unwrap_or(1e10)
}

/// How far a corner can lie from the first shape's middle, in any direction, while this is being cut.
fn reach(item: &Item, leaves: &[Leaf]) -> f64 {
    fn first(item: &Item, leaves: &[Leaf]) -> D3 {
        match &item.what {
            What::Leaf(l) => leaves[*l].place.at,
            What::Copied { place, .. } => place.at,
            What::Op { of, .. } | What::Apart(of) => first(&of[0], leaves),
        }
    }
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
    b.add(first(item, leaves));
    b.size()
}

impl Maker<'_> {
    fn issue(&self, step: usize, message: impl Into<String>) -> Issue {
        Issue { step: Some(self.recipe.steps[step].name.clone()), message: message.into() }
    }

    fn part(&mut self, name: &str) -> u32 {
        let at = self.parts.iter().position(|p| p == name).unwrap_or_else(|| {
            self.parts.push(name.into());
            self.parts.len() - 1
        });
        at as u32
    }

    fn shape(&mut self, step: usize) -> Result<usize, Issue> {
        if let Some(s) = self.shape_of.get(&step) {
            return Ok(*s);
        }
        let Op::Shape(shape) = &self.recipe.steps[step].op else { unreachable!() };
        let source = shape.source().map_err(|e| self.issue(step, e))?;
        let bounds = Bounds::of(&source.positions);
        self.shapes.push(Shaped { source, bounds, open: shape.open(), styles: Vec::new(), body: OnceCell::new(), drawn: OnceCell::new() });
        self.shape_of.insert(step, self.shapes.len() - 1);
        Ok(self.shapes.len() - 1)
    }

    fn seen(&mut self, look: &Look, place: &Affine) -> Seen {
        Seen { part: look.part.as_ref().map(|p| self.part(p)), uv: look.uv.map(|u| (u, *place)), crease: look.crease, all: [false; 3] }
    }

    fn space(&mut self, step: usize) -> Result<usize, Issue> {
        if let Some(s) = self.space_of.get(&step) {
            return Ok(*s);
        }
        let mut leaves = Vec::new();
        let mut surfaces = 0;
        let item = self.lay_out(step, &Affine::HOME, Seen::default(), &mut leaves, &mut surfaces)?;
        let slack = item.bounds.size() * 1e-6;
        let joins = !matches!(item.what, What::Apart(_));
        self.spaces.push(Space { pieces: take_apart(item, slack), leaves, surfaces, joins });
        self.space_of.insert(step, self.spaces.len() - 1);
        Ok(self.spaces.len() - 1)
    }

    fn lay_out(&mut self, step: usize, around: &Affine, outer: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Item, Issue> {
        let recipe = self.recipe;
        let s = &recipe.steps[step];
        let place = around.after(&s.place);
        let own = self.seen(&s.look, &place);
        let look = own.or(&outer);
        let around = |items: &[Item]| {
            items.iter().fold(Bounds::EMPTY, |mut b, i| {
                b.join(&i.bounds);
                b
            })
        };
        Ok(match &s.op {
            Op::Shape(_) => {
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
                Item { bounds: around(&of), what: What::Op { kind: Kind::Union, step, of } }
            }
            Op::Subtract(of) => {
                let first = leaves.len();
                let mut items = vec![self.lay_out(of[0], &place, look, leaves, surfaces)?];
                let cutters = leaves.len();
                for c in &of[1..] {
                    items.push(self.lay_out(*c, &place, look, leaves, surfaces)?);
                }
                // Steel that is cut shows steel, unless the cutter says what it shows.
                let look = leaves[first].look;
                let cut = Seen { part: look.part.or_else(|| self.shapes[leaves[first].shape].styles.first()?.part), crease: None, all: [false; 3], ..look };
                leaves[cutters..].iter_mut().for_each(|l| l.look = l.look.or(&cut));
                let of = items;
                Item { bounds: of[0].bounds, what: What::Op { kind: Kind::Subtract, step, of } }
            }
            Op::Intersect(of) => {
                let of = self.lay_out_all(of, &place, look, leaves, surfaces)?;
                Item { bounds: of[1..].iter().fold(of[0].bounds, |b, i| b.meet(&i.bounds)), what: What::Op { kind: Kind::Intersect, step, of } }
            }
            Op::Group(of) => {
                let of = self.lay_out_all(of, &place, look, leaves, surfaces)?;
                Item { bounds: around(&of), what: What::Apart(of) }
            }
            Op::Detail { of, .. } => {
                let made = self.detail(step)?;
                let mut items: Vec<Item> = made
                    .into_iter()
                    .map(|(shape, a)| {
                        let place = place.after(&a);
                        leaves.push(Leaf { shape, step, place, base: *surfaces, look });
                        *surfaces += self.shapes[shape].source.indices.len() as u32 / 3;
                        Item { bounds: self.shapes[shape].bounds.through(&place), what: What::Leaf(leaves.len() - 1) }
                    })
                    .collect();
                if items.len() == 1 {
                    return Ok(items.pop().unwrap());
                }
                let space = self.space(*of)?;
                let bounds = around(&items);
                Item { bounds, what: if self.spaces[space].joins && !items.is_empty() { What::Op { kind: Kind::Union, step, of: items } } else { What::Apart(items) } }
            }
            Op::Copies { of, at, join, restyle } => {
                let space = self.space(*of)?;
                let inner = &self.spaces[space];
                let mut items = Vec::with_capacity(at.len() * inner.pieces.len());
                let own = restyle.then_some(Seen { all: [own.part.is_some(), own.uv.is_some(), own.crease.is_some()], ..own });
                for c in at {
                    copy(space, inner, c, &place, (&look, own.as_ref()), leaves, surfaces, &mut items);
                }
                let solid = inner.joins && inner.leaves.iter().all(|l| self.shapes[l.shape].open.is_none());
                let bounds = around(&items);
                Item { bounds, what: if *join && solid { What::Op { kind: Kind::Union, step, of: items } } else { What::Apart(items) } }
            }
        })
    }

    #[cfg(not(feature = "boolean"))]
    fn detail(&mut self, step: usize) -> Result<Vec<(usize, Affine)>, Issue> {
        Err(self.issue(step, PLAIN))
    }

    fn lay_out_all(&mut self, of: &[usize], place: &Affine, look: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Vec<Item>, Issue> {
        of.iter().map(|c| self.lay_out(*c, place, look, leaves, surfaces)).collect()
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
fn copy(space: usize, inner: &Space, c: &Copy, around: &Affine, (look, over): (&Seen, Option<&Seen>), leaves: &mut Vec<Leaf>, surfaces: &mut u32, items: &mut Vec<Item>) {
    let place = around.after(&c.place);
    let from = leaves.len();
    leaves.extend(inner.leaves.iter().map(|l| Leaf {
        place: place.after(&l.place),
        base: l.base + *surfaces,
        look: over.copied().unwrap_or_default().or(&Seen { uv: l.look.uv.map(|(u, a)| (u, place.after(&a))), ..l.look }).or(look),
        ..l.clone()
    }));
    let hop = (c.hop.0 != 0.0).then(|| (c.hop.0, around.dir(c.hop.1)));
    items.extend(inner.pieces.iter().enumerate().map(|(piece, p)| Item {
        bounds: p.bounds.through(&place),
        what: match &p.what {
            What::Leaf(l) => What::Leaf(l + from),
            What::Copied { space, piece, place: a, hops, surfaces: s } => What::Copied {
                space: *space,
                piece: *piece,
                place: place.after(a),
                hops: hops.iter().map(|(n, d)| (*n, place.dir(*d))).chain(hop).collect(),
                surfaces: s + *surfaces,
            },
            _ => What::Copied { space, piece, place, hops: hop.into_iter().collect(), surfaces: *surfaces },
        },
    }));
    *surfaces += inner.surfaces;
}

/// Into pieces that share nothing, each with only the parts that touch it.
fn take_apart(item: Item, slack: f64) -> Vec<Item> {
    let bounds = item.bounds;
    match item.what {
        What::Leaf(_) | What::Copied { .. } => vec![item],
        What::Apart(of) => of.into_iter().flat_map(|i| take_apart(i, slack)).collect(),
        What::Op { kind: Kind::Union, step, of } => {
            let parts: Vec<Item> = of.into_iter().flat_map(|i| take_apart(i, slack)).collect();
            clusters(parts, slack)
                .into_iter()
                .map(|mut c| {
                    if c.len() == 1 {
                        return c.pop().unwrap();
                    }
                    let mut bounds = Bounds::EMPTY;
                    c.iter().for_each(|i| bounds.join(&i.bounds));
                    Item { bounds, what: What::Op { kind: Kind::Union, step, of: c } }
                })
                .collect()
        }
        What::Op { kind: Kind::Subtract, step, of } => {
            let mut of = of.into_iter();
            let from = take_apart(of.next().unwrap(), slack);
            let cuts: Vec<Item> = of.flat_map(|i| take_apart(i, slack)).collect();
            from.into_iter()
                .map(|f| {
                    let near: Vec<Item> = cuts.iter().filter(|c| c.bounds.touches(&f.bounds, slack)).cloned().collect();
                    if near.is_empty() {
                        return f;
                    }
                    Item { bounds: f.bounds, what: What::Op { kind: Kind::Subtract, step, of: std::iter::once(f).chain(near).collect() } }
                })
                .collect()
        }
        What::Op { kind: Kind::Intersect, step, of } => {
            let mut of = of.into_iter();
            let from = take_apart(of.next().unwrap(), slack);
            let others: Vec<Vec<Item>> = of.map(|i| take_apart(i, slack)).collect();
            from.into_iter()
                .filter_map(|f| {
                    let mut all = vec![f];
                    for o in &others {
                        let mut near: Vec<Item> = o.iter().filter(|c| c.bounds.touches(&all[0].bounds, slack)).cloned().collect();
                        let around = near.iter().fold(Bounds::EMPTY, |mut b, i| {
                            b.join(&i.bounds);
                            b
                        });
                        all.push(match near.len() {
                            0 => return None,
                            1 => near.pop().unwrap(),
                            _ => Item { bounds: around, what: What::Op { kind: Kind::Union, step, of: near } },
                        });
                    }
                    Some(Item { bounds, what: What::Op { kind: Kind::Intersect, step, of: all } })
                })
                .collect()
        }
    }
}

/// Groups of items whose boxes touch, directly or through others, in the order of their first.
fn clusters(items: Vec<Item>, slack: f64) -> Vec<Vec<Item>> {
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
    let wide = |k: usize| all.hi[k] - all.lo[k];
    let k = (0..3).fold(0, |a, b| if wide(b) > wide(a) { b } else { a });
    let mut order: Vec<u32> = (0..n as u32).collect();
    sort_ids(&mut order, &mut |a, b| items[a as usize].bounds.lo[k].total_cmp(&items[b as usize].bounds.lo[k]));
    let mut open: Vec<usize> = Vec::new();
    for i in order.into_iter().map(|i| i as usize) {
        let b = &items[i].bounds;
        open.retain(|o| items[*o].bounds.hi[k] + slack >= b.lo[k]);
        for o in &open {
            if items[*o].bounds.touches(b, slack) {
                let (x, y) = (find(&mut root, *o), find(&mut root, i));
                root[x.max(y)] = x.min(y);
            }
        }
        open.push(i);
    }
    let mut at: FastMap<usize, usize> = FastMap::default();
    let mut out: Vec<Vec<Item>> = Vec::new();
    for (i, item) in items.into_iter().enumerate() {
        let r = find(&mut root, i);
        let slot = *at.entry(r).or_insert_with(|| {
            out.push(Vec::new());
            out.len() - 1
        });
        out[slot].push(item);
    }
    out
}

#[cfg(feature = "boolean")]
mod cutting {
    use super::*;
    use crate::boolean::{Expr, evaluate};
    use crate::detail::{Detail, Job, Scope, apply};
    use crate::exact::V3;
    use crate::fields::{list, nearest};
    use crate::solid::{round, snap};

    impl Maker<'_> {
        /// A piece of a space, in that space.
        pub(super) fn shell(&mut self, space: usize, piece: usize) -> Result<Rc<Shell>, Issue> {
            let key = (space, piece, self.unit.to_bits());
            if let Some(s) = self.made.get(&key) {
                return Ok(s.clone());
            }
            let item = self.spaces[space].pieces[piece].clone();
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
                    let expr = self.expr(space, &item, &frame.inverse())?;
                    let (solid, stats) = evaluate(&expr).map_err(|e| self.issue(*step, e))?;
                    self.report.booleans += 1;
                    self.report.fallbacks += stats.resolved.is_some() as usize;
                    self.report.because = stats.resolved.or(self.report.because);
                    self.report.cut += stats.pieces;
                    if solid.tris.is_empty() {
                        self.notes.push(self.issue(*step, "nothing is left here; check where its parts are"));
                    }
                    Shell { solid, place: frame }
                }
                What::Leaf(_) | What::Apart(_) => unreachable!(),
            });
            self.made.insert(key, shell.clone());
            Ok(shell)
        }

        /// The first solid's own, so that what lies flush on it before a turn does so on the grid.
        fn frame(&mut self, space: usize, item: &Item) -> Result<Affine, Issue> {
            Ok(match &item.what {
                What::Leaf(l) => self.spaces[space].leaves[*l].place.frame(),
                What::Copied { space: from, piece, place, .. } => place.after(&self.shell(*from, *piece)?.place).frame(),
                What::Op { of, .. } | What::Apart(of) => self.frame(space, &of[0])?,
            })
        }

        fn expr(&mut self, space: usize, item: &Item, to: &Affine) -> Result<Expr, Issue> {
            Ok(match &item.what {
                What::Leaf(l) => Expr::Solid(self.leaf(space, *l, to)?),
                What::Copied { space: from, piece, place, hops, surfaces } => {
                    let s = self.shell(*from, *piece)?;
                    Expr::Solid(moved(&s, &to.after(place), hops, to, *surfaces, self.unit))
                }
                What::Op { kind, of, .. } => {
                    let of = of.iter().map(|i| self.expr(space, i, to)).collect::<Result<Vec<_>, _>>()?;
                    match kind {
                        Kind::Union => Expr::Union(of),
                        Kind::Subtract => Expr::Subtract(of),
                        Kind::Intersect => Expr::Intersect(of),
                    }
                }
                What::Apart(of) => Expr::Union(of.iter().map(|i| self.expr(space, i, to)).collect::<Result<Vec<_>, _>>()?),
            })
        }

        fn leaf(&mut self, space: usize, leaf: usize, to: &Affine) -> Result<Solid, Issue> {
            let l = &self.spaces[space].leaves[leaf];
            let shape = &self.shapes[l.shape];
            if let Some(why) = shape.open {
                return Err(self.issue(l.step, format!("this can't be cut or joined: {why}")));
            }
            let body = shape.body();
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
            self.check_parts(step, how, space)?;
            let s = &self.spaces[space];
            let mut bounds = Bounds::EMPTY;
            let mut far: f64 = 0.0;
            for p in &s.pieces {
                bounds.join(&p.bounds);
                let mut own = p.bounds;
                if let What::Leaf(l) = &p.what {
                    own.add(s.leaves[*l].place.at);
                }
                // Room for what stands out from it afterwards.
                far = far.max(reach(p, &s.leaves)).max(own.size()) * 1.05;
                if !how.is_near() {
                    far = (0..3).map(|k| own.lo[k].abs().max(own.hi[k].abs()) * 1.05).fold(far, f64::max);
                }
            }
            let faces: Vec<(u8, u32)> = recipe.steps[step].look.faces.iter().map(|(f, p)| (*f, self.part(p))).collect();
            // The step has a grid of its own, as the whole model's isn't known yet.
            let before = std::mem::replace(&mut self.unit, grid_step(far));
            let made = (0..self.spaces[space].pieces.len()).map(|p| self.worked(step, how, &faces, bounds, space, p)).collect::<Result<Vec<_>, _>>();
            self.unit = before;
            Ok(made?.into_iter().filter(|(shape, _)| !self.shapes[*shape].body().tris.is_empty()).collect())
        }

        fn check_parts(&self, step: usize, how: &Detail, space: usize) -> Result<(), Issue> {
            let mut has: Vec<u32> = Vec::new();
            for l in &self.spaces[space].leaves {
                let named = self.faces.get(&l.step).into_iter().flatten().map(|f| f.1);
                has.extend(named.chain(self.shapes[l.shape].styles.iter().filter_map(|s| s.part)).chain(l.look.part));
                has.dedup();
            }
            has.sort_unstable();
            has.dedup();
            let has: Vec<&str> = has.iter().map(|p| self.parts[*p as usize].as_str()).collect();
            for (field, name) in how.parts() {
                if !has.contains(&name.as_str()) {
                    let hint = match (nearest(name, has.iter().copied()), has.is_empty()) {
                        (Some(n), _) => format!("did you mean \"{n}\"?"),
                        (_, true) => "no step inside names a `part`".into(),
                        _ => format!("there {} {}", if has.len() > 1 { "are" } else { "is" }, list(&has)),
                    };
                    return Err(self.issue(step, format!("`{field}` names the part \"{name}\", but nothing inside has it; {hint}")));
                }
            }
            Ok(())
        }

        fn worked(&mut self, step: usize, how: &Detail, faces: &[(u8, u32)], bounds: Bounds, space: usize, piece: usize) -> Result<(usize, Affine), Issue> {
            if let Some(w) = self.worked.get(&(step, space, piece)) {
                return Ok(*w);
            }
            if how.is_local()
                && let What::Copied { space: from, piece: p, place, surfaces, .. } = self.spaces[space].pieces[piece].what.clone()
                && place.is_rigid()
                && self.looks_alike(space, surfaces, from)
            {
                let (shape, a) = self.worked(step, how, faces, bounds, from, p)?;
                return Ok((shape, place.after(&a)));
            }
            let (surface, frame) = self.surface(step, how, space, piece)?;
            let scope = Scope { parts: &self.parts, bounds, frame, unit: self.unit, faces };
            let mut job = Job { scope, report: &mut self.report, notes: Vec::new() };
            let done = apply(how, surface, &mut job);
            let notes = std::mem::take(&mut job.notes);
            for n in notes {
                let note = self.issue(step, n);
                if !self.notes.contains(&note) {
                    self.notes.push(note);
                }
            }
            let shaped = Shaped::of(done.map_err(|e| self.issue(step, e))?);
            if shaped.body().tris.len() as u64 > MOST_WORKED {
                return Err(self.issue(step, format!("this makes {} triangles, and the most is {MOST_WORKED}", shaped.body().tris.len())));
            }
            self.shapes.push(shaped);
            let out = (self.shapes.len() - 1, frame);
            self.worked.insert((step, space, piece), out);
            Ok(out)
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
        let by: V3 = std::array::from_fn(|k| {
            let (lo, hi) = out.verts.iter().fold((i32::MAX, i32::MIN), |(lo, hi), v| (lo.min(v[k]), hi.max(v[k])));
            let wide = (hi - lo) as f64;
            let mut rest = all.at[k] / unit;
            let mut sum = 0i64;
            for (n, d) in &hops {
                rest -= n * d[k];
                // Copies meant to stand side by side do, whichever way their width was rounded.
                let step = if (d[k].abs() - wide).abs() < 1.5 { wide as i32 * d[k].signum() as i32 } else { round(d[k]) };
                sum += *n as i64 * step as i64;
            }
            // Mirrored about a plane, which must itself be on the grid for the halves to meet.
            let rest = if m[k].contains(&-1) { 2 * round(rest / 2.0) as i64 } else { round(rest) as i64 };
            // Too far for the grid it stays too far, which the booleans refuse.
            (sum + rest).clamp(i32::MIN as i64, i32::MAX as i64) as i32
        });
        out.verts.iter_mut().for_each(|v| (0..3).for_each(|k| v[k] = v[k].saturating_add(by[k])));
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
    }
}
