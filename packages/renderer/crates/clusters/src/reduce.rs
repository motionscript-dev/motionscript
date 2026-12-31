//! Half the triangles for the same form, in one group whose edge stays as it is. The rules are those of the modeler's
//! `simplify`: a corner moves onto a neighbour where that changes the least, so no new vertices come of it, and edges
//! of the mesh, of its normals and of its UVs only lose corners along themselves. What differs is that many corners
//! move at once, in rounds, and that all lies in a few flat lists: a group has 500 triangles, and there are 40,000.

use crate::NONE;

const FREE: u8 = 0;
/// On an edge to keep, between two others of it.
const LINE: u8 = 1;
const STILL: u8 = 2;

/// Past half the way, a step this many times as dear as that at the half is left for a larger group.
const STEEP: f32 = 30.0;

/// A step that moves the surface by more than this share of a triangle's side takes a part away rather than detail. It
/// waits until nothing else is left to do.
const FAR: f32 = 0.35;

/// As the modeler has it: a turn of the normal by one, over a face, counts as moving it by the root of this share of its size.
const SHADE: f32 = 0.003;

/// A ripple that is flattened is seen in the light long before its height is. So an error is also no less than this share of a face's side
/// times the root of how far its normal is turned: the larger a face is in the picture, the less turn it may have, and one below
/// a pixel may have any, as the light over it is one colour.
const TURN: f32 = 0.3;

type V3 = [f32; 3];

#[inline(always)]
fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline(always)]
fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline(always)]
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Squared distance to planes, times the size of their faces.
#[derive(Clone, Copy, Default)]
struct Quadric {
    /// xx, yy, zz, w
    a: [f32; 4],
    /// xy, yz, zx, -
    b: [f32; 4],
    /// x, y, z, -
    c: [f32; 4],
}

impl Quadric {
    #[inline(always)]
    fn plane(n: V3, p: V3, weight: f32) -> Quadric {
        let (d, [x, y, z]) = (-dot(n, p), n);
        let (wx, wy, wz, wd) = (x * weight, y * weight, z * weight, d * weight);
        Quadric { a: [wx * x, wy * y, wz * z, wd * d], b: [wx * y, wy * z, wz * x, 0.0], c: [wx * d, wy * d, wz * d, 0.0] }
    }
    #[inline(always)]
    fn add(&mut self, o: &Quadric) {
        (0..4).for_each(|i| self.a[i] += o.a[i]);
        (0..4).for_each(|i| self.b[i] += o.b[i]);
        (0..4).for_each(|i| self.c[i] += o.c[i]);
    }
    #[inline(always)]
    fn at(&self, [x, y, z]: V3) -> f32 {
        let (a, b, c) = (&self.a, &self.b, &self.c);
        let rx = c[0] + b[0] * y;
        let ry = c[1] + b[1] * z;
        let rz = c[2] + b[2] * x;
        (a[0] * x * x + a[1] * y * y + a[2] * z * z + a[3] + 2.0 * (rx * x + ry * y + rz * z)).max(0.0)
    }
}

/// The vertices of a tile. Those in one place share its number.
pub struct Corners<'a> {
    pub points: &'a [[f32; 3]],
    pub normals: &'a [[f32; 3]],
    pub uvs: &'a [[f32; 2]],
    pub colors: &'a [u32],
    pub place: &'a [u32],
}

/// A point of the mesh that has gone, to ask how far the surface is from where it was. All of them would be too many:
/// those farthest off are kept, and some of the others.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Sample {
    pub p: [f32; 3],
    /// The place it is near.
    pub at: u32,
    pub shown: Shown,
}

/// What is seen at a point besides where it is: each only where all vertices there agree on it.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Shown {
    /// `folded`, or 0.
    normal: u32,
    /// `tint`, or 0.
    color: u32,
    /// Or not a number.
    uv: [f32; 2],
}

impl Default for Shown {
    fn default() -> Shown {
        Shown { normal: 0, color: 0, uv: [f32::NAN; 2] }
    }
}

impl Shown {
    fn meet(&mut self, o: Shown) {
        if self.normal != o.normal {
            self.normal = 0;
        }
        if self.color != o.color {
            self.color = 0;
        }
        if self.uv != o.uv {
            self.uv = [f32::NAN; 2];
        }
    }
}

