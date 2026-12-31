//! A tree of boxes for rays: two children a node, split where the surface area heuristic says. The same one is built over a mesh's
//! triangles and over the things in a scene. Its shape hangs on the boxes alone, so a frame's is the same however it was reached.

use bytemuck::{Pod, Zeroable};
use glam::Vec3;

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

const NOWHERE: Box3 = (Vec3::INFINITY, Vec3::NEG_INFINITY);

pub struct Tree {
    pub nodes: Vec<Node>,
    /// The things in the order leaves name them.
    pub order: Vec<u32>,
}

fn joined(a: Box3, b: Box3) -> Box3 {
    (a.0.min(b.0), a.1.max(b.1))
}

fn area(b: Box3) -> f32 {
    let s = (b.1 - b.0).max(Vec3::ZERO);
    s.x * s.y + s.y * s.z + s.z * s.x
}

fn leaf(from: usize, count: usize) -> u32 {
    LEAF | ((count as u32 - 1) << COUNT_FROM) | from as u32
}

struct Part {
    from: usize,
    to: usize,
    deep: u32,
    /// The node, and which of its children, this becomes.
    of: Option<(usize, bool)>,
}

impl Tree {
    /// The root is the first node, even of one thing. `most`: how many a leaf may hold, up to [`MOST_IN_LEAF`].
    pub fn build(boxes: &[Box3], most: usize) -> Tree {
        let most = most.clamp(1, MOST_IN_LEAF);
        let mut order: Vec<u32> = (0..boxes.len() as u32).collect();
        let mut nodes: Vec<Node> = Vec::with_capacity(boxes.len().max(1));
        if boxes.is_empty() {
            nodes.push(empty());
            return Tree { nodes, order };
        }
        let middles: Vec<Vec3> = boxes.iter().map(|b| (b.0 + b.1) * 0.5).collect();
        let mut left = vec![Part { from: 0, to: boxes.len(), deep: 0, of: None }];
        while let Some(part) = left.pop() {
            let things = &mut order[part.from..part.to];
            let (mut all, mut mid) = (NOWHERE, NOWHERE);
            for &i in things.iter() {
                all = joined(all, boxes[i as usize]);
                mid = joined(mid, (middles[i as usize], middles[i as usize]));
            }
            let cut = split(things, boxes, &middles, all, mid, most, part.deep);
            let at = match cut {
                None => leaf(part.from, things.len()),
                Some(_) => nodes.len() as u32,
            };
            match part.of {
                Some((n, false)) => (nodes[n].lo0, nodes[n].hi0, nodes[n].child0) = (all.0.to_array(), all.1.to_array(), at),
                Some((n, true)) => (nodes[n].lo1, nodes[n].hi1, nodes[n].child1) = (all.0.to_array(), all.1.to_array(), at),
                None if cut.is_none() => nodes.push(Node { lo0: all.0.to_array(), hi0: all.1.to_array(), child0: at, ..empty() }),
                None => {}
            }
            if let Some(cut) = cut {
                nodes.push(empty());
                let n = nodes.len() - 1;
                // The first child is taken next, so that it lies beside its parent.
                left.push(Part { from: part.from + cut, to: part.to, deep: part.deep + 1, of: Some((n, true)) });
                left.push(Part { from: part.from, to: part.from + cut, deep: part.deep + 1, of: Some((n, false)) });
            }
        }
        Tree { nodes, order }
    }
}

/// Where a child that isn't there is: a point no ray gets to. A box that ends before it begins would be met from everywhere.
const AWAY: f32 = 1e30;

fn empty() -> Node {
    let away = [AWAY; 3];
    Node { lo0: away, child0: LEAF, hi0: away, child1: LEAF, lo1: away, spare0: 0, hi1: away, spare1: 0 }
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
    let mut list: Vec<u32> = (0..nodes.len() as u32).collect();
    list.sort_by_key(|i| high[*i as usize]);
    (list, rows)
}

/// Orders `things` so that the first so many of them are one child; none where they are best left together.
fn split(things: &mut [u32], boxes: &[Box3], middles: &[Vec3], all: Box3, mid: Box3, most: usize, deep: u32) -> Option<usize> {
    let n = things.len();
    if n == 1 {
        return None;
    }
    let wide = mid.1 - mid.0;
    let halves = |things: &mut [u32]| {
        let axis = if wide.x >= wide.y && wide.x >= wide.z { 0 } else if wide.y >= wide.z { 1 } else { 2 };
        things.select_nth_unstable_by(n / 2, |a, b| middles[*a as usize][axis].total_cmp(&middles[*b as usize][axis]).then(a.cmp(b)));
        Some(n / 2)
    };
    if deep >= DEEPEST || !(wide.max_element() > 0.0) {
        return if n <= most { None } else { halves(things) };
    }
    let mut best: Option<(f32, usize, usize)> = None;
    for axis in 0..3 {
        if !(wide[axis] > 0.0) {
            continue;
        }
        let scale = BINS as f32 / wide[axis];
        let mut bins = [(NOWHERE, 0usize); BINS];
        for &i in things.iter() {
            let b = (((middles[i as usize][axis] - mid.0[axis]) * scale) as usize).min(BINS - 1);
            bins[b] = (joined(bins[b].0, boxes[i as usize]), bins[b].1 + 1);
        }
        let mut after = [0.0f32; BINS];
        let (mut b, mut count) = (NOWHERE, 0);
        for k in (1..BINS).rev() {
            (b, count) = (joined(b, bins[k].0), count + bins[k].1);
            after[k] = area(b) * count as f32;
        }
        let (mut b, mut count) = (NOWHERE, 0);
        for k in 1..BINS {
            (b, count) = (joined(b, bins[k - 1].0), count + bins[k - 1].1);
            if count == 0 || count == n {
                continue;
            }
            let cost = area(b) * count as f32 + after[k];
            if best.is_none_or(|(least, ..)| cost < least) {
                best = Some((cost, axis, k));
            }
        }
    }
    let Some((cost, axis, k)) = best else { return if n <= most { None } else { halves(things) } };
    // Looking into a node costs about what one of its things does.
    if n <= most && cost + area(all) >= area(all) * n as f32 {
        return None;
    }
    let scale = BINS as f32 / wide[axis];
    let first = |i: u32| (((middles[i as usize][axis] - mid.0[axis]) * scale) as usize).min(BINS - 1) < k;
    let mut at = 0;
    for i in 0..n {
        if first(things[i]) {
            things.swap(i, at);
            at += 1;
        }
    }
    Some(at)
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
