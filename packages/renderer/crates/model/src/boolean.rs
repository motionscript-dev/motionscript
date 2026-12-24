//! Booleans over any number of solids at once.
//!
//! 1. Every triangle is cut by the triangles that cross it, or lie in its plane, into convex pieces.
//! 2. A piece is kept if the solid is on exactly one side of it, which a ray through it counts.
//! 3. Pieces of one plane and surface are joined again and filled with few triangles.
//! 4. Only now are corners rounded to the grid.
//!
//! Steps 1 to 3 are exact, so the pieces kept are the true boundary: closed,
//! with no case that needs a tolerance. Rounding moves corners but not what
//! they connect, so the result is still closed and can be cut again.
//!
//! It can fold over itself by about a grid unit, though. Resolving such folds
//! makes corners that are rounded into more folds, and a chain of rounded
//! steps grows without end. So by default a solid is cut only by the others
//! (`Mode::Carry`): the result's winding number is a product of the operands'
//! (`a + b - ab` for a union), a product's boundary is each factor's boundary
//! times the other factors, and that sum is closed whatever a factor's own
//! surface does. `Mode::Resolve` cuts everything by everything, and turns any
//! closed surface into the boundary of where its winding number is positive.

use crate::bvh::{Aabb, Bvh, Reach};
use crate::exact::{APPROX, Dir, Plane, Point, V3};
use crate::fast::{FastMap, sort_ids, sort_numbers};
use crate::solid::{FLIPPED, Solid};
use crate::triangulate::{Edge, triangulate};
use std::borrow::Cow;

#[derive(Clone, Debug)]
pub enum Expr {
    Solid(Solid),
    Union(Vec<Expr>),
    /// The first without the others.
    Subtract(Vec<Expr>),
    Intersect(Vec<Expr>),
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    Carry,
    Resolve,
}

/// For surfaces of a cutter that look like what they cut into.
pub trait Cutters {
    fn asks(&self, surface: u32) -> bool;
    /// The surface it becomes, given one of the solid it cuts into there: for the innermost subtraction first, then for
    /// those around that.
    fn settle(&self, surface: u32, into: &[u32]) -> u32;
    /// A number for what the surface looks like.
    fn look(&self, surface: u32) -> usize;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    /// Why `Carry` could not finish and `Resolve` had to.
    pub resolved: Option<&'static str>,
    pub tris_in: usize,
    /// Triangles that touch another part, and so went through the exact path.
    pub touched: usize,
    pub pieces: usize,
    pub rays: usize,
    /// Triangles whose normal turned around when their corners were rounded.
    pub turned: usize,
    /// Corners that met another when rounded.
    pub welded: usize,
    /// Small steps taken, some 6 ns each.
    pub work: u64,
}

/// What the booleans of one model may take together, so that a thousand solids in one place end in an error and not in a
/// hang.
pub struct Limits {
    /// Of `Stats::work`: some three seconds natively. A building of 185,000 triangles takes a third of it.
    pub work: u64,
    /// Bytes one boolean or detail step may fill, roughly. What a detail step leaves is taken off it for good.
    pub room: usize,
}

impl Limits {
    /// Asks for `work` and `room` for each of so many triangles, before anything is made. Whether there is as much.
    pub fn take(&mut self, tris: u64, work: u64, room: u64) -> bool {
        let work = tris * work;
        let fits = work <= self.work && tris * room <= self.room as u64;
        self.work -= if fits { work } else { 0 };
        fits
    }
}

/// Bytes a triangle that goes in takes, and a point, whose numerators may be elsewhere.
pub const PER_TRIANGLE: usize = 400;
const PER_POINT: usize = 320;

impl Default for Limits {
    fn default() -> Limits {
        Limits { work: 500_000_000, room: 500_000_000 }
    }
}

pub const TOO_MANY: &str = "too many surfaces meet, counting the steps cut before this one; use fewer `segments`, combine fewer parts in one step, or leave what needn't be one solid side by side in a `group`";

#[derive(Clone, Copy, PartialEq)]
enum Op {
    Union,
    Subtract,
    Intersect,
}

/// Which operands a point is in decides whether it is in the result.
struct Logic {
    /// Per node, its parent and whether it is the parent's first child. Operands come first, children before parents.
    parent: Vec<(u32, bool)>,
    ops: Vec<(Op, u32)>,
    operands: usize,
    /// Per node, whether an odd number of subtractions turn it inside out.
    inverted: Vec<bool>,
}

const NONE: u32 = u32::MAX;

impl Logic {
    fn new<'a>(expr: &'a Expr, solids: &mut Vec<&'a Solid>) -> Logic {
        fn leaves<'a>(e: &'a Expr, solids: &mut Vec<&'a Solid>) {
            match e {
                Expr::Solid(s) => solids.push(s),
                Expr::Union(c) | Expr::Subtract(c) | Expr::Intersect(c) => c.iter().for_each(|c| leaves(c, solids)),
            }
        }
        fn node(e: &Expr, l: &mut Logic, seen: &mut usize) -> u32 {
            let (op, children) = match e {
                Expr::Solid(_) => {
                    *seen += 1;
                    return *seen as u32 - 1;
                }
                Expr::Union(c) => (Op::Union, c),
                Expr::Subtract(c) => (Op::Subtract, c),
                Expr::Intersect(c) => (Op::Intersect, c),
            };
            let ids: Vec<u32> = children.iter().map(|c| node(c, l, seen)).collect();
            let id = l.parent.len() as u32;
            l.parent.push((NONE, false));
            l.ops.push((op, ids.len() as u32));
            for (i, c) in ids.iter().enumerate() {
                l.parent[*c as usize] = (id, i == 0);
            }
            id
        }
        leaves(expr, solids);
        let operands = solids.len();
        let mut l = Logic { parent: vec![(NONE, false); operands], ops: Vec::new(), operands, inverted: Vec::new() };
        node(expr, &mut l, &mut 0);
        l.inverted = vec![false; l.parent.len()];
        for id in (0..l.parent.len()).rev() {
            let (parent, first) = l.parent[id];
            if parent != NONE {
                let cut = l.ops[parent as usize - operands].0 == Op::Subtract && !first;
                l.inverted[id] = l.inverted[parent as usize] != cut;
            }
        }
        l
    }

    /// Where surfaces of `i` and `j` coincide, which one a point going up
    /// crosses first. Any one order gives a closed result; this one lets faces
    /// that cancel do so, and gives a face both share to the earlier operand.
    fn crosses_first(&self, i: u32, up_i: i32, j: u32, up_j: i32) -> bool {
        let (mut a, mut b) = (i, j);
        while a != b {
            if a < b { a = self.parent[a as usize].0 } else { b = self.parent[b as usize].0 }
        }
        let union = (self.ops[a as usize - self.operands].0 == Op::Union) != self.inverted[a as usize];
        let up = |o: u32, up: i32| (up > 0) != self.inverted[o as usize];
        let (a, b) = (up(i, up_i), up(j, up_j));
        if a != b { a != union } else { (i < j) == (a != union) }
    }

    /// How the result's winding number follows operand `i`'s, given the others'. It is linear in each.
    fn share(&self, i: u32, others: &[(u32, i64)]) -> i64 {
        struct Sum {
            id: u32,
            first: i64,
            rest: i64,
            all: i64,
            count: u32,
        }
        let mut path = vec![i];
        while self.parent[path[path.len() - 1] as usize].0 != NONE {
            path.push(self.parent[path[path.len() - 1] as usize].0);
        }
        let mut sums: Vec<Sum> = Vec::new();
        let mut todo: Vec<(u32, i64)> = others.iter().filter(|o| o.1 != 0).copied().collect();
        while !todo.is_empty() {
            let at = (0..todo.len()).min_by_key(|&n| todo[n].0).unwrap();
            let (id, mut v) = todo.swap_remove(at);
            if path.contains(&id) {
                continue;
            }
            if id as usize >= self.operands {
                let (op, children) = self.ops[id as usize - self.operands];
                let s = sums.iter().find(|s| s.id == id).unwrap();
                v = match op {
                    Op::Union => 1 - s.rest * (1 - s.first),
                    Op::Subtract => s.first * s.rest,
                    Op::Intersect if s.count == children => s.all,
                    Op::Intersect => 0,
                };
            }
            if v == 0 {
                continue;
            }
            let (parent, first) = self.parent[id as usize];
            let s = match sums.iter().position(|s| s.id == parent) {
                Some(n) => &mut sums[n],
                None => {
                    sums.push(Sum { id: parent, first: 0, rest: 1, all: 1, count: 0 });
                    todo.push((parent, 0));
                    sums.last_mut().unwrap()
                }
            };
            if first { s.first = v } else { s.rest *= 1 - v }
            s.all *= v;
            s.count += 1;
        }
        let mut share = 1;
        for w in path.windows(2) {
            let (op, children) = self.ops[w[1] as usize - self.operands];
            let none = Sum { id: 0, first: 0, rest: 1, all: 1, count: 0 };
            let s = sums.iter().find(|s| s.id == w[1]).unwrap_or(&none);
            share *= match op {
                Op::Union => (1 - s.first) * s.rest,
                Op::Subtract if self.parent[w[0] as usize].1 => s.rest,
                Op::Subtract => -s.first * s.rest,
                Op::Intersect if s.count == children - 1 => s.all,
                Op::Intersect => 0,
            };
        }
        share
    }

    /// Every operation is false where all its children are, so only parents of true nodes are visited.
    fn holds(&self, inside: &mut Vec<u32>) -> bool {
        let mut counts: Vec<(u32, u32, bool)> = Vec::new();
        while !inside.is_empty() {
            let at = (0..inside.len()).min_by_key(|&i| inside[i]).unwrap();
            let id = inside.swap_remove(at);
            if id as usize >= self.operands {
                let (op, children) = self.ops[id as usize - self.operands];
                let (_, count, first) = *counts.iter().find(|c| c.0 == id).unwrap();
                let truth = match op {
                    Op::Union => true,
                    Op::Subtract => first && count == 1,
                    Op::Intersect => count == children,
                };
                if !truth {
                    continue;
                }
            }
            let (parent, first) = self.parent[id as usize];
            if parent == NONE {
                return true;
            }
            match counts.iter_mut().find(|c| c.0 == parent) {
                Some(c) => {
                    c.1 += 1;
                    c.2 |= first;
                }
                None => {
                    counts.push((parent, 1, first));
                    inside.push(parent);
                }
            }
        }
        false
    }
}

