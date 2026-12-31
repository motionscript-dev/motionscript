//! A tree of boxes for rays: two children a node, split where the surface area heuristic says. The same one is built over a mesh's
//! triangles and over the things in a scene. What a ray meets doesn't hang on its shape (`mesh/trace.wgsl`), so where things only moved
//! the boxes are fitted to them anew, until the tree is much worse than one built for where they are.

use bytemuck::{Pod, Zeroable};
use glam::{Vec3, Vec4};

pub type Box3 = (Vec3, Vec3);

/// Both children's boxes, and what each is: another node's place, or with [`LEAF`] a run of things.
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable, PartialEq)]
pub struct Node {
    pub lo0: [f32; 3],
    pub child0: u32,
    pub hi0: [f32; 3],
    pub child1: u32,
    pub lo1: [f32; 3],
    pub spare0: u32,
    pub hi1: [f32; 3],
    pub spare1: u32,
}

pub const LEAF: u32 = 1 << 31;
/// A leaf holds one more than what is above this bit, below [`LEAF`]; under it lies where they begin.
pub const COUNT_FROM: u32 = 28;
pub const MOST_IN_LEAF: usize = 4;
/// Deeper than any stack in `mesh/trace.wgsl` has room for: past this the rest is split in halves, which ends soon.
const DEEPEST: u32 = 28;
const BINS: usize = 12;

pub struct Tree {
    pub nodes: Vec<Node>,
    /// The things in the order leaves name them.
    pub order: Vec<u32>,
}

fn leaf(from: usize, count: usize) -> u32 {
    LEAF | ((count as u32 - 1) << COUNT_FROM) | from as u32
}

/// One of the things, with its place among them in the last lane of its box.
#[derive(Clone, Copy)]
struct Thing {
    lo: Vec4,
    hi: Vec4,
}

impl Thing {
    fn name(&self) -> u32 {
        self.lo.w.to_bits()
    }

    fn middle(&self) -> Vec4 {
        (self.lo + self.hi) * 0.5
    }
}

type Box4 = (Vec4, Vec4);
const NOWHERE: Box4 = (Vec4::INFINITY, Vec4::NEG_INFINITY);

fn joined(a: Box4, b: Box4) -> Box4 {
    (a.0.min(b.0), a.1.max(b.1))
}

fn area(b: Box4) -> f32 {
    let s = (b.1 - b.0).max(Vec4::ZERO);
    s.x * s.y + s.y * s.z + s.z * s.x
}

/// The box around some things, and the one around their middles.
#[derive(Clone, Copy)]
struct Around {
    all: Box4,
    mid: Box4,
}

impl Around {
    const NONE: Around = Around { all: NOWHERE, mid: NOWHERE };

    fn add(&mut self, t: &Thing) {
        let m = t.middle();
        (self.all, self.mid) = (joined(self.all, (t.lo, t.hi)), joined(self.mid, (m, m)));
    }

    fn of(things: &[Thing]) -> Around {
        things.iter().fold(Around::NONE, |mut a, t| { a.add(t); a })
    }
}

/// From so many things on, and so many levels down, both sides are built at a time.
const APART: usize = 1 << 14;
const APART_DEEP: u32 = 4;

impl Tree {
    /// The root is the first node, even of one thing. `most`: how many a leaf may hold, up to [`MOST_IN_LEAF`].
    pub fn build(boxes: &[Box3], most: usize) -> Tree {
        let most = most.clamp(1, MOST_IN_LEAF);
        let mut things: Vec<Thing> = boxes.iter().zip(0u32..).map(|(b, i)| Thing { lo: b.0.extend(f32::from_bits(i)), hi: b.1.extend(0.0) }).collect();
        let mut nodes: Vec<Node> = Vec::with_capacity(boxes.len().max(1));
        if !boxes.is_empty() {
            let around = Around::of(&things);
            let root = grow(&mut things, 0, &around, 0, most, &mut nodes);
            if root & LEAF != 0 {
                nodes.push(Node { lo0: around.all.0.truncate().to_array(), hi0: around.all.1.truncate().to_array(), child0: root, ..empty() });
            }
        } else {
            nodes.push(empty());
        }
        Tree { nodes, order: things.iter().map(Thing::name).collect() }
    }
}

