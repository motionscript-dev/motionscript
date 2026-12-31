//! From edits as they are written to edits in their places: mirrored, laid on the surface as it is by then, and with
//! what wasn't said.

use super::{Drawn, Edit, Mask as Looked, Onto, Sculpt, Solid, Spot, Start};
use ms_solid::sculpt::field::*;
use ms_solid::sculpt::form::{Form, Line};
use ms_solid::sculpt::tris::Tris;
use ms_solid::sculpt::mask::{Around, Mask, On};
use ms_solid::sculpt::stitch::{Kept, LOOK, Laid, Placed, costliest, on, weight};
use crate::decimal::{decimal, short, triple};
use crate::fast::Fnv;
use crate::fields::{list, nearest};
use crate::math::*;
use super::What as Said;
use std::rc::Rc;
use std::sync::Arc;

/// Triangles that are aimed for where nobody says how fine it is, before those that small forms and narrow seams add,
/// which are often more again.
const AIM: f64 = 40_000.0;
/// So many times that for all sculptures of a model with their copies, where there are more than that; none gets triangles
/// more than `MOST_LARGER` times as long as by itself.
const IN_ALL: f64 = 3.0;
const MOST_LARGER: f64 = 4.0;
/// Edges come in these times a power of ten, so that a small edit doesn't change all triangles.
const LADDER: [u64; 7] = [10, 15, 20, 30, 40, 60, 80];
const FINEST: u8 = 3;
/// A solid may be large for the crack or the letters on it, where a figure is as large as its parts ask for.
const FINEST_ON_SOLIDS: u8 = ms_solid::sculpt::blocks::FINEST;

/// How fine it is where nobody says.
pub fn usual(s: &Sculpt, start: &[(Arc<Tris>, u128)]) -> f64 {
    under((2.0 * area(s, start) / AIM).sqrt())
}

/// How long triangles are in a model with so much surface in all.
pub fn shared(area: f64) -> f64 {
    (2.0 * area / (IN_ALL * AIM)).sqrt()
}

/// How much longer than usual they are where there are so many that nobody knows the size of.
pub fn shared_by(count: f64) -> f64 {
    (count / IN_ALL).sqrt()
}

/// The usual ones, or longer ones up to `least`.
pub fn among(usual: f64, least: f64) -> f64 {
    if least <= usual { usual } else { under(least.min(MOST_LARGER * usual)).max(usual) }
}

fn under(most: f64) -> f64 {
    ladder().take_while(|s| *s <= most).last().unwrap_or(1e-9)
}

pub fn area(s: &Sculpt, start: &[(Arc<Tris>, u128)]) -> f64 {
    let mut b = extent(&s.edits, s.symmetry, false);
    start.iter().for_each(|t| b.join(&t.0.bounds));
    if b.is_empty() {
        b = extent(&s.edits, s.symmetry, true);
    }
    let d = if b.is_empty() { [1.0; 3] } else { sub(b.hi, b.lo) };
    // Two triangles for a cell that the surface goes through, and most figures have less of it than their box.
    2.0 * (d[0] * d[1] + d[1] * d[2] + d[2] * d[0]) * 0.8
}

pub fn coarser(cell: f64) -> f64 {
    ladder().find(|s| *s > cell).unwrap_or(2.0 * cell)
}

fn ladder() -> impl Iterator<Item = f64> {
    (-10..12).flat_map(|k| LADDER.map(|l| decimal(l, k)))
}

/// Where edits are laid. They stay there when the triangles get larger, so that it is done once.
pub struct Laying {
    cell: f64,
    found: Vec<Result<Laid, String>>,
    /// By edit.
    costs: Vec<u64>,
    most: u64,
}

impl Laying {
    /// For triangles so long at first, and a cost of at most `most`.
    pub fn new(cell: f64, most: u64) -> Laying {
        Laying { cell, found: Vec::new(), costs: Vec::new(), most }
    }

    pub fn cost(&self) -> u64 {
        self.costs.iter().sum()
    }
}

pub fn place(s: &Sculpt, start: &Start, cell: f64, laying: &mut Laying, kept: &mut Kept) -> Result<Placed, String> {
    let mut p = Placer { finest: if start.pieces.is_empty() { FINEST } else { FINEST_ON_SOLIDS }, kept, parts: if start.parts.is_empty() { vec![None] } else { start.parts.clone() }, notes: Vec::new(), told: [0; 6], coarse: Vec::new(), thin: Vec::new(), asked: Vec::new(), lumps: Vec::new(), said: Vec::new(), now: 0, under: None, arounds: Vec::new(), raised: 0.0, cost: laying.cost(), next: 0, laying, cell };
    let (acts, bounds) = p.list(&s.edits, s.symmetry, start)?;
    let Placer { finest, parts, notes, told, coarse, thin, lumps, asked, cost, said, laying, .. } = p;
    let mut notes: Vec<String> = notes
        .into_iter()
        .map(|(kind, nth, note)| if nth == TOLD && told[kind] > TOLD { format!("{note} ({} more like it)", told[kind] - TOLD) } else { note })
        .collect();
    // One note for all that are alike.
    let worst = |all: &[(usize, f64)]| {
        let least = all.iter().min_by(|a, b| a.1.total_cmp(&b.1))?;
        Some((said[least.0].clone(), least.1, if all.len() > 1 { format!(" (and {} more like it)", all.len() - 1) } else { String::new() }))
    };
    let most = finest;
    let finest = short(cell / (1u32 << most) as f64);
    notes.extend(worst(&thin).map(|(name, wide, more)| {
        format!("{name}: it is only {} thick{more}, and the finest triangles here are {finest}, so some of it may be missing; make it thicker, or give the sculpture a smaller `detail`", short(wide))
    }));
    notes.extend(worst(&coarse).map(|(name, wants, more)| {
        let whole = short((1u32 << most) as f64 * wants);
        format!("{name}: it is too small for the triangles there{more}, which are {finest} and should be {}; make it wider, or give the sculpture a `detail` of {whole}, where it now has {}", short(wants), short(cell))
    }));
    notes.extend(worst(&lumps).map(|(name, wide, more)| {
        format!("{name}: its lumps are {} wide{more}, and the triangles there are too large to show much of it; give it a larger `size`, or a `detail` of {}", short(wide), short(wide / 3.0))
    }));
    notes.extend(worst(&asked).map(|(name, wants, more)| {
        let whole = short((1u32 << most) as f64 * wants);
        format!("{name}: its `detail` is {}{more}, but the finest triangles here are {finest}; give the sculpture a `detail` of {whole} too, where it now has {}", short(wants), short(cell))
    }));
    let lost = asked.len() + lumps.len() + thin.len() + coarse.len();
    Ok(Placed { acts, parts, cell, bounds, notes, cost, lost, said: said.into_iter().zip(laying.costs.iter().copied()).collect() })
}

/// Notes of a kind, before the rest are only counted.
const TOLD: usize = 3;

/// Where its solids are, roughly, as written. Those laid on others only if there is nothing else.
fn extent(edits: &[Edit], symmetry: Option<usize>, laid: bool) -> Bounds {
    let mut out = Bounds::EMPTY;
    for e in edits.iter().filter(|e| laid || e.onto.is_none()) {
        let Said::Solid { solid, mode: Mode::Add, .. } = &e.what else { continue };
        let own = match solid {
            Solid::Form(f) => f.bounds(),
            Solid::Line(l) => Form::Line(Line::through(&l.points, l.closed, None)).bounds(),
            Solid::Group { edits, symmetry } => extent(edits, *symmetry, laid),
        };
        if own.is_empty() {
            continue;
        }
        let own = own.through(&e.place);
        out.join(&own);
        if let Some(k) = symmetry.filter(|_| !e.once) {
            out.join(&own.through(&mirror(k)));
        }
    }
    out
}

