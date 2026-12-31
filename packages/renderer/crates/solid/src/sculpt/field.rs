//! What all edits come to at a point: how far the surface is (below zero inside), which way it faces, and whose it is.
//!
//! An edit changes only what is near it. `Acts::near` finds, for a ball in space, the edits that can matter to where the
//! surface is in there, and the others are then left out without changing one bit of the result. So a block of the mesh
//! depends on a short list of edits, which is also the key it is kept under.

use super::form::{Far, Form, Line, Near};
use super::mask::{Grids, Mask, all};
use crate::noise::{Noise, noise_and_slope};
use std::sync::Arc;
use crate::math::{Affine, Bounds, D2, D3, unit};
use super::quick::{add, back, dot, len, lerp, mul, point, sub};

/// Farther than anything, but still a number to count with.
pub const FAR: f64 = 1e30;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    Add,
    Carve,
    Keep,
}

/// Heights from 0 to 1 over a square from -1 to 1, the first row at the top.
#[derive(Clone, Debug)]
pub struct Picture {
    pub rows: Vec<Vec<f64>>,
    pub soft: f64,
}

/// From the sculpture to a form's own space.
#[derive(Clone, Debug)]
pub struct Place {
    pub to: Affine,
    /// Where its middle is out here.
    middle: D3,
    /// The least and the most that one of its lengths is out here.
    pub scale: D2,
}

impl Place {
    pub fn of(from: &Affine) -> Place {
        let long = [0, 1, 2].map(|i| len(from.column(i)));
        Place { to: from.inverse(), middle: from.at, scale: [long[0].min(long[1]).min(long[2]), long[0].max(long[1]).max(long[2])] }
    }

    fn is_even(&self) -> bool {
        self.scale[1] - self.scale[0] < 1e-9 * self.scale[1]
    }

    /// A distance in there, as one out here.
    fn back(&self, (d, n): Far) -> Far {
        let v = back(&self.to, n);
        let by = if self.is_even() { self.scale[0] } else { len(n) / len(v).max(1e-300) };
        (d * by, mul(v, by))
    }
}

/// One form, or it and its mirror image.
#[derive(Clone, Debug)]
pub struct Shape {
    pub form: Form,
    pub places: Vec<Place>,
    /// Around the form in its own space.
    pub hull: Bounds,
    /// Over how much of it, in its own space, it turns from facing one way to another where it would leap.
    turn: f64,
}

impl Shape {
    pub fn of(form: Form, places: Vec<Place>) -> Shape {
        let hull = form.bounds();
        let turn = match &form {
            Form::Line(l) => l.turn(),
            Form::Ball(_) => 0.0,
            _ => 0.1 * (0..3).map(|k| hull.hi[k] - hull.lo[k]).fold(f64::MAX, f64::min),
        };
        Shape { hull, turn, form, places }
    }
}

impl Shape {
    /// Of one of its sides, as a region.
    pub fn middle(&self, side: usize) -> D3 {
        match &self.form {
            Form::Line(l) => {
                let n = l.pieces.len() / self.places.len();
                l.pieces[side * n + n / 2].ends()[0]
            }
            _ => self.places[side].middle,
        }
    }

    pub fn narrow(&self) -> f64 {
        match &self.form {
            Form::Line(l) => l.pieces.iter().map(|p| p.a[3].min(p.a[3] + p.b[3] + p.c[3])).fold(f64::MAX, f64::min).max(0.2 * l.most_radius()).max(1e-9),
            _ => self.places.iter().map(|p| p.scale[0]).fold(f64::MAX, f64::min),
        }
    }

    pub fn bounds(&self) -> Bounds {
        match &self.form {
            Form::Line(_) => self.form.bounds(),
            f => self.places.iter().fold(Bounds::EMPTY, |mut b, p| {
                b.join(&f.bounds().through(&p.to.inverse()));
                b
            }),
        }
    }

    /// Around all it can change. Two sides reach for each other up to twice as far out.
    pub fn ball(&self) -> (D3, f64) {
        let mut b = self.bounds();
        if self.places.len() > 1 {
            let more = match &self.form {
                Form::Line(l) => l.most_radius(),
                _ => self.places.iter().map(|p| p.scale[1]).fold(0.0, f64::max),
            };
            b.grow(more);
        }
        b.ball()
    }
}

/// Where a change is: `Shape` is a ball for a spot, and a line for a stroke. Beside it, how much of it is the soft edge.
#[derive(Clone, Debug)]
pub struct Region {
    pub shape: Option<Shape>,
    pub soft: f64,
    /// Where in there, by how the surface runs.
    pub masks: Vec<Mask>,
    /// How wide a line says it is where it is widest. It does less where it is narrower, by its `thickness`: its radius
    /// may be more, for triangles to show it.
    most: f64,
}

/// Which way the lumps of a noise are long. All that is the smallest size over their own.
#[derive(Clone, Debug)]
pub enum Grain {
    Even,
    /// Along these axes, each as long as that share. A figure with two sides has them mirrored across an axis.
    Turned([D3; 3], Option<usize>),
    /// Across and along the line it is on.
    Along(D2, Arc<Vec<(D3, f64, f64)>>),
}

impl Grain {
    /// Where to look for the noise, and the axes to turn its slope back with.
    fn at(&self, p: D3, region: &Region, range: (u16, u16)) -> (D3, [D3; 3]) {
        match self {
            Grain::Even => (p, [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]),
            Grain::Turned(axes, flip) => {
                let other = flip.filter(|k| p[*k] < 0.0);
                let mut axes = *axes;
                if let Some(k) = other {
                    axes.iter_mut().for_each(|a| a[k] = -a[k]);
                }
                (axes.map(|a| dot(a, p)), axes)
            }
            Grain::Along([across, along], starts) => {
                let Some(Shape { form: Form::Line(l), .. }) = &region.shape else { unreachable!() };
                let (q, axes) = l.within_grain(&l.nearest(p, range, 0), starts);
                let by = [*across, *across, *along];
                (std::array::from_fn(|k| q[k] * by[k]), std::array::from_fn(|k| mul(axes[k], by[k])))
            }
        }
    }
}

/// A small step of the space, which carries what is in it.
#[derive(Clone, Debug)]
pub enum Warp {
    /// In so many steps, each by the last.
    Pull { by: Vec<D3>, steps: u32 },
    Pinch(f64),
}

#[derive(Clone, Debug)]
pub enum What {
    /// `blend` from a line's start to its end, or the same.
    Form { shape: Shape, mode: Mode, blend: D2 },
    Group { acts: Arc<Vec<Act>>, places: Vec<Place>, mode: Mode, blend: f64 },
    Inflate { at: Region, amount: f64 },
    /// How deep, and whether the bottom is sharp.
    Groove { at: Region, depth: f64, sharp: bool },
    /// A plane it is cut down to, per place.
    Flatten { at: Region, planes: Vec<(D3, f64)>, blend: f64 },
    Smooth { at: Region, amount: f64 },
    Paint { at: Region },
    Noise { at: Region, noise: Noise, grain: Grain, size: f64, amount: f64, seed: u32, octaves: u32, edge: f64 },
    /// With `shares`, each place's of the depth, the highest of them counts; without, they add up.
    Stamp { places: Vec<Place>, shares: Option<Vec<f64>>, picture: Picture, depth: f64, reach: f64 },
    Warp { at: Region, warp: Warp },
}