/// Adds what `things` become to `nodes`, and says what that is. `from`: how many come before them in all.
fn grow(things: &mut [Thing], from: usize, around: &Around, deep: u32, most: usize, nodes: &mut Vec<Node>) -> u32 {
    let Some((cut, [first, second])) = split(things, around, most, deep) else { return leaf(from, things.len()) };
    // A node lies beside its first child.
    let n = nodes.len();
    nodes.push(empty());
    let apart = cfg!(not(target_arch = "wasm32")) && deep < APART_DEEP && things.len() >= APART;
    let (a, b) = things.split_at_mut(cut);
    let (child0, child1) = if apart {
        let mut rest = Vec::with_capacity(b.len());
        let (child0, child1) = std::thread::scope(|s| {
            let other = s.spawn(|| grow(b, from + cut, &second, deep + 1, most, &mut rest));
            (grow(a, from, &first, deep + 1, most, nodes), other.join().unwrap())
        });
        let before = nodes.len() as u32;
        let moved = |child: u32| if child & LEAF == 0 { child + before } else { child };
        nodes.extend(rest.iter().map(|n| Node { child0: moved(n.child0), child1: moved(n.child1), ..*n }));
        (child0, moved(child1))
    } else {
        (grow(a, from, &first, deep + 1, most, nodes), grow(b, from + cut, &second, deep + 1, most, nodes))
    };
    let [lo0, hi0, lo1, hi1] = [first.all.0, first.all.1, second.all.0, second.all.1].map(|v| v.truncate().to_array());
    nodes[n] = Node { lo0, child0, hi0, child1, lo1, spare0: 0, hi1, spare1: 0 };
    n as u32
}

/// Where a child that isn't there is: a point no ray gets to. A box that ends before it begins would be met from everywhere.
const AWAY: f32 = 1e30;

fn empty() -> Node {
    let away = [AWAY; 3];
    Node { lo0: away, child0: LEAF, hi0: away, child1: LEAF, lo1: away, spare0: 0, hi1: away, spare1: 0 }
}

/// Fits the boxes of `nodes` to where things are now, `at` saying so of each by its place in the order. How much there is to look at, against
/// what a ray that meets the whole does: the less, the better the tree.
pub fn refit(nodes: &mut [Node], at: impl Fn(u32) -> Box3) -> f32 {
    let area = |b: Box3| { let s = b.1 - b.0; s.x * s.y + s.y * s.z + s.z * s.x };
    let mut sum = 0.0;
    // Children come after their parents.
    for i in (0..nodes.len()).rev() {
        let n = nodes[i];
        let mut fitted = |child: u32, there: [f32; 3]| {
            if there[0] == AWAY {
                return (Vec3::splat(AWAY), Vec3::splat(AWAY));
            }
            let (b, things) = if child & LEAF == 0 {
                (around(&nodes[child as usize]), 1)
            } else {
                let from = child & ((1 << COUNT_FROM) - 1);
                let last = from + (child >> COUNT_FROM & 3);
                ((from + 1..=last).fold(at(from), |b, i| { let t = at(i); (b.0.min(t.0), b.1.max(t.1)) }), last - from + 1)
            };
            sum += area(b) as f64 * things as f64;
            b
        };
        let (a, b) = (fitted(n.child0, n.lo0), fitted(n.child1, n.lo1));
        nodes[i] = Node { lo0: a.0.to_array(), hi0: a.1.to_array(), lo1: b.0.to_array(), hi1: b.1.to_array(), ..n };
    }
    let whole = area(around(&nodes[0])) as f64;
    if whole > 0.0 { (sum / whole) as f32 } else { 0.0 }
}

/// How much worse a refitted tree may be than it was when it was built: one over a mesh's triangles, and one over things, of which there
/// are fewer to build it over.
pub const WORSE: f32 = 1.1;
const THINGS_WORSE: f32 = 1.02;

