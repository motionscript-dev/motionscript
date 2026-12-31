//! From edits to one closed mesh: finds the blocks the surface is in, makes those that aren't kept, and joins them.

use super::blocks::*;
use super::field::{Act, Acts, List, Live, Stages, Warp, What, looks};
use super::mask::{Grids, Key, Mask};
use crate::boolean::Limits;
use crate::fast::{FastMap, Fnv, sort_by_number, sort_numbers};
use crate::math::*;
use std::rc::Rc;

/// What is worth keeping from one build to the next: blocks by all that is in them, and places on the surface. Each with
/// the turn it was last used in, and a place with what it took to find.
pub struct Kept {
    blocks: FastMap<u128, (Rc<Block>, u32)>,
    pub places: FastMap<u128, (Laid, u32, u64)>,
    pub turn: u32,
    most: usize,
    /// How many were made and how many are in use, for tests and reports.
    pub made: usize,
    pub used: usize,
    /// How many threads share the work, at most.
    pub threads: usize,
    /// What masks measured, a set for each thread. All of it comes out the same if it is measured again.
    grids: Vec<Grids>,
}

/// More threads than this wait for memory more than they help, and others need some too.
#[cfg(not(target_family = "wasm"))]
const MOST_THREADS: usize = 8;
/// Fewer blocks than this for each aren't worth a thread.
#[cfg(not(target_family = "wasm"))]
const FOR_A_THREAD: usize = 16;

#[cfg(target_family = "wasm")]
fn threads() -> usize {
    1
}
#[cfg(not(target_family = "wasm"))]
fn threads() -> usize {
    static COUNT: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *COUNT.get_or_init(|| std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2).min(MOST_THREADS)))
}

/// `make` of each number below `count`, in order, by as many threads as there are `grids`.
fn shared_out<T: Send>(count: usize, grids: &mut [Grids], make: impl Fn(usize, &mut Stages) -> T + Sync) -> Vec<T> {
    let run = |grids: &mut Grids, next: &mut dyn FnMut() -> std::ops::Range<usize>| {
        let mut stages = Stages::default();
        stages.1 = std::mem::take(grids);
        let mut out = Vec::new();
        loop {
            let some = next();
            if some.is_empty() {
                break;
            }
            out.extend(some.map(|i| (i, make(i, &mut stages))));
        }
        *grids = stages.1;
        out
    };
    #[cfg(not(target_family = "wasm"))]
    if grids.len() > 1 && count >= 2 * FOR_A_THREAD {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let grids_in_use = grids.len().min(count / FOR_A_THREAD);
        // Neighbours together, as they ask for the same places.
        let some = (count / (grids_in_use * 8)).max(1);
        let at = AtomicUsize::new(0);
        let mut all: Vec<Option<T>> = (0..count).map(|_| None).collect();
        std::thread::scope(|s| {
            let (run, at) = (&run, &at);
            let threads: Vec<_> = grids[..grids_in_use]
                .iter_mut()
                .map(|g| {
                    s.spawn(move || {
                        run(g, &mut || {
                            let from = at.fetch_add(some, Ordering::Relaxed).min(count);
                            from..(from + some).min(count)
                        })
                    })
                })
                .collect();
            for t in threads {
                t.join().unwrap().into_iter().for_each(|(i, v)| all[i] = Some(v));
            }
        });
        return all.into_iter().flatten().collect();
    }
    let mut once = Some(0..count);
    run(&mut grids[0], &mut || once.take().unwrap_or(0..0)).into_iter().map(|(_, v)| v).collect()
}

impl Default for Kept {
    fn default() -> Kept {
        Kept::new(0)
    }
}

impl Kept {
    /// Holds about so many bytes between builds.
    pub fn new(most: usize) -> Kept {
        Kept { blocks: FastMap::default(), places: FastMap::default(), turn: 0, most, made: 0, used: 0, threads: threads(), grids: Vec::new() }
    }

    /// Bytes it holds.
    pub fn room(&self) -> usize {
        self.blocks.values().map(|b| b.0.room() + 48).sum::<usize>() + self.places.len() * 100 + self.grids.iter().map(Grids::room).sum::<usize>()
    }

    /// Lets go of what was used longest ago.
    fn settle(&mut self) {
        if self.grids.iter().map(Grids::room).sum::<usize>() > self.most / 2 {
            self.grids.clear();
        }
        let mut turns: Vec<(u32, usize)> = self.blocks.values().map(|b| (b.1, b.0.room() + 48)).chain(self.places.values().map(|p| (p.1, 100))).collect();
        let mut room: usize = turns.iter().map(|t| t.1).sum();
        if room <= self.most {
            return;
        }
        sort_by_number(&mut turns, |t| t.0 as f64);
        let mut last = 0;
        for (turn, r) in turns {
            if room <= self.most && turn != last {
                break;
            }
            (last, room) = (turn, room - r);
        }
        self.places = std::mem::take(&mut self.places).into_iter().filter(|p| p.1.1 > last).collect();
        self.blocks = std::mem::take(&mut self.blocks).into_iter().filter(|b| b.1.1 > last).collect();
    }
}

/// Edits in their places.
pub struct Placed {
    pub acts: Vec<Act>,
    /// The first is for what has no name of its own.
    pub parts: Vec<Option<String>>,
    /// How large a cell of the grid is.
    pub cell: f64,
    pub bounds: Bounds,
    pub notes: Vec<String>,
    /// What laying them took, whether it was kept or not.
    pub cost: u64,
    /// How many edits are smaller than the finest triangles can show.
    pub lost: usize,
    /// How each edit is called, and what laying it took.
    pub said: Vec<(String, u64)>,
}