#[derive(Clone, Debug)]
pub struct Act {
    pub what: What,
    /// One more than its place in the list of parts, or 0.
    pub part: u16,
    /// Of all that is said here.
    pub hash: u128,
    /// The same but for what a group holds.
    pub own: u128,
    /// Which edit it is of, in a list of their names.
    pub edit: u32,
    /// How much finer than the whole the grid must be here, in halves.
    pub level: u8,
    /// A ball around where it does something. None if that is everywhere.
    pub around: Option<(D3, f64)>,
    /// How far from a seam with it a form begins to face the way of the other.
    pub seam: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Val {
    pub d: f64,
    /// Not always of length one.
    pub g: D3,
    /// Which way it faces as a whole, no longer than one, for how wide a blend with it is. Unlike the slope it never
    /// leaps, or the surface of the blend would be torn there: it is without the furrows, and shorter at a seam.
    pub way: D3,
    pub part: u16,
}

impl Val {
    fn start(d: f64) -> Val {
        Val { d, g: [0.0; 3], way: [0.0; 3], part: 0 }
    }

    fn turned(self) -> Val {
        Val { d: -self.d, g: mul(self.g, -1.0), way: mul(self.way, -1.0), ..self }
    }
}

/// An edit that matters in a place.
#[derive(Clone, Debug)]
pub struct Live {
    pub act: u32,
    /// For a line, from which piece to which.
    pub range: (u16, u16),
    pub inner: Option<Box<List>>,
    /// Whether its own surface may be here, and not only what it flows into.
    pub shows: bool,
    /// Whether one after it flows into it here, which asks which way it faces.
    asked: bool,
    /// Of work with masks, between which distances it is worth looking for its place.
    worth: Span,
    /// Of a stamp with `shares`, the places that may be here. None if that isn't known.
    pub picked: Option<Box<[u32]>>,
}

/// For what is always worth it.
const ALL: Span = (-FAR, FAR);

impl List {
    /// How far from the surface of the forms before one that is still worth a look, whatever others do to it by then.
    pub fn worth(&self, acts: &[Act], n: usize) -> f64 {
        let moved = |l: &Live| match &acts[l.act as usize].what {
            What::Inflate { amount, .. } | What::Noise { amount, .. } => amount.abs(),
            What::Groove { depth, .. } => depth.abs(),
            What::Stamp { depth, .. } => 2.0 * depth.abs(),
            What::Smooth { .. } | What::Warp { .. } => FAR,
            _ => 0.0,
        };
        let l = &self.live[n];
        self.live[..n].iter().map(moved).sum::<f64>() + l.worth.1.max(-l.worth.0)
    }
}

impl Live {
    /// Whether the surface can't be here whatever it does. The distance is then as if it did the most: what is said to be
    /// empty is.
    fn passes(&self, v: &mut Val, down: f64, up: f64) -> bool {
        let past = v.d > self.worth.1 || v.d < self.worth.0;
        if past {
            v.d += if v.d > 0.0 { -down } else { up };
        }
        past
    }
}

/// Those that matter, over nothing or, where something hides all that came before, over solid.
#[derive(Clone, Debug)]
pub struct List {
    /// The part it is of then.
    pub solid: Option<u16>,
    pub live: Vec<Live>,
    /// Whether any changes where the ones before it are looked at.
    staged: bool,
    /// How much the value changes for a step, about at most. A blend that turns as it goes adds to it, so nothing that
    /// must hold may rest on this.
    pub steep: f64,
    /// The smallest radius that two surfaces flow into each other with around here.
    pub seam: f64,
    /// How far around a point some of them are looked at.
    pub beyond: f64,
}

impl List {
    /// Without looking what is near, which tests hold the rest against.
    pub fn everything(acts: &[Act]) -> List {
        let live = |(i, a): (usize, &Act)| {
            let inner = if let What::Group { acts, .. } = &a.what { Some(Box::new(List::everything(acts))) } else { None };
            Live { act: i as u32, range: a.what.shape().map_or((0, 1), |s| s.all()), inner, shows: true, asked: true, worth: ALL, picked: None }
        };
        List { solid: None, live: acts.iter().enumerate().map(live).collect(), staged: true, steep: 1.0, seam: FAR, beyond: 0.0 }
    }

    /// Those that can matter within `reach` of a line along an axis, for `near` to choose from.
    pub fn along(acts: &[Act], at: D3, axis: usize, reach: f64) -> List {
        let near = |a: &Act| a.around.is_none_or(|(c, r)| len(std::array::from_fn(|k| if k == axis { 0.0 } else { c[k] - at[k] })) <= r + reach);
        let live = acts.iter().enumerate().filter(|a| near(a.1)).map(|(i, _)| Live { act: i as u32, range: (0, 1), inner: None, shows: true, asked: true, worth: ALL, picked: None });
        List { solid: None, live: live.collect(), staged: true, steep: 1.0, seam: FAR, beyond: 0.0 }
    }
}

impl What {
    /// What it is, or where it works.
    fn shape(&self) -> Option<&Shape> {
        match self {
            What::Form { shape, .. } => Some(shape),
            What::Inflate { at, .. } | What::Groove { at, .. } | What::Flatten { at, .. } | What::Smooth { at, .. } | What::Paint { at } | What::Noise { at, .. } | What::Warp { at, .. } => at.shape.as_ref(),
            What::Group { .. } | What::Stamp { .. } => None,
        }
    }
}

impl Act {
    /// The one part it gives, but for what a group holds.
    fn own_part(&self) -> Option<u16> {
        match &self.what {
            What::Form { shape: Shape { form: Form::Mesh(m), .. }, .. } if self.part == 0 => m.only,
            _ => Some(self.part),
        }
    }

    /// How far outside of the ball around it others can feel that it is there.
    pub fn beyond(&self) -> f64 {
        match &self.what {
            What::Form { blend, .. } => (WIDE * blend[0].max(blend[1])).max(self.seam),
            What::Group { blend, .. } => (WIDE * blend).max(self.seam),
            What::Smooth { amount, .. } => (1.0 + WIDE) * EVENED * amount,
            What::Warp { at, warp } => warp.most(at)[0],
            _ => 0.0,
        }
    }
}

/// How far apart two surfaces are at most that are still joined, by the radius: no less than `rolled` ever is.
const WIDE: f64 = 1.7;

/// The value of the surface can be anything between these, over a ball.
type Span = (f64, f64);

/// Joins two, with a ball of radius `r` rolled along where they meet. Where they run on in one direction it finds no
/// room, so what lies on each other doesn't swell.
///
/// Which way it faces turns within `seam` of where they meet, even if they don't flow into each other.
#[inline]
fn join(a: Val, b: Val, r: f64, seam: f64) -> Val {
    let (lo, hi) = if b.d < a.d { (b, a) } else { (a, b) };
    let gap = hi.d - lo.d;
    let wide = seam.max(WIDE * r);
    if gap >= wide {
        return lo;
    }
    let near = 1.0 - gap / wide;
    let way = lerp(lo.way, hi.way, near * near / 2.0);
    let k = r * rolled(lo.way, hi.way);
    if gap >= k {
        return Val { way, ..lo };
    }
    let h = 1.0 - gap / k;
    Val { d: lo.d - h * h * k / 4.0, g: lerp(lo.g, hi.g, h / 2.0), way, part: lo.part }
}

/// How far apart two surfaces are where a ball of radius 1 touches both, by the angle between them: from 0 to `WIDE`. Those
/// that face each other, such as two legs side by side, have nothing to fill between them. Where they meet at a flat
/// angle the ball would be there over so little of them that the seam stayed a line; there it is a larger one, that
/// touches them about as far from it.
fn rolled(a: D3, b: D3) -> f64 {
    let c = dot(a, b).clamp(-1.0, 1.0);
    let half = (1.0 - c) / 2.0;
    let t = (4.0 * (1.0 - half)).min(1.0);
    let flat = (1.0 - half) * (1.0 - half);
    (1.0 - c) / (1.0 - half + half * half).sqrt() * t * (2.0 - t) + 0.9 * (half * (1.0 - half)).sqrt() * flat * flat
}

/// A slope as a way to face, or none.
fn way(g: D3) -> D3 {
    let l = len(g);
    if l > 1e-12 { mul(g, 1.0 / l) } else { [0.0; 3] }
}

pub(super) fn ease(v: f64) -> (f64, f64) {
    let v = v.clamp(0.0, 1.0);
    (v * v * (3.0 - 2.0 * v), 6.0 * v * (1.0 - v))
}

/// From 0 at the edge to 1 in the middle, with no edge to be seen: how much it bends begins with nothing too.
fn bell(v: f64) -> (f64, f64) {
    let v = v.clamp(0.0, 1.0);
    let w = v * (2.0 - v);
    (w * w * w, 6.0 * w * w * (1.0 - v))
}

/// How far out a point is: 0 in the middle, 1 at the edge, with the slope of that and the way from the middle.
struct Spot {
    out: f64,
    slope: D3,
    away: D3,
    /// Which way a line runs there.
    along: Option<D3>,
    /// How wide a line is there of its widest, and the slope of that.
    full: (f64, D3),
}

impl Region {
    pub fn of(shape: Option<Shape>, soft: f64) -> Region {
        let most = if let Some(Shape { form: Form::Line(l), .. }) = &shape { l.most_full() } else { 1.0 };
        Region { shape, soft, masks: Vec::new(), most }
    }