impl Logic {
    /// For a point outside cutter `i` and inside just the operands in `inside`: the operand it is in of the solid `i` is
    /// taken from, the first if there are several, and so on for every subtraction around that.
    fn cut_into(&self, i: u32, inside: &[u32]) -> Vec<u32> {
        // Per node, how many of its children are true, whether its first is, and the first operand in those.
        let mut counts: Vec<(u32, u32, bool, u32)> = Vec::new();
        let mut firsts: Vec<(u32, u32)> = Vec::new();
        let mut todo: Vec<(u32, u32)> = inside.iter().map(|&o| (o, o)).collect();
        while let Some(at) = (0..todo.len()).min_by_key(|&n| todo[n].0) {
            let (id, mut operand) = todo.swap_remove(at);
            if id as usize >= self.operands {
                let (op, children) = self.ops[id as usize - self.operands];
                let &(_, count, first, least) = counts.iter().find(|c| c.0 == id).unwrap();
                operand = least;
                if (op == Op::Subtract && !(first && count == 1)) || (op == Op::Intersect && count < children) {
                    continue;
                }
            }
            let (parent, first) = self.parent[id as usize];
            if parent == NONE {
                continue;
            }
            if first {
                firsts.push((parent, operand));
            }
            match counts.iter_mut().find(|c| c.0 == parent) {
                Some(c) => *c = (parent, c.1 + 1, c.2 | first, c.3.min(operand)),
                None => {
                    counts.push((parent, 1, first, operand));
                    todo.push((parent, 0));
                }
            }
        }
        let mut out = Vec::new();
        let mut at = self.parent[i as usize];
        while at.0 != NONE {
            if !at.1 && self.ops[at.0 as usize - self.operands].0 == Op::Subtract {
                out.extend(firsts.iter().find(|f| f.0 == at.0).map(|f| f.1));
            }
            at = self.parent[at.0 as usize];
        }
        out
    }
}

struct Tri {
    v: [V3; 3],
    /// Across all operands.
    id: [u32; 3],
    operand: u32,
    surface: u32,
    plane: Plane,
    axis: usize,
    up: i32,
}

impl Tri {
    fn edge(&self, i: usize) -> Plane {
        Plane::edge(self.v[i], self.v[(i + 1) % 3], self.axis, self.up)
    }

    fn reach(&self) -> Reach {
        let side = |e: usize| {
            let p = self.edge(e);
            (p.n.map(|n| n as f64), p.d as f64)
        };
        Reach { around: Aabb::of(&self.v), sides: [side(0), side(1), side(2)] }
    }

    /// In one plane, facing either way.
    fn level_with(&self, o: &Tri) -> bool {
        let (a, b) = (&self.plane, &o.plane);
        (a.d == b.d && a.n == b.n) || (a.d == -b.d && a.n == b.n.map(|n| -n))
    }
}

/// A line to cut along, from one point to another.
struct Cut {
    plane: Plane,
    ends: [Point; 2],
}

enum Contact {
    None,
    /// Meets only where the two are joined in their own solid.
    Joined,
    Touch,
}