/// A point on the surface, and the way out of it.
pub type Laid = (D3, D3);

/// Adds to a hash that stands for a list so far.
pub fn on(before: u128, by: u128) -> u128 {
    (before.rotate_left(59) ^ by).wrapping_mul(0x9e37_79b9_7f4a_7c15_f39c_c060_5ced_c835)
}

/// Triangles by corner, sharing those that look the same.
#[derive(Default)]
pub struct Corners {
    pub positions: Vec<D3>,
    pub normals: Vec<D3>,
    pub uvs: Vec<D2>,
    pub indices: Vec<u32>,
    /// Runs of triangles: the first one, and its part.
    pub faces: Vec<(u32, u16)>,
}

pub struct Made {
    pub mesh: Corners,
    pub parts: Vec<Option<String>>,
    pub notes: Vec<String>,
    /// Its seams are coarser than they should be, for want of budget.
    pub short: bool,
    /// Which edits took most of the work.
    pub most: String,
}

struct Leaf {
    lo: I3,
    level: u8,
    list: List,
}

/// Steps of the grid along a block of that level.
/// Of many forms in a block each place in it is near a few only, as measured: beyond so many, half of them count.
const CROWD: u64 = 16;

fn forms(acts: &[Act], list: &List) -> u64 {
    list.live
        .iter()
        .map(|l| match (&acts[l.act as usize].what, &l.inner) {
            (What::Group { acts, .. }, Some(inner)) => forms(acts, inner),
            (What::Form { .. }, _) => 1 + (l.range.1 - l.range.0) as u64 / 2,
            _ => 0,
        })
        .sum()
}

fn wide(level: u8) -> i32 {
    step(level) * CELLS as i32
}

/// Bytes and work for a block, before it is made.
const ROOM: usize = 24_000;
const MOST_TRIANGLES: usize = 2_000_000;

struct Search<'a> {
    acts: &'a [Act],
    said: &'a [(String, u64)],
    grid: Grid,
    leaves: Vec<Leaf>,
    /// What it takes to make them, with the steps of the search so far.
    cost: u64,
    steps: u64,
    /// By edit.
    costs: Vec<u64>,
    most: u64,
    room: usize,
    /// How many times finer it is, in halves, where forms flow into each other in less than the grid can show.
    seams: u8,
    /// Those that may be left as they are or not, by whether masks find something in them.
    open: Vec<Leaf>,
    /// What they found in each cube so far, by act.
    seen: (FastMap<Key, u32>, Vec<Vec<(u32, bool)>>),
}

/// What one costs that takes about a second, which is for how fine one gets by itself.
pub const USUAL: u64 = 900_000_000;
/// So many times that for one that starts from a solid, where every point asks for the nearest triangle: some seconds on
/// one thread. It takes no more of what a model may take.
const PATIENCE: u64 = 4;

/// More blocks than this are not made for the sake of narrow seams.
const SEAMED: usize = 4000;

fn finest(acts: &[Act], list: &List, cell: f64, seams: u8) -> u8 {
    let seam = (0..seams).find(|l| cell / step_of(*l) <= 0.51 * list.seam).unwrap_or(seams);
    list.live
        .iter()
        .filter(|l| l.shows)
        .map(|l| {
            let act = &acts[l.act as usize];
            match (&act.what, &l.inner) {
                (What::Group { acts, places, .. }, Some(inner)) => act.level.max(finest(acts, inner, cell / places[0].scale[0], seams)),
                _ => act.level,
            }
        })
        .fold(seam, u8::max)
}

fn step_of(level: u8) -> f64 {
    (1u32 << level) as f64
}

/// What a mask takes at a point.
const MASKED: u64 = 8;

fn masks(act: &Act) -> &[Mask] {
    match &act.what {
        What::Noise { at, .. } | What::Inflate { at, .. } | What::Smooth { at, .. } | What::Paint { at } => &at.masks,
        _ => &[],
    }
}

/// What a list takes at a point, where a plain form takes 1, `times` over. All before a smoothing is looked at many times.
/// `tell` hears what each edit has of it.
pub fn weight(acts: &[Act], list: &List, mut deep: u32, times: u64, tell: &mut dyn FnMut(u32, u64)) -> u64 {
    let (mut sum, mut times) = (0u64, times);
    for (n, l) in list.live.iter().enumerate().rev() {
        let pieces = 1 + (l.range.1 - l.range.0) as u64 / 2;
        let own = match (&acts[l.act as usize].what, &l.inner) {
            (What::Group { acts, .. }, Some(inner)) => {
                sum += weight(acts, inner, deep, times, tell);
                1
            }
            (What::Noise { octaves, at, .. }, _) => pieces + 6 * *octaves as u64 + MASKED * at.masks.len() as u64,
            (What::Inflate { at, .. } | What::Smooth { at, .. } | What::Paint { at }, _) => pieces + MASKED * at.masks.len() as u64,
            (What::Form { shape, .. }, _) => pieces + shape.form.corners() as u64 / 6,
            // Its height, and two more each way for the slope.
            (What::Stamp { places, shares: None, .. }, _) => 16 * places.len() as u64,
            (What::Stamp { places, .. }, _) => 16 + 3 * l.picked.as_ref().map_or(places.len(), |p| p.len()) as u64,
            (What::Warp { warp: Warp::Pull { steps, .. }, .. }, _) => pieces * (1 + 4 * *steps as u64),
            _ => pieces,
        };
        sum += times * own;
        tell(acts[l.act as usize].edit, times * own);
        let is_smooth = |l: &Live| matches!(acts[l.act as usize].what, What::Smooth { .. });
        if is_smooth(l) && (n == 0 || !is_smooth(&list.live[n - 1])) {
            times *= looks(deep);
            deep += 1;
        }
    }
    sum
}