    fn spot_in(&self, i: usize, p: D3, range: (u16, u16)) -> Spot {
        let shape = self.shape.as_ref().unwrap();
        match &shape.form {
            Form::Line(l) => {
                let sides = shape.places.len();
                // Two sides reach for each other, up to twice as far out.
                let Some(range) = line_range(l, i, sides, range).filter(|r| !l.is_past(p, *r, sides > 1)) else {
                    return Spot { out: 3.0, slope: [0.0; 3], away: [0.0; 3], along: None, full: (0.0, [0.0; 3]) };
                };
                let Near { away, long, radius, widens, along, thickness, thickens, .. } = l.nearest(p, range, 0);
                let radius = radius.max(1e-9);
                let slope = if long > 0.0 { sub(mul(away, 1.0 / (long * radius)), mul(widens, long / (radius * radius))) } else { [0.0; 3] };
                Spot { out: long / radius, slope, away, along: Some(unit(along)), full: (thickness / self.most, mul(thickens, 1.0 / self.most)) }
            }
            _ => {
                let place = &shape.places[i];
                let q = place.to.point(p);
                let out = len(q);
                let m = &place.to.m;
                let slope = if out > 0.0 { std::array::from_fn(|k| (m[0][k] * q[0] + m[1][k] * q[1] + m[2][k] * q[2]) / out) } else { [0.0; 3] };
                Spot { out, slope, away: sub(p, place.middle), along: None, full: (1.0, [0.0; 3]) }
            }
        }
    }

    pub fn with(self, masks: Vec<Mask>) -> Region {
        Region { masks, ..self }
    }

    /// `w` where the masks have it too.
    fn masked(&self, p: D3, (w, dw): (f64, D3), stages: &mut Stages) -> (f64, D3) {
        if self.masks.is_empty() || w == 0.0 {
            return (w, dw);
        }
        let (s, ds) = all(&self.masks, p, &mut stages.1);
        (w * s, add(mul(dw, s), mul(ds, w)))
    }

    /// The share of the change a point gets, and the slope of that. Both sides together, if there are two.
    fn share(&self, p: D3, range: (u16, u16)) -> (f64, D3) {
        let (out, slope) = self.out(p, range);
        self.fall(out, slope)
    }

    fn fall(&self, out: f64, slope: D3) -> (f64, D3) {
        let (w, dw) = bell((1.0 - out) / self.soft);
        (w, mul(slope, -dw / self.soft))
    }

    fn out(&self, p: D3, range: (u16, u16)) -> (f64, D3) {
        let (out, slope, _) = self.tapered(p, range);
        (out, slope)
    }

    /// With how much of the change a line has there, by how wide it is.
    fn tapered(&self, p: D3, range: (u16, u16)) -> (f64, D3, (f64, D3)) {
        let Some(shape) = &self.shape else { return (0.0, [0.0; 3], (1.0, [0.0; 3])) };
        let a = self.spot_in(0, p, range);
        if shape.places.len() < 2 {
            return (a.out, a.slope, a.full);
        }
        let b = self.spot_in(1, p, range);
        let full = if b.out < a.out { b.full } else { a.full };
        let val = |s: Spot| Val { d: s.out, g: s.slope, way: way(s.slope), part: 0 };
        let both = join(val(a), val(b), 0.4, 0.0);
        (both.d, both.g, full)
    }

    /// How wide its soft edge is, where it is narrowest.
    fn edge(&self) -> f64 {
        self.masks.iter().map(Mask::edge).fold(self.shape.as_ref().map_or(FAR, |s| self.soft * s.narrow()), f64::min)
    }

    /// The same for a change that is less where a line is narrower.
    fn wide_edge(&self) -> f64 {
        match &self.shape {
            Some(Shape { form: Form::Line(l), .. }) if self.masks.is_empty() => self.soft * l.most_radius().max(1e-9),
            _ => self.edge(),
        }
    }

    /// Whether it does anything within `reach` of a point, and which pieces of its line. Two sides reach for each other
    /// up to twice as far out.
    fn near(&self, p: D3, reach: f64) -> Option<(u16, u16)> {
        let Some(shape) = &self.shape else { return Some((0, 1)) };
        let twice = shape.places.len() > 1;
        match &shape.form {
            Form::Line(l) => l.within(p, l.all(), reach + if twice { l.most_radius() } else { 0.0 }).map(|w| (w.0, w.1)),
            _ => shape.places.iter().any(|s| len(s.to.point(p)) * s.scale[0] < reach + s.scale[0] * if twice { 2.0 } else { 1.0 }).then_some((0, 1)),
        }
    }
}

/// A line and its mirror image are one list, half and half. None where all of that half is far.
fn line_range(l: &Line, side: usize, sides: usize, (from, to): (u16, u16)) -> Option<(u16, u16)> {
    let n = (l.pieces.len() / sides) as u16;
    let (f, t) = (from.max(side as u16 * n), to.min((side as u16 + 1) * n));
    (f < t).then_some((f, t))
}

impl Shape {
    /// All pieces of its line, or its places.
    fn all(&self) -> (u16, u16) {
        if let Form::Line(l) = &self.form { l.all() } else { (0, self.places.len() as u16) }
    }