fn mirror(axis: usize) -> Affine {
    let mut s = [1.0; 3];
    s[axis] = -1.0;
    Affine::scaled(s)
}

struct Placer<'a> {
    /// How often blocks are halved at most.
    finest: u8,
    kept: &'a mut Kept,
    parts: Vec<Option<String>>,
    /// Of which kind, which one of that kind, and what it says.
    notes: Vec<(usize, usize, String)>,
    /// How many there would be of each kind.
    told: [usize; 6],
    /// Edits that ask for finer triangles than there are, and how fine. And forms that are too thin for them, and how
    /// thin.
    coarse: Vec<(usize, f64)>,
    thin: Vec<(usize, f64)>,
    /// Edits with a `detail` that is finer than there is, and which.
    asked: Vec<(usize, f64)>,
    /// Noises with lumps that are too small to be seen, and how small.
    lumps: Vec<(usize, f64)>,
    /// How the edits so far are called, and which one it is at.
    said: Vec<String>,
    now: usize,
    laying: &'a mut Laying,
    /// What the edit at hand is laid on, if it names that.
    under: Option<Rc<Base>>,
    arounds: Vec<Arc<Around>>,
    /// How far anything was raised where it looks up.
    raised: f64,
    /// How many places it has asked for.
    next: usize,
    cost: u64,
    cell: f64,
}

/// What is made so far in a list.
struct Base {
    acts: Vec<Act>,
    bounds: Bounds,
    /// Of the edits up to here.
    hash: u128,
    /// How far one of them matters at most, outside of where it is.
    beyond: f64,
    /// By act, of forms that add something.
    names: Vec<Option<String>>,
}

/// A group and its mirror image as two, each of which is then only looked at near itself. To keep what is in either it
/// must stay one.
fn sides(mut act: Act) -> Vec<Act> {
    let What::Group { acts, places, mode: mode @ (Mode::Add | Mode::Carve), blend } = &mut act.what else { return vec![act] };
    if places.len() < 2 {
        return vec![act];
    }
    let what = What::Group { acts: acts.clone(), places: vec![places.pop().unwrap()], mode: *mode, blend: *blend };
    let other = Act { what, hash: on(act.hash, 1), own: on(act.own, 1), ..act };
    vec![act, other]
}

/// Turns z to `n`, and leaves y up as far as that goes.
fn upright(n: D3) -> Affine {
    let up = if n[1].abs() < 0.95 { [0.0, 1.0, 0.0] } else { [0.0, 0.0, -n[1].signum()] };
    let x = unit(cross(up, n));
    Affine::columns(x, cross(n, x), n, [0.0; 3])
}

/// Whether a form in its place is its own mirror image.
fn is_own_mirror(form: &Form, a: &Affine, m: &Affine) -> bool {
    let b = a.inverse().after(&m.after(a));
    let size = len(a.column(0)).max(len(a.column(1))).max(len(a.column(2)));
    let (_, r) = form.around();
    if len(b.at) > 1e-9 * (r + 1e-9) || !(size > 0.0) {
        return false;
    }
    let near = |v: f64, o: f64| (v - o).abs() < 1e-9;
    if let Form::Ball(r) = form
        && r[0] == r[1]
        && r[1] == r[2]
    {
        // Any turn will do, as long as it isn't stretched.
        return a.m.iter().flatten().all(|v| v.is_finite()) && Place::of(a).scale[1] - Place::of(a).scale[0] < 1e-9 * size;
    }
    let s: D3 = std::array::from_fn(|i| b.m[i][i].signum());
    if !(0..3).all(|i| (0..3).all(|k| near(b.m[i][k], if i == k { s[i] } else { 0.0 }))) {
        return false;
    }
    match form {
        Form::Flat { rings, .. } => (s[0] > 0.0 && s[1] > 0.0) || rings.iter().flatten().all(|p| rings.iter().flatten().any(|q| near(q[0], p[0] * s[0]) && near(q[1], p[1] * s[1]))),
        Form::Turned(points, _) => s[1] > 0.0 || points.iter().all(|p| points.iter().any(|q| near(q[0], p[0]) && near(q[1], -p[1]))),
        _ => true,
    }
}

/// The same for the points of a line, which may run the other way.
fn is_own_image(points: &[[f64; 5]], facing: Option<D3>, m: &Affine) -> bool {
    let image: Vec<[f64; 5]> = points.iter().map(|p| through(p, m, 1.0)).collect();
    let same = |a: &[f64; 5], b: &[f64; 5]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-9);
    let faces = facing.is_none_or(|f| len(cross(f, m.dir(f))) < 1e-9 * dot(f, f));
    faces && (points.iter().zip(&image).all(|(a, b)| same(a, b)) || points.iter().zip(image.iter().rev()).all(|(a, b)| same(a, b)))
}

fn through(p: &[f64; 5], a: &Affine, scale: f64) -> [f64; 5] {
    let q = a.point([p[0], p[1], p[2]]);
    [q[0], q[1], q[2], p[3] * scale, p[4] * scale]
}

fn place_of(p: &[f64; 5]) -> D3 {
    [p[0], p[1], p[2]]
}

/// Where a change is made, before it is mirrored.
enum Where {
    All,
    Ball(Affine),
    Line(Vec<[f64; 5]>, bool),
}