/// What is around all under a node.
pub fn around(n: &Node) -> Box3 {
    let (a, b) = ((Vec3::from(n.lo0), Vec3::from(n.hi0)), (Vec3::from(n.lo1), Vec3::from(n.hi1)));
    if n.lo1[0] == AWAY { a } else { (a.0.min(b.0), a.1.max(b.1)) }
}

/// A tree over things of which each has a leaf of its own, kept from frame to frame.
#[derive(Default)]
pub struct Kept {
    pub nodes: Vec<Node>,
    boxes: Vec<Box3>,
    order: Vec<u32>,
    cost: f32,
    first: u32,
}

impl Kept {
    /// Has it over `boxes`. Its leaves name the things, the first of which is `first`.
    pub fn over(&mut self, boxes: Vec<Box3>, first: u32) {
        if self.boxes != boxes || self.nodes.is_empty() {
            let at = |i: u32| boxes[i as usize];
            let fits = !boxes.is_empty() && self.boxes.len() == boxes.len() && refit(&mut self.nodes, |i| at(self.order[i as usize])) <= self.cost * THINGS_WORSE;
            if !fits {
                let tree = Tree::build(&boxes, 1);
                (self.nodes, self.order) = (tree.nodes, tree.order);
                self.cost = if boxes.is_empty() { 0.0 } else { refit(&mut self.nodes, |i| at(self.order[i as usize])) };
            }
            self.boxes = boxes;
        }
        self.first = first;
    }

    /// The nodes as rays go through them: a leaf names its thing.
    pub fn named(&self) -> impl Iterator<Item = Node> + '_ {
        let of = |child: u32| if child & LEAF != 0 { self.order.get((child & !LEAF) as usize).map_or(child, |i| LEAF | (i + self.first)) } else { child };
        self.nodes.iter().map(move |n| Node { child0: of(n.child0), child1: of(n.child1), ..*n })
    }
}

/// The nodes from the last to the first: each row has only those whose children are in the rows before it. And how many are in each.
pub fn rows(nodes: &[Node]) -> (Vec<u32>, Vec<u32>) {
    let mut high = vec![0u32; nodes.len()];
    // Children come after their parents.
    for (i, n) in nodes.iter().enumerate().rev() {
        high[i] = [n.child0, n.child1].iter().filter(|c| *c & LEAF == 0).map(|c| high[*c as usize] + 1).max().unwrap_or(0);
    }
    let mut rows = vec![0u32; high.iter().max().map_or(0, |h| *h as usize + 1)];
    high.iter().for_each(|h| rows[*h as usize] += 1);
    let mut next: Vec<u32> = rows.iter().scan(0, |at, n| { let from = *at; *at += n; Some(from) }).collect();
    let mut list = vec![0u32; nodes.len()];
    for (h, i) in high.iter().zip(0..) {
        list[next[*h as usize] as usize] = i;
        next[*h as usize] += 1;
    }
    (list, rows)
}