    /// Whether it is surely farther than that, as far as a glance tells.
    #[inline]
    fn is_beyond(&self, p: D3, range: (u16, u16), far: f64) -> bool {
        let r = match &self.form {
            Form::Line(l) => return l.is_beyond(p, range, far),
            Form::Ball(r) => r,
            _ => {
                let Bounds { lo, hi } = self.hull;
                return self.places[range.0 as usize..range.1 as usize].iter().all(|s| {
                    let q = point(&s.to, p);
                    let out = |k: usize| (lo[k] - q[k]).max(q[k] - hi[k]).max(0.0);
                    len([out(0), out(1), out(2)]) * s.scale[0] * (1.0 - 1e-9) > far
                });
            }
        };
        self.places[range.0 as usize..range.1 as usize].iter().all(|s| {
            let q = point(&s.to, p);
            let least = r[0].min(r[1]).min(r[2]);
            let u = [q[0] / r[0], q[1] / r[1], q[2] / r[2]];
            // Twice as far out as a hair, for what is rounded.
            let out = ((dot(u, u).sqrt() - 1.0) * least).max(len(q) - r[0].max(r[1]).max(r[2]));
            out * s.scale[0] * (1.0 - 1e-9) > far
        })
    }

    /// And how wide its blend is there. None if a glance tells that it is farther than `far`. `other` is how far what it
    /// flows into is.
    pub fn far(&self, p: D3, range: (u16, u16), blend: D2, [more, seam, sides]: D3, far: f64, other: f64) -> Option<(Val, f64)> {
        if far < FAR && self.is_beyond(p, range, far) {
            return None;
        }
        // Which way it faces is more work than how far it is, so only where that matters.
        let twice = self.places.len() > 1;
        let of_line = matches!(self.form, Form::Line(_));
        let faces = |d: f64, k: f64| twice && k.max(sides) > 0.0 || d < far && (seam > 0.0 && d < other || (d - other).abs() < seam.max(WIDE * k));
        let one = |i: usize| {
            let mut faced = None;
            let mut part = 0;
            let ((d, g), k) = match &self.form {
                Form::Line(l) => match line_range(l, i, self.places.len(), range) {
                    None => ((FAR, [0.0; 3]), blend[0].min(blend[1])),
                    Some(r) => {
                        let near = l.nearest(p, r, i);
                        let one = l.pieces.len() as f64 / self.places.len() as f64;
                        let along = (((near.at.0 as f64 + near.at.1) - i as f64 * one) / one).clamp(0.0, 1.0);
                        let (far, k) = (l.far(&near, i), blend[0] + (blend[1] - blend[0]) * along);
                        faced = (self.turn > 0.0 && faces(far.0, k + more)).then(|| l.faces(p, r, &near, far, i, self.turn));
                        (far, k)
                    }
                },
                form => {
                    let place = &self.places[i];
                    let (q, soft) = (point(&place.to, p), more / place.scale[0]);
                    let (at, outline) = form.ringed(q, soft);
                    let far = place.back(at);
                    part = if matches!(form, Form::Mesh(_)) { outline.0 as u16 } else { 0 };
                    faced = (self.turn > 0.0 && faces(far.0, blend[0] + more)).then(|| {
                        let n = form.faces(q, soft, self.turn, at.1, outline);
                        mul(way(back(&place.to, n)), len(n).min(1.0))
                    });
                    (far, blend[0])
                }
            };
            // Only one that is stretched has a slope that isn't one long.
            let own = || if of_line || self.places[i].is_even() { g } else { way(g) };
            (Val { d, g, way: faced.unwrap_or_else(own), part }, k + more)
        };
        let (first, last) = if of_line { (0, self.places.len()) } else { (range.0 as usize, range.1 as usize) };
        let a = one(first);
        if last - first < 2 {
            return Some(a);
        }
        let b = one(1);
        let k = if a.0.d < b.0.d { a.1 } else { b.1 };
        Some((join(a.0, b.0, k, sides), k))
    }

    /// Its span over a ball, and the pieces that matter below `most`.
    fn span(&self, c: D3, r: f64, blend: f64, [more, seam]: D2, most: f64) -> (Span, (u16, u16)) {
        let reach = seam.max(WIDE * blend) + self.turn;
        if let Form::Line(l) = &self.form {
            let Some((from, to, least)) = l.within(c, l.all(), most + r + reach) else { return ((FAR, FAR), (0, 1)) };
            let swell = if self.places.len() > 1 { blend / 2.0 } else { 0.0 };
            return ((least - r - swell, l.most(c, (from, to)) + r), (from, to));
        }
        let mut out = (FAR, FAR);
        let mut range = (u16::MAX, 0);
        for (i, s) in self.places.iter().enumerate() {
            let d = self.form.far(s.to.point(c)).0;
            let ball = r / s.scale[0];
            // The most and the least it can be out here, by which way the form is stretched.
            let (lo, hi) = (d - ball, d + ball + 0.75 * more / s.scale[0]);
            let lo = lo * if lo > 0.0 { s.scale[0] } else { s.scale[1] };
            let hi = hi * if hi > 0.0 { s.scale[1] } else { s.scale[0] };
            if lo < most + reach {
                range = (range.0.min(i as u16), i as u16 + 1);
                out = (out.0.min(lo), out.1.min(hi));
            }
        }
        if range.1 == 0 {
            return ((FAR, FAR), (0, 1));
        }
        (if range.1 - range.0 > 1 { (out.0 - blend / 2.0, out.1) } else { out }, range)
    }
}

struct Stage {
    p: D3,
    /// How a step around it moves in the space before.
    turn: [D3; 3],
}

/// How far around a point `Smooth` looks, by its amount: lumps as long as that are gone, and those twice as long half
/// gone.
const EVENED: f64 = 0.6;
/// The corners of an icosahedron, which tell all that turns up to five times around, and of an octahedron.
const AROUND: [D3; 12] = {
    const A: f64 = 0.5257311121191336;
    const B: f64 = 0.8506508083520399;
    [[A, B, 0.0], [-A, B, 0.0], [A, -B, 0.0], [-A, -B, 0.0], [0.0, A, B], [0.0, -A, B], [0.0, A, -B], [0.0, -A, -B], [B, 0.0, A], [B, 0.0, -A], [-B, 0.0, A], [-B, 0.0, -A]]
};
const BESIDE: [D3; 6] = [[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0], [0.0, 0.0, -1.0]];
/// The share of the middle, beside theirs.
const MIDDLE: f64 = 1.0 / 7.0;

/// How often a smoothing inside of `deep` others looks at what is before it.
pub fn looks(deep: u32) -> u64 {
    [1 + AROUND.len() as u64, 1 + BESIDE.len() as u64, 1][deep.min(2) as usize]
}

/// Scratch for `at`, so that nothing is allocated for a point, and what masks have measured.
#[derive(Default)]
pub struct Stages(Vec<Stage>, pub Grids);

impl Warp {
    /// Where what is at `p` came from, and how that turns.
    fn before(&self, at: &Region, p: D3, range: (u16, u16)) -> (D3, [D3; 3]) {
        let mut q = p;
        let mut turn = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let sides = at.shape.as_ref().map_or(1, |s| s.places.len());
        let (steps, sides) = (if let Warp::Pull { steps, .. } = self { *steps } else { 1 }, sides);
        for j in (0..steps).rev() {
            // What each side gives, and how much of it.
            let mut spots: [Option<(Spot, D3, [D3; 3])>; 2] = [None, None];
            for (i, spot) in spots.iter_mut().enumerate().take(sides) {
                *spot = Some(match self {
                    Warp::Pull { by, .. } => {
                        let along = mul(by[i], (j as f64 + 0.5) / steps as f64);
                        (at.spot_in(i, sub(q, along), range), mul(by[i], -1.0 / steps as f64), [[0.0; 3]; 3])
                    }
                    Warp::Pinch(amount) => {
                        let s = at.spot_in(i, q, range);
                        let k = amount / (1.0 - amount).max(0.1);
                        let t = s.along.unwrap_or([0.0; 3]);
                        let turn = std::array::from_fn(|a| std::array::from_fn(|b| k * ((a == b) as u8 as f64 - t[a] * t[b])));
                        let away = mul(s.away, k);
                        (s, away, turn)
                    }
                });
            }
            let one = |s: &(Spot, D3, [D3; 3])| (at.fall(s.0.out, s.0.slope), s.1, s.2);
            let (mv, own) = match spots {
                [Some(a), None] => {
                    let ((w, dw), by, own) = one(&a);
                    (mul(by, w), std::array::from_fn(|i| std::array::from_fn(|k| by[i] * dw[k] + own[i][k] * w)))
                }
                [Some(a), Some(b)] => {
                    // The share as both have it together, and the way as the two pull at it.
                    let val = |s: &Spot| Val { d: s.out, g: s.slope, way: way(s.slope), part: 0 };
                    let both = join(val(&a.0), val(&b.0), 0.4, 0.0);
                    let (w, dw) = at.fall(both.d, both.g);
                    let (((wa, da), ba, oa), ((wb, db), bb, ob)) = (one(&a), one(&b));
                    let sum = (wa + wb).max(1e-12);
                    let by = mul(add(mul(ba, wa), mul(bb, wb)), 1.0 / sum);
                    let turn = std::array::from_fn(|i| {
                        std::array::from_fn(|k| by[i] * dw[k] + w * ((ba[i] - by[i]) * da[k] + (bb[i] - by[i]) * db[k] + oa[i][k] * wa + ob[i][k] * wb) / sum)
                    });
                    (mul(by, w), turn)
                }
                _ => break,
            };
            let own: [D3; 3] = own;
            let here: [D3; 3] = std::array::from_fn(|i| std::array::from_fn(|k| (i == k) as u8 as f64 + own[i][k]));
            // What came before this step sees this one first.
            turn = std::array::from_fn(|i| std::array::from_fn(|k| here[i][0] * turn[0][k] + here[i][1] * turn[1][k] + here[i][2] * turn[2][k]));
            q = add(q, mv);
        }
        (q, turn)
    }

