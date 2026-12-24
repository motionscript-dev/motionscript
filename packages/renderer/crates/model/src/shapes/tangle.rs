//! Outlines that cross themselves or each other, as ones that don't.

use super::outline::{area, around, inside};
use crate::fast::sort_ids;
use crate::math::*;

/// On the grid that `outline::fill` works on.
type P = [i64; 2];

/// Edges of a longer outline than this are not looked through.
const MOST: usize = 10_000;

type Row = [i64; 5];

#[inline(never)]
fn sort(rows: &mut Vec<Row>) {
    let mut ids: Vec<u32> = (0..rows.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| rows[a as usize].cmp(&rows[b as usize]));
    *rows = ids.iter().map(|i| rows[*i as usize]).collect();
}

/// Twice the area of a, b and c: above 0 where they turn left.
fn side(a: P, b: P, c: P) -> i64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// What lies in `rings` by the non-zero rule, as rings that meet at corners at most: each region counter-clockwise,
/// then its holes, clockwise. With `above`, only what they go around counter-clockwise. None where it has no end.
pub fn untangled(rings: &[Vec<D2>], above: bool) -> Option<Vec<Vec<Vec<D2>>>> {
    let b = around(rings);
    let scale = (1 << 25) as f64 / (b.hi[0] - b.lo[0]).max(b.hi[1] - b.lo[1]).max(f64::MIN_POSITIVE);
    let snap = |p: &D2| -> P { [0, 1].map(|k| ((p[k] - b.lo[k]) * scale + 0.5).floor() as i64) };
    let points: Vec<D2> = rings.iter().flatten().copied().collect();
    let mut given: Vec<Row> = points.iter().enumerate().map(|(i, p)| (snap(p), i)).map(|([x, y], i)| [x, y, i as i64, 0, 0]).collect();
    sort(&mut given);
    let mut edges: Vec<(P, P)> = Vec::new();
    for r in rings {
        edges.extend((0..r.len()).map(|i| (snap(&r[i]), snap(&r[(i + 1) % r.len()]))));
    }
    // A cut moves its two halves by up to half a step of the grid, which can bring them across another.
    let mut passes = 0;
    while cut(&mut edges) {
        passes += 1;
        if passes > 10 || edges.len() > MOST {
            return None;
        }
    }
    let kept = boundary(&edges, above);
    let loops: Vec<Vec<D2>> = linked(&kept)
        .into_iter()
        .map(|l| {
            l.iter()
                .map(|p| match given.get(given.partition_point(|g| [g[0], g[1]] < *p)) {
                    Some(g) if [g[0], g[1]] == *p => points[g[2] as usize],
                    _ => [0, 1].map(|k| p[k] as f64 / scale + b.lo[k]),
                })
                .collect()
        })
        .collect();
    let (outer, holes): (Vec<_>, Vec<_>) = loops.into_iter().partition(|l| area(l) > 0.0);
    let mut out: Vec<Vec<Vec<D2>>> = outer.into_iter().map(|l| vec![l]).collect();
    for h in holes {
        let at = lerp2(h[0], h[1], 0.5);
        let of = out.iter_mut().filter(|o| inside(at, &o[0])).min_by(|a, b| area(&a[0]).total_cmp(&area(&b[0])));
        of?.push(h);
    }
    Some(out)
}

fn lerp2(a: D2, b: D2, t: f64) -> D2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/// Cuts edges where another crosses or touches them. Whether any was.
fn cut(edges: &mut Vec<(P, P)>) -> bool {
    let mut rows: Vec<Row> = edges.iter().filter(|e| e.0 != e.1).map(|(a, b)| [a[0].min(b[0]), a[0], a[1], b[0], b[1]]).collect();
    sort(&mut rows);
    *edges = rows.iter().map(|r| ([r[1], r[2]], [r[3], r[4]])).collect();
    // Which edge, how far along it, and where.
    let mut cuts: Vec<Row> = Vec::new();
    let far = |p: P, q: P| (p[0] - q[0]).pow(2) + (p[1] - q[1]).pow(2);
    let row = |e: usize, p: P, from: P| [e as i64, far(p, from), p[0], p[1], 0];
    for i in 0..edges.len() {
        let (a, b) = edges[i];
        for (j, &(c, d)) in edges.iter().enumerate().skip(i + 1) {
            if c[0].min(d[0]) > a[0].max(b[0]) {
                break;
            }
            if c[1].min(d[1]) > a[1].max(b[1]) || c[1].max(d[1]) < a[1].min(b[1]) {
                continue;
            }
            let (sc, sd, sa, sb) = (side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b));
            let on = |p: P, (a, b): (P, P)| p != a && p != b && (0..2).all(|k| (a[k].min(b[k])..=a[k].max(b[k])).contains(&p[k]));
            let mut touch = |s: i64, p: P, e: usize| {
                if s == 0 && on(p, edges[e]) {
                    cuts.push(row(e, p, edges[e].0));
                }
            };
            touch(sc, c, i);
            touch(sd, d, i);
            touch(sa, a, j);
            touch(sb, b, j);
            if sc.signum() * sd.signum() < 0 && sa.signum() * sb.signum() < 0 {
                let t = sa as f64 / (sa - sb) as f64;
                let p = [0, 1].map(|k| (a[k] as f64 + (b[k] - a[k]) as f64 * t + 0.5).floor() as i64);
                cuts.extend([(i, a, b), (j, c, d)].into_iter().filter(|e| p != e.1 && p != e.2).map(|e| row(e.0, p, e.1)));
            }
        }
    }
    sort(&mut cuts);
    cuts.dedup();
    for k in (0..cuts.len()).rev() {
        // From the last cut of each back, the rest of it is what lies before.
        let (e, p) = (cuts[k][0] as usize, [cuts[k][2], cuts[k][3]]);
        edges.push((p, edges[e].1));
        edges[e].1 = p;
    }
    !cuts.is_empty()
}