impl Placer<'_> {
    fn list(&mut self, edits: &[Edit], symmetry: Option<usize>, start: &Start) -> Result<(Vec<Act>, Bounds), String> {
        let mut base = Base { acts: Vec::with_capacity(edits.len()), bounds: Bounds::EMPTY, hash: 0, beyond: 0.0, names: Vec::new() };
        if !start.pieces.is_empty() {
            self.said.push("the solid it starts from".into());
            if self.laying.costs.is_empty() {
                self.laying.costs.push(0);
            }
        }
        for (tris, hash) in &start.pieces {
            let form = Form::Mesh(tris.clone());
            let seam = whole_power(form.around().1 / 4.0);
            let hash = on(*hash, seam.to_bits() as u128);
            base.bounds.join(&tris.bounds);
            base.hash = on(base.hash, hash);
            let around = Some(form.around());
            let act = Act { what: What::Form { shape: Shape::of(form, vec![Place::of(&Affine::HOME)]), mode: Mode::Add, blend: [0.0; 2] }, part: 0, hash, own: hash, edit: 0, level: 0, around, seam };
            base.beyond = base.beyond.max(act.beyond());
            base.names.push(None);
            base.acts.push(act);
        }
        for e in edits {
            let outer = self.now;
            self.now = self.said.len();
            self.said.push(e.said.clone());
            if self.laying.costs.len() < self.said.len() {
                self.laying.costs.push(0);
            }
            let act = self.edit(e, symmetry, &mut base);
            self.now = outer;
            let act = act.map_err(|m| if m.starts_with("edit ") { m } else { format!("{}: {m}", e.said) })?;
            for act in act.into_iter().flat_map(sides) {
                base.hash = on(base.hash, act.hash);
                let is_form = matches!(act.what, What::Form { .. } | What::Group { .. });
                base.beyond = if is_form { base.beyond.max(act.beyond()) } else { base.beyond + act.beyond() };
                let adds = matches!(act.what, What::Form { mode: Mode::Add, .. } | What::Group { mode: Mode::Add, .. });
                base.names.push(e.name.clone().filter(|_| adds));
                base.acts.push(act);
            }
        }
        Ok((base.acts, base.bounds))
    }

    /// How many times finer than the whole it is where something is so small, in halves. None if that isn't enough.
    fn level(&self, size: f64) -> Option<u8> {
        (0..=self.finest).find(|l| self.cell / (1u32 << l) as f64 <= size * 1.001)
    }

    /// The level for work on the surface: by how wide it is, and how steep it makes the surface there, as light shows
    /// how that bends. Unless the edit says how fine it is.
    fn work(&mut self, e: &Edit, at: &Spot, wide: f64) -> u8 {
        if e.detail.is_some() {
            return 0;
        }
        let soft = at.soft.clamp(0.5, 1.0);
        let steep = match &e.what {
            // A border between parts is as sharp as it is with any triangles.
            Said::Paint { .. } | Said::Smooth { .. } => 0.0,
            Said::Inflate { amount, .. } => amount.abs() / (soft * wide),
            Said::Groove { depth, .. } => depth.abs() / wide,
            Said::Pull { by, .. } => len(*by) / (soft * wide),
            Said::Pinch { amount, .. } => amount.abs(),
            Said::Flatten { .. } => 0.2,
            _ => 0.1,
        };
        // A swelling or a dent bends most at its rim, by how steep it is; a furrow has its edge at the bottom.
        let share = match &e.what {
            Said::Inflate { .. } => (0.06 / steep.max(1e-9)).clamp(0.2, 0.5),
            _ => (0.2 / steep.max(1e-9).sqrt()).clamp(0.25, 0.5),
        };
        let size = wide * soft * share;
        // Below a quarter only to be whole: nobody sees more of it without going close.
        let size = size.max((self.cell / 4.0).min(wide * soft / 2.0));
        self.level(size).unwrap_or_else(|| {
            self.coarse.push((self.now, size));
            self.finest
        })
    }

    fn edit(&mut self, e: &Edit, symmetry: Option<usize>, base: &mut Base) -> Result<Option<Act>, String> {
        let part = match &e.part {
            None => 0,
            Some(p) => self.parts.iter().position(|o| o.as_ref() == Some(p)).unwrap_or_else(|| {
                self.parts.push(Some(p.clone()));
                self.parts.len() - 1
            }) as u16,
        };
        let m = symmetry.filter(|_| !e.once).map(mirror);
        let mut level = match e.detail {
            Some(d) => self.level(d).unwrap_or_else(|| {
                self.asked.push((self.now, d));
                self.finest
            }),
            None => 0,
        };
        self.under = match &e.of {
            Some(name) => Some(Rc::new(self.only(base, name)?)),
            None => None,
        };
        let mut h = Fnv(e.hash);
        h.word(part as u32);
        let mut own_hash = None;
        let mut reach;
        let mut around: Option<(D3, f64)> = None;
        let what = match &e.what {
            Said::Solid { solid, mode, blend, most } => {
                let mut place = e.place;
                let whole = !matches!(solid, Solid::Line(l) if !l.whole);
                if whole {
                    let near = self.reach_of(solid, &place);
                    self.lay_whole(e, base, &mut place, near)?;
                }
                // Wider than this it would swell all that there is, and nobody means that.
                let widest = 8.0 * self.reach_of(solid, &place);
                if let Some(b) = blend.map(|b| b[0].max(b[1])).filter(|b| *b > widest) {
                    self.note(0, e, || format!("its `blend` of {} is taken as {}, as it is only {} wide itself; most forms want less than half of that", short(b), short(widest), short(widest / 4.0)));
                }
                let cell = self.cell;
                let blend_for = |thin: f64, level: u8| {
                    let cell = cell / (1u32 << level) as f64;
                    let own = if *most == f64::MAX { if *mode == Mode::Add { 0.4 * thin } else { 0.0 } } else { most.min(0.6 * thin) };
                    // Edges of a cut are crisper than where forms grow together.
                    let blend = blend.unwrap_or([if *mode == Mode::Add { own } else { own / 4.0 }; 2]);
                    // What the triangles can't show round is a clean edge, not a ragged one.
                    blend.map(|b| if b < 0.4 * cell { 0.0 } else { b.min(widest) })
                };
                let what = match solid {
                    Solid::Group { edits, symmetry: own } => {
                        // One that sits in the middle has its two sides inside.
                        let inside = symmetry.filter(|k| m.is_some() && own.is_none_or(|o| o == *k) && commutes(&place, *k));
                        let (acts, b) = self.list(edits, inside.or(*own), &Start::default())?;
                        if acts.is_empty() || b.is_empty() {
                            // Unless a slider brought what it holds to 0.
                            if !edits.iter().any(|e| matches!(e.what, Said::Inflate { amount: 0.0, .. })) {
                                self.note(1, e, || format!("it holds nothing that adds a form, so it is left out"));
                            }
                            return Ok(None);
                        }
                        let mut g = Fnv::default();
                        g.word(part as u32);
                        g.word(*mode as u32);
                        acts.iter().for_each(|a| h.0 = on(h.0, a.hash));
                        let d = sub(b.hi, b.lo);
                        let p = Place::of(&place);
                        let blend = blend_for(d[0].min(d[1]).min(d[2]) / 4.0 * p.scale[0], level)[0];
                        reach = b.through(&place);
                        let mut places = vec![p];
                        if let Some(m) = m.filter(|_| inside.is_none()) {
                            places.push(Place::of(&m.after(&place)));
                            let other = reach.through(&m);
                            reach.join(&other);
                        }
                        reach.grow(blend);
                        around = Some(reach.ball());
                        for h in [&mut h, &mut g] {
                            h.number(blend);
                            places.iter().for_each(|p| number(h, p));
                        }
                        own_hash = Some(g.0);
                        What::Group { acts: Arc::new(acts), places, mode: *mode, blend }
                    }
                    Solid::Form(form) => {
                        let p = Place::of(&place);
                        let thin = form.thin() * p.scale[0];
                        level = level.max(self.hold(thin)).max(self.level(form.smooth(self.cell / p.scale[0]) * p.scale[0]).unwrap_or(2).min(2));
                        let blend = blend_for(thin, level);
                        let (c, r) = form.around();
                        let (c, r) = (place.point(c), r * p.scale[1]);
                        let mut places = vec![p];
                        around = Some((c, r));
                        reach = form.bounds().through(&place);
                        if let Some(m) = m.filter(|m| !is_own_mirror(form, &place, m)) {
                            places.push(Place::of(&m.after(&place)));
                            let other = m.point(c);
                            around = Some((lerp(c, other, 0.5), r + len(sub(other, c)) / 2.0 + blend[0]));
                            let other = reach.through(&m);
                            reach.join(&other);
                        }
                        blend.iter().for_each(|b| h.number(*b));
                        places.iter().for_each(|p| number(&mut h, p));
                        What::Form { shape: Shape::of(form.clone(), places), mode: *mode, blend }
                    }
                    Solid::Line(l) => {
                        let (mut points, mut facing) = (fold(l, &place)?, l.facing.map(|f| unit(place.dir(f))));
                        if !whole && (e.onto.is_some() || e.align) {
                            let mut normal = [0.0; 3];
                            points = self.lay_line(e, base, &points, l.closed, true, &mut normal)?;
                            facing = facing.or(Some(normal));
                        }
                        let facing = l.flat.then(|| facing.unwrap_or_else(|| unit(place.dir([0.0, 0.0, 1.0]))));
                        let shape = lined(&points, l.closed, facing, m.as_ref());
                        let thin = shape.form.thin();
                        level = level.max(self.hold(thin)).max(self.level(shape.form.smooth(self.cell)).unwrap_or(2).min(2));
                        let blend = blend_for(thin, level);
                        let (c, r) = shape.form.around();
                        around = Some((c, r + blend[0].max(blend[1])));
                        reach = shape.form.bounds();
                        blend.iter().for_each(|b| h.number(*b));
                        points.iter().flatten().for_each(|v| h.number(*v));
                        facing.iter().flatten().for_each(|v| h.number(*v));
                        h.word(shape.places.len() as u32);
                        What::Form { shape, mode: *mode, blend }
                    }
                };
                if *mode == Mode::Add {
                    base.bounds.join(&reach);
                    if !reach.is_empty() {
                        let k = match &what {
                            What::Form { blend, .. } => blend[0].max(blend[1]),
                            What::Group { blend, .. } => *blend,
                            _ => 0.0,
                        };
                        base.bounds.grow(k / 2.0);
                    }
                }
                if *mode == Mode::Keep {
                    around = None;
                }
                what
            }
            Said::Inflate { amount, .. } if *amount == 0.0 => return Ok(None),
            _ if base.bounds.is_empty() => return Err("there is nothing to work on yet; put the forms it changes before it".into()),
            Said::Stamp { size, depth, picture, places: spread } => {
                let wide = size[0].max(size[1]);
                let far = wide / 2.0 + depth.abs();
                let corners = Bounds { lo: [-1.0, -1.0, -far], hi: [1.0, 1.0, far] };
                let once = [super::Spread { place: Affine::HOME, tall: 1.0 }];
                let mut places = Vec::new();
                let mut shares = spread.as_ref().map(|_| Vec::new());
                let mut least = 1.0f64;
                reach = Bounds::EMPTY;
                for copy in spread.as_deref().unwrap_or(&once) {
                    let from = if spread.is_some() { e.place.after(&copy.place) } else { e.place };
                    let mut place = from;
                    self.lay_whole(e, base, &mut place, wide / 2.0)?;
                    if e.onto.is_none() {
                        // It is meant for the surface, and that is hard to say to the last digit.
                        let (p, n) = self.nearest(base, place.at, e)?;
                        let turned = upright(n).after(&Affine { at: [0.0; 3], ..from });
                        place = Affine { at: p, m: if e.align { turned.m } else { from.m } };
                    }
                    if spread.is_some() {
                        least = least.min(len(place.column(0))).min(len(place.column(1)));
                    }
                    let place = place.after(&Affine::scaled([size[0] / 2.0, size[1] / 2.0, 1.0]));
                    let own = corners.through(&place);
                    reach.join(&own);
                    places.push(Place::of(&place));
                    if let Some(m) = &m {
                        places.push(Place::of(&m.after(&place)));
                        reach.join(&own.through(m));
                    }
                    shares.iter_mut().for_each(|s| s.extend(std::iter::repeat_n(copy.tall, 1 + m.is_some() as usize)));
                }
                let tallest = shares.iter().flatten().copied().fold(0.0, f64::max);
                let depth = &if shares.is_some() { depth * tallest } else { *depth };
                shares.iter_mut().flatten().for_each(|s| *s /= tallest);
                let dot = least * (size[0] / picture.rows[0].len() as f64).min(size[1] / picture.rows.len() as f64);
                level = level.max(self.level(dot).unwrap_or(2).min(2));
                around = Some(reach.ball());
                places.iter().for_each(|p| number(&mut h, p));
                base.bounds.grow(depth.max(0.0));
                if shares.is_some() {
                    // Without the places: a block that one of them isn't near is not made again when it moves.
                    let mut g = Fnv::default();
                    g.word(part as u32);
                    [*depth, far, picture.soft].iter().chain(picture.rows.iter().flatten()).for_each(|v| g.number(*v));
                    g.word(picture.rows.len() as u32);
                    own_hash = Some(g.0);
                }
                What::Stamp { places, shares, picture: picture.clone(), depth: *depth, reach: far }
            }
            Said::Noise { at, noise, size, amount, seed, octaves } => {
                let at = self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)?;
                base.bounds.grow(amount.abs());
                let least = size[0].min(size[1]).min(size[2]);
                if at.shape.is_some() || !at.masks.is_empty() {
                    level = level.max(self.level(least / 2.1).unwrap_or(2).min(2));
                }
                let edge = self.cell / (1u32 << level) as f64;
                if least < 2.0 * edge {
                    self.lumps.push((self.now, least));
                }
                let by = size.map(|s| least / s);
                let grain = if by == [1.0; 3] {
                    Grain::Even
                } else if let Some(Shape { form: Form::Line(l), places, .. }) = &at.shape {
                    Grain::Along([by[0], by[2]], Arc::new(l.grain(places.len())))
                } else {
                    let flip = symmetry.filter(|_| !e.once);
                    h.word(flip.map_or(0, |k| k as u32 + 1));
                    Grain::Turned(std::array::from_fn(|k| mul(unit(e.place.column(k)), by[k])), flip)
                };
                What::Noise { at, noise: *noise, grain, size: least, amount: *amount, seed: *seed, octaves: *octaves, edge }
            }
            Said::Inflate { at, amount } => {
                let at = self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)?;
                base.bounds.grow(amount.max(0.0));
                What::Inflate { at, amount: *amount }
            }
            Said::Groove { at, depth, sharp } => {
                let at = self.region(e, at, base, m.as_ref(), true, &mut around, &mut level, &mut h)?;
                base.bounds.grow((-depth).max(0.0));
                What::Groove { at, depth: *depth, sharp: *sharp }
            }
            Said::Smooth { at, amount } => {
                let edge = self.cell / (1u32 << level) as f64;
                if *amount < edge {
                    self.note(2, e, || format!("an `amount` of {} is less than a triangle there, which is {}, so it smooths nothing; raise it", short(*amount), short(edge)));
                }
                What::Smooth { at: self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)?, amount: *amount }
            }
            Said::Paint { at } => What::Paint { at: self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)? },
            Said::Pinch { at, amount } => {
                let at = self.region(e, at, base, m.as_ref(), true, &mut around, &mut level, &mut h)?;
                let warp = Warp::Pinch(*amount);
                let far = warp.most(&at)[0];
                around.iter_mut().for_each(|a| a.1 += far);
                What::Warp { at, warp }
            }
            Said::Pull { at, by: way } => {
                let at = self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)?;
                let shape = at.shape.as_ref().unwrap();
                let by = if e.align { self.nearest(base, shape.middle(0), e)? } else { ([0.0; 3], [0.0, 0.0, 1.0]) };
                let by = if e.align { upright(by.1).dir(*way) } else { *way };
                by.iter().for_each(|v| h.number(*v));
                let sides: Vec<D3> = [Some(by), m.map(|m| m.dir(by))].into_iter().flatten().take(shape.places.len()).collect();
                let far = len(by);
                let narrow = shape.narrow();
                // A step that is too long for the edge of the region would fold it.
                let steps = (3.0 * far / (at.soft * narrow)).ceil().max(1.0);
                if steps > 48.0 {
                    return Err(format!("it pulls by {far}, which is too far for its `radius` and `soft` edge; pull a larger region, or add a `tube` there"));
                }
                around.iter_mut().for_each(|a| a.1 += far);
                let mut b = shape.bounds();
                b.grow(0.0);
                for s in &sides {
                    let mut o = b;
                    (o.lo, o.hi) = (add(b.lo, *s), add(b.hi, *s));
                    o = o.meet(&{
                        let mut all = base.bounds;
                        all.grow(far);
                        all
                    });
                    if !o.is_empty() {
                        base.bounds.join(&o);
                    }
                }
                What::Warp { at, warp: Warp::Pull { by: sides, steps: steps as u32 } }
            }
            Said::Flatten { at, facing, blend, most } => {
                let at = self.region(e, at, base, m.as_ref(), false, &mut around, &mut level, &mut h)?;
                let shape = at.shape.as_ref().unwrap();
                let c = shape.middle(0);
                let n = match facing {
                    Some(f) => unit(*f),
                    None => self.nearest(base, c, e)?.1,
                };
                n.iter().for_each(|v| h.number(*v));
                let sides = [Some((c, n)), m.map(|m| (m.point(c), m.dir(n)))];
                let planes = sides.into_iter().flatten().take(shape.places.len()).map(|(c, n)| (n, dot(c, n))).collect();
                let blend = blend.unwrap_or_else(|| most.min(0.3 * shape.narrow()));
                h.number(blend);
                What::Flatten { at, planes, blend }
            }
        };
        h.word(level as u32);
        let seam = match (&e.what, &what) {
            (Said::Solid { solid, .. }, What::Form { .. } | What::Group { .. }) => whole_power(self.reach_of(solid, &e.place) / 4.0),
            _ => 0.0,
        };
        h.number(seam);
        let own = own_hash.map_or(h.0, |own| on(own, seam.to_bits() as u128));
        Ok(Some(Act { what, part, hash: h.0, own, edit: self.now as u32, level, around, seam }))
    }

    /// The level at which something so thin is still whole. Says so if there is none.
    fn hold(&mut self, thin: f64) -> u8 {
        self.level(1.3 * thin).unwrap_or_else(|| {
            self.thin.push((self.now, 2.0 * thin));
            self.finest
        })
    }

    fn reach_of(&self, solid: &Solid, place: &Affine) -> f64 {
        let r = match solid {
            Solid::Form(f) => f.around().1,
            Solid::Line(l) => l.points.iter().map(|p| p[3]).fold(0.0, f64::max),
            Solid::Group { edits, symmetry } => extent(edits, *symmetry, true).size(),
        };
        (r * Place::of(place).scale[1]).min(1e6)
    }

    /// A place as `onto` says, and the way out of the surface there. Seen from a side it keeps its height.
    fn laid(&mut self, e: &Edit, onto: Onto, base: &Base, at: D3, near: f64) -> Result<Laid, String> {
        let under = self.under.clone();
        let base = under.as_deref().unwrap_or(base);
        let Onto::Side(axis, sign) = onto else { return self.nearest(base, at, e) };
        let (mut p, n) = self.lay(base, at, axis, sign, near)?;
        p[axis] += sign * at[axis];
        Ok((p, n))
    }

    /// The forms of that name, with the work done on them since.
    fn only(&self, base: &Base, name: &str) -> Result<Base, String> {
        let mut out = Base { acts: Vec::new(), bounds: Bounds::EMPTY, hash: 0, beyond: base.beyond, names: Vec::new() };
        for (act, own) in base.acts.iter().zip(&base.names) {
            let is_form = matches!(act.what, What::Form { .. } | What::Group { .. });
            if if is_form { own.as_deref() == Some(name) } else { !out.acts.is_empty() } {
                if let Some((c, r)) = act.around.filter(|_| is_form) {
                    out.bounds.join(&Bounds { lo: c.map(|v| v - r), hi: c.map(|v| v + r) });
                }
                out.hash = on(out.hash, act.hash);
                out.acts.push(act.clone());
            }
        }
        if out.acts.is_empty() {
            let mut names: Vec<&str> = base.names.iter().flatten().map(String::as_str).collect();
            names.dedup();
            let close = nearest(name, names.iter().copied()).map(|n| format!("; did you mean \"{n}\"?"));
            let all = || if names.is_empty() { "; no form before it in this list has a `name`".into() } else { format!("; before it in this list there {} {}", if names.len() > 1 { "are" } else { "is" }, list(&names[..names.len().min(30)])) };
            return Err(format!("`of` is \"{name}\", but no form is called that{}", close.unwrap_or_else(all)));
        }
        // What was raised on it since stands out of that.
        let room = (0..3).map(|k| base.bounds.hi[k] - base.bounds.lo[k]).fold(0.0, f64::max);
        out.bounds.grow(room);
        out.bounds = out.bounds.meet(&base.bounds);
        // A ray starts at the bounds, which are others than of these forms alone.
        let mut h = Fnv(out.hash);
        out.bounds.lo.iter().chain(&out.bounds.hi).chain([&out.beyond]).for_each(|v| h.number(*v));
        out.hash = h.0;
        Ok(out)
    }

    fn note(&mut self, kind: usize, e: &Edit, text: impl FnOnce() -> String) {
        self.told[kind] += 1;
        if self.told[kind] <= TOLD {
            self.notes.push((kind, self.told[kind], format!("{}: {}", e.said, text())));
        }
    }

    /// Says so if work in balls around these points, so wide, doesn't get to the surface or only just does.
    fn reaches(&mut self, e: &Edit, base: &Base, points: &[(D3, f64)]) -> Result<(), String> {
        let mut best = f64::MAX;
        let mut at = (0.0, 0.0);
        for (p, wide) in points.iter().filter(|p| p.1 > 0.0) {
            let far = match e.onto {
                Some(Onto::Side(axis, _)) => p[axis].abs(),
                Some(Onto::Nearest) => 0.0,
                None => {
                    let mut h = Fnv(base.hash);
                    h.word(7);
                    p.iter().for_each(|v| h.number(*v));
                    self.keep(h.0, |s| Ok(([s.far(base, *p), 0.0, 0.0], [0.0; 3])))?.0[0].abs()
                }
            };
            if far / wide < best {
                (best, at) = (far / wide, (far, *wide));
            }
            if best < 0.5 {
                return Ok(());
            }
        }
        let how = if e.onto.is_some() { "with `onto` that number says how far it stands out of the surface, and is mostly near 0" } else { "move it, or lay it on with `onto`" };
        if best >= 1.0 && best < f64::MAX {
            self.note(3, e, || format!("it does nothing, as the surface is {} from its middle and its `radius` {}; {how}", short(at.0), short(at.1)));
        } else if best > 0.8 && best < 1.0 && matches!(e.what, Said::Inflate { .. } | Said::Groove { .. } | Said::Pinch { .. }) {
            self.note(4, e, || format!("only its edge touches the surface, which is {} from its middle where its `radius` is {}, and that leaves a ragged mark; {how}", short(at.0), short(at.1)));
        }
        Ok(())
    }

    /// How far a point is from the surface.
    fn far(&mut self, base: &Base, p: D3) -> f64 {
        let (acts, mut stages) = (Acts(&base.acts), Stages::default());
        let mut r = 4.0 * self.laying.cell;
        for _ in 0..12 {
            let (list, _) = acts.near(None, p, 1e-3 * r, [r; 2], &mut self.cost);
            self.cost += LOOK * look(&acts, &list);
            let d = acts.at(&list, p, &mut stages).d;
            if d.abs() <= r {
                return d;
            }
            r *= 4.0;
        }
        f64::MAX
    }

    /// Puts something as a whole on the surface, if it asks for that.
    fn lay_whole(&mut self, e: &Edit, base: &Base, place: &mut Affine, near: f64) -> Result<(), String> {
        let mut normal = None;
        if let Some(onto) = e.onto {
            let (p, n) = self.laid(e, onto, base, place.at, near)?;
            place.at = p;
            normal = Some(n);
        }
        if e.align {
            let n = match normal {
                Some(n) => n,
                None => self.nearest(base, place.at, e)?.1,
            };
            let turned = upright(n).after(&Affine { at: [0.0; 3], ..*place });
            place.m = turned.m;
        }
        Ok(())
    }

    /// A line that keeps to the surface between its points too. Its height over it stays, if it is seen from a side.
    fn lay_line(&mut self, e: &Edit, base: &Base, points: &[[f64; 5]], closed: bool, solid: bool, normal: &mut D3) -> Result<Vec<[f64; 5]>, String> {
        let line = Line::through(points, closed, None);
        let wide = line.most_radius();
        let mut out: Vec<[f64; 5]> = Vec::new();
        let mut seen = Vec::new();
        let mut missed = None;
        // Where it leaps: after which of its points, by how much.
        let mut leap: Option<(usize, f64)> = None;
        let mut before: Option<([f64; 5], D3)> = None;
        for (i, piece) in line.pieces.iter().enumerate() {
            let [a, b] = piece.ends();
            let count = (len(sub(b, a)) / (0.8 * wide).max(2.0 * self.laying.cell)).ceil().clamp(1.0, 24.0) as usize;
            let last = !closed && i + 1 == line.pieces.len();
            for k in 0..count + last as usize {
                let t = k as f64 / count as f64;
                let p: [f64; 5] = std::array::from_fn(|k| piece.a[k] + t * (piece.b[k] + t * piece.c[k]));
                let (q, n) = match e.onto {
                    Some(onto) => match self.laid(e, onto, base, place_of(&p), wide.max(4.0 * self.laying.cell)) {
                        Ok(laid) => laid,
                        Err(m) if solid || self.cost > self.laying.most => return Err(m),
                        // Work on the surface may be drawn past its edge.
                        Err(m) => {
                            missed = Some(m);
                            continue;
                        }
                    },
                    None if solid => (place_of(&p), self.nearest(base, place_of(&p), e)?.1),
                    None => self.nearest(base, place_of(&p), e)?,
                };
                if let Some(Onto::Side(axis, _)) = e.onto {
                    if let Some((from, laid)) = before
                        && leap.is_none()
                    {
                        leap = self.leaps(e, base, axis, (from, laid), (p, q), wide)?.map(|by| (i - (k == 0) as usize, by));
                    }
                    before = Some((p, q));
                }
                seen.push(n);
                out.push([q[0], q[1], q[2], p[3].max(0.0), p[4].max(0.0)]);
            }
        }
        if let Some((i, by)) = leap {
            let how = if e.of.is_some() { "draw it as two lines" } else { "name the form it lies on with `of` and its `name`, or draw it as two lines" };
            let gaps = points.len() - !closed as usize;
            let from = i * gaps / line.pieces.len();
            self.note(5, e, || format!("between its points {} and {} it leaps by {} from one form to another that stands in front of it; {how}", from + 1, (from + 1) % points.len() + 1, rough(by)));
        }
        out.dedup_by(|a, b| len(sub(place_of(a), place_of(b))) < 1e-9);
        if out.len() < 2 {
            return Err(missed.unwrap_or("its `points` come to one place on the surface; draw it from a side where they are apart".into()));
        }
        *normal = unit_or(seen.iter().fold([0.0; 3], |s, n| add(s, *n)), [0.0, 0.0, 1.0]);
        Ok(out)
    }

    /// Whether the surface under a line breaks off between two places on it, and by how much. A steep one gets less steep the
    /// closer one looks.
    fn leaps(&mut self, e: &Edit, base: &Base, axis: usize, (mut p, mut at): ([f64; 5], D3), (mut q, mut to): ([f64; 5], D3), wide: f64) -> Result<Option<f64>, String> {
        let drop = |p: &[f64; 5], a: &D3, q: &[f64; 5], b: &D3| ((a[axis] - b[axis]).abs() - (p[axis] - q[axis]).abs()).max(0.0);
        let least = (3.0 * wide).max(0.08 * base.bounds.size());
        let across = |p: &[f64; 5], q: &[f64; 5]| len(std::array::from_fn(|k| if k == axis { 0.0 } else { p[k] - q[k] }));
        if drop(&p, &at, &q, &to) < least.max(3.0 * across(&p, &q)) {
            return Ok(None);
        }
        for _ in 0..6 {
            let m: [f64; 5] = std::array::from_fn(|k| (p[k] + q[k]) / 2.0);
            let Ok((middle, _)) = self.laid(e, e.onto.unwrap(), base, place_of(&m), wide.max(4.0 * self.laying.cell)) else { return Ok(None) };
            if drop(&p, &at, &m, &middle) > drop(&m, &middle, &q, &to) {
                (q, to) = (m, middle);
            } else {
                (p, at) = (m, middle);
            }
        }
        let by = drop(&p, &at, &q, &to);
        Ok((by > least.max(20.0 * across(&p, &q))).then_some(by))
    }

    #[allow(clippy::too_many_arguments)]
    fn region(&mut self, e: &Edit, at: &Spot, base: &Base, m: Option<&Affine>, snaps: bool, around: &mut Option<(D3, f64)>, level: &mut u8, h: &mut Fnv) -> Result<Region, String> {
        let soft = at.soft;
        let masks = at.masks.iter().map(|m| self.mask(e, m, base, level, h)).collect::<Vec<_>>();
        let shape = match self.spot(e, at, base, snaps)? {
            Where::All => return Ok(Region::of(None, soft).with(masks)),
            Where::Ball(a) => {
                let long = [0, 1, 2].map(|k| len(a.column(k)));
                // By the middle one of its three, as one flat to the surface is as wide as the others.
                let middle = long[0].max(long[1]).min(long[0].min(long[1]).max(long[2]));
                *level = (*level).max(self.work(e, at, middle));
                let places: Vec<(D3, f64)> = if e.onto.is_some() { vec![(e.place.at, middle)] } else { vec![(a.at, long[0].max(long[1]).max(long[2]))] };
                self.reaches(e, base, &places)?;
                let ball = Form::Ball([1.0; 3]);
                let own = is_own_mirror(&Form::Ball([1.0, 1.0 + 1e-6, 1.0]), &a, m.unwrap_or(&Affine::HOME)) || m.is_some_and(|m| commutes_any(&a, m));
                let mut places = vec![Place::of(&a)];
                places.extend(m.filter(|_| !own).map(|m| Place::of(&m.after(&a))));
                places.iter().for_each(|p| number(h, p));
                Shape::of(ball, places)
            }
            Where::Line(mut points, closed) => {
                *level = (*level).max(self.work(e, at, points.iter().map(|p| p[3]).fold(0.0, f64::max)));
                // It does less where it is narrower, and never gets too narrow to be seen: so it fades, and doesn't fray.
                let least = 1.5 * self.cell / (1u32 << *level) as f64;
                points.iter_mut().for_each(|p| (p[3], p[4]) = (p[3].max(least), p[3]));
                points.iter().flatten().for_each(|v| h.number(*v));
                let shape = lined(&points, closed, None, m);
                h.word(shape.places.len() as u32);
                shape
            }
        };
        *around = Some(shape.ball());
        Ok(Region::of(Some(shape), soft).with(masks))
    }

    fn mask(&mut self, e: &Edit, m: &Looked, base: &Base, level: &mut u8, h: &mut Fnv) -> Mask {
        let moved = match &e.what {
            Said::Inflate { amount, .. } | Said::Noise { amount, .. } => amount.abs(),
            _ => 0.0,
        };
        let sharp = matches!(e.what, Said::Paint { .. });
        let b = &base.bounds;
        let sides: D3 = std::array::from_fn(|k| b.hi[k] - b.lo[k]);
        let middle = sides[0].max(sides[1]).min(sides[0].min(sides[1]).max(sides[2]));
        // A length of the ladder, so that what grows a little keeps what was measured.
        let usual = under(middle / 50.0);
        let noise = |size: f64| m.noise.map(|(scale, seed)| (scale.map_or(size, |s| 1.0 / s), seed));
        let on = [On::Edges, On::Creases, On::Top, On::Bottom(b.hi[1], b.lo[1]), On::All][m.kind];
        let mask = match on {
            On::Bottom(..) => {
                // As a layer has it: all of it at 0.4 of what it reaches.
                let s = m.spread.unwrap_or(0.5).max(0.001);
                Mask { on, around: None, low: 1.0 - s, soft: 0.6 * s, noise: None }
            }
            On::All => Mask { on, around: None, low: -0.24, soft: 0.48, noise: noise(0.25) },
            _ => {
                let up = on == On::Top;
                // What is laid on top grows past where it was looked for, so it is looked for as far off, and by the edits
                // after it too, or they would find other places.
                if up {
                    self.raised = self.raised.max(moved);
                }
                let width = m.width.unwrap_or(if up { usual.max(self.raised / 1.5) } else { usual });
                *level = (*level).max(self.work(e, &Spot { at: None, soft: 1.0, masks: Vec::new() }, if up { 2.0 * width } else { width }));
                let (spread, soft) = match on {
                    On::Edges => (0.4, 1.0),
                    On::Creases => (0.6, 1.0),
                    _ => (0.5, 0.6),
                };
                let spread = m.spread.unwrap_or(spread);
                let soft = m.softness.unwrap_or(if sharp { 0.05 } else { soft }).max(0.02);
                let low = if up { (cos_deg(90.0 * spread) - soft / 2.0).max(0.02) } else { (1.0 - spread) * (1.0 - spread) * (1.0 - soft / 2.0) };
                Mask { on, around: Some(self.around(base, width, unit_or(e.place.column(1), [0.0, 1.0, 0.0]))), low, soft, noise: noise(2.0 * width) }
            }
        };
        h.word(m.kind as u32 + 1);
        if let Some(a) = &mask.around {
            h.bytes(&a.key.to_le_bytes());
        }
        [b.lo[1], b.hi[1]].iter().filter(|_| m.kind == 3).chain([&mask.low, &mask.soft]).for_each(|v| h.number(*v));
        mask.noise.iter().for_each(|n| {
            h.number(n.0);
            h.word(n.1);
        });
        mask
    }

    /// The forms so far, for a mask to look at. Those of the last one if they are the same.
    fn around(&mut self, base: &Base, width: f64, up: D3) -> Arc<Around> {
        let is_form = |a: &&Act| matches!(a.what, What::Form { .. } | What::Group { .. } | What::Flatten { .. });
        let mut h = Fnv::default();
        base.acts.iter().filter(is_form).for_each(|a| h.0 = on(h.0, a.hash));
        [width].iter().chain(&up).for_each(|v| h.number(*v));
        if let Some(a) = self.arounds.iter().find(|a| a.key == h.0) {
            return a.clone();
        }
        let a = Arc::new(Around { acts: base.acts.iter().filter(is_form).cloned().collect(), width, up, key: h.0 });
        self.arounds.push(a.clone());
        a
    }

    fn spot(&mut self, e: &Edit, at: &Spot, base: &Base, snaps: bool) -> Result<Where, String> {
        Ok(match &at.at {
            None => Where::All,
            Some(Ok(radius)) => {
                let mut place = e.place;
                if let Some(onto) = e.onto {
                    place.at = self.laid(e, onto, base, place.at, radius[0].max(radius[1]).max(radius[2]))?.0;
                }
                Where::Ball(place.after(&Affine::scaled(*radius)))
            }
            Some(Err(l)) => {
                let mut points = fold(l, &e.place)?;
                if e.onto.is_some() || !snaps {
                    let places: Vec<(D3, f64)> = points.iter().map(|p| (place_of(p), p[3])).collect();
                    self.reaches(e, base, &places)?;
                }
                if e.onto.is_some() || snaps {
                    points = self.lay_line(e, base, &points, l.closed, false, &mut [0.0; 3])?;
                }
                Where::Line(points, l.closed)
            }
        })
    }

    fn keep(&mut self, key: u128, make: impl FnOnce(&mut Self) -> Result<Laid, String>) -> Result<Laid, String> {
        self.next += 1;
        if let Some(found) = self.laying.found.get(self.next - 1) {
            return found.clone();
        }
        let turn = self.kept.turn;
        let before = self.cost;
        let found = match self.kept.places.get_mut(&key) {
            Some(l) => {
                l.1 = turn;
                self.cost += l.2;
                Ok(l.0)
            }
            None => make(self),
        };
        let cost = self.cost - before;
        self.laying.costs[self.now] += cost;
        if self.cost > self.laying.most {
            return Err(format!("it takes too much work to lay all edits on the surface{}; put what lies together into a `group` that is laid on as a whole, or use fewer", costliest(&self.names(), &self.laying.costs)));
        }
        if let Ok(laid) = found {
            self.kept.places.insert(key, (laid, turn, cost));
        }
        self.laying.found.push(found.clone());
        found
    }

    fn names(&self) -> Vec<(String, u64)> {
        self.said.iter().map(|s| (s.clone(), 0)).collect()
    }

    /// Where the surface is, seen from one end of an axis. A point that just misses it lands on the edge.
    fn lay(&mut self, base: &Base, p: D3, axis: usize, sign: f64, near: f64) -> Result<Laid, String> {
        let mut h = Fnv(base.hash);
        h.number(self.laying.cell);
        h.word(axis as u32 * 2 + (sign > 0.0) as u32);
        (0..3).filter(|k| *k != axis).for_each(|k| h.number(p[k]));
        h.number(near);
        self.keep(h.0, |s| {
            let b = &base.bounds;
            let seen = ["right", "left", "top", "bottom", "front", "back"][axis * 2 + (sign < 0.0) as usize];
            if b.is_empty() {
                return Err(format!("`onto` \"{seen}\" finds nothing, as nothing is made yet; put what it goes on before it"));
            }
            let on = |t: f64| -> D3 { std::array::from_fn(|k| if k == axis { t } else { p[k] }) };
            let (from, to) = if sign > 0.0 { (b.hi[axis], b.lo[axis]) } else { (b.lo[axis], b.hi[axis]) };
            let cell = s.laying.cell;
            let room = 2.0 * cell * sign;
            let acts = Acts(&base.acts);
            let mut stages = Stages::default();
            let among = List::along(&base.acts, p, axis, base.beyond + room.abs());
            s.cost += base.acts.len() as u64;
            if let Some(t) = first(&acts, Some(&among), &on, (from + room, to - room), cell / 2.0, &mut s.cost, &mut stages) {
                let v = s.at(&acts, on(t), &mut stages);
                return Ok((on(t), unit_or(v.g, on_axis(axis, sign))));
            }
            // The nearest miss.
            let steps = 48;
            let mut best: Option<(f64, D3)> = None;
            for i in 0..=steps {
                let q = on(from + (to - from) * i as f64 / steps as f64);
                if let Ok((q2, _)) = s.settle(&acts, q, near) {
                    let d = len(sub(q2, q));
                    best = if best.is_none_or(|b| d < b.0) { Some((d, q2)) } else { best };
                }
            }
            if let Some((_, q)) = best {
                let v = s.at(&acts, q, &mut stages);
                return Ok((q, unit_or(v.g, on_axis(axis, sign))));
            }
            let (a, c) = ((axis + 1) % 3, (axis + 2) % 3);
            let (a, c) = (a.min(c), a.max(c));
            const NAMES: [&str; 3] = ["x", "y", "z"];
            Err(format!(
                "`onto` \"{seen}\" finds nothing at {} {} and {} {}; what is made by then goes from {} {} to {} and {} {} to {}",
                NAMES[a], p[a], NAMES[c], p[c], NAMES[a], short(b.lo[a]), short(b.hi[a]), NAMES[c], short(b.lo[c]), short(b.hi[c])
            ))
        })
    }

    /// The value at one point.
    fn at(&mut self, acts: &Acts, p: D3, stages: &mut Stages) -> Val {
        let (list, _) = acts.near(None, p, self.laying.cell * 1e-3, [self.laying.cell; 2], &mut self.cost);
        self.cost += LOOK * look(acts, &list);
        acts.at(&list, p, stages)
    }

    /// The nearest place on the surface.
    fn nearest(&mut self, base: &Base, p: D3, e: &Edit) -> Result<Laid, String> {
        let mut h = Fnv(base.hash);
        h.number(self.laying.cell);
        h.word(6);
        p.iter().for_each(|v| h.number(*v));
        let far = base.bounds.size().max(len(sub(base.bounds.hi, base.bounds.lo))) / 2.0;
        self.keep(h.0, |s| {
            s.settle(&Acts(&base.acts), p, far).map_err(|_| {
                let _ = e;
                let b = &base.bounds;
                format!("there is no surface near {}; what is made by then goes from {} to {}. Give it a `position` or `points` on the surface, or say from which side it is seen with `onto`", triple(p), triple(b.lo), triple(b.hi))
            })
        })
    }

    fn settle(&mut self, acts: &Acts, p: D3, far: f64) -> Result<Laid, ()> {
        let mut stages = Stages::default();
        let mut r = 4.0 * self.laying.cell;
        // In a ball large enough for what it is asked.
        let mut at = |q: D3| loop {
            let (list, _) = acts.near(None, q, 1e-3 * r, [r; 2], &mut self.cost);
            self.cost += LOOK * look(acts, &list);
            let v = acts.at(&list, q, &mut stages);
            if v.d.abs() <= r {
                break Some((v.d, unit_or(v.g, [0.0, 1.0, 0.0])));
            }
            r *= 4.0;
            if r > 16.0 * far {
                break None;
            }
        };
        let enough = 1e-3 * self.laying.cell;
        let mut q = p;
        let mut ways = [[0.0; 3]; 2];
        for n in 0..24 {
            let (d, way) = at(q).ok_or(())?;
            ways = [ways[1], way];
            q = sub(q, mul(way, d * if n < 16 { 1.0 } else { 0.5 }));
            if d.abs() < enough {
                return if len(sub(q, p)) <= far { Ok((q, way)) } else { Err(()) };
            }
        }
        // Inside, where forms overlap, it goes from under one to under the other and back. Between the two is the way out.
        let out = unit_or(add(ways[0], ways[1]), ways[1]);
        let (mut a, mut step) = (0.0, 0.1 * self.laying.cell);
        while at(add(q, mul(out, a + step))).ok_or(())?.0 < 0.0 {
            (a, step) = (a + step, 1.5 * step);
            if a > far {
                return Err(());
            }
        }
        while step > enough {
            step /= 2.0;
            a += if at(add(q, mul(out, a + step))).ok_or(())?.0 < 0.0 { step } else { 0.0 };
        }
        let end = add(q, mul(out, a));
        Ok((end, at(end).ok_or(())?.1))
    }
}