    /// How far it carries anything at most, and how much longer it makes a step.
    pub fn most(&self, at: &Region) -> D2 {
        const STEEPEST: f64 = 1.72;
        let shape = at.shape.as_ref().unwrap();
        let narrow = shape.narrow();
        let wide = match &shape.form {
            Form::Line(l) => l.pieces.iter().map(|p| p.most).fold(0.0, f64::max),
            _ => shape.places.iter().map(|p| p.scale[1]).fold(0.0, f64::max),
        };
        match self {
            Warp::Pull { by, steps } => {
                let far = len(by[0]);
                let one = 1.0 + 2.0 * far / *steps as f64 * STEEPEST / (at.soft * narrow);
                [far, (0..*steps).fold(1.0, |a: f64, _| (a * one).min(1e6))]
            }
            Warp::Pinch(amount) => {
                let k = amount.abs() / (1.0 - amount).max(0.1);
                [wide * k, 1.0 + 2.0 * k * (1.0 + STEEPEST / at.soft * wide / narrow)]
            }
        }
    }
}

impl Picture {
    fn height(&self, u: f64, v: f64) -> f64 {
        let (h, w) = (self.rows.len() as f64, self.rows[0].len() as f64);
        // Each number is the middle of a square, and three by three of them are mixed, so it has no steps.
        let at = |x: f64, n: f64| {
            let x = (x + 1.0) / 2.0 * n - 0.5;
            let i = (x + 0.5).floor();
            let t = x - i;
            (i as i64, [0.5 * (0.5 - t) * (0.5 - t), 0.75 - t * t, 0.5 * (0.5 + t) * (0.5 + t)])
        };
        let ((i, a), (j, b)) = (at(u, w), at(-v, h));
        let mut sum = 0.0;
        for (y, b) in b.iter().enumerate() {
            let row = &self.rows[(j + y as i64 - 1).clamp(0, h as i64 - 1) as usize];
            for (x, a) in a.iter().enumerate() {
                sum += a * b * row[(i + x as i64 - 1).clamp(0, w as i64 - 1) as usize];
            }
        }
        let edge = |v: f64| if self.soft > 0.0 { ease((1.0 - v.abs()) / self.soft).0 } else { (v.abs() < 1.0) as u8 as f64 };
        sum * edge(u) * edge(v)
    }
}

/// A change of how far the surface is, by a height that has a slope.
fn raise(v: &mut Val, by: f64, slope: D3) {
    v.d -= by;
    v.g = sub(v.g, slope);
}

pub struct Acts<'a>(pub &'a [Act]);

