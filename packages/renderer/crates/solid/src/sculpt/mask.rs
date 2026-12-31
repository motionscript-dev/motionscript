//! Places on a surface that are found by how it runs: its edges, its creases, what looks up.
//!
//! What sticks out has more room around it than what goes in: how far the surface is from places all around a point, on
//! the whole, against how far it is from the point itself, is 1 at an edge with a right angle, -1 in such a crease and 0
//! on what is flat. That changes no faster than the places are apart, so it is measured on a grid of a fifth of the
//! `width` and mixed between.

use super::field::{Act, Acts, List, Stages, ease};
use super::quick::{add, mul};
use crate::fast::FastMap;
use crate::math::D3;
use crate::noise::{Noise, noise_and_slope};
use std::sync::Arc;

/// The forms a mask looks at, without the work on them.
#[derive(Debug)]
pub struct Around {
    pub acts: Vec<Act>,
    pub width: f64,
    pub up: D3,
    /// Of all that.
    pub key: u128,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum On {
    Edges,
    Creases,
    Top,
    /// Downwards from the first height to the second.
    Bottom(f64, f64),
    /// Wherever the noise is.
    All,
}

#[derive(Clone, Debug)]
pub struct Mask {
    pub on: On,
    pub around: Option<Arc<Around>>,
    /// Where it begins, and over how much more it is all there.
    pub low: f64,
    pub soft: f64,
    /// How large, and which.
    pub noise: Option<(f64, u32)>,
}

impl On {
    fn number(self) -> f64 {
        [On::Edges, On::Creases, On::Top, On::All].iter().position(|o| *o == self).map_or(-1.0, |i| i as f64)
    }
}

/// How much the noise moves a border.
const MOVED: f64 = 0.8;
/// Grid steps to a `width`, and bricks of so many a side.
const FINE: f64 = 5.0;
const SIDE: i32 = 8;
const ALL: usize = (SIDE * SIDE * SIDE) as usize;
/// In widths: farther from the surface nothing is found, and distances are only known up to there.
const NEAR: f64 = 3.0;
const KNOWN: f64 = 8.0;
/// What is `width` away.
const RING: [[i32; 3]; 14] = [
    [5, 0, 0], [-5, 0, 0], [0, 5, 0], [0, -5, 0], [0, 0, 5], [0, 0, -5],
    [3, 3, 3], [-3, 3, 3], [3, -3, 3], [-3, -3, 3], [3, 3, -3], [-3, 3, -3], [3, -3, -3], [-3, -3, -3],
];
/// Bricks that are kept at a time. Each is made again as it was.
const MOST: usize = 3000;

pub type Key = (u128, [i32; 3]);

/// How far the forms are, and which way that grows.
struct Far {
    list: List,
    at: Vec<[f32; 4]>,
}

/// How much more room there is around, and how far up it looks.
enum Room {
    /// The same everywhere, or far from the surface.
    Even([f32; 2]),
    At(Vec<[f32; 2]>),
}

#[derive(Default)]
pub struct Grids {
    far: Bricks<Far>,
    room: Bricks<Room>,
    /// The last point that was asked for, as several edits ask for the same.
    last: Option<(u128, D3, Found)>,
    share: Option<([u64; 6], D3, (f64, D3))>,
}

/// Bricks by where they are. The eight beside each other that were asked for last are found without a search.
struct Bricks<T> {
    index: FastMap<Key, u32>,
    all: Vec<T>,
    last: [Option<(Key, u32)>; 8],
}

impl<T> Default for Bricks<T> {
    fn default() -> Self {
        Bricks { index: FastMap::default(), all: Vec::new(), last: [None; 8] }
    }
}

impl<T> Bricks<T> {
    fn find(&mut self, key: Key) -> Option<usize> {
        let slot = key.1.iter().fold(0, |s, c| s * 2 + (c & 1) as usize);
        match self.last[slot] {
            Some((k, i)) if k == key => Some(i as usize),
            _ => {
                let i = *self.index.get(&key)?;
                self.last[slot] = Some((key, i));
                Some(i as usize)
            }
        }
    }

    fn add(&mut self, key: Key, new: T) -> usize {
        self.index.insert(key, self.all.len() as u32);
        self.all.push(new);
        self.all.len() - 1
    }
}

/// Room and way up, each with its slope.
type Found = [(f64, D3); 2];

fn brick(c: [i32; 3]) -> ([i32; 3], usize) {
    let i = c.map(|v| v.rem_euclid(SIDE));
    (c.map(|v| v.div_euclid(SIDE)), (i[0] + SIDE * (i[1] + SIDE * i[2])) as usize)
}

impl Around {
    fn step(&self) -> f64 {
        self.width / FINE
    }
}

impl Grids {
    pub fn room(&self) -> usize {
        self.far.all.len() * (ALL * 16 + 300) + self.room.all.len() * 60 + self.room.all.iter().filter(|r| matches!(r, Room::At(_))).count() * ALL * 8
    }

