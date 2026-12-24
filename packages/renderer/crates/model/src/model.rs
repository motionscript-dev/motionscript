//! From a recipe to solids.
//!
//! The steps are first laid out as a tree of shapes with their places, all in floating point. The tree is taken apart
//! into pieces that don't touch, going by their boxes, and only what is left inside a piece is really cut or joined,
//! in one pass. What `Copies` repeats is such a piece in a space of its own, made once.
//!
//! One grid serves the whole recipe. Its step is 1, 2 or 5 times a power of ten, so the numbers people write are on it
//! exactly, and faces they mean to be flush are.

use crate::fast::{FastMap, Fnv, sort_ids};
use crate::fields::Issue;
use crate::math::*;
use crate::recipe::{Copy, Look, Op, Recipe, Step, Uv};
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
    body: OnceCell<Body>,
}

impl Shaped {
    pub fn body(&self) -> &Body {
        self.body.get_or_init(|| self.source.body())
    }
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
    /// `part` holds for faces that have names of their own as well.
    pub all: bool,
}

impl Seen {
    fn or(self, o: &Seen) -> Seen {
        Seen { part: self.part.or(o.part), uv: self.uv.or(o.uv), crease: self.crease.or(o.crease), all: if self.part.is_some() { self.all } else { o.all } }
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
    Op { kind: Kind, step: usize, of: Vec<Item> },
    Apart(Vec<Item>),
}

/// The inside of a step that is copied, or of the root.
struct Space {
    pieces: Vec<Item>,
    leaves: Vec<Leaf>,
    surfaces: u32,
    joins: bool,
    /// Those inside others first.
    #[cfg_attr(not(feature = "boolean"), expect(dead_code))]
    cuts: Vec<Cut>,
}

/// A subtraction from parts with several names, whose cutters without one take that of what they cut into. Each such
/// cutter has a leaf for every name, which only the surfaces it leaves there belong to.
#[cfg_attr(not(feature = "boolean"), expect(dead_code))]
struct Cut {
    from: std::ops::Range<usize>,
    /// Per leaf of `from`, which name it has.
    names: Vec<u32>,
    count: usize,
    cutters: Vec<usize>,
    /// The first leaf of those for the second name and on, cutter by cutter.
    others: usize,
}

struct Maker<'a> {
    recipe: &'a Recipe,
    shapes: Vec<Shaped>,
    shape_of: FastMap<usize, usize>,
    parts: Vec<String>,
    faces: FastMap<usize, Vec<(u8, u32)>>,
    spaces: Vec<Space>,
    space_of: FastMap<usize, usize>,
    /// Of the space being laid out.
    cuts: Vec<Cut>,
    unit: f64,
    report: Report,
    notes: Vec<Issue>,
    #[cfg(feature = "boolean")]
    made: FastMap<(usize, usize), Rc<Shell>>,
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
        cuts: Vec::new(),
        unit: 0.0,
        report: Report::default(),
        notes: recipe.notes.clone(),
        #[cfg(feature = "boolean")]
        made: FastMap::default(),
    };
    let root = m.space(recipe.steps.len() - 1)?;
    m.unit = grid_step(m.spaces.iter().flat_map(|s| s.pieces.iter().map(|p| m.reach(s, p))).fold(0.0, f64::max));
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
        m.notes.push(Issue { step: Some(recipe.root().name.clone()), message: "nothing is left of the model; check where its parts are, and for a size, scale or count of 0".into() });
    }
    Ok(Model { pieces, leaves, shapes: m.shapes, parts: m.parts, faces: m.faces, unit: m.unit, report: m.report, notes: m.notes })
}

/// The most and, for what scales come to, the least a model may reach. Vertices are drawn in 32 bits.
const FARTHEST: f64 = 1e9;

/// The finest that keeps `size` within the grid: 1, 2 or 5 times a power of ten.
fn grid_step(size: f64) -> f64 {
    let least = size / (crate::exact::LIMIT as f64 * 0.98);
    (-30..10)
        .flat_map(|k| [1, 2, 5].map(|m| format!("{m}e{k}").parse().unwrap_or(1.0)))
        .find(|u: &f64| *u >= least)
        .unwrap_or(1e10)
}

