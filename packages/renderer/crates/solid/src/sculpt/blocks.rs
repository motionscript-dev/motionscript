//! The mesh of one block: 8 by 8 by 8 cells of the grid. Each cell the surface passes through gets a corner of the mesh
//! for every piece of surface in it, and each edge of the grid that it crosses gets a polygon around it, between the
//! corners of the cells there.
//!
//! No two triangles cross. A polygon keeps to the space between its edge and the corners around it, and those spaces
//! have no more than their sides in common, as long as the way from one cell's corner to the next goes through the face
//! between the two. Where it doesn't, it gets a corner in that face (after Ju and Udeshi, 2006).

use crate::fast::sort_by_number;
use super::field::{Act, Acts, FAR, List, Stages, Val};
use crate::math::*;

pub const CELLS: usize = 8;
const ROW: usize = CELLS + 1;
const CORNERS: usize = ROW * ROW * ROW;
pub const NONE: u32 = u32::MAX;
/// The way between two cells goes through their face.
pub const DIRECT: u32 = u32::MAX - 1;
/// How near a corner of the mesh comes to the sides of its cell.
const SIDE: f64 = 0.001;

/// How often a block is halved at most, for what is small.
pub const FINEST: u8 = 5;
/// Steps of the grid to a cell of the coarsest blocks.
const STEPS: i32 = 1 << FINEST;

/// Where the grid is. Its smallest step is a cell of the finest blocks.
#[derive(Clone, Copy, Debug)]
pub struct Grid {
    pub cell: f64,
}

pub type I3 = [i32; 3];

impl Grid {
    /// Half a cell off, so that both sides of a figure get the same cells.
    pub fn at(&self, i: I3) -> D3 {
        i.map(|v| (v + STEPS / 2) as f64 * self.step())
    }

    pub fn step(&self) -> f64 {
        self.cell / STEPS as f64
    }
}

/// Steps of the grid along a cell of that level.
pub fn step(level: u8) -> i32 {
    STEPS >> level
}

/// A corner of the mesh. Where a sharp edge runs through it, it has a normal for each side.
#[derive(Clone, Copy, Debug)]
pub struct Vert {
    pub at: D3,
    pub normals: [[f32; 3]; 3],
    pub sides: u8,
}

/// Where the surface crosses an edge of the grid.
#[derive(Clone, Copy, Debug)]
pub struct Cross {
    pub at: D3,
    pub normal: D3,
    pub part: u16,
}

/// All corners of a side.
pub const SIDE_FULL: u128 = (1 << (ROW * ROW)) - 1;

pub struct Block {
    pub verts: Vec<Vert>,
    pub tris: Vec<Tri>,
    /// Which corners of the grid are inside.
    inside: [u64; CORNERS.div_ceil(64)],
    /// Those of each side again: the lower one and the upper one across x, then across y and z.
    pub sides: [u128; 6],
    /// Per cell, its first vert.
    cells: Vec<u16>,
    /// Crossed edges on the outside of the block, whose polygons are made with the blocks around.
    pub rim: Vec<(u16, Cross)>,
    /// Faces between two of its cells that those polygons go through, in order.
    faces: Vec<(u16, u32)>,
}

/// Per cell by which of its corners are inside: the piece of surface each edge belongs to, and how many there are.
pub struct Pieces(Vec<([u8; 12], u8)>);

/// An edge of a cell: along an axis, and where it is on the next two.
fn edge(axis: usize, u: usize, v: usize) -> usize {
    axis * 4 + u + 2 * v
}

fn bit(axis: usize, u: usize, v: usize) -> usize {
    u << ((axis + 1) % 3) | v << ((axis + 2) % 3)
}

impl Pieces {
    pub fn new() -> Pieces {
        Pieces((0..256).map(pieces).collect())
    }

    pub fn count(&self, mask: u8) -> u8 {
        self.0[mask as usize].1
    }

    pub fn of(&self, mask: u8, axis: usize, u: usize, v: usize) -> u8 {
        self.0[mask as usize].0[edge(axis, u, v)]
    }
}