/// A colour in light as eyes have it: the root of each channel in eight bits, with a mark on top that says there is one.
pub fn tint(c: V3) -> u32 {
    let [r, g, b] = c.map(|v| (v.clamp(0.0, 1.0).sqrt() * 255.0 + 0.5) as u32);
    1 << 24 | b << 16 | g << 8 | r
}

fn tinted(c: u32) -> V3 {
    [c, c >> 8, c >> 16].map(|v| (v & 255) as f32 / 255.0)
}

/// In 16 bits a side of the octahedron it is on, never 0.
fn folded(n: V3) -> u32 {
    let by = 1.0 / (n[0].abs() + n[1].abs() + n[2].abs()).max(f32::MIN_POSITIVE);
    let [x, y] = [n[0] * by, n[1] * by];
    let side = |v: f32| if v < 0.0 { -1.0 } else { 1.0 };
    let [x, y] = if n[2] < 0.0 { [(1.0 - y.abs()) * side(x), (1.0 - x.abs()) * side(y)] } else { [x, y] };
    let bits = |v: f32| ((v * 0.5 + 0.5) * 65534.0) as u32 + 1;
    bits(x) | bits(y) << 16
}

fn unfolded(n: u32) -> V3 {
    let of = |v: u32| (v as f32 - 1.0) * (2.0 / 65534.0) - 1.0;
    let [x, y] = [of(n & 0xffff), of(n >> 16)];
    let z = 1.0 - x.abs() - y.abs();
    let t = (-z).max(0.0);
    unit([x - if x < 0.0 { -t } else { t }, y - if y < 0.0 { -t } else { t }, z])
}

fn unit(n: V3) -> V3 {
    let by = 1.0 / dot(n, n).sqrt().max(f32::MIN_POSITIVE);
    n.map(|v| v * by)
}

/// Room for one group, used again and again.
#[derive(Default)]
pub struct Reducer {
    /// Per vertex and place of the tile, its number in the group.
    vertex_of: Vec<u16>,
    place_of: Vec<u16>,
    name: Vec<u32>,
    normal: Vec<V3>,
    uv: Vec<[f32; 2]>,
    color: Vec<V3>,
    /// Per vertex of the group, its place, and where it went this round.
    at: Vec<u16>,
    goes: Vec<u16>,
    place: Vec<u32>,
    p: Vec<V3>,
    /// As the tile has it.
    point: Vec<V3>,
    shown: Vec<Shown>,
    kind: Vec<u8>,
    inside: Vec<bool>,
    line: Vec<[u16; 2]>,
    quadric: Vec<Quadric>,
    wide: Vec<f32>,
    went: Vec<u16>,
    touched: Vec<bool>,
    tris: Vec<[u16; 3]>,
    start: Vec<u16>,
    /// Triangle and corner, in the last two bits.
    around: Vec<u16>,
    asks: Vec<(u32, u16, u16)>,
    mark: Vec<u32>,
    marks: u32,
    /// Squared distance, triangle, and which it is.
    found: Vec<(f32, u16, Sample)>,
    /// Spheres about the triangles that are left.
    holds: Vec<[f32; 4]>,
    order: Vec<u64>,
    /// Per triangle that is left where its samples start.
    kept_from: Vec<u16>,
    kept: Vec<Sample>,
}

/// When to leave it at more triangles than asked.
struct Stop {
    early: usize,
    cost: f32,
    /// Cost per size of the faces around it.
    far: f32,
}

const NO: u16 = u16::MAX;

impl Reducer {
    pub fn new(vertices: usize) -> Reducer {
        Reducer { vertex_of: vec![NO; vertices], place_of: vec![NO; vertices], ..Reducer::default() }
    }