/// The edges with something on one side only, each with it on its left.
fn boundary(edges: &[(P, P)], above: bool) -> Vec<(P, P)> {
    // One edge for all in one place, up or to the right, and how often they go along it.
    let mut rows: Vec<Row> = edges.iter().map(|&(a, b)| if [a[1], a[0]] < [b[1], b[0]] { [a[0], a[1], b[0], b[1], 1] } else { [b[0], b[1], a[0], a[1], -1] }).collect();
    sort(&mut rows);
    let mut one: Vec<(P, P, i64)> = Vec::new();
    for [ax, ay, bx, by, n] in rows {
        let (a, b) = ([ax, ay], [bx, by]);
        match one.last_mut() {
            Some(last) if (last.0, last.1) == (a, b) => last.2 += n,
            _ => one.push((a, b, n)),
        }
    }
    one.retain(|e| e.2 != 0);
    let full = |w: i64| if above { w > 0 } else { w != 0 };
    let mut out = Vec::new();
    for &(a, b, n) in &one {
        // Whole numbers for its middle, and a ray from there to the right, or up where it lies flat.
        let (flat, middle) = (a[1] == b[1], [a[0] + b[0], a[1] + b[1]]);
        let turn = |p: P| if flat { [p[1], p[0]] } else { p };
        let at = turn(middle);
        let mut w = 0;
        for &(c, d, m) in &one {
            if (c, d) == (a, b) {
                continue;
            }
            let (c, d) = (turn([c[0] * 2, c[1] * 2]), turn([d[0] * 2, d[1] * 2]));
            if (c[1] <= at[1]) != (d[1] <= at[1]) {
                let s = side(c, d, at).signum();
                let up = if d[1] > c[1] { 1 } else { -1 };
                w += if s * up > 0 { m * up } else { 0 };
            }
        }
        let (left, right) = if flat { (-w, -w - n) } else { (w + n, w) };
        if full(left) != full(right) {
            out.push(if full(left) { (a, b) } else { (b, a) });
        }
    }
    out
}

/// Closed lines out of edges. Where several meet, each takes the way that leaves nothing between it and what it encloses.
fn linked(edges: &[(P, P)]) -> Vec<Vec<P>> {
    let mut rows: Vec<Row> = edges.iter().map(|(a, b)| [a[0], a[1], b[0], b[1], 0]).collect();
    sort(&mut rows);
    let edges: Vec<(P, P)> = rows.iter().map(|r| ([r[0], r[1]], [r[2], r[3]])).collect();
    let mut used = vec![false; edges.len()];
    let mut out = Vec::new();
    for first in 0..edges.len() {
        let mut line = Vec::new();
        let mut at = first;
        while !used[at] {
            used[at] = true;
            let (p, q) = edges[at];
            line.push(p);
            let from = edges.partition_point(|e| e.0 < q);
            // To the left, straight on, to the right.
            let half = |e: usize| side(p, q, edges[e].1).signum();
            let next = (from..edges.len()).take_while(|&e| edges[e].0 == q).max_by(|&a, &b| half(a).cmp(&half(b)).then_with(|| side(q, edges[b].1, edges[a].1).cmp(&0)));
            match next {
                Some(n) => at = n,
                None => break,
            }
        }
        if line.len() > 2 {
            out.push(line);
        }
    }
    out
}