impl Maker<'_> {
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
        self.shapes.push(Shaped { source, bounds, open: shape.open(), body: OnceCell::new() });
        self.shape_of.insert(step, self.shapes.len() - 1);
        Ok(self.shapes.len() - 1)
    }

    fn seen(&mut self, look: &Look, place: &Affine) -> Seen {
        Seen { part: look.part.as_ref().map(|p| self.part(p)), uv: look.uv.map(|u| (u, *place)), crease: look.crease, all: false }
    }

    fn check_scale(&self, step: usize, place: &Affine) -> Result<(), Issue> {
        for i in 0..3 {
            let long = len(place.column(i));
            if !(1.0 / FARTHEST..=FARTHEST).contains(&long) {
                let least = 1.0 / FARTHEST;
                return Err(self.issue(step, format!("its `scale` and those of the steps it is in come to {long:.0e}; together they must stay between {least:e} and {FARTHEST:e}")));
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
        self.spaces.push(Space { pieces: take_apart(item, slack), leaves, surfaces, joins, cuts });
        self.space_of.insert(step, self.spaces.len() - 1);
        Ok(self.spaces.len() - 1)
    }

    fn lay_out(&mut self, step: usize, around: &Affine, outer: Seen, leaves: &mut Vec<Leaf>, surfaces: &mut u32) -> Result<Item, Issue> {
        let first = leaves.len();
        let item = self.laid_out(step, around, outer, leaves, surfaces)?;
        if matches!(self.recipe.steps[step].op, Op::Union(_) | Op::Subtract(_) | Op::Intersect(_)) {
            self.check_solid(&leaves[first..])?;
        }
        let far = item.bounds.lo.iter().chain(&item.bounds.hi).fold(0.0, |m: f64, v| m.max(v.abs()));
        if !item.bounds.is_empty() && !(far <= FARTHEST) {
            return Err(self.issue(step, format!("it reaches {far:e} from the origin, and the most is {FARTHEST:e}")));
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
                // Without this step's look or any around it, which only name what has no name after the cut.
                let bare = Seen::default();
                let mut items = vec![self.lay_out(of[0], &place, bare, leaves, surfaces)?];
                let cutters = leaves.len();
                for c in &of[1..] {
                    items.push(self.lay_out(*c, &place, bare, leaves, surfaces)?);
                }
                self.name_cutters(first..cutters, leaves, surfaces);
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
                Item { bounds: around(&of), what: What::Apart(of) }
            }
            Op::Copies { at, .. } if at.count == 0 => Item { bounds: Bounds::EMPTY, what: What::Apart(vec![]) },
            Op::Copies { of, at, join, restyle } => {
                let at = at.list();
                let space = self.space(*of)?;
                let inner = &self.spaces[space];
                let mut items = Vec::with_capacity(at.len() * inner.pieces.len());
                let own = restyle.then_some(Seen { all: own.part.is_some(), ..own });
                let from = leaves.len();
                for c in &at {
                    copy(space, inner, c, &place, (&look, own.as_ref()), leaves, surfaces, &mut items);
                }
                leaves[from..].iter().try_for_each(|l| self.check_scale(step, &l.place))?;
                let open = inner.leaves.iter().any(|l| self.shapes[l.shape].open.is_some());
                let solid = inner.joins && !open;
                let bounds = around(&items);
                if *join && !solid && !inner.pieces.is_empty() && copies_touch(&items, inner.pieces.len(), bounds.size() * 1e-6) {
                    let name = &recipe.steps[*of].name;
                    let (why, instead) = if open { ("has no inside", "") } else { ("is things side by side and not one solid", "make that a `union`, or ") };
                    self.notes.push(self.issue(step, format!("its copies touch but aren't joined, as `{name}` {why}; {instead}say `\"join\": false` here")));
                }
                Item { bounds, what: if *join && solid { What::Op { kind: Kind::Union, step, of: items } } else { What::Apart(items) } }
            }
        })
    }

    /// Steel that is cut shows steel, unless the cutter says what it shows.
    fn name_cutters(&mut self, from: std::ops::Range<usize>, leaves: &mut Vec<Leaf>, surfaces: &mut u32) {
        let mut looks: Vec<Seen> = Vec::new();
        let names = leaves[from.clone()]
            .iter()
            .map(|l| {
                let at = looks.iter().position(|o| o.part == l.look.part).unwrap_or_else(|| {
                    looks.push(Seen { crease: None, all: false, ..l.look });
                    looks.len() - 1
                });
                at as u32
            })
            .collect();
        let Some(first) = looks.first() else { return };
        let others = leaves.len();
        let cutters: Vec<usize> = (from.end..others).filter(|l| leaves[*l].look.part.is_none()).collect();
        if looks.len() > 1 {
            for &l in &cutters {
                for look in &looks[1..] {
                    leaves.push(Leaf { base: *surfaces, look: leaves[l].look.or(look), ..leaves[l].clone() });
                    *surfaces += self.shapes[leaves[l].shape].source.indices.len() as u32 / 3;
                }
            }
            self.cuts.push(Cut { from: from.clone(), names, count: looks.len(), cutters, others });
        }
        leaves[from.end..others].iter_mut().for_each(|l| l.look = l.look.or(first));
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
        Err(self.issue(step, "this build only has plain shapes, and here some are cut or joined"))
    }
}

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
    let hop = (c.hop.1 != [0.0; 3]).then(|| (c.hop.0, around.dir(c.hop.1)));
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