impl Search<'_> {
    /// In a cube of the grid.
    fn cube(&mut self, among: Option<&List>, lo: I3, wide_: i32) -> Result<(), String> {
        let unit = self.grid.step();
        let half = wide_ as f64 / 2.0 * unit;
        let c = add(self.grid.at(lo), [half; 3]);
        let mut steps = 0;
        let (list, span) = Acts(self.acts).near(among, c, half * 1.7320508076, [2.0 * self.grid.cell; 2], &mut steps);
        self.steps += steps;
        self.cost += steps;
        if span.0 > 0.0 || span.1 < -1e-3 * self.grid.cell {
            return Ok(());
        }
        if self.cost > self.most {
            return Err(self.too_slow());
        }
        let level = (0..=FINEST).find(|l| wide(*l) == wide_);
        if let Some(level) = level
            && list.live.iter().any(|l| !masks(&self.acts[l.act as usize]).is_empty())
        {
            self.open.push(Leaf { lo, level, list });
            if (self.leaves.len() + self.open.len()) * ROOM > self.room {
                return Err(self.too_many());
            }
            return Ok(());
        }
        self.settled(lo, wide_, level, list)
    }

    fn too_slow(&self) -> String {
        format!("it takes too much work with triangles as long as {}{}; make `detail` larger, or work on fewer places at once", self.grid.cell, costliest(self.said, &self.costs))
    }

    fn too_many(&self) -> String {
        format!("it comes to more than {MOST_TRIANGLES} triangles; make `detail` larger than {}, or say it only on the edits that need it", self.grid.cell)
    }

    /// Those that masks may leave out, without the edits that find nothing there.
    fn look(&mut self, grids: &mut [Grids]) -> Result<(), String> {
        while !self.open.is_empty() {
            let open = std::mem::take(&mut self.open);
            let (acts, grid) = (self.acts, self.grid);
            let key = |l: &Leaf| (l.level as u128, l.lo);
            let new: Vec<usize> = (0..open.len()).filter(|i| !self.seen.0.contains_key(&key(&open[*i]))).collect();
            let found = shared_out(new.len(), grids, |i, stages| {
                let Leaf { lo, level, list } = &open[new[i]];
                let (lo, wide) = (grid.at(*lo).map(|v| v - list.beyond), wide(*level) as f64 * grid.step() + 2.0 * list.beyond);
                let is_in = |(n, l): (usize, &Live)| {
                    let masks = masks(&acts[l.act as usize]);
                    (!masks.is_empty()).then(|| (l.act, masks.iter().all(|m| m.is_in(lo, wide, list.worth(acts, n), &mut stages.1))))
                };
                list.live.iter().enumerate().filter_map(is_in).collect()
            });
            for (i, found) in new.into_iter().zip(found) {
                self.seen.0.insert(key(&open[i]), self.seen.1.len() as u32);
                self.seen.1.push(found);
            }
            for mut l in open {
                let found = &self.seen.1[*self.seen.0.get(&key(&l)).unwrap() as usize];
                l.list.live.retain(|l| found.iter().all(|(act, found)| *found || *act != l.act));
                self.settled(l.lo, wide(l.level), Some(l.level), l.list)?;
                if self.cost > self.most {
                    return Err(self.too_slow());
                }
            }
        }
        Ok(())
    }

    fn settled(&mut self, lo: I3, wide_: i32, level: Option<u8>, list: List) -> Result<(), String> {
        if let Some(level) = level
            && (level == FINEST || finest(self.acts, &list, self.grid.cell, self.seams) <= level)
        {
            let costs = &mut self.costs;
            let spared = forms(self.acts, &list).saturating_sub(CROWD) / 2;
            self.cost += SAMPLES * (1 + weight(self.acts, &list, 0, 1, &mut |edit, w| costs[edit as usize] += SAMPLES * w) - spared);
            self.leaves.push(Leaf { lo, level, list });
            if self.leaves.len() * ROOM > self.room {
                return Err(self.too_many());
            }
            return Ok(());
        }
        let half = wide_ / 2;
        (0..8).try_for_each(|i| self.cube(Some(&list), std::array::from_fn(|k| lo[k] + (i >> k & 1) * half), half))
    }
}

/// Such as ", most of it for edit 3 `hair` (60%) and edit 7 `skin` (20%)".
pub fn costliest(said: &[(String, u64)], costs: &[u64]) -> String {
    let all: u64 = costs.iter().sum::<u64>().max(1);
    let mut order: Vec<u32> = (0..costs.len() as u32).filter(|i| costs[*i as usize] > 0).collect();
    crate::fast::sort_ids(&mut order, &mut |a, b| costs[b as usize].cmp(&costs[a as usize]).then(a.cmp(&b)));
    let share = |i: u32| costs[i as usize] * 100 / all;
    let names: Vec<String> = order.iter().take(3).filter(|i| share(**i) >= 10).map(|i| format!("{} ({}%)", said[*i as usize].0, share(*i))).collect();
    match (order.len(), &names[..]) {
        (0, _) => String::new(),
        (n, []) => format!(", spread over {n} edits"),
        (_, names) => format!(", most of it for {}", names.join(" and ")),
    }
}