impl Acts<'_> {
    pub fn at(&self, list: &List, p: D3, stages: &mut Stages) -> Val {
        self.upto(list, list.live.len(), p, (0.0, 0), stages)
    }

    /// Those that smooth right after each other are as one, whether all of them are near or not. The first of those
    /// around `one`, and how far they look.
    fn run(&self, one: usize) -> (usize, f64) {
        let amount = |a: &Act| if let What::Smooth { amount, .. } = &a.what { Some(EVENED * amount) } else { None };
        let first = self.0[..one].iter().rposition(|a| amount(a).is_none()).map_or(0, |i| i + 1);
        let sum: f64 = self.0[first..].iter().map_while(amount).map(|v| v * v).sum();
        (first, sum.sqrt())
    }

    /// What the edits before the smoothing at `last` come to, evened out over what is around `p`.
    fn evened(&self, list: &List, last: usize, p: D3, (more, deep): (f64, u32), stages: &mut Stages) -> (usize, Option<Val>) {
        let (first, most) = self.run(list.live[last].act as usize);
        let (mut n, mut sum, mut slope) = (last + 1, 0.0, [0.0; 3]);
        while n > 0
            && list.live[n - 1].act as usize >= first
            && let What::Smooth { at, amount } = &self.0[list.live[n - 1].act as usize].what
        {
            n -= 1;
            let (w, dw) = at.masked(p, at.share(p, list.live[n].range), stages);
            let k = EVENED * amount;
            sum += k * w * k * w;
            slope = add(slope, mul(dw, k * k * w));
        }
        if sum <= 0.0 {
            return (n, None);
        }
        let far = sum.sqrt();
        let inner = (more + far, deep + 1);
        let v = self.upto(list, n, p, inner, stages);
        // Away from the surface it fades, and what is asked of the edits before it ends there.
        let out = v.d.abs() / most;
        if looks(deep) == 1 || out >= 2.0 {
            return (n, Some(v));
        }
        let (fade, dfade) = ease((2.0 - out) / 0.75);
        let own = far * fade;
        let slope = add(mul(slope, fade / far), mul(v.g, -far * dfade / 0.75 / most * v.d.signum()));
        let around: &[D3] = if deep == 0 { &AROUND } else { &BESIDE };
        let share = (1.0 - MIDDLE) / around.len() as f64;
        let mut all = Val { d: v.d * MIDDLE, g: mul(v.g, MIDDLE), way: mul(v.way, MIDDLE), part: v.part };
        for o in around {
            let v = self.upto(list, n, add(p, mul(*o, own)), inner, stages);
            all.d += share * v.d.clamp(-4.0 * most, 4.0 * most);
            if v.d.abs() < 4.0 * most {
                all.way = add(all.way, mul(v.way, share));
                all.g = add(all.g, mul(add(v.g, mul(slope, dot(v.g, *o))), share));
            }
        }
        (n, Some(all))
    }

    /// Of the first `count` edits. `more` widens their blends, and is how long lumps of noise must be; `deep` is how many
    /// smoothings this is looked at from.
    fn upto(&self, list: &List, count: usize, p: D3, (more, deep): (f64, u32), stages: &mut Stages) -> Val {
        let mut v = Val { part: list.solid.unwrap_or(0), ..Val::start(if list.solid.is_some() { -FAR } else { FAR }) };
        let mut p = p;
        let base = stages.0.len();
        let mut from = 0;
        if list.staged {
            // The last change of the space comes first, as the one before it sees what that one left.
            let mut n = count;
            while n > 0 {
                n -= 1;
                let l = &list.live[n];
                match &self.0[l.act as usize].what {
                    What::Warp { at, warp } => {
                        let (q, turn) = warp.before(at, p, l.range);
                        stages.0.push(Stage { p, turn });
                        p = q;
                    }
                    What::Smooth { .. } => {
                        let (before, all) = self.evened(list, n, p, (more, deep), stages);
                        if let Some(all) = all {
                            (v, from) = (all, n + 1);
                            break;
                        }
                        n = before;
                    }
                    _ => {}
                }
            }
        }
        for l in &list.live[from..count] {
            let act = &self.0[l.act as usize];
            let seam = if l.asked { act.seam } else { 0.0 };
            // How its two sides meet matters to its own blend too.
            let sides = |k: f64| if l.asked || k > 0.0 { act.seam } else { 0.0 };
            match &act.what {
                What::Form { shape, mode, blend } => {
                    // What is too far out to change anything isn't worth its exact distance.
                    let far = if *mode == Mode::Add { (v.d + (WIDE * (blend[0].max(blend[1]) + more)).max(seam)).max(0.0) } else { FAR };
                    let Some((mut b, k)) = shape.far(p, l.range, *blend, [more, seam, sides(blend[0].max(blend[1]) + more)], far, if *mode == Mode::Carve { -v.d } else { v.d }) else { continue };
                    b.part = if act.part == 0 { b.part } else { act.part };
                    v = combined(v, b, *mode, k, seam);
                }
                What::Group { acts, places, mode, blend } => {
                    let inner = l.inner.as_ref().unwrap();
                    let mut one = |s: &Place| {
                        let b = Acts(acts).upto(inner, inner.live.len(), point(&s.to, p), (more / s.scale[0], deep), stages);
                        let (d, g) = if b.d.abs() < FAR { s.back((b.d, b.g)) } else { (b.d, b.g) };
                        let way = mul(way(back(&s.to, b.way)), len(b.way));
                        Val { d, g, way, part: if b.part == 0 { act.part } else { b.part } }
                    };
                    let mut b = one(&places[0]);
                    if let Some(s) = places.get(1) {
                        b = join(b, one(s), blend + more, sides(blend + more));
                    }
                    v = combined(v, b, *mode, blend + more, seam);
                }
                What::Inflate { at, amount } => {
                    if !at.masks.is_empty() && l.passes(&mut v, amount.max(0.0), (-amount).max(0.0)) {
                        continue;
                    }
                    let (out, slope, (full, more)) = at.tapered(p, l.range);
                    let (w, dw) = at.masked(p, at.fall(out, slope), stages);
                    raise(&mut v, amount * w * full, add(mul(dw, amount * full), mul(more, amount * w)));
                }
                What::Groove { at, depth, sharp } => {
                    let (out, slope, (full, more)) = at.tapered(p, l.range);
                    let (w, dw) = if *sharp { groove(out) } else { let e = bell(1.0 - out); (e.0, -e.1) };
                    raise(&mut v, -depth * w * full, add(mul(slope, -depth * dw * full), mul(more, -depth * w)));
                }
                What::Flatten { at, planes, blend } => {
                    let shape = at.shape.as_ref().unwrap();
                    for (i, (normal, off)) in planes.iter().enumerate() {
                        let s = at.spot_in(i, p, l.range);
                        let t = (s.out - 1.0 + at.soft) / at.soft;
                        if t >= 1.0 {
                            continue;
                        }
                        // The plane curves up and away towards the edge.
                        let t = t.max(0.0);
                        let size = match &shape.form {
                            Form::Line(_) => len(s.away) / s.out.max(1e-9),
                            _ => shape.places[i].scale[1],
                        };
                        let (up, dup) = (size * t * t / (1.0 - t), size * t * (2.0 - t) / ((1.0 - t) * (1.0 - t)) / at.soft);
                        let g = sub(*normal, mul(s.slope, dup));
                        let cut = Val { d: dot(*normal, p) - off - up, g, way: way(g), part: act.part };
                        v = combined(v, cut.turned(), Mode::Carve, *blend, 0.0);
                    }
                }
                What::Noise { at, noise, grain, size, amount, seed, octaves, edge } => {
                    if !at.masks.is_empty() && l.passes(&mut v, amount.abs(), amount.abs()) {
                        continue;
                    }
                    // Far from the surface it is work for nothing.
                    let (w, dw) = if v.d.abs() < amount.abs() + 2.0 * edge { at.masked(p, at.share(p, l.range), stages) } else { (0.0, [0.0; 3]) };
                    // What a smoothing has no room for is left out, as it can't tell so little from the few places it looks at.
                    let calm = if more > 0.0 { ease(size / more - 0.5).0 } else { 1.0 };
                    let amount = amount * calm;
                    if w * calm > 0.0 {
                        let (q, axes) = grain.at(p, at, l.range);
                        let (n, dn) = noise_and_slope(*noise, q, *size, *seed, *octaves, edge.max(more));
                        let dn = std::array::from_fn(|k| axes[0][k] * dn[0] + axes[1][k] * dn[1] + axes[2][k] * dn[2]);
                        raise(&mut v, amount * n * w, add(mul(dn, amount * w), mul(dw, amount * n)));
                    }
                }
                What::Stamp { places, shares, picture, depth, reach } => {
                    // Not the other side of a thin thing.
                    let near = |z: f64| ease(2.0 - 2.0 * z.abs() / reach).0;
                    let of = |q: D3| if q[0].abs() < 1.0 && q[1].abs() < 1.0 { picture.height(q[0], q[1]) * near(q[2]) } else { 0.0 };
                    let highest = shares.as_ref().map(|shares| {
                        let mut best = (0.0, 0);
                        let mut look = |i: usize| {
                            let h = shares[i] * of(places[i].to.point(p));
                            best = if h > best.0 { (h, i) } else { best };
                        };
                        match &l.picked {
                            Some(picked) => picked.iter().for_each(|i| look(*i as usize)),
                            None => (0..places.len()).for_each(look),
                        }
                        (if best.0 > 0.0 { best.1..best.1 + 1 } else { 0..0 }, depth * shares[best.1])
                    });
                    let (range, depth) = highest.unwrap_or((0..places.len(), *depth));
                    for s in &places[range] {
                        let q = s.to.point(p);
                        let h = of(q);
                        let slope: D3 = std::array::from_fn(|i| {
                            let e = if i == 2 { 1e-3 * reach } else { 1e-3 };
                            let by = |e: f64| of(std::array::from_fn(|k| if i == k { q[k] + e } else { q[k] }));
                            (by(e) - by(-e)) / (2.0 * e)
                        });
                        let m = &s.to.m;
                        raise(&mut v, depth * h, std::array::from_fn(|k| depth * (m[0][k] * slope[0] + m[1][k] * slope[1] + m[2][k] * slope[2])));
                        if act.part > 0 && h > 0.5 {
                            v.part = act.part;
                        }
                    }
                }
                What::Paint { at } => {
                    let (out, _) = at.out(p, l.range);
                    // Where the soft edge is halfway.
                    let edge = out - (1.0 - at.soft / 2.0);
                    let here = edge < 0.0 && (at.masks.is_empty() || !l.passes(&mut v, 0.0, 0.0) && at.masked(p, (1.0, [0.0; 3]), stages).0 > 0.5);
                    v.part = if here { act.part } else { v.part };
                }
                What::Warp { .. } => {
                    let Stage { p: before, turn: t } = stages.0.pop().unwrap();
                    p = before;
                    let turned = |g: D3| -> D3 { std::array::from_fn(|k| t[0][k] * g[0] + t[1][k] * g[1] + t[2][k] * g[2]) };
                    // One that does nothing here must not change a bit.
                    let to = turned(v.way);
                    v.way = if to == v.way { to } else { mul(way(to), len(v.way)) };
                    v.g = turned(v.g);
                }
                What::Smooth { .. } => {}
            }
        }
        debug_assert_eq!(stages.0.len(), base);
        v
    }

    /// The edits that matter to where the surface is within `r` of `c`, out of `among` if that is known, and between what
    /// the value is there. The value is asked for between `-need.0` and `need.1` only.
    pub fn near(&self, among: Option<&List>, c: D3, r: f64, need: D2, cost: &mut u64) -> (List, Span) {
        self.smoothed(among, c, r, need, (0.0, false), cost)
    }

    /// With blends that much wider.
    fn smoothed(&self, among: Option<&List>, c: D3, r: f64, need: D2, (more, asked): (f64, bool), cost: &mut u64) -> (List, Span) {
        let mut out = List { solid: among.and_then(|l| l.solid), live: Vec::new(), staged: false, steep: 1.0, seam: FAR, beyond: 0.0 };
        let (middle, first) = (c, r);
        let ([mut low, mut high], mut c, mut r, mut more, mut asked) = (need, c, r * (1.0 + 1e-9) + 1e-12, more, asked);
        // The steepest form, what is raised on it, and how the space is stretched.
        let mut steep = [1.0f64, 0.0, 1.0];
        // What each does to the span: takes the lower or the higher one with another, or moves it.
        let mut does: Vec<(Does, Span)> = Vec::new();
        let count = among.map_or(self.0.len(), |l| l.live.len());
        for n in (0..count).rev() {
            let before = among.map(|l| &l.live[n]);
            let i = before.map_or(n, |l| l.act as usize);
            let act = &self.0[i];
            *cost += 1;
            let between = more + match &act.what {
                What::Form { blend, .. } => blend[0].max(blend[1]),
                What::Group { blend, .. } => *blend,
                _ => 0.0,
            };
            // The first has nothing to flow into but its own mirror image.
            let k = if n == 0 { more } else { between };
            let seam = if asked { act.seam } else { 0.0 };
            let wide = seam.max(WIDE * k);
            let sides = if asked || between > 0.0 { act.seam } else { 0.0 };
            let reach = match &act.what {
                What::Form { mode, .. } | What::Group { mode, .. } => match mode {
                    Mode::Add => high + wide,
                    Mode::Carve => low + wide,
                    Mode::Keep => FAR,
                },
                _ => 0.0,
            };
            if act.around.is_some_and(|(at, far)| len(sub(at, c)) > far + r + reach) {
                continue;
            }
            // Lines are gone through piece by piece.
            *cost += 20 + 3 * act.what.shape().map_or(0, |s| s.all().1 as u64);
            let ball = r;
            let mut keep = |range, inner: Option<Box<List>>, act: (Does, Span), worth: Span| {
                let own = match &self.0[i].what {
                    What::Form { shape, .. } => (shape.places[0].scale[1] / shape.places[0].scale[0]) * if matches!(&shape.form, Form::Line(l) if l.facing.is_some()) { 1.5 } else { 1.0 },
                    What::Group { places, .. } => (places[0].scale[1] / places[0].scale[0]) * inner.as_ref().map_or(1.0, |i: &Box<List>| i.steep),
                    _ => 1.0,
                };
                let raised = match &self.0[i].what {
                    What::Inflate { at, amount } => 2.0 * amount.abs() / at.wide_edge(),
                    What::Groove { at, depth, .. } => 2.0 * depth.abs() / at.wide_edge(),
                    What::Noise { at, size, amount, .. } => 4.0 * amount.abs() / size + 2.0 * amount.abs() / at.edge(),
                    What::Stamp { .. } => 1.0,
                    What::Flatten { .. } => 0.2,
                    _ => 0.0,
                };
                let warped = if let What::Warp { at, warp } = &self.0[i].what { warp.most(at)[1] } else { 1.0 };
                steep = [steep[0].max(own + if between > 0.0 { 0.2 } else { 0.0 }), steep[1] + raised, steep[2] * warped];
                let shows = matches!(act.0, Does::Move) || act.1.0.max(-act.1.1) <= ball;
                out.live.push(Live { act: i as u32, range, inner, shows, asked, worth, picked: None });
                does.push(act);
            };
            match &act.what {
                What::Form { mode, .. } | What::Group { mode, .. } => {
                    let carved = *mode == Mode::Carve;
                    // What the form itself is asked for.
                    let need = if carved { [high, low + wide] } else { [low + if *mode == Mode::Keep { wide } else { 0.0 }, high + if *mode == Mode::Add { wide } else { 0.0 }] };
                    let (span, range, inner) = match &act.what {
                        What::Form { shape, .. } => {
                            let (span, range) = shape.span(c, r, between, [more, sides], need[1]);
                            (span, range, None)
                        }
                        What::Group { acts, places, .. } => {
                            // Both sides look at one list, so the ball holds both.
                            let (mut at, mut far) = (places[0].to.point(c), r / places[0].scale[0]);
                            if let Some(s) = places.get(1) {
                                let other = s.to.point(c);
                                far += len(sub(other, at)) / 2.0;
                                at = lerp(at, other, 0.5);
                            }
                            let [least, most] = places[0].scale;
                            let twice = if places.len() > 1 { sides.max(WIDE * between) } else { 0.0 };
                            let need = [need[0], need[1] + twice].map(|v| v * (1.0 + 1e-9) / least);
                            let (list, span) = Acts(acts).smoothed(before.and_then(|b| b.inner.as_deref()), at, far, need, (more / least, asked || k > 0.0 || places.len() > 1 && between > 0.0), cost);
                            let out = |v: f64, up: bool| v * if (v > 0.0) == up { most } else { least };
                            let lo = out(span.0, false);
                            ((if places.len() > 1 { lower(lo, lo, between) } else { lo }, out(span.1, true)), (0, 1), Some(Box::new(list)))
                        }
                        _ => unreachable!(),
                    };
                    // For what is rounded on the way. A group has it in what it is asked.
                    let slack = if inner.is_some() { 0.0 } else { 1e-9 * (r + len(c)) };
                    let (lo, hi) = (span.0 - slack, span.1 + slack);
                    match mode {
                        Mode::Add if lo >= high + wide => continue,
                        Mode::Add if hi <= -low => {
                            out.solid = match (&act.what, &inner) {
                                (What::Group { acts, .. }, Some(inner)) => only_part(acts, inner).map(|p| if p == 0 { act.part } else { p }),
                                _ => act.own_part(),
                            };
                            if out.solid.is_none() {
                                keep(range, inner, (Does::Add(0.0), (lo, hi)), ALL);
                            }
                            break;
                        }
                        Mode::Carve if lo >= low + wide => continue,
                        Mode::Carve if hi <= -high => {
                            out.solid = None;
                            break;
                        }
                        Mode::Keep if hi <= -low - wide => continue,
                        Mode::Keep if lo >= high => {
                            out.solid = None;
                            break;
                        }
                        // What came before matters up to where this one hides it.
                        Mode::Add => {
                            high = high.min(hi.max(0.0)) + wide;
                            keep(range, inner, (Does::Add(k), (lo, hi)), ALL);
                        }
                        Mode::Carve => {
                            low = low.min(hi.max(0.0)) + wide;
                            keep(range, inner, (Does::Cut(k), (-hi, -lo)), ALL);
                        }
                        Mode::Keep => {
                            low = low.min((-lo).max(0.0)) + wide;
                            keep(range, inner, (Does::Cut(k), (lo, hi)), ALL);
                        }
                    }
                    asked |= k > 0.0;
                }
                What::Inflate { at, .. } | What::Groove { at, .. } | What::Noise { at, .. } => {
                    let Some(range) = at.near(c, r) else { continue };
                    let (down, up) = match &act.what {
                        What::Inflate { amount, .. } => (amount.max(0.0), (-amount).max(0.0)),
                        What::Groove { depth, .. } => ((-depth).max(0.0), depth.max(0.0)),
                        What::Noise { amount, .. } => (amount.abs(), amount.abs()),
                        _ => unreachable!(),
                    };
                    (low, high) = (low + up, high + down);
                    keep(range, None, (Does::Move, (-down, up)), (-low, high));
                }
                What::Stamp { depth, places, shares, reach, .. } => {
                    let touches = |s: &Place| {
                        let q = s.to.point(c);
                        let far = r / s.scale[0];
                        q[0].abs() < 1.0 + far && q[1].abs() < 1.0 + far && q[2].abs() < reach + far
                    };
                    let mut picked = None;
                    let most = if shares.is_some() {
                        let here: Box<[u32]> = match before.and_then(|b| b.picked.as_deref()) {
                            Some(among) => among.iter().copied().filter(|i| touches(&places[*i as usize])).collect(),
                            None => (0..places.len() as u32).filter(|i| touches(&places[*i as usize])).collect(),
                        };
                        *cost += before.and_then(|b| b.picked.as_ref()).map_or(places.len(), |p| p.len()) as u64;
                        if here.is_empty() {
                            continue;
                        }
                        picked = Some(here);
                        1.0
                    } else if places.iter().any(touches) {
                        2.0
                    } else {
                        continue;
                    };
                    let (down, up) = (most * depth.max(0.0), most * (-depth).max(0.0));
                    (low, high) = (low + up, high + down);
                    keep((0, 1), None, (Does::Move, (-down, up)), ALL);
                    out.live.last_mut().unwrap().picked = picked;
                }
                What::Flatten { at, blend, planes } => {
                    let Some(range) = at.near(c, r) else { continue };
                    if planes.iter().all(|(n, off)| dot(*n, c) - off + r <= -low - WIDE * blend) {
                        continue;
                    }
                    low += WIDE * planes.len() as f64 * blend;
                    keep(range, None, (Does::Cut(0.0), (-FAR, FAR)), ALL);
                    asked = true;
                }
                What::Paint { at } => {
                    let Some(range) = at.near(c, r) else { continue };
                    keep(range, None, (Does::Move, (0.0, 0.0)), (-low, high));
                }
                What::Smooth { at, amount } => {
                    let Some(range) = at.near(c, r) else { continue };
                    // It asks for so much of what is before it, wherever it is asked itself.
                    let most = 4.0 * self.run(i).1;
                    (low, high) = (low.max(most), high.max(most));
                    more += EVENED * amount;
                    r += EVENED * amount * (1.0 + 1e-9);
                    out.staged = true;
                    keep(range, None, (Does::Move, (0.0, 0.0)), ALL);
                    asked = true;
                }
                What::Warp { at, warp } => {
                    let [far, longer] = warp.most(at);
                    let Some(range) = at.near(c, r + far) else { continue };
                    // The ball before it is somewhere in here.
                    let to = warp.before(at, c, range).0;
                    (c, r) = (to, (r * longer).min(r + 2.0 * far));
                    out.staged = true;
                    keep(range, None, (Does::Move, (0.0, 0.0)), ALL);
                }
            }
        }
        out.live.reverse();
        out.beyond = if out.staged { len(sub(c, middle)) + r - first } else { 0.0 };
        out.steep = (steep[0] + steep[1]) * steep[2];
        let mut span = if out.solid.is_some() { (-FAR, -low) } else { (high, FAR) };
        for (does, by) in does.iter().rev() {
            let meet = |k: f64, a: Span, b: Span| k > 0.0 && a.0.max(b.0) <= 0.3 * k && a.1.min(b.1) >= 0.0;
            out.seam = match *does {
                Does::Add(k) if meet(k, span, *by) => out.seam.min(k),
                Does::Cut(k) if meet(k, (-span.1, -span.0), (-by.1, -by.0)) => out.seam.min(k),
                _ => out.seam,
            };
            span = match does {
                Does::Add(k) => (lower(span.0, by.0, *k), span.1.min(by.1)),
                Does::Cut(k) => (span.0.max(by.0), -lower(-span.1, -by.1, *k)),
                Does::Move => (span.0 + by.0, span.1 + by.1),
            };
        }
        (out, span)
    }
}