/// How `c` meets `t`, and where it cuts it.
fn contact(t: &Tri, t_edges: &[Plane; 3], c: &Tri, cuts: &mut Vec<Cut>) -> Contact {
    let sc = [0, 1, 2].map(|i| t.plane.side_v(c.v[i]));
    if sc == [1; 3] || sc == [-1; 3] {
        return Contact::None;
    }
    let st = [0, 1, 2].map(|i| c.plane.side_v(t.v[i]));
    if st == [1; 3] || st == [-1; 3] {
        return Contact::None;
    }
    let mut shared = [None; 3];
    let mut joins = 0;
    if t.operand == c.operand {
        for i in 0..3 {
            shared[i] = (0..3).find(|&j| t.id[j] == c.id[i]);
            joins += shared[i].is_some() as usize;
        }
    }
    let outside = |p: V3, e: usize| t_edges[e].side_v(p) < 0;

    if sc == [0; 3] {
        let c_edges = [0, 1, 2].map(|i| Plane::edge(c.v[i], c.v[(i + 1) % 3], c.axis, c.up));
        if (0..3).any(|e| c.v.iter().all(|&p| outside(p, e)) || t.v.iter().all(|&p| c_edges[e].side_v(p) < 0)) {
            return Contact::None;
        }
        if joins == 2 {
            // Neighbours, unless the third corner is on the same side of the shared edge.
            let (i, j) = (shared.iter().flatten().next().unwrap(), shared.iter().flatten().nth(1).unwrap());
            let e = if (i + 1) % 3 == *j { *i } else { *j };
            let far = (0..3).find(|&i| shared[i].is_none()).unwrap();
            if outside(c.v[far], e) {
                return Contact::Joined;
            }
        } else if joins == 1 {
            let at = shared.iter().flatten().next().copied().unwrap();
            let near = [at, (at + 2) % 3];
            let mut others = (0..3).filter(|&i| shared[i].is_none()).map(|i| c.v[i]);
            let (p, q) = (others.next().unwrap(), others.next().unwrap());
            let split = near.iter().any(|&e| t_edges[e].side_v(p) <= 0 && t_edges[e].side_v(q) <= 0);
            if split && near.iter().any(|&e| outside(p, e)) && near.iter().any(|&e| outside(q, e)) {
                return Contact::Joined;
            }
        }
        for (i, plane) in c_edges.into_iter().enumerate() {
            let s = t.v.map(|p| plane.side_v(p));
            if s.contains(&1) && s.contains(&-1) {
                cuts.push(Cut { plane, ends: [Point::grid(c.v[i]), Point::grid(c.v[(i + 1) % 3])] });
            }
        }
        return Contact::Touch;
    }

    if joins == 2 {
        return Contact::Joined;
    }
    let mut ends: Vec<Point> = Vec::with_capacity(2);
    let mut from_shared = false;
    for i in 0..3 {
        if sc[i] == 0 {
            from_shared |= shared[i].is_some();
            ends.push(Point::grid(c.v[i]));
        }
        if sc[i] * sc[(i + 1) % 3] < 0 {
            ends.push(Point::meet(&t.plane, &c.plane, &c.edge(i)));
        }
    }
    if joins == 1 && from_shared {
        let at = shared.iter().flatten().next().copied().unwrap();
        let away = |p: &Point| t_edges[at].side(p) < 0 || t_edges[(at + 2) % 3].side(p) < 0;
        let corner = Point::grid(t.v[at]);
        if ends.iter().all(|p| p.same(&corner) || away(p)) {
            return Contact::Joined;
        }
    }
    if ends.len() < 2 {
        return if (0..3).any(|e| t_edges[e].side(&ends[0]) < 0) { Contact::None } else { Contact::Touch };
    }
    if t_edges.iter().any(|e| ends.iter().all(|p| e.side(p) < 0)) {
        return Contact::None;
    }
    if st.contains(&1) && st.contains(&-1) {
        let e1 = ends.pop().unwrap();
        let e0 = ends.pop().unwrap();
        cuts.push(Cut { plane: c.plane.clone(), ends: [e0, e1] });
    }
    Contact::Touch
}

#[derive(Clone, Default)]
struct Poly {
    corners: Vec<u32>,
    /// From each corner to the next: a plane, and whether its negative side is the inside.
    edges: Vec<(u32, bool)>,
}

enum Node {
    Split { plane: u32, below: u32, above: u32 },
    Leaf(Poly),
}

/// One triangle being cut.
struct Pieces {
    points: Vec<Point>,
    planes: Vec<Plane>,
    nodes: Vec<Node>,
}

impl Pieces {
    fn new(t: &Tri, edges: [Plane; 3]) -> Pieces {
        let whole = Poly { corners: vec![0, 1, 2], edges: vec![(0, false), (1, false), (2, false)] };
        Pieces { points: t.v.map(Point::grid).to_vec(), planes: edges.to_vec(), nodes: vec![Node::Leaf(whole)] }
    }

    /// Bytes it takes, roughly.
    fn room(&self) -> usize {
        self.points.len() * PER_POINT + self.planes.len() * size_of::<Plane>() + self.nodes.len() * 200
    }

    /// Returns how many nodes it looked at.
    fn cut(&mut self, base: &Plane, cut: &Cut, stack: &mut Vec<u32>) -> u64 {
        let mut seen = 0;
        let id = self.planes.len() as u32;
        self.planes.push(cut.plane.clone());
        let [e0, e1] = &cut.ends;
        stack.clear();
        stack.push(0);
        while let Some(n) = stack.pop() {
            seen += 1;
            let poly = match &self.nodes[n as usize] {
                Node::Split { plane, below, above } => {
                    let p = &self.planes[*plane as usize];
                    let (a, b) = (p.side(e0), p.side(e1));
                    if a > 0 || b > 0 {
                        stack.push(*above);
                    }
                    if a < 0 || b < 0 {
                        stack.push(*below);
                    }
                    continue;
                }
                Node::Leaf(p) => p,
            };
            let misses = poly.edges.iter().any(|&(e, neg)| {
                let s = if neg { -1 } else { 1 };
                let e = &self.planes[e as usize];
                e.side(e0) * s <= 0 && e.side(e1) * s <= 0
            });
            if misses {
                continue;
            }
            let plane = &self.planes[id as usize];
            let sides: Vec<i32> = poly.corners.iter().map(|&c| plane.side(&self.points[c as usize])).collect();
            if !(sides.contains(&1) && sides.contains(&-1)) {
                continue;
            }
            let (mut above, mut below) = (Poly::default(), Poly::default());
            let put = |p: &mut Poly, c: u32, e: (u32, bool)| {
                p.corners.push(c);
                p.edges.push(e);
            };
            for i in 0..sides.len() {
                let (s, next) = (sides[i], sides[(i + 1) % sides.len()]);
                let (c, e) = (poly.corners[i], poly.edges[i]);
                if s >= 0 {
                    put(&mut above, c, if s == 0 && next < 0 { (id, false) } else { e });
                }
                if s <= 0 {
                    put(&mut below, c, if s == 0 && next > 0 { (id, true) } else { e });
                }
                if s * next < 0 {
                    let x = self.points.len() as u32;
                    self.points.push(Point::meet(base, &self.planes[e.0 as usize], plane));
                    put(&mut above, x, if s > 0 { (id, false) } else { e });
                    put(&mut below, x, if s < 0 { (id, true) } else { e });
                }
            }
            let at = self.nodes.len() as u32;
            self.nodes.push(Node::Leaf(below));
            self.nodes.push(Node::Leaf(above));
            self.nodes[n as usize] = Node::Split { plane: id, below: at, above: at + 1 };
        }
        seen
    }
}

/// Points, each once.
#[derive(Default)]
struct Pool {
    points: Vec<Point>,
    grid: FastMap<V3, u32>,
    /// Off-grid points by the 1/256 cell they are in, chained through `next`.
    cells: FastMap<[i64; 3], u32>,
    next: Vec<u32>,
}

impl Pool {
    fn grid(&mut self, v: V3) -> u32 {
        *self.grid.entry(v).or_insert_with(|| {
            self.points.push(Point::grid(v));
            self.next.push(NONE);
            self.points.len() as u32 - 1
        })
    }

    fn add(&mut self, p: &Point) -> u32 {
        if let crate::exact::Exact::Grid(v) = p.exact {
            return self.grid(v);
        }
        // Two approximations of one point can fall either side of a cell wall.
        let lo = p.c.map(|v| (v * 256.0 + 0.37 - 1e-3).floor() as i64);
        let hi = p.c.map(|v| (v * 256.0 + 0.37 + 1e-3).floor() as i64);
        for x in lo[0]..=hi[0] {
            for y in lo[1]..=hi[1] {
                for z in lo[2]..=hi[2] {
                    let mut at = self.cells.get(&[x, y, z]).copied().unwrap_or(NONE);
                    while at != NONE {
                        if self.points[at as usize].same(p) {
                            return at;
                        }
                        at = self.next[at as usize];
                    }
                }
            }
        }
        let id = self.points.len() as u32;
        let cell = p.c.map(|v| (v * 256.0 + 0.37).floor() as i64);
        self.points.push(p.clone());
        self.next.push(self.cells.insert(cell, id).unwrap_or(NONE));
        id
    }
}

/// A boundary edge of a flat region, the region on its left.
#[derive(Clone, Copy)]
struct Rim {
    from: u32,
    to: u32,
    line: u32,
    neg: bool,
    group: u32,
    /// Part of an input triangle's own edge: three times the triangle, plus the edge, plus one. Otherwise 0.
    own: u32,
}