fn on_axis(axis: usize, sign: f64) -> D3 {
    std::array::from_fn(|k| if k == axis { sign } else { 0.0 })
}

fn look(acts: &Acts, list: &List) -> u64 {
    1 + weight(acts.0, list, 0, 1, &mut |_, _| ())
}

/// The first place inside between two on a line, given as how far along it they are.
fn first(acts: &Acts, among: Option<&List>, on: &dyn Fn(f64) -> D3, (a, b): (f64, f64), least: f64, cost: &mut u64, stages: &mut Stages) -> Option<f64> {
    let half = (b - a) / 2.0;
    let (list, span) = acts.near(among, on(a + half), half.abs() * 1.0001, [half.abs().max(least); 2], cost);
    if span.0 > 0.0 {
        return None;
    }
    if half.abs() > least {
        return first(acts, Some(&list), on, (a, a + half), least, cost, stages).or_else(|| first(acts, Some(&list), on, (a + half, b), least, cost, stages));
    }
    let look = LOOK * look(acts, &list);
    *cost += 2 * look;
    let (mut x, mut y) = (a, b);
    let mut dx = acts.at(&list, on(a), stages).d;
    if dx < 0.0 {
        return Some(a);
    }
    let mut dy = acts.at(&list, on(b), stages).d;
    if !(dy < 0.0) {
        return None;
    }
    // Where a straight line between the two crosses. One end that stays counts for less each time, so that it moves too.
    let mut last = 0;
    let fine = 1e-9 * half;
    for _ in 0..24 {
        *cost += look;
        let m = if dx > dy { x + (y - x) * (dx / (dx - dy)) } else { (x + y) / 2.0 };
        let d = acts.at(&list, on(m), stages).d;
        let side = if d < 0.0 { 1 } else { -1 };
        if d < 0.0 {
            (y, dy) = (m, d);
            dx *= if last == side { 0.5 } else { 1.0 };
        } else {
            (x, dx) = (m, d);
            dy *= if last == side { 0.5 } else { 1.0 };
        }
        last = side;
        if d.abs() <= fine || (y - x).abs() <= fine {
            return Some(m);
        }
    }
    Some((x + y) / 2.0)
}

