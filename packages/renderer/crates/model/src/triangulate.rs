//! Fills a flat region with triangles by sweeping its corners from left to
//! right (Hertel and Mehlhorn). Holes, islands and corners that touch are all
//! one case, and every decision is exact, so it cannot fail on a region whose
//! edges meet only at corners.

use crate::exact::{Plane, Point, turn};
use crate::fast::{sort_ids, sort_numbers};
use std::cmp::Ordering;
use std::collections::VecDeque;

/// A boundary edge with the region on its left, which is where `line` is positive (negative if `neg`).
#[derive(Clone, Copy)]
pub struct Edge<'a> {
    pub from: u32,
    pub to: u32,
    pub line: &'a Plane,
    pub neg: bool,
}

struct Span {
    left: u32,
    right: u32,
    edge: usize,
    /// 1 when `line` is positive above the edge.
    up: i32,
    /// The region lies above, and with it the boundary of what is already filled there, bottom to top.
    inside: bool,
    chain: VecDeque<u32>,
}

/// `rank` is scratch, as long as `points`. `i` and `j` are the axes that see the region counter-clockwise.
pub fn triangulate(points: &[Point], edges: &[Edge], i: usize, j: usize, rank: &mut [u32], out: &mut Vec<[u32; 3]>) -> Result<(), &'static str> {
    let mut order: Vec<u32> = edges.iter().map(|e| e.from).collect();
    let at = |v: u32| &points[v as usize];
    sort_numbers(&mut order);
    order.dedup();
    sort_ids(&mut order, &mut |a, b| match at(a).cmp_axis(at(b), i) {
        Ordering::Equal => at(a).cmp_axis(at(b), j),
        o => o,
    });
    for (r, &v) in order.iter().enumerate() {
        rank[v as usize] = r as u32;
    }
    let start = |e: u32| rank[edges[e as usize].from as usize].min(rank[edges[e as usize].to as usize]);
    let mut starts: Vec<u32> = (0..edges.len() as u32).collect();
    sort_ids(&mut starts, &mut |a, b| start(a).cmp(&start(b)));

    let turn = |a: u32, b: u32, c: u32| turn(at(a), at(b), at(c), i, j);
    let above = |s: &Span, v: u32| edges[s.edge].line.side(at(v)) * s.up;
    let add_top = |c: &mut VecDeque<u32>, v: u32, out: &mut Vec<[u32; 3]>| {
        while c.len() > 1 && turn(c[c.len() - 2], v, c[c.len() - 1]) > 0 {
            out.push([c[c.len() - 2], v, c[c.len() - 1]]);
            c.pop_back();
        }
        c.push_back(v);
    };
    let add_bottom = |c: &mut VecDeque<u32>, v: u32, out: &mut Vec<[u32; 3]>| {
        while c.len() > 1 && turn(c[0], v, c[1]) > 0 {
            out.push([c[0], v, c[1]]);
            c.pop_front();
        }
        c.push_front(v);
    };

    let mut active: Vec<Span> = Vec::new();
    let mut next = 0;
    for (r, &v) in order.iter().enumerate() {
        let lo = active.partition_point(|s| s.right != v && above(s, v) > 0);
        let hi = lo + active[lo..].iter().take_while(|s| s.right == v).count();
        if active.get(hi).is_some_and(|s| above(s, v) >= 0) {
            return Err("a corner lies on an edge");
        }
        let (mut lower, mut upper) = (None, None);
        let open = lo > 0 && active[lo - 1].inside;
        if hi > lo {
            if open {
                let mut c = std::mem::take(&mut active[lo - 1].chain);
                add_top(&mut c, v, out);
                lower = Some(c);
            }
            for n in lo..hi {
                if !active[n].inside {
                    continue;
                }
                let mut c = std::mem::take(&mut active[n].chain);
                add_bottom(&mut c, v, out);
                if n + 1 == hi {
                    upper = Some(c);
                } else if c.len() != 2 {
                    return Err("a closed part stayed unfilled");
                }
            }
        } else if open {
            // A hole starts here: join it to the last corner before it, which nothing can hide.
            let c = std::mem::take(&mut active[lo - 1].chain);
            let near = (0..c.len()).max_by_key(|&n| rank[c[n] as usize]).ok_or("an empty chain")?;
            let mut below: VecDeque<u32> = c.iter().take(near + 1).copied().collect();
            let mut over: VecDeque<u32> = c.iter().skip(near).copied().collect();
            add_top(&mut below, v, out);
            add_bottom(&mut over, v, out);
            lower = Some(below);
            upper = Some(over);
        }

        let mut fresh: Vec<Span> = Vec::new();
        while next < starts.len() && start(starts[next]) == r as u32 {
            let n = starts[next] as usize;
            let e = &edges[n];
            let rightward = e.from == v;
            let right = if rightward { e.to } else { e.from };
            let span = Span { left: v, right, edge: n, up: if rightward != e.neg { 1 } else { -1 }, inside: rightward, chain: VecDeque::new() };
            // From bottom to top. There are rarely more than two.
            let below = fresh.iter().rposition(|s| above(&span, s.right) <= 0).map_or(0, |i| i + 1);
            fresh.insert(below, span);
            next += 1;
        }
        if fresh.windows(2).any(|w| above(&w[0], w[1].right) <= 0 || w[0].inside == w[1].inside) {
            return Err("edges overlap");
        }
        match (fresh.first().map(|s| s.inside), fresh.last().map(|s| s.inside)) {
            (Some(first), Some(last)) => {
                if first == lower.is_some() || last != upper.is_some() {
                    return Err("inside and outside don't alternate");
                }
                for s in &mut fresh {
                    if s.inside {
                        s.chain.push_back(s.left);
                    }
                }
                if let Some(c) = upper {
                    fresh.last_mut().unwrap().chain = c;
                }
                if let Some(c) = lower {
                    active[lo - 1].chain = c;
                }
            }
            _ => match (lower, upper) {
                (Some(mut c), Some(u)) => {
                    c.extend(u.into_iter().skip(1));
                    active[lo - 1].chain = c;
                }
                (None, None) => {}
                _ => return Err("inside and outside don't alternate"),
            },
        }
        active.splice(lo..hi, fresh);
    }
    if active.is_empty() { Ok(()) } else { Err("the boundary is open") }
}