/// Nanoseconds, roughly, for a step of the search.
const STEP: u64 = 2;
/// Of those steps, for a plain form at one point.
pub const LOOK: u64 = 14;
/// What all points of a block take of a plain form, in those steps.
const SAMPLES: u64 = 5_500;

/// Of all that a block is made from. Of a group that is what is near of it, not all that it holds.
fn key(acts: &[Act], list: &List, h: &mut Fnv) {
    h.word(list.solid.map_or(0, |p| p as u32 + 1));
    h.word(list.live.len() as u32);
    h.number(list.steep);
    for Live { act, range, inner, picked, .. } in &list.live {
        let act = &acts[*act as usize];
        let range = (range.0 as u32 | (range.1 as u32) << 16) as u128;
        match (&act.what, inner) {
            (What::Group { acts, .. }, Some(inner)) => {
                h.0 = on(on(h.0, act.own), range);
                key(acts, inner, h);
            }
            (What::Stamp { places, shares: Some(shares), .. }, _) if picked.is_some() => {
                h.0 = on(h.0, act.own);
                for i in picked.iter().flatten().map(|i| *i as usize) {
                    places[i].to.m.iter().flatten().chain(&places[i].to.at).chain([&shares[i]]).for_each(|v| h.number(*v));
                }
                h.word(u32::MAX);
            }
            _ => h.0 = on(on(h.0, act.hash), range),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Beside {
    Nothing,
    Leaf(u32),
    Finer,
}

struct Blocks {
    leaves: Vec<Leaf>,
    blocks: Vec<Rc<Block>>,
    beside: Vec<[Beside; 27]>,
    finer: Vec<Finer>,
}

/// A cell around an edge.
#[derive(Clone, Copy, Debug)]
struct Cell {
    leaf: u32,
    c: [usize; 3],
}

/// A crossed edge whose cells are in more than one block.
struct Edge {
    cross: Cross,
    a: D3,
    b: D3,
    cells: [Cell; 4],
    /// The edge's place in each cell, where the cell is as small as it is long.
    at: [(usize, usize); 4],
    axis: usize,
    faces: [Face; 4],
    count: usize,
}

/// A face between two of the cells: the finer one's.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
struct Face {
    /// Its first corner, the axis it is across, its level, and which of two verts in it.
    lo: I3,
    axis: u8,
    level: u8,
    half: u8,
}

/// What goes through a face that lies in no block alone.
#[derive(Default)]
struct Passed {
    on: Vec<Cross>,
    vert: Option<u32>,
}

/// The cells around the edge of a leaf.
fn neighbours(leaves: &[Leaf], at: &FastMap<(u8, I3), u32>, inner: &FastMap<(u8, I3), ()>, i: usize) -> [Beside; 27] {
    let l = &leaves[i];
    let w = wide(l.level);
    std::array::from_fn(|n| {
        let d = [n % 3, n / 3 % 3, n / 9].map(|v| v as i32 - 1);
        if d == [0; 3] {
            return Beside::Leaf(i as u32);
        }
        let lo: I3 = std::array::from_fn(|k| l.lo[k] + d[k] * w);
        if inner.contains_key(&(l.level, lo)) {
            return Beside::Finer;
        }
        for level in (0..=l.level).rev() {
            let w = wide(level);
            if let Some(o) = at.get(&(level, lo.map(|v| v.div_euclid(w) * w))) {
                return Beside::Leaf(*o);
            }
        }
        Beside::Nothing
    })
}

impl Blocks {
    /// This one and those beside it that have a corner of the grid on another side of the surface.
    fn disagree(&self, i: usize) -> Vec<usize> {
        let (l, b) = (&self.leaves[i], &self.blocks[i]);
        let mut out = Vec::new();
        for (n, o) in self.beside[i].iter().enumerate() {
            let d = [n % 3, n / 3 % 3, n / 9];
            let (other, s) = match o {
                Beside::Finer => continue,
                // Each pair once, and a larger one from the smaller.
                Beside::Leaf(o) if *o as usize == i || self.leaves[*o as usize].level == l.level && (*o as usize) < i => continue,
                Beside::Leaf(o) => (Some(*o as usize), (step(self.leaves[*o as usize].level) / step(l.level)) as usize),
                Beside::Nothing => (None, 1),
            };
            // Most have a whole side in common.
            if s == 1 && d.iter().filter(|d| **d == 1).count() == 2 {
                let k = d.iter().position(|d| *d != 1).unwrap();
                let own = b.sides[2 * k + d[k] / 2];
                let same = other.map_or(own == 0 || own == SIDE_FULL, |o| self.blocks[o].sides[2 * k + 1 - d[k] / 2] == own);
                if !same {
                    out.extend([Some(i), other].into_iter().flatten());
                }
                continue;
            }
            let from = d.map(|d| if d == 2 { CELLS } else { 0 });
            let to = d.map(|d| if d == 0 { 0 } else { CELLS });
            let first = b.is_inside_at(from);
            let mut same = true;
            for z in from[2]..=to[2] {
                for y in from[1]..=to[1] {
                    for x in from[0]..=to[0] {
                        let c = [x, y, z];
                        let own = b.is_inside_at(c);
                        same &= match other {
                            None => own == first,
                            Some(o) => {
                                let p: I3 = std::array::from_fn(|k| l.lo[k] + c[k] as i32 * step(l.level) - self.leaves[o].lo[k]);
                                let t = step(self.leaves[o].level);
                                let is_on = s == 1 || p.iter().all(|v| v % t == 0);
                                !is_on || self.blocks[o].is_inside_at(p.map(|v| (v / t) as usize)) == own
                            }
                        };
                    }
                }
            }
            if !same {
                out.extend([Some(i), other].into_iter().flatten());
            }
        }
        out
    }

    fn cell(&self, from: usize, c: I3) -> Option<Cell> {
        const N: i32 = CELLS as i32;
        let d = c.map(|v| v.div_euclid(N));
        let leaf = &self.leaves[from];
        match self.beside[from][towards(d)] {
            Beside::Leaf(o) => {
                let other = &self.leaves[o as usize];
                let (s, t) = (step(leaf.level), step(other.level));
                Some(Cell { leaf: o, c: std::array::from_fn(|k| ((leaf.lo[k] + c[k] * s - other.lo[k]).div_euclid(t)) as usize) })
            }
            _ => None,
        }
    }

    fn level(&self, c: &Cell) -> u8 {
        self.leaves[c.leaf as usize].level
    }

    fn lo(&self, c: &Cell) -> I3 {
        let l = &self.leaves[c.leaf as usize];
        std::array::from_fn(|k| l.lo[k] + c.c[k] as i32 * step(l.level))
    }
}

/// What there is left to do in all, in steps of the search.
pub fn steps(limits: &Limits) -> u64 {
    limits.work * 6 / STEP
}

/// Makes the mesh, for a cost of at most `most`. All that can be wrong with it would be right with larger cells.
pub fn mesh(placed: Placed, kept: &mut Kept, limits: &mut Limits, (usual, most): (u64, u64)) -> Result<Made, String> {
    let Placed { acts, parts, cell, bounds, mut notes, cost, said, .. } = placed;
    if bounds.is_empty() || acts.is_empty() {
        return Ok(Made { mesh: Corners::default(), parts, notes, short: false, most: String::new() });
    }
    let grid = Grid { cell };
    let patience = if acts.iter().any(|a| matches!(&a.what, What::Form { shape, .. } if matches!(shape.form, super::form::Form::Mesh(_)))) { PATIENCE } else { 1 };
    let most = most.min(steps(limits)) * patience;
    let usual = usual.saturating_mul(patience).min(most);
    let laid: Vec<u64> = said.iter().map(|s| s.1).collect();
    let mut search = Search { acts: &acts, said: &said, grid, leaves: Vec::new(), cost, steps: 0, costs: laid.clone(), most: usual, room: limits.room, seams: 2, open: Vec::new(), seen: Default::default() };
    kept.grids.resize_with(kept.threads.max(1), Default::default);
    let root = wide(0);
    // From a cube that everything is in, with corners on the grid of blocks.
    let first = bounds.lo.map(|v| ((v / cell - 1.0) / CELLS as f64).floor());
    let last = bounds.hi.map(|v| ((v / cell + 1.0) / CELLS as f64).ceil());
    let long = (0..3).map(|k| last[k] - first[k]).fold(1.0, f64::max);
    if !first.iter().chain(&last).all(|v| v.abs() < 1e6) {
        return Err(format!("at a `detail` of {cell} it is too large, or too far from the origin; make `detail` larger"));
    }
    let mut blocks = 1;
    while (blocks as f64) < long {
        blocks *= 2;
    }
    let mut short = false;
    loop {
        let made = search.cube(None, first.map(|v| v as i32 * root), blocks * root).and_then(|_| search.look(&mut kept.grids));
        if search.seams == 0 || made.is_ok() && search.leaves.len() <= SEAMED {
            // What came to nothing took its time too.
            limits.work = limits.work.saturating_sub(if made.is_err() { search.steps * STEP / 6 / patience } else { 0 });
            made?;
            break;
        }
        short |= made.is_err();
        search.seams -= 1;
        search.most = if search.seams == 0 { most } else { usual };
        search.leaves.clear();
        search.open.clear();
        search.cost = cost;
        search.costs.clone_from(&laid);
    }
    let Search { leaves, cost, costs, .. } = search;
    let who = costliest(&said, &costs);
    limits.work = limits.work.saturating_sub(cost * STEP / 6 / patience);
    limits.room = limits.room.saturating_sub(leaves.len() * ROOM);
    let mut at: FastMap<(u8, I3), u32> = FastMap::with_room(leaves.len());
    let mut inner: FastMap<(u8, I3), ()> = FastMap::default();
    let mut levels = false;
    for (i, l) in leaves.iter().enumerate() {
        at.insert((l.level, l.lo), i as u32);
        for level in (0..l.level).rev() {
            levels = true;
            let w = wide(level);
            if inner.insert((level, l.lo.map(|v| v.div_euclid(w) * w)), ()).is_some() {
                break;
            }
        }
    }
    let beside: Vec<[Beside; 27]> = (0..leaves.len()).map(|i| neighbours(&leaves, &at, &inner, i)).collect();
    let finer: Vec<Finer> = beside.iter().map(|b| if levels { b.iter().enumerate().map(|(i, b)| ((*b == Beside::Finer) as u32) << i).sum() } else { 0 }).collect();
    let pieces = Pieces::new();
    (kept.made, kept.used) = (0, leaves.len());
    let mut quick = vec![true; leaves.len()];
    // Those of a list of leaves, out of what is kept or made together.
    let mut make = |leaves: &[Leaf], finer: &[Finer], which: &[u32], quick: bool| -> Vec<Rc<Block>> {
        let keys: Vec<u128> = which
            .iter()
            .map(|i| {
                let l = &leaves[*i as usize];
                let mut h = Fnv::default();
                h.number(cell);
                l.lo.iter().for_each(|v| h.word(*v as u32));
                h.word(l.level as u32 | (quick as u32) << 8);
                h.word(finer[*i as usize]);
                key(&acts, &l.list, &mut h);
                h.0
            })
            .collect();
        let missing: Vec<usize> = (0..which.len()).filter(|i| !kept.blocks.contains_key(&keys[*i])).collect();
        let new = shared_out(missing.len(), &mut kept.grids, |n, stages| {
            let i = which[missing[n]] as usize;
            let l = &leaves[i];
            block(&acts, &l.list, &grid, l.lo, l.level, finer[i], &pieces, quick, stages)
        });
        kept.made += new.len();
        for (n, b) in missing.iter().zip(new) {
            kept.blocks.insert(keys[*n], (Rc::new(b), 0));
        }
        let turn = kept.turn;
        keys.iter()
            .map(|k| {
                let b = kept.blocks.get_mut(k).unwrap();
                b.1 = turn;
                b.0.clone()
            })
            .collect()
    };
    let every: Vec<u32> = (0..leaves.len() as u32).collect();
    let made = make(&leaves, &finer, &every, true);
    let mut all = Blocks { leaves, blocks: made, beside, finer };
    loop {
        // Whoever sees a corner on their common side another way is made again without shortcuts.
        let mut again: Vec<u32> = (0..all.leaves.len()).flat_map(|i| all.disagree(i)).filter(|i| quick[*i]).map(|i| i as u32).collect();
        sort_numbers(&mut again);
        again.dedup();
        if again.is_empty() {
            break;
        }
        let made = make(&all.leaves, &all.finer, &again, false);
        for (i, b) in again.into_iter().zip(made) {
            quick[i as usize] = false;
            all.blocks[i as usize] = b;
        }
    }
    kept.settle();
    let (verts, mut tris) = join(&all, &grid, &pieces);
    if tris.len() > MOST_TRIANGLES {
        return Err(format!("it comes to {} triangles, and the most is {MOST_TRIANGLES}; make `detail` larger than {cell}", tris.len()));
    }
    if tris.is_empty() {
        notes.push("nothing is left of it; check what its edits carve away or keep".into());
    }
    if let Some((all, small, size, at)) = crumbs(&verts, &mut tris, 0.3 * cell) {
        let (list, _) = Acts(&acts).near(None, at, cell, [cell; 2], &mut 0);
        let from = breaker(&acts, &list).map_or(String::new(), |edit| format!(", such as one near [{}], which comes with {}", at.map(rough).map(|v| v.to_string()).join(", "), said[edit as usize].0));
        notes.push(format!("it is in {all} pieces, {small} of them crumbs of {} or less{from}; let them touch the rest, or have what breaks them off do less", rough(size)));
    }
    Ok(Made { mesh: by_part(&verts, &tris, parts.len()), parts, notes, short, most: who })
}

/// All blocks as one, with the polygons between them.
fn join(all: &Blocks, grid: &Grid, pieces: &Pieces) -> (Vec<Vert>, Vec<Tri>) {
    let mut starts = Vec::with_capacity(all.blocks.len());
    let (mut n, mut t) = (0, 0);
    for b in &all.blocks {
        starts.push(n);
        n += b.verts.len() as u32;
        t += b.tris.len();
    }
    let mut verts = Vec::with_capacity(n as usize * 5 / 4);
    let mut tris = Vec::with_capacity(t * 3 / 2);
    for (b, start) in all.blocks.iter().zip(&starts) {
        verts.extend_from_slice(&b.verts);
        tris.extend(b.tris.iter().map(|t| (t.0.map(|v| v + start), t.1)));
    }
    let mut edges: Vec<Edge> = Vec::new();
    let mut passed: FastMap<Face, Passed> = FastMap::default();
    // Cells that only see the surface through a finer one beside them.
    let mut blind: FastMap<(u32, [usize; 3]), Passed> = FastMap::default();
    for (i, b) in all.blocks.iter().enumerate() {
        let leaf = &all.leaves[i];
        let size = step(leaf.level);
        'edges: for (id, cross) in &b.rim {
            let (axis, c) = Block::rim_at(*id);
            let (x, y) = ((axis + 1) % 3, (axis + 2) % 3);
            let own = c.map(|v| v as i32);
            let mut e = Edge { cross: *cross, a: [0.0; 3], b: [0.0; 3], cells: [Cell { leaf: 0, c: [0; 3] }; 4], at: AROUND, axis, faces: [Face::default(); 4], count: 0 };
            let mut around = [Cell { leaf: 0, c: [0; 3] }; 4];
            for k in 0..4 {
                let mut o = own;
                (o[x], o[y]) = (own[x] - AROUND[k].0 as i32, own[y] - AROUND[k].1 as i32);
                // One that is finer has this edge in pieces, and one as fine that comes before has it too.
                let Some(cell) = all.cell(i, o) else { continue 'edges };
                if (cell.leaf as usize) < i && all.level(&cell) == leaf.level {
                    continue 'edges;
                }
                around[k] = cell;
            }
            let same = |a: &Cell, b: &Cell| a.leaf == b.leaf && a.c == b.c;
            for k in 0..4 {
                let (this, next) = (around[k], around[(k + 1) % 4]);
                if same(&this, &next) {
                    continue;
                }
                let n = e.count;
                (e.cells[n], e.at[n]) = (this, AROUND[k]);
                e.count += 1;
                // The face between the two, as the finer of them has it.
                let fine = if all.level(&next) > all.level(&this) { next } else { this };
                let level = all.level(&fine);
                let across = if k % 2 == 0 { x } else { y };
                let mut lo = all.lo(&fine);
                lo[across] = leaf.lo[across] + own[across] * size;
                e.faces[n] = Face { lo, axis: across as u8, level, half: 0 };
                let holder = &all.leaves[fine.leaf as usize];
                let first: [usize; 3] = std::array::from_fn(|k| ((lo[k] - holder.lo[k]) / step(level)) as usize);
                let block = &all.blocks[fine.leaf as usize];
                if this.leaf == next.leaf && block.face(across, first) != NONE {
                    let f = block.face(across, first);
                    e.faces[n].half = if f == DIRECT || level != leaf.level { 0 } else { half(block, across, first, axis, own, leaf, holder, all.finer[fine.leaf as usize]) };
                    continue;
                }
                if level == leaf.level {
                    e.faces[n].half = half(block, across, first, axis, own, leaf, holder, all.finer[fine.leaf as usize]);
                }
                passed.entry(e.faces[n]).or_default().on.push(*cross);
            }
            for cell in &e.cells[..e.count] {
                let b = &all.blocks[cell.leaf as usize];
                if pieces.count(b.mask(cell.c)) == 0 {
                    blind.entry((cell.leaf, cell.c)).or_default().on.push(*cross);
                }
            }
            let mut to = own;
            to[axis] += 1;
            let at = |c: I3| grid.at(std::array::from_fn(|k| leaf.lo[k] + c[k] * size));
            (e.a, e.b) = (at(own), at(to));
            if !b.is_inside_at(c) {
                std::mem::swap(&mut e.a, &mut e.b);
                e.count |= 8;
            }
            edges.push(e);
        }
    }
    for e in &mut edges {
        let turned = e.count & 8 != 0;
        e.count &= 7;
        let mut ring = Ring { count: e.count, ..Ring::default() };
        for k in 0..e.count {
            let cell = &e.cells[k];
            let b = &all.blocks[cell.leaf as usize];
            ring.verts[k] = if pieces.count(b.mask(cell.c)) == 0 {
                let size = grid.step() * step(all.level(cell)) as f64;
                let lo = grid.at(all.lo(cell));
                let p = blind.get_mut(&(cell.leaf, cell.c)).unwrap();
                *p.vert.get_or_insert_with(|| {
                    let mean = mul(p.on.iter().fold([0.0; 3], |s, x| add(s, x.at)), 1.0 / p.on.len() as f64);
                    verts.push(vert_of(within(mean, lo, size), &p.on.iter().map(|x| x.normal).collect::<Vec<_>>()));
                    verts.len() as u32 - 1
                })
            } else {
                starts[cell.leaf as usize] + b.vert(cell.c, e.axis, e.at[k].0, e.at[k].1, all.finer[cell.leaf as usize], pieces)
            };
        }
        for k in 0..e.count {
            let (this, next, f) = (&e.cells[k], &e.cells[(k + 1) % e.count], &e.faces[k]);
            let across = f.axis as usize;
            if this.leaf == next.leaf {
                let holder = &all.leaves[this.leaf as usize];
                let first: [usize; 3] = std::array::from_fn(|k| ((f.lo[k] - holder.lo[k]) / step(f.level)) as usize);
                let v = all.blocks[this.leaf as usize].face(across, first);
                if v != NONE {
                    ring.faces[k] = if v == DIRECT { v } else { starts[this.leaf as usize] + v + f.half.saturating_sub(1) as u32 };
                    continue;
                }
            }
            let single = |c: &Cell| all.blocks[c.leaf as usize].is_single(c.c, all.finer[c.leaf as usize], pieces);
            let size = grid.step() * step(f.level) as f64;
            let lo = grid.at(f.lo);
            // Both ways it is asked for, it is the same question.
            let (u, v) = (ring.verts[k], ring.verts[(k + 1) % e.count]);
            let (u, v) = (verts[u.min(v) as usize].at, verts[u.max(v) as usize].at);
            let p = passed.get_mut(f).unwrap();
            let vert = *p.vert.get_or_insert_with(|| {
                if f.half == 0 && single(this) && single(next) && through(u, v, across, lo, size) {
                    return DIRECT;
                }
                verts.push(face_vert(&p.on, across, lo, size));
                verts.len() as u32 - 1
            });
            ring.faces[k] = vert;
        }
        if turned {
            turn(&mut ring);
        }
        polygon(&ring, e.a, e.b, &mut verts, &mut tris, &e.cross);
    }
    (verts, tris)
}

/// Which of the two verts of a face an edge on its side goes to, from 1 on, or 0 where there is one.
#[allow(clippy::too_many_arguments)]
fn half(block: &Block, across: usize, first: [usize; 3], axis: usize, own: I3, leaf: &Leaf, holder: &Leaf, finer: Finer) -> u8 {
    if !block.is_double(across, first, finer) {
        return 0;
    }
    let s = step(holder.level);
    let mut c: [usize; 3] = std::array::from_fn(|k| ((leaf.lo[k] + own[k] * s - holder.lo[k]) / s) as usize);
    if !block.is_inside_at(c) {
        c[axis] += 1;
    }
    let b = (across + 2) % 3;
    (c[b] - first[b]) as u8 + 1
}

/// Its triangles by part, with the normals and UVs of their corners.
/// How many pieces it is in, and how many of them are far smaller than the largest: how large those are at most, and a
/// place on the largest of them. What is no larger than `dust`, of a few triangles, is what a thin edge comes to that they can't show, and is left out.
fn crumbs(verts: &[Vert], tris: &mut Vec<Tri>, dust: f64) -> Option<(usize, usize, f64, D3)> {
    fn root(to: &mut [u32], mut i: u32) -> u32 {
        while to[i as usize] != i {
            to[i as usize] = to[to[i as usize] as usize];
            i = to[i as usize];
        }
        i
    }
    let mut to: Vec<u32> = (0..verts.len() as u32).collect();
    for (t, _) in tris.iter() {
        for k in 0..2 {
            let (a, b) = (root(&mut to, t[k]), root(&mut to, t[k + 1]));
            to[a.max(b) as usize] = a.min(b);
        }
    }
    let mut of: FastMap<u32, u32> = FastMap::default();
    let mut boxes: Vec<(Bounds, D3, u32)> = Vec::new();
    // Below 0 for a hollow inside.
    let mut volumes: Vec<f64> = Vec::new();
    for (t, _) in tris.iter() {
        let i = *of.entry(root(&mut to, t[0])).or_insert_with(|| {
            boxes.push((Bounds::EMPTY, verts[t[0] as usize].at, 0));
            volumes.push(0.0);
            boxes.len() as u32 - 1
        });
        boxes[i as usize].2 += 1;
        let [a, b, c] = t.map(|v| sub(verts[v as usize].at, boxes[i as usize].1));
        volumes[i as usize] += dot(a, cross(b, c));
        t.iter().for_each(|v| boxes[i as usize].0.add(verts[*v as usize].at));
    }
    let long = |b: &Bounds| (0..3).map(|k| b.hi[k] - b.lo[k]).fold(0.0, f64::max);
    let most = boxes.iter().map(|b| long(&b.0)).fold(0.0, f64::max);
    if boxes.len() == 1 {
        return None;
    }
    let is_dust = |b: &(Bounds, D3, u32)| b.2 < 40 && long(&b.0) <= dust.min(0.1 * most);
    tris.retain(|(t, _)| !is_dust(&boxes[of[&root(&mut to, t[0])] as usize]));
    let boxes: Vec<_> = boxes.into_iter().zip(volumes).filter(|(b, v)| !is_dust(b) && *v > 0.0).map(|b| b.0).collect();
    let (mut count, mut largest) = (0, (0.0, [0.0; 3]));
    for (size, at) in boxes.iter().map(|b| (long(&b.0), b.1)).filter(|b| b.0 < 0.05 * most) {
        count += 1;
        if size > largest.0 {
            largest = (size, at);
        }
    }
    (count > 0).then_some((boxes.len(), count, largest.0, largest.1))
}

/// The last edit in a list that can break something off.
fn breaker(acts: &[Act], list: &List) -> Option<u32> {
    list.live.iter().rev().find_map(|l| {
        let act = &acts[l.act as usize];
        match (&act.what, &l.inner) {
            (What::Group { acts, .. }, Some(inner)) => breaker(acts, inner).or(Some(act.edit)),
            (What::Paint { .. } | What::Smooth { .. }, _) => None,
            _ => Some(act.edit),
        }
    })
}

fn by_part(verts: &[Vert], tris: &[Tri], parts: usize) -> Corners {
    let mut out = Corners::default();
    // Per vert, the last corner made for it, and per corner the one before.
    let mut last = vec![NONE; verts.len()];
    let mut before: Vec<(u32, u8)> = Vec::new();
    let mut by: Vec<Vec<u32>> = vec![Vec::new(); parts];
    for (t, part) in tris {
        let v = t.map(|v| &verts[v as usize]);
        let n = cross(sub(v[1].at, v[0].at), sub(v[2].at, v[0].at));
        let a = n.map(f64::abs);
        // As a projected UV has it: a little in favour of x and z.
        let axis = if a[1] > a[0] * 1.001 && a[1] > a[2] * 1.001 { 1 } else if a[0] > a[2] * 1.001 { 0 } else { 2 };
        let face = 2 * axis + (n[axis] < 0.0) as usize;
        let near = |m: &[f32; 3]| m[0] as f64 * n[0] + m[1] as f64 * n[1] + m[2] as f64 * n[2];
        let sides = v.map(|v| (1..v.sides as usize).fold(0, |s, i| if near(&v.normals[i]) > near(&v.normals[s]) { i } else { s }));
        for (k, v) in v.iter().enumerate() {
            let side = sides[k];
            let look = (6 * side + face) as u8;
            let mut c = last[t[k] as usize];
            while c != NONE && before[c as usize].1 != look {
                c = before[c as usize].0;
            }
            if c == NONE {
                c = out.positions.len() as u32;
                let p = v.at;
                out.positions.push(p);
                out.normals.push(v.normals[side].map(|v| v as f64));
                out.uvs.push([[-p[2], p[1]], [p[2], p[1]], [p[0], -p[2]], [p[0], p[2]], [p[0], p[1]], [-p[0], p[1]]][face]);
                before.push((last[t[k] as usize], look));
                last[t[k] as usize] = c;
            }
            by[*part as usize].push(c);
        }
    }
    for (part, tris) in by.iter().enumerate().filter(|b| !b.1.is_empty()) {
        out.faces.push((out.indices.len() as u32 / 3, part as u16));
        out.indices.extend_from_slice(tris);
    }
    out
}