    fn far(&mut self, of: &Around, c: [i32; 3]) -> [f32; 4] {
        let (b, i) = brick(c);
        let step = of.step();
        let known = KNOWN * of.width;
        let key = (of.key, b);
        let at = self.far.find(key).unwrap_or_else(|| {
            // The same for whoever asks, so it has a list of its own.
            let middle = b.map(|v| (v as f64 + 0.5) * SIDE as f64 * step);
            let (list, _) = Acts(&of.acts).near(None, middle, SIDE as f64 * step * 0.8661, [known; 2], &mut 0);
            self.far.add(key, Far { list, at: vec![[f32::NAN; 4]; ALL] })
        });
        let far = &mut self.far.all[at];
        if far.at[i][0].is_nan() {
            let v = Acts(&of.acts).at(&far.list, c.map(|v| v as f64 * step), &mut Stages::default());
            far.at[i] = if v.d.abs() < known { [v.d as f32, v.g[0] as f32, v.g[1] as f32, v.g[2] as f32] } else { [known.copysign(v.d) as f32, 0.0, 0.0, 0.0] };
        }
        far.at[i]
    }

    /// All of a brick at once, if a few places in and around it show nothing but one plane, or none.
    fn even(&mut self, of: &Around, b: [i32; 3]) -> Option<[f32; 2]> {
        let mut first: Option<([f32; 4], [i32; 3])> = None;
        let step = of.step();
        let middle = self.far(of, b.map(|v| v * SIDE + SIDE / 2))[0] as f64;
        if middle.abs() > NEAR * of.width + SIDE as f64 * step {
            return Some([0.0; 2]);
        }
        for i in 0..27 {
            let c: [i32; 3] = std::array::from_fn(|k| b[k] * SIDE - 5 + 9 * [i % 3, i / 3 % 3, i / 9][k]);
            let v = self.far(of, c);
            let (a, from) = *first.get_or_insert((v, c));
            let along = (0..3).map(|k| a[k + 1] as f64 * (c[k] - from[k]) as f64 * step).sum::<f64>();
            let turned = (1..4).map(|k| (a[k] - v[k]).abs()).fold(0.0, f32::max);
            if turned > 1e-3 || (v[0] as f64 - a[0] as f64 - along).abs() > 2e-3 * of.width {
                return None;
            }
        }
        let g = first?.0;
        Some([0.0, (g[1] as f64 * of.up[0] + g[2] as f64 * of.up[1] + g[3] as f64 * of.up[2]) as f32])
    }

    fn at(&mut self, of: &Around, c: [i32; 3]) -> [f64; 2] {
        let (b, i) = brick(c);
        let key = (of.key, b);
        let at = self.room.find(key).unwrap_or_else(|| {
            if self.room.all.len() + self.far.all.len() > MOST {
                (self.room, self.far) = Default::default();
            }
            let new = self.even(of, b).map_or_else(|| Room::At(vec![[f32::NAN; 2]; ALL]), Room::Even);
            self.room.add(key, new)
        });
        match &self.room.all[at] {
            Room::Even(v) => return v.map(|v| v as f64),
            Room::At(all) if !all[i][0].is_nan() => return all[i].map(|v| v as f64),
            _ => {}
        }
        let own = self.far(of, c)[0] as f64;
        let mut out = [0.0f32; 2];
        if own.abs() < NEAR * of.width {
            let (mut sum, mut up) = (0.0, 0.0);
            for o in RING {
                let v = self.far(of, std::array::from_fn(|k| c[k] + o[k])).map(|v| v as f64);
                sum += v[0];
                up += v[1] * of.up[0] + v[2] * of.up[1] + v[3] * of.up[2];
            }
            out = [((sum / 14.0 - own) / (0.45 * of.width)) as f32, (up / 14.0) as f32];
        }
        if let Room::At(all) = &mut self.room.all[at] {
            all[i] = out;
        }
        out.map(|v| v as f64)
    }

    fn found(&mut self, of: &Around, p: D3) -> Found {
        if let Some((key, q, found)) = &self.last
            && *key == of.key
            && *q == p
        {
            return *found;
        }
        let step = of.step();
        let q = p.map(|v| v / step);
        let base = q.map(|v| v.floor());
        let f: D3 = std::array::from_fn(|k| q[k] - base[k]);
        let mut out: Found = [(0.0, [0.0; 3]); 2];
        for i in 0..8 {
            let on: [bool; 3] = std::array::from_fn(|k| i >> k & 1 == 1);
            let v = self.at(of, std::array::from_fn(|k| base[k] as i32 + on[k] as i32));
            let w: D3 = std::array::from_fn(|k| if on[k] { f[k] } else { 1.0 - f[k] });
            let s: D3 = std::array::from_fn(|k| if on[k] { 1.0 / step } else { -1.0 / step });
            for (o, v) in out.iter_mut().zip(v) {
                o.0 += v * w[0] * w[1] * w[2];
                o.1 = add(o.1, mul([s[0] * w[1] * w[2], w[0] * s[1] * w[2], w[0] * w[1] * s[2]], v));
            }
        }
        self.last = Some((of.key, p, out));
        out
    }
}

impl Mask {
    fn side(&self, [room, up]: [f64; 2]) -> f64 {
        match self.on {
            On::Edges => room,
            On::Creases => -room,
            _ => up,
        }
    }