/// To a whole power of two, so that not every change in a group is one of all of it.
fn whole_power(v: f64) -> f64 {
    f64::from_bits(v.to_bits() & !((1 << 52) - 1))
}

fn commutes(a: &Affine, axis: usize) -> bool {
    let m = mirror(axis);
    let (p, q) = (a.after(&m), m.after(a));
    p.m.iter().flatten().chain(&p.at).zip(q.m.iter().flatten().chain(&q.at)).all(|(a, b)| (a - b).abs() < 1e-9)
}

fn commutes_any(a: &Affine, m: &Affine) -> bool {
    (0..3).any(|k| m.m[k][k] < 0.0 && commutes(a, k))
}

fn number(h: &mut Fnv, p: &Place) {
    p.to.m.iter().flatten().chain(&p.to.at).for_each(|v| h.number(*v));
}

/// A line's points in their place.
fn fold(l: &Drawn, place: &Affine) -> Result<Vec<[f64; 5]>, String> {
    let s = Place::of(place).scale;
    if s[1] - s[0] > 1e-9 * s[1] {
        return Err("a line takes one number for `scale`; for a flat one give it a `thickness`, or put it in a `group` with that `scale`".into());
    }
    Ok(l.points.iter().map(|p| through(p, place, s[0])).collect())
}

/// A line and, if it isn't the same, its mirror image.
fn lined(points: &[[f64; 5]], closed: bool, facing: Option<D3>, m: Option<&Affine>) -> Shape {
    let mut line = Line::through(points, closed, facing);
    let home = Place::of(&Affine::HOME);
    let Some(m) = m.filter(|m| !is_own_image(points, facing, m)) else {
        return Shape::of(Form::Line(line), vec![home]);
    };
    let image: Vec<[f64; 5]> = points.iter().map(|p| through(p, m, 1.0)).collect();
    let other = Line::through(&image, closed, facing.map(|f| m.dir(f)));
    line.pieces.extend(other.pieces);
    if let (Some(f), Some(o)) = (&mut line.facing, other.facing) {
        f[1] = o[0];
    }
    Shape::of(Form::Line(line), vec![home.clone(), home])
}