/// Orders `things` so that the first so many of them are one child, and says what is around both; none where they are best left together.
#[inline(never)]
fn split(things: &mut [Thing], around: &Around, most: usize, deep: u32) -> Option<(usize, [Around; 2])> {
    let n = things.len();
    if n == 1 {
        return None;
    }
    let wide = (around.mid.1 - around.mid.0).truncate();
    let halves = |things: &mut [Thing]| {
        let axis = if wide.x >= wide.y && wide.x >= wide.z { 0 } else if wide.y >= wide.z { 1 } else { 2 };
        things.select_nth_unstable_by(n / 2, |a, b| a.middle()[axis].total_cmp(&b.middle()[axis]).then(a.name().cmp(&b.name())));
        Some((n / 2, [Around::of(&things[..n / 2]), Around::of(&things[n / 2..])]))
    };
    if deep >= DEEPEST || !(wide.max_element() > 0.0) {
        return if n <= most { None } else { halves(things) };
    }
    if n <= FEW {
        return split_few(things, around, most);
    }
    let scale = Vec3::select(wide.cmpgt(Vec3::ZERO), BINS as f32 / wide, Vec3::ZERO).extend(0.0);
    let bin = |t: &Thing| {
        let [x, y, z, _] = ((t.middle() - around.mid.0) * scale).to_array();
        [x, y, z].map(|v| (v as i32 as usize).min(BINS - 1))
    };
    let mut bins = [[(NOWHERE, 0u32); BINS]; 3];
    for t in things.iter() {
        for (bins, at) in bins.iter_mut().zip(bin(t)) {
            let b = &mut bins[at];
            *b = (joined(b.0, (t.lo, t.hi)), b.1 + 1);
        }
    }
    let mut best: Option<(f32, usize, usize)> = None;
    for (axis, bins) in bins.iter().enumerate().filter(|(axis, _)| wide[*axis] > 0.0) {
        let mut after = [0.0f32; BINS];
        let (mut b, mut count) = (NOWHERE, 0);
        for k in (1..BINS).rev() {
            (b, count) = (joined(b, bins[k].0), count + bins[k].1);
            after[k] = area(b) * count as f32;
        }
        let (mut b, mut count) = (NOWHERE, 0);
        for k in 1..BINS {
            (b, count) = (joined(b, bins[k - 1].0), count + bins[k - 1].1);
            if count == 0 || count as usize == n {
                continue;
            }
            let cost = area(b) * count as f32 + after[k];
            if best.is_none_or(|(least, ..)| cost < least) {
                best = Some((cost, axis, k));
            }
        }
    }
    let Some((_, axis, k)) = best else { return halves(things) };
    let mut sides = [Around::NONE; 2];
    let mut at = 0;
    for i in 0..n {
        let t = things[i];
        let first = bin(&t)[axis] < k;
        sides[!first as usize].add(&t);
        if first {
            things.swap(i, at);
            at += 1;
        }
    }
    Some((at, sides))
}

/// So few are looked at one by one, which takes no longer than bins and finds the best.
const FEW: usize = 12;