    /// Of all it goes by.
    fn key(&self) -> [u64; 6] {
        let (to, from) = if let On::Bottom(a, b) = self.on { (a, b) } else { (self.on.number(), 0.0) };
        let (size, seed) = self.noise.unwrap_or((0.0, 0));
        let around = self.around.as_ref().map_or(0, |a| a.key as u64);
        [around, to.to_bits(), from.to_bits() ^ seed as u64, size.to_bits(), self.low.to_bits(), self.soft.to_bits()]
    }

    /// How much of a change a point gets, and the slope of that.
    pub fn share(&self, p: D3, grids: &mut Grids) -> (f64, D3) {
        let key = self.key();
        if let Some((k, q, share)) = &grids.share
            && *k == key
            && *q == p
        {
            return *share;
        }
        let share = self.shared(p, grids);
        grids.share = Some((key, p, share));
        share
    }

    fn shared(&self, p: D3, grids: &mut Grids) -> (f64, D3) {
        let (mut m, mut dm) = match (self.on, &self.around) {
            (On::Bottom(from, to), _) => {
                let long = (from - to).max(1e-9);
                ((from - p[1]) / long, [0.0, -1.0 / long, 0.0])
            }
            (On::All, _) | (_, None) => (0.0, [0.0; 3]),
            (on, Some(of)) => {
                let [room, up] = grids.found(of, p);
                match on {
                    On::Edges => room,
                    On::Creases => (-room.0, mul(room.1, -1.0)),
                    _ => up,
                }
            }
        };
        if let Some((size, seed)) = self.noise {
            let there = if self.on == On::All { 1.0 } else { MOVED * (4.0 * m).clamp(0.0, 1.0) };
            if there == 0.0 || m + there <= self.low || m - there >= self.low + self.soft {
                let (w, _) = ease((m - self.low) / self.soft);
                return (w, [0.0; 3]);
            }
            let (v, dv) = noise_and_slope(Noise::Value, p, size, seed, 4, 0.0);
            m += v * there;
            dm = add(dm, mul(dv, there));
        }
        let (w, dw) = ease((m - self.low) / self.soft);
        (w, mul(dm, dw / self.soft))
    }

    /// Whether it does anything in a cube. If it says no, `share` is 0 at every point in there that is no farther than
    /// `near` from what it looks at.
    pub fn is_in(&self, lo: D3, wide: f64, near: f64, grids: &mut Grids) -> bool {
        let of = match (&self.around, self.on) {
            (_, On::Bottom(from, _)) => return lo[1] < from,
            (_, On::All) | (None, _) => return true,
            (Some(of), _) => of,
        };
        let step = of.step();
        let least = |m: f64| m + if self.noise.is_some() { MOVED * (4.0 * m).clamp(0.0, 1.0) } else { 0.0 } > self.low;
        // A point is mixed from places up to a step away each way.
        let near = near + 1.74 * step;
        let from = lo.map(|v| (v / step).floor() as i32);
        let to = lo.map(|v| ((v + wide) / step).floor() as i32 + 1);
        let [a, b] = [from, to].map(|c| c.map(|v| v.div_euclid(SIDE)));
        for z in a[2]..=b[2] {
            for y in a[1]..=b[1] {
                for x in a[0]..=b[0] {
                    let brick = [x, y, z];
                    let lo: [i32; 3] = std::array::from_fn(|k| from[k].max(brick[k] * SIDE));
                    let hi: [i32; 3] = std::array::from_fn(|k| to[k].min(brick[k] * SIDE + SIDE - 1));
                    let first = grids.at(of, lo);
                    if least(self.side(first)) {
                        return true;
                    }
                    let even = grids.room.find((of.key, brick)).is_some_and(|i| matches!(grids.room.all[i], Room::Even(_)));
                    if even {
                        continue;
                    }
                    for z in lo[2]..=hi[2] {
                        for y in lo[1]..=hi[1] {
                            for x in lo[0]..=hi[0] {
                                let c = [x, y, z];
                                if (grids.far(of, c)[0] as f64).abs() <= near && least(self.side(grids.at(of, c))) {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
        }
        false
    }

    /// Over how much it goes from nothing to all.
    pub fn edge(&self) -> f64 {
        let own = match (self.on, &self.around) {
            (On::Bottom(from, to), _) => (from - to) * self.soft,
            (_, Some(of)) => of.width * self.soft.min(1.0),
            _ => f64::MAX,
        };
        own.min(self.noise.map_or(f64::MAX, |n| n.0 * self.soft / 2.0)).max(1e-9)
    }
}

/// All of them have to say so.
pub fn all(masks: &[Mask], p: D3, grids: &mut Grids) -> (f64, D3) {
    let mut out = (1.0, [0.0; 3]);
    for m in masks {
        let (w, dw) = m.share(p, grids);
        if w == 0.0 {
            return (0.0, [0.0; 3]);
        }
        out = (out.0 * w, add(mul(out.1, w), mul(dw, out.0)));
    }
    out
}