/// The one part of all that is in a list, if it is one.
fn only_part(acts: &[Act], list: &List) -> Option<u16> {
    let mut parts = list.live.iter().filter(|l| !matches!(acts[l.act as usize].what, What::Inflate { .. } | What::Groove { .. } | What::Smooth { .. } | What::Noise { .. } | What::Warp { .. })).map(|l| {
        let act = &acts[l.act as usize];
        match (&act.what, &l.inner) {
            (What::Group { acts, .. }, Some(inner)) => only_part(acts, inner).map(|p| if p == 0 { act.part } else { p }),
            _ => act.own_part(),
        }
    });
    let first = match list.solid {
        Some(p) => p,
        None => parts.next()??,
    };
    parts.all(|p| p == Some(first)).then_some(first)
}

enum Does {
    Add(f64),
    Cut(f64),
    Move,
}

/// No more than what `join` makes of two that are at least that.
fn lower(a: f64, b: f64, blend: f64) -> f64 {
    let gap = (a - b).abs();
    let h = if blend > 0.0 { (1.0 - gap / (WIDE * blend)).max(0.0) } else { 0.0 };
    a.min(b) - h * h * WIDE * blend / 4.0
}

/// A valley with a sharp bottom, level at its edges.
fn groove(out: f64) -> (f64, f64) {
    let v = (1.0 - out).max(0.0);
    (v * v, -2.0 * v)
}

fn combined(v: Val, b: Val, mode: Mode, blend: f64, seam: f64) -> Val {
    match mode {
        Mode::Add => {
            let j = join(v, b, blend, seam);
            // Inside of both, which only a cut shows, the later one is over the earlier.
            if v.d < 0.0 && b.d < 0.0 { Val { part: b.part, ..j } } else { j }
        }
        // The wall takes the carver's part if it has one, and else that of what it cuts.
        Mode::Carve | Mode::Keep => {
            let b = if mode == Mode::Carve { b.turned() } else { b };
            let cut = Val { part: if b.part == 0 { v.part } else { b.part }, ..b };
            join(v.turned(), cut.turned(), blend, seam).turned()
        }
    }
}