fn pieces(mask: usize) -> ([u8; 12], u8) {
    let inside = |c: usize| mask >> c & 1 == 1;
    let mut root: [u8; 12] = std::array::from_fn(|i| i as u8);
    let crossed = |axis: usize, u: usize, v: usize| inside(bit(axis, u, v)) != inside(bit(axis, u, v) | 1 << axis);
    let mut join = |a: usize, b: usize| {
        let (x, y) = (root[a], root[b]);
        root.iter_mut().filter(|r| **r == x.max(y)).for_each(|r| *r = x.min(y));
    };
    for k in 0..3 {
        let (a, b) = ((k + 1) % 3, (k + 2) % 3);
        for s in 0..2 {
            // Along a at b = 0 and 1, then along b at a = 0 and 1.
            let edges = [(a, 0, s), (a, 1, s), (b, s, 0), (b, s, 1)].map(|(x, u, v)| (edge(x, u, v), crossed(x, u, v)));
            let on: Vec<usize> = edges.iter().filter(|e| e.1).map(|e| e.0).collect();
            match on[..] {
                [x, y] => join(x, y),
                [..] if on.len() == 4 => {
                    // What is inside at two opposite corners isn't joined here. Both cells see it so.
                    for (u, v) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                        if inside(s << k | u << a | v << b) {
                            join(edges[v].0, edges[2 + u].0);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let (mut of, mut count, mut number) = ([255; 12], 0, [255u8; 12]);
    for k in 0..3 {
        for (u, v) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            if crossed(k, u, v) {
                let e = edge(k, u, v);
                let r = root[e] as usize;
                if number[r] == 255 {
                    number[r] = count;
                    count += 1;
                }
                of[e] = number[r];
            }
        }
    }
    (of, count)
}

fn corner(c: [usize; 3]) -> usize {
    c[0] + ROW * (c[1] + ROW * c[2])
}

fn cell(c: [usize; 3]) -> usize {
    c[0] + CELLS * (c[1] + CELLS * c[2])
}

const NEXT: [usize; 3] = [1, ROW, ROW * ROW];

/// Whether something finer lies in a direction, as bits of a 3 by 3 by 3 cube around the block.
pub type Finer = u32;

pub fn towards(d: [i32; 3]) -> usize {
    (d[0] + 1 + 3 * (d[1] + 1) + 9 * (d[2] + 1)) as usize
}

/// Whether anything around has it that touches what lies between two corners of the block's grid.
fn touches(finer: Finer, lo: [usize; 3], hi: [usize; 3]) -> bool {
    if finer == 0 {
        return false;
    }
    let from: I3 = std::array::from_fn(|k| if lo[k] == 0 { -1 } else { 0 });
    let to: I3 = std::array::from_fn(|k| if hi[k] == CELLS { 1 } else { 0 });
    (from[2]..=to[2]).any(|z| (from[1]..=to[1]).any(|y| (from[0]..=to[0]).any(|x| finer >> towards([x, y, z]) & 1 == 1)))
}

/// The verts around an edge, in order, and for each the one in the face to the next, or `DIRECT`.
#[derive(Default)]
pub struct Ring {
    pub verts: [u32; 4],
    pub faces: [u32; 4],
    pub count: usize,
}

/// Its corners, and its part, which is that of the edge it is around. So where two parts meet, all is up to the corners
/// between them, which are put on the border.
pub type Tri = ([u32; 3], u16);

/// The polygon around the edge from `a` to `b`, where `a` is inside. `middle` makes the vert on the edge.
pub fn polygon(ring: &Ring, a: D3, b: D3, verts: &mut Vec<Vert>, tris: &mut Vec<Tri>, cross: &Cross) {
    let n = ring.count;
    let v = &ring.verts;
    if ring.faces[..n].iter().all(|f| *f == DIRECT) {
        let at = |i: usize| verts[v[i] as usize].at;
        let right = |i: usize, j: usize, k: usize| {
            let p = at(i);
            let n = cross_of(sub(at(j), p), sub(at(k), p));
            dot(n, sub(a, p)) < 0.0 && dot(n, sub(b, p)) > 0.0
        };
        if n == 3 {
            if right(0, 1, 2) {
                tris.push(([v[0], v[1], v[2]], cross.part));
                return;
            }
        } else {
            // Along a fold rather than over it, so that its light is no saw. The shorter one where it is as good.
            let turn = |i: usize, k: usize| {
                let (a, b) = (&verts[v[i] as usize].normals[0], &verts[v[k] as usize].normals[0]);
                (0..3).map(|k| (a[k] - b[k]) as f64 * (a[k] - b[k]) as f64).sum::<f64>()
            };
            let long = [len(sub(at(0), at(2))) * (0.02 + turn(0, 2)), len(sub(at(1), at(3))) * (0.02 + turn(1, 3))];
            let first = (long[1] < long[0] * 0.999) as usize;
            for d in [first, 1 - first] {
                let i = |k: usize| (k + d) % 4;
                if right(i(0), i(1), i(2)) && right(i(0), i(2), i(3)) {
                    tris.push(([v[i(0)], v[i(1)], v[i(2)]], cross.part));
                    tris.push(([v[i(0)], v[i(2)], v[i(3)]], cross.part));
                    return;
                }
            }
        }
    }
    let m = verts.len() as u32;
    verts.push(vert_of(cross.at, &[cross.normal]));
    for i in 0..n {
        let (x, f, y) = (v[i], ring.faces[i], v[(i + 1) % n]);
        if f == DIRECT {
            tris.push(([m, x, y], cross.part));
        } else {
            tris.push(([m, x, f], cross.part));
            tris.push(([m, f, y], cross.part));
        }
    }
}

fn cross_of(a: D3, b: D3) -> D3 {
    crate::math::cross(a, b)
}

const SMOOTH: f64 = 0.8;
/// Where the sides in a cell differ less, they are one that bends.
const FLAT: f64 = 0.97;
/// Where they differ less than this, their middle is on the surface as well as can be seen.
const FLATTEST: f64 = 0.995;

/// With the normals around it sorted by side.
pub fn vert_of(at: D3, around: &[D3]) -> Vert {
    let mut sides: [(D3, D3); 3] = [([0.0; 3], [0.0; 3]); 3];
    let mut n = 0;
    for m in around {
        let near = (0..n).find(|i| dot(sides[*i].0, *m) > SMOOTH);
        let i = near.unwrap_or_else(|| {
            if n < 3 {
                sides[n].0 = *m;
                n += 1;
                return n - 1;
            }
            (0..3).fold(0, |a, i| if dot(sides[i].0, *m) > dot(sides[a].0, *m) { i } else { a })
        });
        sides[i].1 = add(sides[i].1, *m);
    }
    let normals = sides.map(|s| unit_or(s.1, s.0).map(|v| v as f32));
    Vert { at, normals, sides: n.max(1) as u8 }
}

/// Whether the way from one to the other goes through a square of the grid across `axis`.
pub fn through(from: D3, to: D3, axis: usize, lo: D3, size: f64) -> bool {
    let t = (lo[axis] - from[axis]) / (to[axis] - from[axis]);
    [(axis + 1) % 3, (axis + 2) % 3].iter().all(|&k| {
        let v = from[k] + (to[k] - from[k]) * t - lo[k];
        v > 1e-6 * size && v < size * (1.0 - 1e-6)
    })
}

/// Into a box, with some room to its sides.
pub fn within(p: D3, lo: D3, size: f64) -> D3 {
    std::array::from_fn(|k| p[k].clamp(lo[k] + SIDE * size, lo[k] + (1.0 - SIDE) * size))
}

struct Work<'a> {
    acts: Acts<'a>,
    /// For each half of the block in every direction.
    lists: Vec<List>,
    stages: &'a mut Stages,
    val: Vec<Val>,
    known: Vec<bool>,
    lo: D3,
    size: f64,
    hair: f64,
    /// Whether to take every shortcut that is almost sure to be right.
    quick: bool,
    /// Whether to go by how the values around a corner grow. It shows where that was wrong.
    guess: bool,
    wrong: bool,
}

/// What counts as outside though it is a hair inside, so that a flat side on the grid is on one side of it. In cells of
/// the whole grid, as a finer block must see a corner as the coarser one beside it does.
const HAIR: f64 = 1e-5;

impl Work<'_> {
    fn point(&self, c: [usize; 3]) -> D3 {
        std::array::from_fn(|k| self.lo[k] + c[k] as f64 * self.size)
    }

    fn sample(&mut self, list: &List, at: [usize; 3], wide: usize) {
        let half = wide as f64 / 2.0;
        let c: D3 = std::array::from_fn(|k| self.lo[k] + (at[k] as f64 + half) * self.size);
        let mut cost = 0;
        let (own, span) = self.acts.near(Some(list), c, half * self.size * 1.7320508076, [2.0 * self.size; 2], &mut cost);
        let all = if span.0 > 0.0 { FAR } else if span.1 < -self.hair { -FAR } else { 0.0 };
        if all != 0.0 {
            self.fill(at, wide, all);
        } else if wide == CELLS || wide > 2 && !self.quick {
            for i in 0..8 {
                self.sample(&own, std::array::from_fn(|k| at[k] + (i >> k & 1) * wide / 2), wide / 2);
            }
        } else if wide == 2 {
            self.each(at, wide, 1, |w, c| w.take(&own, c));
        } else {
            // The outermost, and between them only where those don't already say on which side it is.
            self.each(at, wide, 4, |w, c| w.take(&own, c));
            for by in [2, 1] {
                self.each(at, wide, by, |w, c| {
                    let i = corner(c);
                    if w.known[i] || (0..3).all(|k| c[k] % (2 * by) == 0) {
                        return;
                    }
                    let odd = c.map(|v| v / by & 1);
                    let near = [0.0, 1.0001, 1.4143, 1.7322][odd[0] + odd[1] + odd[2]] * w.size * by as f64;
                    let far = near * own.steep;
                    let mut most = 0.0f64;
                    // What the known ones say it should be, at least and at most.
                    let (mut lo, mut hi) = (f64::MAX, f64::MIN);
                    for k in 0..8usize {
                        if (0..3).all(|a| k >> a & 1 <= odd[a]) {
                            let j = corner(std::array::from_fn(|a| c[a] + by * 2 * (k >> a & 1) - by * odd[a]));
                            let v = &w.val[j];
                            most = if v.d.abs() > most.abs() { v.d } else { most };
                            if w.guess {
                                let there = if w.known[j] { v.d + (0..3).map(|a| v.g[a] * odd[a] as f64 * if k >> a & 1 == 0 { 1.0 } else { -1.0 }).sum::<f64>() * w.size * by as f64 } else { 0.0 };
                                (lo, hi) = (lo.min(there), hi.max(there));
                            }
                        }
                    }
                    // What is left of it must not be so little that it counts as the other side.
                    if most.abs() > far + 2.0 * w.hair {
                        w.val[i].d = if most > 0.0 { most - far } else { most + far };
                    } else if w.guess && lo.max(-hi) > 0.25 * near + (hi - lo) {
                        w.val[i].d = if lo > 0.0 { lo } else { hi };
                    } else {
                        w.take(&own, c);
                    }
                });
            }
        }
        if wide == CELLS / 2 {
            let i = (0..3).map(|k| (at[k] > 0) as usize * [1, 2, 4][k]).sum::<usize>();
            self.lists[i] = own;
        }
    }

    fn each(&mut self, at: [usize; 3], wide: usize, by: usize, what: impl Fn(&mut Self, [usize; 3])) {
        for z in (at[2]..=at[2] + wide).step_by(by) {
            for y in (at[1]..=at[1] + wide).step_by(by) {
                for x in (at[0]..=at[0] + wide).step_by(by) {
                    what(self, [x, y, z]);
                }
            }
        }
    }

    fn fill(&mut self, at: [usize; 3], wide: usize, all: f64) {
        self.each(at, wide, 1, |w, c| {
            let i = corner(c);
            if !w.known[i] {
                w.val[i].d = all;
            }
        });
    }

    fn take(&mut self, list: &List, c: [usize; 3]) {
        let i = corner(c);
        if !self.known[i] {
            self.known[i] = true;
            self.val[i] = self.acts.at(list, self.point(c), self.stages);
        }
    }

    fn at(&mut self, p: D3) -> Val {
        let v = self.raw(p);
        Val { g: unit_or(v.g, [0.0, 1.0, 0.0]), ..v }
    }

    /// With how steep it is.
    fn raw(&mut self, p: D3) -> Val {
        let i = (0..3).map(|k| (p[k] - self.lo[k] > self.size * (CELLS / 2) as f64) as usize * [1, 2, 4][k]).sum::<usize>();
        self.acts.at(&self.lists[i], p, self.stages)
    }

    /// Between two corners, one of which is inside.
    fn cross(&mut self, c: [usize; 3], axis: usize) -> Cross {
        let p = self.point(c);
        let i = corner(c);
        let j = i + NEXT[axis];
        for i in [i, j] {
            if !self.known[i] {
                self.known[i] = true;
                let v = self.raw(self.point([i % ROW, i / ROW % ROW, i / ROW / ROW]));
                // Its side stays as it was told.
                if (v.d < -self.hair) == (self.val[i].d < -self.hair) {
                    self.val[i] = v;
                } else {
                    self.wrong = true;
                }
            }
        }
        let (u, v) = (self.val[i], self.val[j]);
        let size = self.size;
        let on = |t: f64| -> D3 { std::array::from_fn(|k| if k == axis { p[k] + t * size } else { p[k] }) };
        // Where both ends tell the same, it is between them.
        if u.part == v.part && dot(u.g, v.g) > 0.9 * (dot(u.g, u.g) * dot(v.g, v.g)).sqrt() {
            let rise = size * (u.g[axis] + v.g[axis]) / 2.0;
            if (v.d - u.d - rise).abs() < 0.03 * size && (v.d - u.d).abs() > 0.1 * size {
                let t = u.d / (u.d - v.d);
                // It bends between them as its slope changes.
                let bend = size * (v.g[axis] - u.g[axis]) / 2.0;
                let t = (t + bend * t * (1.0 - t) / (v.d - u.d)).clamp(0.0, 1.0);
                return Cross { at: on(t.clamp(SIDE, 1.0 - SIDE)), normal: unit(lerp(u.g, v.g, t)), part: u.part };
            }
        }
        let (mut a, mut b) = ((0.0, u.d), (1.0, v.d));
        let (mut best, mut found) = (f64::MAX, u);
        let mut at = 0.5;
        for n in 0..12 {
            let t = if n > 9 || a.1.abs().max(b.1.abs()) > 8.0 * size { (a.0 + b.0) / 2.0 } else { a.0 + (b.0 - a.0) * a.1 / (a.1 - b.1) };
            let room = 0.5 * SIDE * (b.0 - a.0);
            let t = t.clamp(a.0 + room, b.0 - room);
            let v = self.at(on(t));
            if v.d.abs() < best {
                (best, found, at) = (v.d.abs(), v, t);
            }
            if best < 4e-3 * size {
                break;
            }
            if (v.d < 0.0) == (a.1 < 0.0) {
                (a, b.1) = ((t, v.d), b.1 / 2.0);
            } else {
                (b, a.1) = ((t, v.d), a.1 / 2.0);
            }
        }
        Cross { at: on(at.clamp(SIDE, 1.0 - SIDE)), normal: found.g, part: found.part }
    }

    /// Where two parts meet on the way from a place in a cell to the middle of the other part's edges.
    fn border(&mut self, from: D3, on: &[Cross]) -> D3 {
        let own = self.at(from).part;
        let others = on.iter().filter(|x| x.part != own);
        let count = others.clone().count().max(1) as f64;
        let (mut a, mut b) = (from, mul(others.fold([0.0; 3], |s, x| add(s, x.at)), 1.0 / count));
        for _ in 0..7 {
            let m = lerp(a, b, 0.5);
            *(if self.at(m).part == own { &mut a } else { &mut b }) = m;
        }
        a
    }

    /// The vert of a piece of surface in a cell.
    fn vert(&mut self, c: [usize; 3], on: &[Cross], alone: bool) -> Vert {
        let lo = self.point(c);
        let share = 1.0 / on.len() as f64;
        let mean = mul(on.iter().fold([0.0; 3], |s, x| add(s, x.at)), share);
        let way = unit_or(on.iter().fold([0.0; 3], |s, x| add(s, x.normal)), on[0].normal);
        let normals = |on: &[Cross]| -> Vec<D3> { on.iter().map(|x| x.normal).collect() };
        if !alone {
            return vert_of(within(mean, lo, self.size), &normals(on));
        }
        let onto = |w: &mut Self, p: D3| {
            let v = w.at(p);
            let by = v.d.clamp(-w.size, w.size);
            (within(sub(p, mul(v.g, by)), lo, w.size), v)
        };
        let flat = on.iter().map(|x| dot(x.normal, way)).fold(1.0, f64::min);
        let meet = on.iter().any(|x| x.part != on[0].part);
        if flat > FLATTEST && !meet {
            // The middle of what is on a round surface lies below it, by half of how far below their planes it is.
            let below = share / 2.0 * on.iter().map(|x| dot(x.normal, sub(x.at, mean))).sum::<f64>();
            return vert_of(within(add(mean, mul(way, below)), lo, self.size), &[way]);
        }
        if flat > FLAT {
            let (p, v) = if meet {
                let p = self.border(mean, on);
                onto(self, p)
            } else {
                onto(self, mean)
            };
            // Its own normal, unless it is on a kink that the cell's edges didn't see.
            return if dot(v.g, way) > SMOOTH { vert_of(p, &[v.g]) } else { vert_of(p, &normals(on)) };
        }
        // Where the planes meet, and near the middle where they don't say.
        let mut m = [[0.0; 3]; 3];
        let mut r = [0.0; 3];
        for x in on {
            let (n, d) = (x.normal, dot(x.normal, sub(x.at, mean)));
            for i in 0..3 {
                r[i] += n[i] * d;
                for k in 0..3 {
                    m[i][k] += n[i] * n[k];
                }
            }
        }
        let hold = 0.01 * on.len() as f64;
        (0..3).for_each(|i| m[i][i] += hold);
        let by = Affine { m, at: [0.0; 3] }.inverse().dir(r);
        let p = within(add(mean, by), lo, self.size);
        let v = self.at(p);
        let (p, v) = if v.d.abs() < 0.05 * self.size {
            (p, v)
        } else {
            let (p, _) = onto(self, p);
            onto(self, p)
        };
        // The two sides that differ most. A surface that only bends there faces somewhere between them; one with an edge
        // is on either.
        let pairs = || on.iter().enumerate().flat_map(|(i, a)| on[..i].iter().map(move |b| (a.normal, b.normal)));
        let (a, b) = pairs().fold(([0.0; 3], [0.0; 3]), |m, o| if m.0 == m.1 || dot(o.0, o.1) < dot(m.0, m.1) { o } else { m });
        let least = 0.08 * (1.0 - dot(a, b));
        let bends = |g: D3| 1.0 - dot(g, a) > least && 1.0 - dot(g, b) > least && dot(g, way) > 0.0;
        // Off an edge a distance points away from it, on the side where the edge is the nearest. One that is rounder than
        // that by less than this can't be shown as round.
        if bends(v.g) && [-0.4, 0.4].iter().all(|k| bends(self.at(add(p, mul(way, k * self.size))).g)) {
            if meet {
                let at = self.border(p, on);
                let (p, v) = onto(self, at);
                return vert_of(p, &[v.g]);
            }
            return vert_of(p, &[v.g]);
        }
        vert_of(p, &normals(on))
    }
}

/// `lo` is the block's first corner. A `quick` one may have a side wrong where a blend is steeper than it says, and then
/// it doesn't agree with the blocks around it.
#[allow(clippy::too_many_arguments)]
pub fn block(acts: &[Act], list: &List, grid: &Grid, lo: I3, level: u8, finer: Finer, pieces: &Pieces, quick: bool, stages: &mut Stages) -> Block {
    let mut made = |again: bool| tried(acts, list, grid, lo, level, finer, pieces, quick, again, stages);
    made(false).or_else(|| made(true)).unwrap()
}

/// None if a guess was wrong.
#[allow(clippy::too_many_arguments)]
fn tried(acts: &[Act], list: &List, grid: &Grid, lo: I3, level: u8, finer: Finer, pieces: &Pieces, quick: bool, again: bool, stages: &mut Stages) -> Option<Block> {
    let size = grid.step() * step(level) as f64;
    let mut w = Work {
        acts: Acts(acts),
        lists: vec![list.clone(); 8],
        stages,
        val: vec![Val { d: 0.0, g: [0.0; 3], way: [0.0; 3], part: 0 }; CORNERS],
        known: vec![false; CORNERS],
        lo: grid.at(lo),
        size,
        hair: HAIR * grid.cell,
        quick,
        guess: quick && !again,
        wrong: false,
    };
    w.sample(list, [0; 3], CELLS);
    let mut out = Block { verts: Vec::new(), tris: Vec::new(), inside: [0; CORNERS.div_ceil(64)], sides: [0; 6], cells: vec![u16::MAX; CELLS * CELLS * CELLS], rim: Vec::new(), faces: Vec::new() };
    for i in 0..CORNERS {
        out.inside[i / 64] |= ((w.val[i].d < -w.hair) as u64) << (i % 64);
    }
    out.sides = std::array::from_fn(|n| {
        let (k, from) = (n / 2, n % 2 * CELLS * NEXT[n / 2]);
        let (u, v) = (NEXT[(k + 1) % 3], NEXT[(k + 2) % 3]);
        (0..ROW * ROW).map(|i| (out.is_inside(from + i % ROW * u + i / ROW * v) as u128) << i).sum()
    });
    // Crossed edges, by axis and first corner.
    let mut number = vec![u16::MAX; 3 * CORNERS];
    let mut crosses: Vec<Cross> = Vec::new();
    let mut crossed: Vec<(usize, [usize; 3])> = Vec::new();
    for axis in 0..3 {
        let most: [usize; 3] = std::array::from_fn(|k| if k == axis { CELLS } else { ROW });
        for z in 0..most[2] {
            for y in 0..most[1] {
                for x in 0..most[0] {
                    let i = corner([x, y, z]);
                    if out.is_inside(i) != out.is_inside(i + NEXT[axis]) {
                        number[axis * CORNERS + i] = crosses.len() as u16;
                        crosses.push(w.cross([x, y, z], axis));
                        crossed.push((axis, [x, y, z]));
                    }
                }
            }
        }
    }
    if w.guess && w.wrong {
        return None;
    }
    // Verts of cells.
    for z in 0..CELLS {
        for y in 0..CELLS {
            for x in 0..CELLS {
                let c = [x, y, z];
                let mask = out.mask(c);
                let mut count = pieces.count(mask);
                if count == 0 {
                    continue;
                }
                let one = count > 1 && touches(finer, c, c.map(|v| v + 1));
                count = if one { 1 } else { count };
                out.cells[cell(c)] = out.verts.len() as u16;
                for piece in 0..count {
                    let mut on = [Cross { at: [0.0; 3], normal: [0.0; 3], part: 0 }; 12];
                    let mut n = 0;
                    for axis in 0..3 {
                        for (u, v) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                            let of = pieces.of(mask, axis, u, v);
                            if of == piece || one && of != 255 {
                                let b = bit(axis, u, v);
                                let i = corner(std::array::from_fn(|k| c[k] + (b >> k & 1)));
                                on[n] = crosses[number[axis * CORNERS + i] as usize];
                                n += 1;
                            }
                        }
                    }
                    let v = w.vert(c, &on[..n], count == 1 && !one);
                    out.verts.push(v);
                }
            }
        }
    }
    // Faces between cells.
    let mut faces = vec![NONE; 3 * CORNERS];
    for axis in 0..3 {
        let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
        for i in 1..CELLS {
            for v in 0..CELLS {
                for u in 0..CELLS {
                    let mut c = [0; 3];
                    (c[axis], c[a], c[b]) = (i, u, v);
                    let id = axis * CORNERS + corner(c);
                    let edges = [(a, 0, 0), (a, 0, 1), (b, 0, 0), (b, 1, 0)].map(|(along, u, v)| number[along * CORNERS + corner(c) + u * NEXT[a] + v * NEXT[b]]);
                    if edges.iter().all(|e| *e == u16::MAX) {
                        continue;
                    }
                    let mut before = c;
                    before[axis] -= 1;
                    let on: Vec<Cross> = edges.iter().filter(|e| **e != u16::MAX).map(|e| crosses[*e as usize]).collect();
                    let lo = w.point(c);
                    let split = touches(finer, c, std::array::from_fn(|k| c[k] + (k != axis) as usize));
                    faces[id] = if on.len() == 4 && !split {
                        for v in 0..2 {
                            // The inside corner in this row, and the two edges that meet there.
                            let u = !out.is_inside(corner(c) + v * NEXT[b]) as usize;
                            let on = [crosses[edges[v] as usize], crosses[edges[2 + u] as usize]];
                            out.verts.push(face_vert(&on, axis, lo, size));
                        }
                        out.verts.len() as u32 - 2
                    } else {
                        let (x, y) = (out.cells[cell(before)] as usize, out.cells[cell(c)] as usize);
                        let single = |c: [usize; 3]| pieces.count(out.mask(c)) == 1 || touches(finer, c, c.map(|v| v + 1));
                        if single(before) && single(c) && through(out.verts[x].at, out.verts[y].at, axis, lo, size) {
                            DIRECT
                        } else {
                            out.verts.push(face_vert(&on, axis, lo, size));
                            out.verts.len() as u32 - 1
                        }
                    };
                    if u == 0 || v == 0 || u == CELLS - 1 || v == CELLS - 1 {
                        out.faces.push((id as u16, faces[id]));
                    }
                }
            }
        }
    }
    sort_by_number(&mut out.faces, |f| f.0 as f64);
    for (n, (axis, c)) in crossed.into_iter().enumerate() {
        let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
        if [a, b].iter().any(|k| c[*k] == 0 || c[*k] == CELLS) {
            out.rim.push(((axis * CORNERS + corner(c)) as u16, crosses[n]));
            continue;
        }
        let i = corner(c);
        let starts = out.is_inside(i);
        let mut ring = Ring { count: 4, ..Ring::default() };
        for k in 0..4 {
            // Around it, seen from where it goes to: from the cell before it on both axes.
            let (u, v) = AROUND[k];
            let mut at = c;
            (at[a], at[b]) = (c[a] - u, c[b] - v);
            ring.verts[k] = out.vert(at, axis, u, v, finer, pieces);
            // The face to the next one: across which axis, and its first corner.
            let (across, first) = beside(c, axis, k);
            let f = faces[across * CORNERS + corner(first)];
            ring.faces[k] = if f == DIRECT { f } else { f + out.half(across, first, i, i + NEXT[axis], finer) };
        }
        let (mut p, mut q) = (w.point(c), w.point(std::array::from_fn(|k| c[k] + (k == axis) as usize)));
        if !starts {
            turn(&mut ring);
            std::mem::swap(&mut p, &mut q);
        }
        polygon(&ring, p, q, &mut out.verts, &mut out.tris, &crosses[n]);
    }
    Some(out)
}

/// The cells around an edge by how far they are before it on the next two axes, against the clock seen from its end.
pub const AROUND: [(usize, usize); 4] = [(1, 1), (0, 1), (0, 0), (1, 0)];

/// The face between the kth cell around an edge and the next: across which axis, and its first corner.
pub fn beside<T: Copy + std::ops::Sub<Output = T> + From<bool>>(c: [T; 3], axis: usize, k: usize) -> (usize, [T; 3]) {
    let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
    let mut first = c;
    match k {
        0 => first[b] = c[b] - T::from(true),
        2 => {}
        1 => {}
        _ => first[a] = c[a] - T::from(true),
    }
    (if k % 2 == 0 { a } else { b }, first)
}

/// The other way around.
pub fn turn(r: &mut Ring) {
    let n = r.count;
    r.verts[..n].reverse();
    // The one after the kth is now before it.
    r.faces[..n].reverse();
    r.faces[..n].rotate_left(1);
}

/// In a face, between where it is crossed.
pub fn face_vert(on: &[Cross], axis: usize, lo: D3, size: f64) -> Vert {
    let mean = mul(on.iter().fold([0.0; 3], |s, x| add(s, x.at)), 1.0 / on.len() as f64);
    let mut at = within(mean, lo, size);
    at[axis] = lo[axis];
    vert_of(at, &on.iter().map(|x| x.normal).collect::<Vec<_>>())
}

impl Block {
    fn is_inside(&self, i: usize) -> bool {
        self.inside[i / 64] >> (i % 64) & 1 == 1
    }

    pub fn is_inside_at(&self, c: [usize; 3]) -> bool {
        self.is_inside(corner(c))
    }

    pub fn mask(&self, c: [usize; 3]) -> u8 {
        let i = corner(c);
        (0..8).map(|b| (self.is_inside(i + (b & 1) + (b >> 1 & 1) * ROW + (b >> 2) * ROW * ROW) as u8) << b).sum()
    }

    /// The vert for the piece of surface that crosses one edge of a cell.
    pub fn vert(&self, c: [usize; 3], axis: usize, u: usize, v: usize, finer: Finer, pieces: &Pieces) -> u32 {
        let first = self.cells[cell(c)];
        if first == u16::MAX {
            return NONE;
        }
        let mask = self.mask(c);
        let one = pieces.count(mask) == 1 || touches(finer, c, c.map(|v| v + 1));
        first as u32 + if one { 0 } else { pieces.of(mask, axis, u, v) as u32 }
    }

    /// Whether a cell has one vert, which all its polygons go to.
    pub fn is_single(&self, c: [usize; 3], finer: Finer, pieces: &Pieces) -> bool {
        pieces.count(self.mask(c)) <= 1 || touches(finer, c, c.map(|v| v + 1))
    }

    /// Of a face that is crossed four times, which of its two verts an edge goes to: that of the row its inner end is in.
    pub fn half(&self, across: usize, first: [usize; 3], i: usize, j: usize, finer: Finer) -> u32 {
        if !self.is_double(across, first, finer) {
            return 0;
        }
        let inner = if self.is_inside(i) { i } else { j };
        let b = (across + 2) % 3;
        let row = [inner % ROW, inner / ROW % ROW, inner / ROW / ROW][b];
        (row - first[b]) as u32
    }

    pub fn is_double(&self, across: usize, first: [usize; 3], finer: Finer) -> bool {
        let i = corner(first);
        let (u, v) = (NEXT[(across + 1) % 3], NEXT[(across + 2) % 3]);
        let s = [i, i + u, i + u + v, i + v].map(|i| self.is_inside(i));
        s[0] != s[1] && s[1] != s[2] && s[2] != s[3] && !touches(finer, first, std::array::from_fn(|k| first[k] + (k != across) as usize))
    }

    /// Between two of its cells: a vert, `DIRECT`, or `NONE` if it isn't crossed in this block's grid.
    pub fn face(&self, across: usize, first: [usize; 3]) -> u32 {
        let id = (across * CORNERS + corner(first)) as u16;
        self.faces.binary_search_by_key(&id, |f| f.0).map_or(NONE, |i| self.faces[i].1)
    }

    /// The axis and first corner of an edge on its rim.
    pub fn rim_at(id: u16) -> (usize, [usize; 3]) {
        let (axis, i) = (id as usize / CORNERS, id as usize % CORNERS);
        (axis, [i % ROW, i / ROW % ROW, i / ROW / ROW])
    }

    pub fn room(&self) -> usize {
        size_of::<Block>() + self.verts.len() * size_of::<Vert>() + self.tris.len() * 12 + 1024 + self.rim.len() * size_of::<(u16, Cross)>() + self.faces.len() * 8
    }
}