struct Group {
    /// A triangle in its plane, and whether the region faces the other way.
    tri: u32,
    flip: bool,
    surface: u32,
}

/// In the order of their groups, otherwise as they are.
fn by_group(rims: &[Rim], groups: usize) -> Vec<Rim> {
    let mut at = vec![0u32; groups + 1];
    rims.iter().for_each(|r| at[r.group as usize + 1] += 1);
    (0..groups).for_each(|g| at[g + 1] += at[g]);
    let mut out = rims.to_vec();
    for r in rims {
        out[at[r.group as usize] as usize] = *r;
        at[r.group as usize] += 1;
    }
    out
}

/// Drops edges the region has on both sides.
fn cancel(rims: &mut Vec<Rim>) {
    let mut open: FastMap<(u32, u32, u32), u32> = FastMap::default();
    let mut keep = vec![true; rims.len()];
    for (i, r) in rims.iter().enumerate() {
        if let Some(j) = open.remove(&(r.group, r.to, r.from)) {
            keep[i] = false;
            keep[j as usize] = false;
        } else {
            open.insert((r.group, r.from, r.to), i as u32);
        }
    }
    let mut i = 0;
    rims.retain(|_| {
        i += 1;
        keep[i - 1]
    });
}

/// A tree of solids over a tree of triangles in each.
struct Forest {
    around: Vec<Aabb>,
    solids: Bvh,
    /// With the number of its first triangle.
    trees: Vec<(Bvh, u32)>,
}

/// What it takes to look at a run of four boxes.
const PER_LOOK: u64 = 3;

/// Up to so many solids it is quicker to look at each than to go down the tree.
const FEW: usize = 48;

impl Forest {
    fn new(tris: &[Tri], boxes: &[Aabb], operands: usize) -> Forest {
        let mut around = vec![Aabb::EMPTY; operands];
        let mut trees = Vec::with_capacity(operands);
        let mut at = 0;
        for (o, all) in around.iter_mut().enumerate() {
            let end = at + tris[at..].iter().take_while(|t| t.operand as usize == o).count();
            boxes[at..end].iter().for_each(|b| all.join(b));
            trees.push((Bvh::new(&boxes[at..end]), at as u32));
            at = end;
        }
        Forest { solids: Bvh::new(&around), around, trees }
    }

    /// The solids that reach into `q` or lie one step from it, as a corner's own box does.
    fn beside(&self, q: &Aabb, stack: &mut Vec<(u32, u32)>, out: &mut Vec<u32>) {
        out.clear();
        let wider = Aabb { lo: q.lo.map(|v| v - 1), hi: q.hi.map(|v| v + 1) };
        self.solids.query(&wider, stack, |o| out.push(o));
    }

    /// The triangles of some of the solids in `among` that reach into `q`.
    /// The work it took.
    fn query(&self, q: &Reach, among: &[u32], stack: &mut Vec<(u32, u32)>, mut skip: impl FnMut(u32) -> bool, mut hit: impl FnMut(u32)) -> u64 {
        let mut work = 0;
        for &o in among {
            if self.around[o as usize].meets(&q.around) && !skip(o) {
                let (tree, base) = &self.trees[o as usize];
                let mut hits = 0;
                tree.reach(q, stack, |t| {
                    hit(t + base);
                    hits += 1;
                });
                work += PER_LOOK * tree.looks.take() + 10 * hits;
            }
        }
        work
    }

    /// Upwards from `at`, through the solids whose box holds it, all of which are in `among`. The turns of any other
    /// add up to nothing.
    fn ray(&self, at: &Aabb, k: usize, among: &[u32], stack: &mut Vec<(u32, u32)>, mut hit: impl FnMut(u32)) -> u64 {
        let mut ray = *at;
        ray.hi[k] = i32::MAX;
        let mut work = 0;
        let mut through = |o: u32, stack: &mut Vec<(u32, u32)>| {
            let (tree, base) = &self.trees[o as usize];
            tree.query(&ray, stack, |t| hit(t + base));
            work += PER_LOOK * tree.looks.take();
        };
        if among.len() <= FEW {
            among.iter().filter(|o| self.around[**o as usize].meets(at)).for_each(|&o| through(o, stack));
            return work;
        }
        let mut found = Vec::new();
        self.solids.query(at, stack, |o| found.push(o));
        found.into_iter().for_each(|o| through(o, stack));
        work
    }
}

struct Arrangement<'a> {
    tris: Vec<Tri>,
    forest: Forest,
    logic: Logic,
    mode: Mode,
    stats: &'a mut Stats,
    cutters: Option<&'a dyn Cutters>,
    /// Per operand, whether a surface of it asks.
    asking: Vec<bool>,
    /// Lists for `Cutters::settle`; `Keep::into` counts from 1.
    into: Vec<Vec<u32>>,
    into_of: FastMap<Vec<u32>, u32>,
    /// Per cutter and operand it cuts into, a surface of that.
    met: FastMap<(u32, u32), u32>,
    /// Per operand cut into, its first surface, and whether all look the same.
    first: FastMap<u32, (u32, bool)>,
}

/// How often a piece is in the result's boundary: as it is, or facing the other way.
#[derive(Clone, Copy)]
struct Keep {
    flip: bool,
    times: u32,
    /// Sets apart pieces that may lie on each other; 0 where they can't.
    layer: u32,
    /// Into `Arrangement::into`, or 0.
    into: u32,
}