    /// Leaves `most` of `tris` or a few more, in `out`, and gives how far that is from `samples` and the corners that went,
    /// at most, or `floor` if that is more. `held` says which places others need where they are. `kept` has the samples to go on with, up to `room`,
    /// each with its triangle.
    pub fn reduce(&mut self, c: &Corners, tris: &[[u32; 3]], samples: &[Sample], room: usize, floor: f32, held: impl Fn(u32) -> bool, most: usize, force: bool, out: &mut Vec<[u32; 3]>) -> f32 {
        let (middle, size) = self.take(c, tris);
        self.index();
        for i in 0..self.p.len() {
            if held(self.place[i]) {
                self.kind[i] = STILL;
            }
        }
        self.edges();
        let mut stop = Stop { early: tris.len() - (tris.len() - most) / 2, cost: f32::MAX, far: f32::MAX };
        if !force {
            let all: f32 = self.wide.iter().sum::<f32>() / 3.0;
            stop.far = FAR * FAR * 2.0 * all / most as f32 / 6.0;
        }
        while self.tris.len() > most && self.round(most, &mut stop) > 0 {
            self.index();
        }
        out.extend(self.tris.iter().map(|t| t.map(|v| self.name[v as usize])));
        let moved = self.moved(samples, room, floor, middle, size);
        for n in &self.name {
            self.vertex_of[*n as usize] = NO;
        }
        for n in &self.place {
            self.place_of[*n as usize] = NO;
        }
        moved
    }