fn split_few(things: &mut [Thing], around: &Around, most: usize) -> Option<(usize, [Around; 2])> {
    let n = things.len();
    let mut best = (f32::INFINITY, 0, 0);
    let mut orders = [[things[0]; FEW]; 3];
    for (axis, order) in orders.iter_mut().enumerate() {
        let order = &mut order[..n];
        for (i, t) in things.iter().enumerate() {
            let key = |t: &Thing| (t.lo[axis] + t.hi[axis], t.name());
            let mut at = i;
            while at > 0 && key(t) < key(&order[at - 1]) {
                order[at] = order[at - 1];
                at -= 1;
            }
            order[at] = *t;
        }
        let mut after = [0.0f32; FEW];
        let mut b = NOWHERE;
        for k in (1..n).rev() {
            b = joined(b, (order[k].lo, order[k].hi));
            after[k] = area(b) * (n - k) as f32;
        }
        let mut b = NOWHERE;
        for k in 1..n {
            b = joined(b, (order[k - 1].lo, order[k - 1].hi));
            let cost = area(b) * k as f32 + after[k];
            if cost < best.0 {
                best = (cost, axis, k);
            }
        }
    }
    let (cost, axis, k) = best;
    // Looking into a node costs about what one of its things does.
    if n <= most && !(cost + area(around.all) < area(around.all) * n as f32) {
        return None;
    }
    things.copy_from_slice(&orders[axis][..n]);
    let k = k.max(1);
    Some((k, [Around::of(&things[..k]), Around::of(&things[k..])]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxes(n: usize) -> Vec<Box3> {
        let mut s = 7u32;
        let mut next = || {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s >> 8) as f32 / (1 << 24) as f32
        };
        (0..n).map(|_| { let p = Vec3::new(next(), next(), next()) * 10.0; (p, p + Vec3::new(next(), next(), next())) }).collect()
    }

    #[test]
    fn a_row_of_nodes_needs_only_the_rows_before() {
        let tree = Tree::build(&boxes(500), 4);
        let (list, rows) = rows(&tree.nodes);
        assert_eq!((list.len(), rows.iter().sum::<u32>()), (tree.nodes.len(), tree.nodes.len() as u32));
        let (mut done, mut at) = (vec![false; tree.nodes.len()], 0);
        for count in rows {
            let row = &list[at..at + count as usize];
            assert!(row.iter().flat_map(|n| [tree.nodes[*n as usize].child0, tree.nodes[*n as usize].child1]).all(|c| c & LEAF != 0 || done[c as usize]));
            row.iter().for_each(|n| done[*n as usize] = true);
            at += count as usize;
        }
        assert!(done[0]);
    }

    /// Every thing is in one leaf, inside the box its parents say.
    fn sound(tree: &Tree, boxes: &[Box3]) -> u32 {
        let mut seen = vec![0; boxes.len()];
        let mut left = vec![(0u32, (Vec3::MIN, Vec3::MAX), 1u32)];
        let mut deepest = 0;
        while let Some((n, within, deep)) = left.pop() {
            deepest = deepest.max(deep);
            let n = &tree.nodes[n as usize];
            for (lo, hi, child) in [(n.lo0, n.hi0, n.child0), (n.lo1, n.hi1, n.child1)] {
                let b = (Vec3::from(lo), Vec3::from(hi));
                if b.0.x == AWAY {
                    continue;
                }
                assert!(b.0.cmpge(within.0).all() && b.1.cmple(within.1).all());
                if child & LEAF == 0 {
                    left.push((child, b, deep + 1));
                    continue;
                }
                let from = (child & ((1 << COUNT_FROM) - 1)) as usize;
                for i in &tree.order[from..=from + (child >> COUNT_FROM & 3) as usize] {
                    seen[*i as usize] += 1;
                    let own = boxes[*i as usize];
                    assert!(own.0.cmpge(b.0).all() && own.1.cmple(b.1).all());
                }
            }
        }
        assert!(seen.iter().all(|n| *n == 1));
        deepest
    }

    #[test]
    fn holds_everything_once() {
        for n in [1, 2, 5, 1000] {
            let all = boxes(n);
            for most in [1, 4] {
                assert!(sound(&Tree::build(&all, most), &all) < 32);
            }
        }
        assert_eq!(Tree::build(&[], 4).nodes.len(), 1);
    }

    #[test]
    fn many_are_built_at_a_time_as_one_after_the_other() {
        let all = boxes(APART * 3);
        assert!(sound(&Tree::build(&all, 4), &all) < 32);
    }

    #[test]
    fn fits_what_moved_and_is_built_anew_where_that_is_much_worse() {
        let mut all = boxes(1000);
        let mut kept = Kept::default();
        let named = |kept: &Kept| Tree { nodes: kept.nodes.clone(), order: kept.order.clone() };
        kept.over(all.clone(), 0);
        let (order, cost) = (kept.order.clone(), kept.cost);
        all.iter_mut().for_each(|b| *b = (b.0 * 1.1, b.1 * 1.1 + 0.01));
        kept.over(all.clone(), 0);
        sound(&named(&kept), &all);
        assert_eq!((&kept.order, kept.cost), (&order, cost));
        // All in other places.
        all.reverse();
        kept.over(all.clone(), 0);
        sound(&named(&kept), &all);
        assert_ne!(kept.order, order);
        all.truncate(1);
        kept.over(all, 7);
        assert_eq!(kept.named().next().unwrap().child0, LEAF | 7);
        kept.over(Vec::new(), 0);
        assert_eq!(kept.named().next().unwrap(), empty());
    }

    #[test]
    fn things_in_one_place_are_told_apart_by_halves() {
        let all = vec![(Vec3::ZERO, Vec3::ONE); 5000];
        assert!(sound(&Tree::build(&all, 4), &all) < 32);
    }

    #[test]
    fn one_far_from_the_rest_does_not_make_it_deep() {
        let all: Vec<Box3> = (0..4000).map(|i| { let p = Vec3::splat(1.05f32.powi(i % 1500)); (p, p) }).collect();
        assert!(sound(&Tree::build(&all, 4), &all) <= 28 + 12);
    }
}