impl Arrangement<'_> {
    /// Whether the piece of `t` with a corner at `v`, between directions `a` and `b`, bounds the result. Asks about a
    /// point inside the piece as close to `v` as you like, so no real point has
    /// to be found and the ray never meets an edge.
    fn bounds(&mut self, t: usize, v: &Point, a: &Dir, b: &Dir, among: &[u32], stack: &mut Vec<(u32, u32)>) -> Option<Keep> {
        self.stats.rays += 1;
        let (k, up) = (self.tris[t].axis, self.tris[t].up);
        let side = |p: &Plane| match p.side(v) {
            0 => match p.along(a) {
                0 => p.along(b),
                s => s,
            },
            s => s,
        };
        let at = Aabb { lo: v.c.map(|c| (c - 0.01).floor() as i32), hi: v.c.map(|c| (c + 0.01).ceil() as i32) };
        let (i, j) = ((k + 1) % 3, (k + 2) % 3);
        // Per operand: turns above the piece, and turns lying on it.
        let mut hits: Vec<(u32, i32, i32)> = Vec::new();
        let mut first = true;
        let mut below_twins = 0;
        let carry = self.mode == Mode::Carry;
        let tris = &self.tris;
        let mut asked = 0;
        let work = self.forest.ray(&at, k, among, stack, |c| {
            asked += 1;
            let tri = &tris[c as usize];
            let out = tri.plane.n[k].signum() as i32;
            if !first || out == 0 {
                return;
            }
            // Floating point sees most that miss by a wide margin, or are met well inside.
            let mut inside = true;
            for e in 0..3 {
                let (a, b) = (tri.v[e], tri.v[(e + 1) % 3]);
                let (x, y) = ((b[i] - a[i]) as f64, (b[j] - a[j]) as f64);
                let turn = (x * (v.c[j] - a[j] as f64) - y * (v.c[i] - a[i] as f64)) * out as f64;
                let unsure = APPROX * (x.abs() + y.abs()) + turn.abs() * 1e-14;
                if turn < -unsure {
                    return;
                }
                inside &= turn > unsure;
            }
            if !inside && (0..3).any(|i| side(&Plane::edge(tri.v[i], tri.v[(i + 1) % 3], k, out)) <= 0) {
                return;
            }
            let s = side(&tri.plane) * out;
            if s > 0 {
                return;
            }
            if s == 0 && (c as usize) < t {
                first &= carry;
                below_twins += (tri.operand == tris[t].operand && out == up) as u32;
            }
            let at = match hits.iter().position(|h| h.0 == tri.operand) {
                Some(i) => i,
                None => {
                    hits.push((tri.operand, 0, 0));
                    hits.len() - 1
                }
            };
            if s < 0 {
                hits[at].1 += out;
            } else {
                hits[at].2 += out;
            }
        });
        self.stats.work += work + 50 + asked * 3 + (hits.len() * hits.len()) as u64;
        if carry {
            let mut inside = Vec::new();
            let keep = self.carried(t, &hits, below_twins, &mut inside)?;
            return Some(Keep { into: self.list(t, &inside), ..keep });
        }
        if !first {
            return None; // A twin in the same place speaks for both.
        }
        let mut over: Vec<u32> = hits.iter().filter(|h| h.1 > 0).map(|h| h.0).collect();
        let mut under: Vec<u32> = hits.iter().filter(|h| h.1 + h.2 > 0).map(|h| h.0).collect();
        let both = (over.clone(), under.clone());
        let (over, under) = (self.logic.holds(&mut over), self.logic.holds(&mut under));
        if over == under {
            return None;
        }
        let into = self.list(t, if over { &both.0 } else { &both.1 });
        Some(Keep { flip: over == (up > 0), times: 1, layer: 0, into })
    }

    /// What the piece of `t` cuts into, being inside just the operands in `inside`.
    fn list(&mut self, t: usize, inside: &[u32]) -> u32 {
        let i = self.tris[t].operand;
        if !self.asking[i as usize] {
            return 0;
        }
        let list: Vec<u32> = self.logic.cut_into(i, inside).into_iter().map(|j| self.met(i, j)).collect();
        self.stats.work += (10 * list.len() + inside.len() * inside.len()) as u64;
        let next = self.into.len() as u32 + 1;
        let at = *self.into_of.entry(list.clone()).or_insert(next);
        if at == next {
            self.into.push(list);
        }
        at
    }

    /// The first surface of `j` that `i` touches. One solid may have several looks when it was joined before.
    fn met(&mut self, i: u32, j: u32) -> u32 {
        if let Some(s) = self.met.get(&(i, j)) {
            return *s;
        }
        let surfaces = |o: u32| {
            let from = self.forest.trees[o as usize].1 as usize;
            self.tris[from..].iter().take_while(move |t| t.operand == o)
        };
        let (first, same) = self.first.get(&j).copied().unwrap_or_else(|| {
            let look = |s: u32| self.cutters.map(|c| c.look(s & !FLIPPED));
            let first = surfaces(j).map(|t| t.surface & !FLIPPED).min().unwrap_or(0);
            (first, surfaces(j).all(|t| look(t.surface) == look(first)))
        });
        let mut met = NONE;
        let mut asked = 0;
        if !same {
            let mut stack = Vec::new();
            for t in surfaces(i) {
                let edges = [t.edge(0), t.edge(1), t.edge(2)];
                asked += 10 + self.forest.query(&t.reach(), &[j], &mut stack, |_| false, |c| {
                    let c = &self.tris[c as usize];
                    if c.surface & !FLIPPED < met && matches!(contact(t, &edges, c, &mut Vec::new()), Contact::Touch) {
                        met = c.surface & !FLIPPED;
                    }
                });
            }
        }
        self.stats.work += asked;
        self.first.insert(j, (first, same));
        let s = if met == NONE { first } else { met };
        self.met.insert((i, j), s);
        s
    }

    /// The surface of `t` in a piece of it.
    fn surface(&self, t: &Tri, into: u32) -> u32 {
        match self.cutters {
            Some(c) if into > 0 => c.settle(t.surface & !FLIPPED, &self.into[into as usize - 1]) | t.surface & FLIPPED,
            _ => t.surface,
        }
    }

    /// Lists in `inside` the other operands the piece is in.
    fn carried(&self, t: usize, hits: &[(u32, i32, i32)], below_twins: u32, inside: &mut Vec<u32>) -> Option<Keep> {
        let i = self.tris[t].operand;
        let own = hits.iter().find(|h| h.0 == i).map_or(1, |h| h.2);
        // Operands with a surface right here. Should their pairwise order run in a circle, go by number.
        let mut here: Vec<(u32, i32)> = hits.iter().filter(|h| h.0 != i && h.2 != 0).map(|h| (h.0, h.2)).collect();
        here.push((i, own));
        let rank = |j: (u32, i32)| here.iter().filter(|&&o| o.0 != j.0 && self.logic.crosses_first(o.0, o.1, j.0, j.1)).count();
        let ranks: Vec<usize> = here.iter().map(|&j| rank(j)).collect();
        let ordered = (0..ranks.len()).all(|n| ranks.contains(&n));
        let mut plain = here.len() <= 2 && below_twins == 0;
        let others: Vec<(u32, i64)> = hits
            .iter()
            .filter(|h| h.0 != i)
            .map(|&(j, above, on)| {
                let crossed = on == 0 || if ordered { self.logic.crosses_first(j, on, i, own) } else { j < i };
                plain &= (0..2).contains(&above) && (0..2).contains(&(above + on));
                (j, (if crossed { above } else { above + on }) as i64)
            })
            .collect();
        let share = self.logic.share(i, &others);
        if share == 0 {
            return None;
        }
        let times = share.unsigned_abs() as u32;
        plain &= times == 1;
        inside.extend(others.iter().filter(|o| o.1 > 0).map(|o| o.0));
        Some(Keep { flip: share < 0, times, into: 0, layer: if plain { 0 } else { 1 + i * 256 + below_twins * 16 } })
    }
}

/// Makes corners in one place one corner, and drops triangles that leaves with only two.
fn weld(s: &mut Solid) {
    let mut seen: FastMap<V3, u32> = FastMap::default();
    let ids: Vec<u32> = s.verts.iter().enumerate().map(|(i, v)| *seen.entry(*v).or_insert(i as u32)).collect();
    let tris: Vec<([u32; 3], u32)> = s
        .tris
        .iter()
        .zip(&s.surface)
        .map(|(t, f)| (t.map(|v| ids[v as usize]), *f))
        .filter(|(t, _)| t[0] != t[1] && t[1] != t[2] && t[2] != t[0])
        .collect();
    (s.tris, s.surface) = tris.into_iter().unzip();
}

/// Joins triangles without area to a neighbour, as long as that helps.
fn remove_flat(s: &mut Solid) {
    let mut flat: Vec<u32> = (0..s.tris.len() as u32).filter(|&t| Plane::of(&s.corners(t as usize)).is_none()).collect();
    if flat.is_empty() {
        return;
    }
    let mut at: FastMap<(u32, u32), Vec<u32>> = FastMap::default();
    let ends = |t: [u32; 3]| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])];
    for (i, t) in s.tris.iter().enumerate() {
        ends(*t).iter().for_each(|e| at.entry(*e).or_default().push(i as u32));
    }
    let mut left = flat.len() * 8;
    while let Some(f) = flat.pop() {
        let t = s.tris[f as usize];
        if left == 0 {
            break;
        }
        left -= 1;
        if t[0] == t[1] || Plane::of(&s.corners(f as usize)).is_some() {
            continue;
        }
        // The corner between the other two, and the triangle across from it.
        let far = |a: u32, b: u32| (0..3).map(|i| (s.verts[a as usize][i] as i64 - s.verts[b as usize][i] as i64).pow(2)).sum::<i64>();
        let k = (0..3).max_by_key(|&k| far(t[(k + 1) % 3], t[(k + 2) % 3])).unwrap();
        let (b, c, a) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
        // The flat one runs c -> a, so its neighbour runs a -> c.
        let Some(&n) = at.get(&(a, c)).and_then(|v| v.iter().find(|&&n| n != f)) else { continue };
        let u = s.tris[n as usize];
        let d = *u.iter().find(|&&v| v != a && v != c).unwrap();
        for (i, t) in [(f, t), (n, u)] {
            ends(t).iter().for_each(|e| at.get_mut(e).unwrap().retain(|&o| o != i));
        }
        if d == b {
            // They are each other's back.
            s.tris[f as usize] = [0; 3];
            s.tris[n as usize] = [0; 3];
            continue;
        }
        let surface = s.surface[n as usize];
        for (i, t) in [(f, [a, b, d]), (n, [b, c, d])] {
            s.tris[i as usize] = t;
            s.surface[i as usize] = surface;
            ends(t).iter().for_each(|e| at.entry(*e).or_default().push(i));
            flat.push(i);
        }
    }
    let mut i = 0;
    let tris = &s.tris;
    s.surface.retain(|_| {
        i += 1;
        tris[i - 1][0] != tris[i - 1][1]
    });
    s.tris.retain(|t| t[0] != t[1]);
}