    /// The group in numbers of its own, from its middle and in units of its size.
    fn take(&mut self, c: &Corners, tris: &[[u32; 3]]) -> (V3, f32) {
        (self.name.clear(), self.at.clear(), self.place.clear(), self.tris.clear(), self.normal.clear(), self.p.clear(), self.point.clear(), self.shown.clear());
        (self.uv.clear(), self.color.clear());
        for t in tris {
            let t = t.map(|v| {
                let n = &mut self.vertex_of[v as usize];
                if *n == NO {
                    *n = self.name.len() as u16;
                    self.name.push(v);
                    let normal = c.normals.get(v as usize).copied().unwrap_or_default();
                    let color = c.colors.get(v as usize).copied().unwrap_or_default();
                    let shown = Shown { normal: if normal == [0.0; 3] { 0 } else { folded(normal) }, color, uv: c.uvs.get(v as usize).copied().unwrap_or([f32::NAN; 2]) };
                    self.normal.push(normal);
                    self.uv.push(shown.uv);
                    self.color.push(tinted(color));
                    let place = c.place[v as usize];
                    let n = &mut self.place_of[place as usize];
                    if *n == NO {
                        *n = self.place.len() as u16;
                        self.place.push(place);
                        self.p.push(c.points[v as usize]);
                        self.point.push(c.points[v as usize]);
                        self.shown.push(shown);
                    } else {
                        self.shown[*n as usize].meet(shown);
                    }
                    self.at.push(*n);
                }
                self.vertex_of[v as usize]
            });
            self.tris.push(t);
        }
        let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
        for p in &self.p {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        let middle = [0, 1, 2].map(|k| (lo[k] + hi[k]) * 0.5);
        let size = (0..3).map(|k| hi[k] - lo[k]).fold(f32::MIN_POSITIVE, f32::max);
        let by = 1.0 / size;
        self.p.iter_mut().for_each(|p| *p = sub(*p, middle).map(|v| v * by));
        let places = self.p.len();
        (self.kind.clear(), self.line.clear(), self.quadric.clear(), self.wide.clear(), self.went.clear(), self.goes.clear());
        self.kind.resize(places, FREE);
        self.line.resize(places, [NO; 2]);
        self.quadric.resize(places, Quadric::default());
        self.wide.resize(places, 0.0);
        self.went.extend(0..places as u16);
        self.goes.extend(0..self.name.len() as u16);
        self.mark.resize(places.max(self.mark.len()), 0);
        (middle, size)
    }

    fn index(&mut self) {
        let places = self.p.len();
        self.start.clear();
        self.start.resize(places + 2, 0);
        for t in &self.tris {
            for v in t {
                self.start[self.at[*v as usize] as usize + 2] += 1;
            }
        }
        for i in 2..places + 2 {
            self.start[i] += self.start[i - 1];
        }
        self.around.clear();
        self.around.resize(self.tris.len() * 3, 0);
        for (i, t) in self.tris.iter().enumerate() {
            for (k, v) in t.iter().enumerate() {
                let s = &mut self.start[self.at[*v as usize] as usize + 1];
                self.around[*s as usize] = (i << 2 | k) as u16;
                *s += 1;
            }
        }
    }

    #[inline(always)]
    fn around(&self, p: u16) -> &[u16] {
        &self.around[self.start[p as usize] as usize..self.start[p as usize + 1] as usize]
    }

    /// Vertices of a triangle from one of its corners on.
    #[inline(always)]
    fn from(&self, corner: u16) -> [u16; 3] {
        let t = self.tris[(corner >> 2) as usize];
        match corner & 3 {
            0 => t,
            1 => [t[1], t[2], t[0]],
            _ => [t[2], t[0], t[1]],
        }
    }

    /// What moving each place costs, and which edges are to be kept.
    fn edges(&mut self) {
        self.inside.clear();
        for i in 0..self.p.len() as u16 {
            self.inside.push(self.closed(i));
        }
        for i in 0..self.tris.len() {
            let t = self.tris[i];
            let at = t.map(|v| self.at[v as usize]);
            let p = at.map(|a| self.p[a as usize]);
            let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
            let twice = dot(n, n).sqrt();
            let n = if twice > 0.0 { n.map(|v| v / twice) } else { [0.0; 3] };
            let q = Quadric::plane(n, p[0], twice / 12.0);
            for k in 0..3 {
                self.quadric[at[k] as usize].add(&q);
                self.wide[at[k] as usize] += twice * 0.5;
            }
            for k in 0..3 {
                let l = (k + 1) % 3;
                let (a, b) = (at[k], at[l]);
                if self.inside[a as usize] || self.inside[b as usize] || self.kind[a as usize] == STILL && self.kind[b as usize] == STILL {
                    continue;
                }
                // The triangles on the other side, and whether another has this side too.
                let (mut other, mut others, mut twins) = ([NO; 2], 0, 0);
                for c in self.around(b) {
                    let f = self.from(*c);
                    if self.at[f[1] as usize] == a {
                        (other, others) = ([f[1], f[0]], others + 1);
                    }
                    twins += (self.at[f[2] as usize] == a) as u32;
                }
                if others == 1 && twins == 1 && other == [t[k], t[l]] {
                    continue;
                }
                if others > 1 || twins > 1 {
                    (self.kind[a as usize], self.kind[b as usize]) = (STILL, STILL);
                    continue;
                }
                // Where both sides have the same vertex, a crease or seam only ends.
                if others == 0 || other[0] != t[k] {
                    self.keep(a, b);
                }
                if others == 0 {
                    self.keep(b, a);
                }
                let along = sub(p[l], p[k]);
                let side = cross(along, n);
                let long = dot(side, side).sqrt();
                if long > 0.0 {
                    // Leaving it sideways costs as much as leaving its faces.
                    let q = Quadric::plane(side.map(|v| v / long), p[k], dot(along, along) * 0.5);
                    self.quadric[a as usize].add(&q);
                    self.quadric[b as usize].add(&q);
                }
            }
        }
        for i in 0..self.p.len() {
            if self.kind[i] == LINE && self.line[i][1] == NO {
                self.kind[i] = STILL;
            }
        }
    }

    /// Whether the triangles around a place are plainly one fan, with nothing to keep: each vertex that one of them has
    /// next, another has last. False says nothing.
    fn closed(&self, p: u16) -> bool {
        let around = self.around(p);
        let Some(own) = around.first().map(|c| self.from(*c)[0]) else { return false };
        let (mut sum, mut nexts) = (0u32, 0u64);
        let mix = |v: u16| (v as u32 + 1).wrapping_mul(0x9e37_79b1);
        for c in around {
            let [v, next, last] = self.from(*c);
            let bit = 1 << (next & 63);
            if v != own || nexts & bit != 0 {
                return false;
            }
            nexts |= bit;
            sum = sum.wrapping_add(mix(next) ^ mix(next) >> 15).wrapping_sub(mix(last) ^ mix(last) >> 15);
        }
        sum == 0
    }

    fn keep(&mut self, a: u16, b: u16) {
        let (kind, line) = (&mut self.kind[a as usize], &mut self.line[a as usize]);
        if *kind == STILL || line.contains(&b) {
            return;
        }
        *kind = LINE;
        match line.iter().position(|v| *v == NO) {
            Some(i) => line[i] = b,
            None => *kind = STILL,
        }
    }

    #[inline(always)]
    fn may(&self, a: u16, b: u16) -> bool {
        match self.kind[a as usize] {
            FREE => true,
            LINE => self.line[a as usize].contains(&b),
            _ => false,
        }
    }

    /// Moves what costs least, no corner twice. Gives how many triangles went.
    fn round(&mut self, most: usize, stop: &mut Stop) -> usize {
        self.asks.clear();
        for t in &self.tris {
            for (k, l) in [(0, 1), (1, 2), (2, 0)] {
                let (a, b) = (self.at[t[k] as usize], self.at[t[l] as usize]);
                // Inside, both sides come by here; on an open edge only one.
                if a > b && !(self.kind[a as usize] == LINE && self.kind[b as usize] != FREE) {
                    continue;
                }
                let (there, back) = (self.may(a, b), self.may(b, a));
                if !there && !back {
                    continue;
                }
                let turn = sub(self.normal[t[k] as usize], self.normal[t[l] as usize]);
                let tone = sub(self.color[t[k] as usize], self.color[t[l] as usize]);
                let turn = SHADE * (dot(turn, turn) + dot(tone, tone));
                let (pa, pb) = (self.p[a as usize], self.p[b as usize]);
                let far = sub(pa, pb);
                let far = dot(far, far);
                let mut q = self.quadric[a as usize];
                q.add(&self.quadric[b as usize]);
                let cost = |p: V3, wide: f32| q.at(p) + turn * wide * wide + 1e-6 * far * far;
                let to_b = if there { cost(pb, self.wide[a as usize]) } else { f32::MAX };
                let to_a = if back { cost(pa, self.wide[b as usize]) } else { f32::MAX };
                if to_b.min(to_a) > stop.far * (self.wide[a as usize] + self.wide[b as usize]) {
                    continue;
                }
                self.asks.push(if to_b <= to_a { (to_b.to_bits(), a, b) } else { (to_a.to_bits(), b, a) });
            }
        }
        if self.asks.is_empty() {
            return 0;
        }
        let goal = self.tris.len() - most;
        // Each takes two triangles, and more than half of them stand in each other's way.
        let first = (goal * 2).min(self.asks.len());
        if first < self.asks.len() {
            self.asks.select_nth_unstable(first);
        }
        self.asks[..first].sort_unstable();
        // What costs more than twice what the last one should can wait for the next round.
        let enough = self.asks.get(goal / 2).map_or(f32::MAX, |a| 2.0 * f32::from_bits(a.0));
        self.touched.clear();
        self.touched.resize(self.p.len(), false);
        let (mut gone, mut done) = (0, 0);
        for i in 0..self.asks.len() {
            if i == first {
                if done > 0 {
                    break;
                }
                self.asks[first..].sort_unstable();
            }
            let (cost, from, to) = self.asks[i];
            if gone >= goal || done > 0 && f32::from_bits(cost) > enough || f32::from_bits(cost) > stop.cost {
                break;
            }
            if self.touched[from as usize] || self.touched[to as usize] {
                continue;
            }
            let Some(n) = self.step(from, to) else { continue };
            gone += n;
            done += 1;
            if stop.cost == f32::MAX && self.tris.len() - gone <= stop.early {
                stop.cost = STEEP * f32::from_bits(cost);
            }
        }
        if done == 0 {
            return 0;
        }
        let (at, goes) = (&self.at, &self.goes);
        self.tris.retain_mut(|t| {
            *t = t.map(|v| goes[v as usize]);
            let [a, b, c] = t.map(|v| at[v as usize]);
            a != b && b != c && c != a
        });
        done
    }

    fn step(&mut self, from: u16, to: u16) -> Option<usize> {
        let now = |v: u16| self.at[self.goes[v as usize] as usize];
        if self.around(from).len() + self.around(to).len() > 24 && self.around(from).len() > 4 {
            return None;
        }
        let marks = self.marks + 1;
        let mut mark = std::mem::take(&mut self.mark);
        for c in self.around(to) {
            let [_, x, y] = self.from(*c);
            let (x, y) = (now(x), now(y));
            if x != y {
                mark[x as usize] = marks;
                mark[y as usize] = marks;
            }
        }
        (self.mark, self.marks) = (mark, marks);
        let now = |v: u16| self.at[self.goes[v as usize] as usize];
        // Which vertex takes the place of which: two at most, one to each side of a kept edge.
        let mut takes = [[NO; 2]; 2];
        let mut gone = 0;
        for c in self.around(from) {
            let [own, x, y] = self.from(*c);
            let (px, py) = (now(x), now(y));
            if px == py {
                continue;
            }
            let id = if px == to { self.goes[x as usize] } else if py == to { self.goes[y as usize] } else { continue };
            gone += 1;
            match takes.iter_mut().find(|t| t[0] == own || t[0] == NO) {
                Some(t) if t[1] == NO || t[1] == id => *t = [own, id],
                _ => return None,
            }
        }
        if gone == 0 {
            return None;
        }
        let (pf, pt) = (self.p[from as usize], self.p[to as usize]);
        // Next to both there may only be corners of the triangles that go.
        let mut common = [NO; 4];
        let mut commons = 0;
        for c in self.around(from) {
            let [own, x, y] = self.from(*c);
            let (px, py) = (now(x), now(y));
            if px == py {
                continue;
            }
            for v in [px, py] {
                if self.mark[v as usize] == marks && v != to && v != from && !common[..commons].contains(&v) {
                    if commons == gone.min(4) {
                        return None;
                    }
                    common[commons] = v;
                    commons += 1;
                }
            }
            if px == to || py == to {
                continue;
            }
            if takes[0][0] != own && takes[1][0] != own {
                return None;
            }
            let (x, y) = (self.p[px as usize], self.p[py as usize]);
            let side = sub(y, x);
            let (a, b) = (cross(side, sub(pf, x)), cross(side, sub(pt, x)));
            let (aa, bb, ab) = (dot(a, a), dot(b, b), dot(a, b));
            // Not turned over, and no thinner than a needle unless it was one.
            if ab <= 0.0 || ab * ab <= 0.25 * aa * bb {
                return None;
            }
            let (u, v) = (sub(pt, x), sub(pt, y));
            let long = dot(side, side).max(dot(u, u)).max(dot(v, v));
            if bb < 0.0004 * long * long && bb < 0.25 * aa {
                return None;
            }
        }
        if commons != gone {
            return None;
        }
        for [a, b] in takes.into_iter().filter(|t| t[0] != NO) {
            self.goes[a as usize] = b;
        }
        if self.kind[from as usize] == LINE {
            let line = self.line[from as usize];
            let other = if line[0] == to { line[1] } else { line[0] };
            self.line[to as usize].iter_mut().filter(|v| **v == from).for_each(|v| *v = other);
            self.line[other as usize].iter_mut().filter(|v| **v == from).for_each(|v| *v = to);
        }
        let q = self.quadric[from as usize];
        self.quadric[to as usize].add(&q);
        self.wide[to as usize] += self.wide[from as usize];
        self.went[from as usize] = to;
        (self.touched[from as usize], self.touched[to as usize]) = (true, true);
        Some(gone)
    }

    fn moved(&mut self, samples: &[Sample], room: usize, floor: f32, middle: V3, size: f32) -> f32 {
        self.index();
        for i in 0..self.p.len() {
            let mut to = self.went[i];
            while self.went[to as usize] != to {
                to = self.went[to as usize];
            }
            self.went[i] = to;
        }
        let mut found = std::mem::take(&mut self.found);
        found.clear();
        self.holds.clear();
        let gone = (0..self.p.len()).filter(|i| self.went[*i] as usize != *i).map(|i| (self.p[i], i as u16, self.point[i], self.shown[i]));
        let by = 1.0 / size;
        let before = samples.iter().map(|s| (sub(s.p, middle).map(|v| v * by), self.place_of[s.at as usize], s.p, s.shown));
        // Only the farthest counts, so what is nearer than another needn't be looked at closely.
        let mut most = floor * by * floor * by;
        let (mut turned, mut slid) = ((0.0f32, 0u32), (0.0f32, 0u32));
        for (p, at, own, shown) in before.chain(gone) {
            let (mut far, mut tri, mut at) = self.near(p, self.went[at as usize], most);
            if far > most {
                if self.holds.is_empty() {
                    self.holds.extend(self.tris.iter().map(|t| around(t.map(|v| self.p[self.at[v as usize] as usize]))));
                }
                let mut reach = far.sqrt();
                for (i, t) in self.tris.iter().enumerate() {
                    let [x, y, z, r] = self.holds[i];
                    let d = sub(p, [x, y, z]);
                    if dot(d, d) > (reach + r) * (reach + r) {
                        continue;
                    }
                    let d = from_triangle(p, t.map(|v| self.p[self.at[v as usize] as usize]));
                    if d < far {
                        (far, tri, at) = (d, i as u16, self.at[t[0] as usize]);
                        reach = far.sqrt();
                    }
                }
                most = most.max(far);
            }
            if shown != Shown::default() {
                let t = self.tris[tri as usize];
                let on = On::new(p, t.map(|v| self.p[self.at[v as usize] as usize]));
                if shown.normal != 0 {
                    let n = unit(on.mix(t.map(|v| self.normal[v as usize])));
                    turned.0 += (2.0 - 2.0 * dot(n, unfolded(shown.normal))).max(0.0) * on.wide * on.wide;
                }
                if shown.color != 0 {
                    let off = sub(on.mix(t.map(|v| self.color[v as usize])), tinted(shown.color));
                    turned.0 += dot(off, off) * on.wide * on.wide;
                }
                turned.1 += (shown.normal != 0 || shown.color != 0) as u32;
                if !shown.uv[0].is_nan() {
                    slid = (slid.0 + on.slid(t.map(|v| self.uv[v as usize]), shown.uv), slid.1 + 1);
                }
            }
            found.push((far, tri, Sample { p: own, at: self.place[at as usize], shown }));
        }
        if found.len() > room {
            let worst = room / 4;
            self.order.clear();
            self.order.extend(found.iter().enumerate().map(|(i, f)| (!f.0.to_bits() as u64) << 32 | i as u64));
            self.order.select_nth_unstable(worst);
            let (kept, left) = self.order.split_at_mut(worst);
            kept.iter().for_each(|o| found[*o as u32 as usize].0 = -1.0);
            let (left, want) = (left.len(), room - worst);
            // Of the others some from everywhere: they come from one cluster after another.
            let (mut seen, mut taken) = (0, 0);
            found.retain(|f| {
                if f.0 < 0.0 {
                    return true;
                }
                seen += 1;
                let take = seen * want / left > taken;
                taken += take as usize;
                take
            });
        }
        // By triangle.
        self.kept_from.clear();
        self.kept_from.resize(self.tris.len() + 2, 0);
        found.iter().for_each(|f| self.kept_from[f.1 as usize + 2] += 1);
        (2..self.kept_from.len()).for_each(|i| self.kept_from[i] += self.kept_from[i - 1]);
        self.kept.clear();
        self.kept.resize(found.len(), Sample::default());
        for f in &found {
            let at = &mut self.kept_from[f.1 as usize + 1];
            self.kept[*at as usize] = f.2;
            *at += 1;
        }
        self.found = found;
        // Always more than below it, by what rounding can't undo: a view that takes this one has to leave those.
        let mean = |(sum, of): (f32, u32)| (sum / of.max(1) as f32).sqrt();
        (most.sqrt().max(TURN * mean(turned).sqrt()).max(mean(slid)) * size).max(floor * 1.001)
    }

    /// The samples kept that are nearest to a triangle of what was left.
    pub fn kept_by(&self, tri: usize) -> &[Sample] {
        &self.kept[self.kept_from[tri] as usize..self.kept_from[tri + 1] as usize]
    }

    /// The nearest triangle that is found going from corner to corner, and a corner of it. The first
    /// within `enough` will do.
    fn near(&self, p: V3, from: u16, enough: f32) -> (f32, u16, u16) {
        let (mut best, mut tri, mut at) = (f32::MAX, 0, from);
        for _ in 0..6 {
            let mut better = false;
            for c in self.around(at) {
                let far = from_triangle(p, self.tris[(c >> 2) as usize].map(|v| self.p[self.at[v as usize] as usize]));
                if far < best {
                    (best, tri, better) = (far, c >> 2, true);
                    if best <= enough {
                        return (best, tri, at);
                    }
                }
            }
            if !better {
                break;
            }
            let far = |v: u16| {
                let d = sub(p, self.p[v as usize]);
                dot(d, d)
            };
            let [a, b, c] = self.tris[tri as usize].map(|v| self.at[v as usize]);
            let next = [b, c].into_iter().fold(a, |n, v| if far(v) < far(n) { v } else { n });
            if next == at {
                break;
            }
            at = next;
        }
        if best == f32::MAX {
            // Its part is gone altogether: as far as it was wide.
            let d = sub(p, self.p[from as usize]);
            return (dot(d, d), 0, self.tris.first().map_or(from, |t| self.at[t[0] as usize]));
        }
        (best, tri, at)
    }
}

fn around([a, b, c]: [V3; 3]) -> [f32; 4] {
    let m = [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) * (1.0 / 3.0));
    let r = [a, b, c].map(|v| sub(v, m)).map(|d| dot(d, d)).into_iter().fold(0.0, f32::max);
    [m[0], m[1], m[2], r.sqrt() * 1.000_01]
}