/// Whether the boxes of two copies do, which have so many items each.
fn copies_touch(items: &[Item], each: usize, slack: f64) -> bool {
    let boxes: Vec<Bounds> = items
        .chunks(each)
        .map(|c| {
            c.iter().fold(Bounds::EMPTY, |mut b, i| {
                b.join(&i.bounds);
                b
            })
        })
        .collect();
    let mut all = Bounds::EMPTY;
    boxes.iter().for_each(|b| all.join(b));
    let k = all.widest();
    let mut order: Vec<u32> = (0..boxes.len() as u32).collect();
    sort_ids(&mut order, &mut |a, b| boxes[a as usize].lo[k].total_cmp(&boxes[b as usize].lo[k]));
    let mut open: Vec<&Bounds> = Vec::new();
    order.iter().map(|i| &boxes[*i as usize]).any(|b| {
        open.retain(|o| o.hi[k] + slack >= b.lo[k]);
        let met = open.iter().any(|o| o.touches(b, slack));
        open.push(b);
        met
    })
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
    let k = all.widest();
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
    use crate::boolean::{Cutters, Expr, evaluate_for};
    use crate::solid::{round, snap};

    impl Space {
        fn leaf_of(&self, surface: u32) -> usize {
            self.leaves.partition_point(|l| l.base <= surface) - 1
        }
    }

    impl Cutters for Space {
        fn asks(&self, surface: u32) -> bool {
            let l = self.leaf_of(surface);
            self.cuts.iter().any(|c| c.cutters.binary_search(&l).is_ok())
        }

        fn settle(&self, surface: u32, into: &[u32]) -> u32 {
            let mut l = self.leaf_of(surface);
            let facet = surface - self.leaves[l].base;
            for c in &self.cuts {
                if let Ok(n) = c.cutters.binary_search(&l)
                    && let Some(cut) = into.iter().map(|s| self.leaf_of(*s)).find(|l| c.from.contains(l))
                {
                    let name = c.names[cut - c.from.start] as usize;
                    l = if name == 0 { l } else { c.others + n * (c.count - 1) + name - 1 };
                }
            }
            self.leaves[l].base + facet
        }

        fn look(&self, surface: u32) -> usize {
            self.leaves[self.leaf_of(surface)].look.part.map_or(0, |p| p as usize + 1)
        }
    }

    impl Maker<'_> {
        /// A piece of a space, in that space.
        pub(super) fn shell(&mut self, space: usize, piece: usize) -> Result<Rc<Shell>, Issue> {
            if let Some(s) = self.made.get(&(space, piece)) {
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
                    let inside = &self.spaces[space];
                    let cutters = (!inside.cuts.is_empty()).then_some(inside as &dyn Cutters);
                    let (solid, stats) = evaluate_for(&expr, cutters).map_err(|e| self.issue(*step, e))?;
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
            self.made.insert((space, piece), shell.clone());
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
            let body = self.shapes[l.shape].body();
            if !body.is_closed() {
                return Err(self.issue(l.step, "this can't be cut or joined: its surface has a gap; make its thinnest details larger"));
            }
            Ok(Solid::of(body, &to.after(&l.place), self.unit, l.base))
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
        levels.sort_unstable();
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