/// The solid without triangles that have no area.
pub fn without_flats(s: &Solid) -> Cow<'_, Solid> {
    if (0..s.tris.len()).all(|t| Plane::of(&s.corners(t)).is_some()) {
        return Cow::Borrowed(s);
    }
    let mut s = s.clone();
    weld(&mut s);
    remove_flat(&mut s);
    Cow::Owned(s)
}

pub fn evaluate(expr: &Expr) -> Result<(Solid, Stats), &'static str> {
    evaluate_for(expr, None, &mut Limits::default())
}

pub fn evaluate_for(expr: &Expr, cutters: Option<&dyn Cutters>, limits: &mut Limits) -> Result<(Solid, Stats), &'static str> {
    let carried = arrange(expr, Mode::Carry, cutters, limits).and_then(|r| if r.0.closed() { Ok(r) } else { Err("open edges") });
    carried.or_else(|why| {
        if why == TOO_MANY {
            return Err(why);
        }
        let (s, stats) = arrange(expr, Mode::Resolve, cutters, limits)?;
        Ok((s, Stats { resolved: Some(why), ..stats }))
    })
}

pub fn evaluate_in(expr: &Expr, mode: Mode) -> Result<(Solid, Stats), &'static str> {
    arrange(expr, mode, None, &mut Limits::default())
}

pub fn arrange(expr: &Expr, mode: Mode, cutters: Option<&dyn Cutters>, limits: &mut Limits) -> Result<(Solid, Stats), &'static str> {
    let mut stats = Stats::default();
    let solid = arrange_in(expr, mode, cutters, limits, &mut stats);
    limits.work = limits.work.saturating_sub(stats.work);
    Ok((solid?, stats))
}