/// Where on a triangle a point is.
struct On {
    /// Its share of the second corner and of the third.
    v: f32,
    w: f32,
    sides: [V3; 2],
    /// Twice how large the triangle is.
    wide: f32,
}

impl On {
    fn new(p: V3, [a, b, c]: [V3; 3]) -> On {
        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
        let (d00, d01, d11, d20, d21) = (dot(ab, ab), dot(ab, ac), dot(ac, ac), dot(ap, ab), dot(ap, ac));
        let all = (d00 * d11 - d01 * d01).max(f32::MIN_POSITIVE);
        let v = ((d11 * d20 - d01 * d21) / all).clamp(0.0, 1.0);
        let w = ((d00 * d21 - d01 * d20) / all).clamp(0.0, 1.0 - v);
        On { v, w, sides: [ab, ac], wide: all.sqrt() }
    }

    fn mix(&self, [a, b, c]: [V3; 3]) -> V3 {
        [0, 1, 2].map(|k| a[k] * (1.0 - self.v - self.w) + b[k] * self.v + c[k] * self.w)
    }

    /// How far a picture that lay with `uv` here has slid, squared.
    fn slid(&self, [a, b, c]: [[f32; 2]; 3], uv: [f32; 2]) -> f32 {
        let (ab, ac) = ([b[0] - a[0], b[1] - a[1]], [c[0] - a[0], c[1] - a[1]]);
        let off = [0, 1].map(|k| uv[k] - a[k] - ab[k] * self.v - ac[k] * self.w);
        let all = ab[0] * ac[1] - ab[1] * ac[0];
        // No picture can be told apart where all of it is one point or line. Nor can it slide farther than off the triangle.
        if all.abs() < 1e-12 {
            return 0.0;
        }
        let (v, w) = ((off[0] * ac[1] - off[1] * ac[0]) / all, (ab[0] * off[1] - ab[1] * off[0]) / all);
        let by = [0, 1, 2].map(|k| self.sides[0][k] * v + self.sides[1][k] * w);
        dot(by, by).min(self.wide)
    }
}

/// Squared distance.
fn from_triangle(p: V3, [a, b, c]: [V3; 3]) -> f32 {
    let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
    let (d00, d01, d11, d20, d21) = (dot(ab, ab), dot(ab, ac), dot(ac, ac), dot(ap, ab), dot(ap, ac));
    let all = d00 * d11 - d01 * d01;
    let (v, w) = (d11 * d20 - d01 * d21, d00 * d21 - d01 * d20);
    if v >= 0.0 && w >= 0.0 && v + w <= all && all > 0.0 {
        let n = cross(ab, ac);
        let d = dot(n, ap);
        return d * d / dot(n, n);
    }
    let edge = |ab: V3, ap: V3| {
        let t = (dot(ap, ab) / dot(ab, ab).max(f32::MIN_POSITIVE)).clamp(0.0, 1.0);
        let d = sub(ap, ab.map(|v| v * t));
        dot(d, d)
    };
    edge(ab, ap).min(edge(ac, ap)).min(edge(sub(c, b), sub(p, b)))
}

/// A place all groups want.
pub const MANY: u32 = NONE - 1;