fn arrange_in(expr: &Expr, mode: Mode, cutters: Option<&dyn Cutters>, limits: &Limits, stats: &mut Stats) -> Result<Solid, &'static str> {
    let carry = mode == Mode::Carry;
    let mut solids = Vec::new();
    let logic = Logic::new(expr, &mut solids);
    let mut tris: Vec<Tri> = Vec::new();
    let mut base = 0;
    // Snapping can flatten a triangle of a shape only a few units across.
    let solids: Vec<Cow<Solid>> = solids.into_iter().map(|s| if carry { without_flats(s) } else { Cow::Borrowed(s) }).collect();
    for (operand, s) in solids.iter().enumerate() {
        if !s.in_range() {
            return Err("a corner is outside the grid");
        }
        for i in 0..s.tris.len() {
            let v = s.corners(i);
            // One without area bounds nothing.
            let Some(plane) = Plane::of(&v) else {
                if carry {
                    return Err("a triangle without area");
                }
                continue;
            };
            let axis = plane.axis();
            let up = plane.n[axis].signum() as i32;
            tris.push(Tri { v, id: s.tris[i].map(|v| v + base), operand: operand as u32, surface: s.surface[i], plane, axis, up });
        }
        base += s.verts.len() as u32;
    }
    stats.tris_in = tris.len();
    stats.work += 50 * tris.len() as u64;
    if tris.is_empty() {
        return Ok(Solid::default());
    }
    let held = tris.len() * PER_TRIANGLE;
    let boxes: Vec<Aabb> = tris.iter().map(|t| Aabb::of(&t.v)).collect();
    let forest = Forest::new(&tris, &boxes, solids.len());
    let mut asking = vec![false; solids.len()];
    if let Some(c) = cutters {
        tris.iter().for_each(|t| asking[t.operand as usize] |= c.asks(t.surface & !FLIPPED));
    }
    let mut arr = Arrangement { tris, forest, logic, mode, stats, cutters, asking, into: Vec::new(), into_of: FastMap::default(), met: FastMap::default(), first: FastMap::default() };

    let mut pool = Pool::default();
    let mut lines: Vec<Plane> = Vec::new();
    let mut rims: Vec<Rim> = Vec::new();
    let mut groups: Vec<Group> = Vec::new();
    let mut group_of: FastMap<([i64; 3], [i64; 2], bool, u32, u32), u32> = FastMap::default();
    let key = |t: &Tri, surface: u32, flip: bool, layer: u32| {
        // Signs are settled so that both faces of a plane name it alike.
        let lead = t.plane.n.iter().find(|n| **n != 0).unwrap().signum();
        let d = t.plane.d * lead as i128;
        (t.plane.n.map(|n| n * lead), [d as i64, (d >> 64) as i64], (lead < 0) != flip, surface, layer)
    };

    // Cut and keep, triangle by triangle.
    let (mut stack, mut stack2) = (Vec::new(), Vec::new());
    let (mut near, mut beside, mut order): (Vec<u32>, Vec<u32>, Vec<u32>) = (Vec::new(), Vec::new(), Vec::new());
    let mut clean: Vec<u32> = Vec::new();
    let mut folded = vec![false; arr.tris.len()];
    for t in 0..arr.tris.len() {
        // What comes after holds rims several times over.
        let room = held + pool.points.len() * PER_POINT + lines.len() * size_of::<Plane>() + rims.len() * 4 * size_of::<Rim>();
        if room > limits.room {
            return Err(TOO_MANY);
        }
        near.clear();
        let own = arr.tris[t].operand;
        arr.forest.beside(&boxes[t], &mut stack, &mut beside);
        let reach = arr.tris[t].reach();
        arr.stats.work += arr.forest.query(&reach, &beside, &mut stack, |o| carry && o == own, |c| near.push(c)) + 10 * beside.len() as u64;
        if arr.stats.work > limits.work {
            return Err(TOO_MANY);
        }
        if near.is_empty() {
            clean.push(t as u32);
            continue;
        }
        let tri = &arr.tris[t];
        let edges = [tri.edge(0), tri.edge(1), tri.edge(2)];
        let mut cuts: Vec<(u32, Cut)> = Vec::new();
        let mut touched = false;
        let mut found = Vec::new();
        for &c in near.iter().filter(|&&c| c as usize != t) {
            touched |= matches!(contact(tri, &edges, &arr.tris[c as usize], &mut found), Contact::Touch);
            // Shuffled, so that a row of windows splits the wall evenly instead of one by one.
            cuts.extend(found.drain(..).map(|cut| (c.wrapping_mul(0x9E3779B1), cut)));
        }
        if !touched {
            clean.push(t as u32);
            continue;
        }
        if carry {
            // Its own folds matter only where they lie in its plane, now that another solid is there too.
            near.clear();
            arr.stats.work += arr.forest.query(&reach, &[own], &mut stack, |_| false, |c| near.push(c));
            for &c in near.iter().filter(|&&c| c as usize != t) {
                let other = &arr.tris[c as usize];
                if tri.level_with(other) && matches!(contact(tri, &edges, other, &mut found), Contact::Touch) {
                    // Tell the other one as well: it may be clean, and is then not asked.
                    folded[t] = true;
                    folded[c as usize] = true;
                }
                cuts.extend(found.drain(..).map(|cut| (c.wrapping_mul(0x9E3779B1), cut)));
            }
        }
        arr.stats.touched += 1;
        order.clear();
        order.extend(0..cuts.len() as u32);
        sort_ids(&mut order, &mut |a, b| cuts[a as usize].0.cmp(&cuts[b as usize].0));
        let mut pieces = Pieces::new(tri, edges);
        for &i in &order {
            arr.stats.work += 5 * pieces.cut(&tri.plane, &cuts[i as usize].1, &mut stack2);
            if arr.stats.work > limits.work || room + cuts.len() * size_of::<(u32, Cut)>() + pieces.room() > limits.room {
                return Err(TOO_MANY);
            }
        }
        let mut line_ids = vec![NONE; pieces.planes.len()];
        for node in &pieces.nodes {
            let Node::Leaf(poly) = node else { continue };
            arr.stats.pieces += 1;
            if arr.stats.work > limits.work {
                return Err(TOO_MANY);
            }
            let n = poly.corners.len();
            let plane = &arr.tris[t].plane;
            let dir = |e: (u32, bool), s: i128| Dir::cross(&pieces.planes[e.0 as usize], plane, if e.1 { -s } else { s });
            let (a, b) = (dir(poly.edges[0], 1), dir(poly.edges[n - 1], -1));
            let Some(keep) = arr.bounds(t, &pieces.points[poly.corners[0] as usize], &a, &b, &beside, &mut stack) else { continue };
            let tri = &arr.tris[t];
            let flip = keep.flip;
            let surface = arr.surface(tri, keep.into);
            let ids: Vec<u32> = poly.corners.iter().map(|&c| pool.add(&pieces.points[c as usize])).collect();
            for i in 0..n {
                let line = poly.edges[i].0;
                if line_ids[line as usize] == NONE {
                    line_ids[line as usize] = lines.len() as u32;
                    lines.push(pieces.planes[line as usize].clone());
                }
            }
            for time in 0..keep.times {
                let group = *group_of.entry(key(tri, surface, flip, keep.layer + time)).or_insert_with(|| {
                    groups.push(Group { tri: t as u32, flip, surface });
                    groups.len() as u32 - 1
                });
                for i in 0..n {
                    let (line, neg) = poly.edges[i];
                    let (from, to) = if flip { (ids[(i + 1) % n], ids[i]) } else { (ids[i], ids[(i + 1) % n]) };
                    let own = if line < 3 { t as u32 * 3 + line + 1 } else { 0 };
                    rims.push(Rim { from, to, line: line_ids[line as usize], neg, group, own });
                }
            }
        }
    }

    // Triangles nothing touches stand or fall with their neighbours, so one ray settles each patch.
    let mut whole: Vec<([u32; 3], u32)> = Vec::new();
    {
        let mut sides: FastMap<(u32, u32), (u32, u32)> = FastMap::default();
        for (i, t) in arr.tris.iter().enumerate() {
            for e in 0..3 {
                let s = sides.entry((t.id[e], t.id[(e + 1) % 3])).or_insert((i as u32, 0));
                s.1 += 1;
            }
        }
        let mut state = vec![0u8; arr.tris.len()]; // 0 not clean, 1 to do, 2 seen
        clean.iter().for_each(|&t| state[t as usize] = 1);
        let mut kept: Vec<Option<Keep>> = vec![None; arr.tris.len()];
        let mut todo = Vec::new();
        for &seed in &clean {
            if state[seed as usize] != 1 {
                continue;
            }
            let tri = &arr.tris[seed as usize];
            let (a, b) = (Dir::cross(&tri.edge(0), &tri.plane, 1), Dir::cross(&tri.edge(2), &tri.plane, -1));
            let v = Point::grid(tri.v[0]);
            arr.forest.beside(&boxes[seed as usize], &mut stack, &mut beside);
            let keep = arr.bounds(seed as usize, &v, &a, &b, &beside, &mut stack);
            if arr.stats.work > limits.work {
                return Err(TOO_MANY);
            }
            state[seed as usize] = 2;
            todo.push(seed);
            while let Some(t) = todo.pop() {
                kept[t as usize] = keep;
                let id = arr.tris[t as usize].id;
                for e in 0..3 {
                    let (a, b) = (id[e], id[(e + 1) % 3]);
                    if let (Some(&(o, back)), Some(&(_, front))) = (sides.get(&(b, a)), sides.get(&(a, b)))
                        && state[o as usize] == 1
                        && (carry || (back, front) == (1, 1))
                    {
                        state[o as usize] = 2;
                        todo.push(o);
                    }
                }
            }
        }
        // A triangle cut along its own solid's fold has new corners on its rim, which its neighbours must take over.
        let mut rimmed: FastMap<(u32, u32), ()> = FastMap::default();
        let ends = |t: &Tri| [0, 1, 2].map(|e| (t.id[e].min(t.id[(e + 1) % 3]), t.id[e].max(t.id[(e + 1) % 3])));
        for (t, tri) in arr.tris.iter().enumerate() {
            if folded[t] && state[t] == 0 {
                ends(tri).into_iter().for_each(|e| _ = rimmed.insert(e, ()));
            }
        }
        // A cut runs on to the rim of the triangle it is in, past the solid that made it. Where the triangle across is
        // clean, nothing really cuts that rim, so put it back in one piece.
        let mut across_clean: FastMap<(u32, u32), ()> = FastMap::default();
        for &t in &clean {
            ends(&arr.tris[t as usize]).into_iter().for_each(|e| _ = across_clean.insert(e, ()));
        }
        let mut healed: FastMap<(u32, u32), ()> = FastMap::default();
        rims.retain_mut(|r| {
            if !carry || r.own == 0 {
                return true;
            }
            let (t, e) = ((r.own as usize - 1) / 3, (r.own as usize - 1) % 3);
            let tri = &arr.tris[t];
            let edge = ends(tri)[e];
            if folded[t] || !across_clean.contains_key(&edge) || rimmed.contains_key(&edge) {
                return true;
            }
            let (a, b) = (pool.grid(tri.v[e]), pool.grid(tri.v[(e + 1) % 3]));
            // A group's triangles can face either way, each turned or not to agree.
            let g = &groups[r.group as usize];
            let turned = g.flip != (arr.tris[g.tri as usize].plane.n != tri.plane.n);
            (r.from, r.to) = if turned { (b, a) } else { (a, b) };
            healed.insert((r.own, r.group), ()).is_none()
        });
        for &t in &clean {
            let Some(Keep { flip, times, into, .. }) = kept[t as usize] else { continue };
            let tri = &arr.tris[t as usize];
            let surface = arr.surface(tri, into);
            let mut ids = tri.v.map(|v| pool.grid(v));
            let mut group = group_of.get(&key(tri, surface, flip, 0)).copied().filter(|_| !folded[t as usize] && times == 1);
            if carry && group.is_some() {
                // Another clean one may lie on it, and the two can't share a region.
                near.clear();
                arr.stats.work += arr.forest.query(&tri.reach(), &[tri.operand], &mut stack, |_| false, |c| near.push(c));
                if arr.stats.work > limits.work {
                    return Err(TOO_MANY);
                }
                let edges = [tri.edge(0), tri.edge(1), tri.edge(2)];
                let lies_on = |c: u32| {
                    let other = &arr.tris[c as usize];
                    c != t && tri.level_with(other) && matches!(contact(tri, &edges, other, &mut Vec::new()), Contact::Touch)
                };
                group = group.filter(|_| !near.iter().any(|&c| lies_on(c)));
            }
            if group.is_none() && !rimmed.is_empty() && times == 1 && ends(tri).iter().any(|e| rimmed.contains_key(e)) {
                groups.push(Group { tri: t, flip, surface });
                group = Some(groups.len() as u32 - 1);
            }
            if let Some(group) = group {
                for e in 0..3 {
                    let (from, to) = if flip { (ids[(e + 1) % 3], ids[e]) } else { (ids[e], ids[(e + 1) % 3]) };
                    rims.push(Rim { from, to, line: lines.len() as u32, neg: false, group, own: 0 });
                    lines.push(tri.edge(e));
                }
            } else {
                if flip {
                    ids.swap(1, 2);
                }
                (0..times).for_each(|_| whole.push((ids, surface ^ if flip { FLIPPED } else { 0 })));
            }
        }
    }

    // A solid's own corner may lie on its own edge. An edge that a whole triangle keeps must stay whole for all.
    let mut fixed: FastMap<(u32, u32), ()> = FastMap::default();
    if carry {
        for (t, ..) in &whole {
            (0..3).for_each(|e| _ = fixed.insert((t[e].min(t[(e + 1) % 3]), t[e].max(t[(e + 1) % 3])), ()));
        }
    }

    // Join the pieces, then split what is left of their edges at every corner on them.
    cancel(&mut rims);
    let plane_of = |g: u32| &arr.tris[groups[g as usize].tri as usize].plane;
    let mut on_rim: Vec<u32> = rims.iter().map(|r| r.from).collect();
    sort_numbers(&mut on_rim);
    on_rim.dedup();
    if !rims.is_empty() {
        let around = |p: &Point| Aabb { lo: p.c.map(|c| (c - 0.01).floor() as i32), hi: p.c.map(|c| (c + 0.01).ceil() as i32) };
        let corner_boxes: Vec<Aabb> = on_rim.iter().map(|&v| around(&pool.points[v as usize])).collect();
        let corners = Bvh::new(&corner_boxes);
        let mut split: Vec<Rim> = Vec::with_capacity(rims.len());
        let mut found: Vec<u32> = Vec::new();
        for r in &rims {
            if fixed.contains_key(&(r.from.min(r.to), r.from.max(r.to))) {
                split.push(*r);
                continue;
            }
            let (a, b) = (&pool.points[r.from as usize], &pool.points[r.to as usize]);
            let mut q = around(a);
            q.join(&around(b));
            // The axis the edge runs along most tells the order on it.
            let run = [0, 1, 2].map(|i| (a.c[i] - b.c[i]).abs());
            let k = if run[0] >= run[1] && run[0] >= run[2] { 0 } else if run[1] >= run[2] { 1 } else { 2 };
            let way = a.cmp_axis(b, k);
            found.clear();
            let mut asked = 0;
            corners.query(&q, &mut stack, |c| {
                asked += 1;
                let id = on_rim[c as usize];
                let p = &pool.points[id as usize];
                if id != r.from
                    && id != r.to
                    && lines[r.line as usize].side(p) == 0
                    && plane_of(r.group).side(p) == 0
                    && a.cmp_axis(p, k) == way
                    && p.cmp_axis(b, k) == way
                {
                    found.push(id);
                }
            });
            arr.stats.work += 10 + 3 * asked;
            if arr.stats.work > limits.work {
                return Err(TOO_MANY);
            }
            sort_ids(&mut found, &mut |x, y| {
                let o = pool.points[x as usize].cmp_axis(&pool.points[y as usize], k);
                if way == std::cmp::Ordering::Less { o } else { o.reverse() }
            });
            let mut from = r.from;
            for &to in found.iter().chain([&r.to]) {
                split.push(Rim { from, to, ..*r });
                from = to;
            }
        }
        rims = split;
        cancel(&mut rims);
    }

    // A corner in the middle of a straight edge serves nobody.
    let mut ends: Vec<[u32; 2]> = vec![[NONE; 2]; pool.points.len()];
    let mut idle = vec![false; pool.points.len()];
    let mut busy = vec![false; pool.points.len()];
    whole.iter().flat_map(|w| w.0).for_each(|v| busy[v as usize] = true);
    for r in &rims {
        for (v, o) in [(r.from, r.to), (r.to, r.from)] {
            let e = &mut ends[v as usize];
            if e[0] == NONE || e[0] == o {
                e[0] = o;
            } else if e[1] == NONE || e[1] == o {
                e[1] = o;
            } else {
                busy[v as usize] = true;
            }
        }
    }
    let mut after: FastMap<(u32, u32), u32> = FastMap::default();
    for r in &rims {
        let v = r.from as usize;
        if busy[v] || ends[v][1] == NONE {
            continue;
        }
        let o = &pool.points[(if ends[v][0] == r.to { ends[v][1] } else { ends[v][0] }) as usize];
        if lines[r.line as usize].side(o) == 0 && plane_of(r.group).side(o) == 0 {
            idle[v] = true;
            after.insert((r.group, r.from), r.to);
        }
    }
    rims.retain_mut(|r| {
        if idle[r.from as usize] {
            return false;
        }
        while idle[r.to as usize] {
            r.to = after[&(r.group, r.to)];
        }
        true
    });

    // Fill, then round.
    let rims = by_group(&rims, groups.len());
    let mut filled: Vec<([u32; 3], u32)> = Vec::new();
    let mut rank = vec![0u32; pool.points.len()];
    let mut part = Vec::new();
    for run in rims.chunk_by(|a, b| a.group == b.group) {
        let g = &groups[run[0].group as usize];
        let tri = &arr.tris[g.tri as usize];
        let (mut i, mut j) = ((tri.axis + 1) % 3, (tri.axis + 2) % 3);
        if (tri.up > 0) == g.flip {
            std::mem::swap(&mut i, &mut j);
        }
        let edges: Vec<Edge> = run.iter().map(|r| Edge { from: r.from, to: r.to, line: &lines[r.line as usize], neg: r.neg }).collect();
        part.clear();
        triangulate(&pool.points, &edges, i, j, &mut rank, &mut part)?;
        filled.extend(part.iter().map(|t| (*t, run[0].group)));
    }

    let mut out = Solid::default();
    let mut seen: FastMap<V3, u32> = FastMap::default();
    let mut ids = vec![NONE; pool.points.len()];
    let (mut welded, mut turned) = (0, 0);
    let mut emit = |t: [u32; 3], surface: u32, facing: Option<(&Plane, bool)>| {
        let t = t.map(|v| {
            if ids[v as usize] == NONE {
                let p = pool.points[v as usize].round();
                let fresh = out.verts.len() as u32;
                let id = *seen.entry(p).or_insert(fresh);
                if id == fresh {
                    out.verts.push(p);
                } else {
                    welded += 1;
                }
                ids[v as usize] = id;
            }
            ids[v as usize]
        });
        if t[0] == t[1] || t[1] == t[2] || t[2] == t[0] {
            return;
        }
        if let Some((plane, flip)) = facing
            && let Some(p) = Plane::of(&t.map(|v| out.verts[v as usize]))
        {
            let (a, b) = (plane.unit_normal(), p.unit_normal());
            let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            turned += ((dot < 0.0) != flip) as usize;
        }
        out.tris.push(t);
        out.surface.push(surface);
    };
    for (t, surface) in whole {
        emit(t, surface, None);
    }
    for (t, g) in filled {
        let g = &groups[g as usize];
        emit(t, g.surface ^ if g.flip { FLIPPED } else { 0 }, Some((&arr.tris[g.tri as usize].plane, g.flip)));
    }
    remove_flat(&mut out);
    arr.stats.welded = welded;
    arr.stats.turned = turned;
    Ok(out)
}
