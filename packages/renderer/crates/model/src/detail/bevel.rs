//! Bevels and fillets: a strip is laid along every edge that asks for one, and a boolean takes it away, or adds it where
//! the edge is a hollow one. Hollow edges go first, so the edges around them then run over their fillets.
//!
//! A strip is a tube. Its face is the bevel, from where it touches the one side of the edge to where it touches the
//! other. Both are found by walking over the surface itself, so on a curved side they lie on the curve. Its back
//! follows the surface, a little beyond it. No back may show in the result: that would be the fin a strip leaves that
//! was too wide for its place. So that is looked for, and what shows one is made narrower.

use super::net::{NONE, Net, before, next};
use super::surface::{Corner, Style, Surface};
use super::{Detail, Job, Turns};
use crate::boolean::{Expr, TOO_MANY, evaluate_for};
use crate::exact::V3;
use crate::fast::FastMap;
use crate::math::*;
use crate::shapes::face;
use crate::solid::{FLIPPED, Solid, snap};

/// Shares of the width: how far a strip's back lies beyond the surface, how far it goes on past the bevel, and how far
/// off the edge it may run.
const BACK: f64 = 0.15;
const PAST: f64 = 0.5;
/// The first bit past the bevel is a skirt that looks like the face beside it. It shows where that face bulges out a
/// little between two corners of the strip.
const SKIRT: f64 = 0.06;
const OFF: f64 = 0.01;
/// How much a side may turn under a bevel, in degrees.
const BENT: f64 = 40.0;

struct Asked<'a> {
    width: f64,
    segments: usize,
    round: f64,
    angle: f64,
    on: &'a [u32],
    between: Option<[u32; 2]>,
    part: Option<u32>,
}

pub fn bevel(how: &Detail, mut s: Surface, job: &mut Job) -> Result<Surface, String> {
    let Detail::Bevel { width, segments, profile, angle, turns, on, between } = how else { unreachable!() };
    let on = job.parts(on);
    let between = between.as_ref().map(|b| job.parts(b)).map(|b| [b[0], b[1]]);
    let segments = if *profile == 0.0 { 1 } else { *segments as usize };
    let asked = Asked { width: *width, segments, round: *profile, angle: *angle, on: &on, between, part: job.face(face::BEVEL) };
    if *width < 40.0 * job.scope.unit {
        job.note(format!("`width` is too small to show in a model of this size, so nothing is beveled; use at least {}", 40.0 * job.scope.unit));
        return Ok(s);
    }
    let mut found = false;
    for hollow in [true, false] {
        if *turns == if hollow { Turns::Convex } else { Turns::Concave } {
            continue;
        }
        if let Some(done) = pass(&s, &asked, hollow, job)? {
            s = done;
            found = true;
        }
    }
    if !found {
        job.note("no edge here asks for a bevel, by its `angle`, `edges`, `on` or `between`".into());
    }
    Ok(s)
}

/// Where a strip touches one side of its edge.
#[derive(Clone, Default)]
struct Touch {
    at: D3,
    /// Along the surface, towards the edge.
    back: D3,
    /// Triangles of the net there, and their normals: on the side of the strip before it, and of the one after.
    tris: [usize; 2],
    normals: [D3; 2],
    /// The end of the strip's back, then on to the edge, on the surface, and which way is out there.
    rows: Vec<(D3, D3)>,
    skirt: (D3, D3),
    /// How far the surface bulges out between the edge and here, as a share of the width.
    bow: f64,
    /// How far it is moved from the edge for each unit of width, and how far it could be.
    reach: f64,
    free: f64,
}

struct Ring {
    v: D3,
    /// Sides that leave the corner, counter-clockwise, the first of them picked.
    sides: Vec<u32>,
    /// Into `sides`: those that get a strip, and all sharp ones.
    picked: Vec<usize>,
    sharp: Vec<usize>,
    /// Per picked one, the ring at the strip's other end, which of its picked ones comes back, and the way there.
    to: Vec<(usize, usize, D3)>,
    kept: bool,
    width: f64,
    /// The bevel runs out here.
    ends: bool,
    touches: Vec<Touch>,
}

impl Ring {
    /// It only goes on here.
    fn through(&self) -> bool {
        self.picked.len() == 2 && self.sharp.len() == 2
    }

    /// Of picked side `i`: where its strip touches on the right, and on the left.
    fn touching(&self, i: usize) -> [(usize, usize); 2] {
        if self.picked.len() == 1 { [(1, 1), (0, 0)] } else { [((i + self.picked.len() - 1) % self.picked.len(), 1), (i, 0)] }
    }
}

/// Going over the surface from a corner: how far, where, and on which triangle.
struct Walk {
    stops: Vec<(f64, D3, usize)>,
    free: f64,
    /// Nothing may lie further out than this.
    last: f64,
}

impl Walk {
    fn at(&self, d: f64) -> (D3, usize, D3) {
        let i = self.stops.partition_point(|s| s.0 < d).clamp(1, self.stops.len() - 1);
        let (a, b) = (&self.stops[i - 1], &self.stops[i]);
        let way = unit(sub(b.1, a.1));
        (add(a.1, mul(way, d - a.0)), b.2, way)
    }
}

struct Pass<'a, 'b> {
    net: Net<'a>,
    asked: &'b Asked<'b>,
    hollow: bool,
    rings: Vec<Ring>,
    /// Out of the solid when a strip is taken away, else into it.
    out: f64,
    /// Per ring, the first one it hangs together with.
    net_of: Vec<usize>,
    /// Per triangle of the net, the piece of the unwrapped surface it is on.
    charts: Vec<u32>,
}

fn pass(s: &Surface, asked: &Asked, hollow: bool, job: &mut Job) -> Result<Option<Surface>, String> {
    let unit_ = job.scope.unit;
    let net = Net::new(s, (asked.width * OFF).max(4.0 * unit_), asked.angle);
    let mut p = Pass { net, asked, hollow, rings: Vec::new(), out: if hollow { -1.0 } else { 1.0 }, net_of: Vec::new(), charts: Vec::new() };
    p.split_long();
    p.find_rings();
    p.follow_chains(false);
    if !p.rings.iter().any(|r| r.kept) {
        return Ok(None);
    }
    p.settle_widths();
    p.net_of = p.networks();
    p.charts = p.net.charts();
    let mut whole = Solid::of(&s.body, &Affine::HOME, unit_, 0);
    whole = std::borrow::Cow::into_owned(crate::boolean::without_flats(&whole));
    let base = s.body.refs.len() as u32;
    let thin = (asked.width * 0.004).max(4.0 * unit_);
    let mut best: Option<(usize, Strips, Solid)> = None;
    let mut bad: Vec<(u32, D3)> = Vec::new();
    // Networks that can't be cut out of what is there, and why not.
    let (mut broken, mut why) = (Vec::<u32>::new(), "");
    for attempt in 0..6 {
        // What shows a fin gets narrower there, then nothing there, and at last its whole network goes.
        for (i, r) in p.rings.iter_mut().enumerate().filter(|r| r.1.kept) {
            let near = |f: &(u32, D3)| f.0 as usize == p.net_of[i] && (attempt > 2 || len(sub(f.1, r.v)) < 3.0 * asked.width);
            if bad.iter().any(near) {
                r.width *= if attempt == 1 { 0.5 } else { 0.0 };
            }
        }
        for (i, r) in p.rings.iter_mut().enumerate() {
            r.width *= if broken.contains(&(p.net_of[i] as u32)) { 0.0 } else { 1.0 };
        }
        if attempt > 0 {
            p.smooth_widths();
            p.even_out();
        }
        p.touch_down();
        let strips = p.strips(base);
        if strips.solids.is_empty() {
            p.tell(job);
            return Ok(Some(s.clone()));
        }
        let of: Vec<(u32, Solid)> = strips.solids.iter().map(|(net, tris)| (*net, strips.solid(*net, tris, base, unit_, !hollow))).filter(|s| !s.1.tris.is_empty()).collect();
        let mut cut = |of: &[(u32, Solid)]| {
            let all = std::iter::once(&whole).chain(of.iter().map(|s| &s.1)).map(|s| Expr::Solid(s.clone())).collect();
            evaluate_for(&if hollow { Expr::Union(all) } else { Expr::Subtract(all) }, None, job.limits)
        };
        let (solid, stats) = match cut(&of) {
            Ok(done) => done,
            Err(e) if e == TOO_MANY => return Err(e.into()),
            Err(e) => {
                why = e;
                let before = broken.len();
                for one in &of {
                    match cut(std::slice::from_ref(one)) {
                        Err(e) if e == TOO_MANY => return Err(e.into()),
                        Err(_) => broken.push(one.0),
                        Ok(_) => {}
                    }
                }
                if broken.len() == before {
                    broken.extend(of.iter().map(|s| s.0));
                }
                bad.clear();
                continue;
            }
        };
        job.report.booleans += 1;
        job.report.fallbacks += stats.resolved.is_some() as usize;
        job.report.because = stats.resolved.or(job.report.because);
        job.report.cut += stats.pieces;

        bad = strips.fins(&solid, base, unit_, thin, !hollow);
        let n = bad.len();
        if best.as_ref().is_none_or(|b| n < b.0) {
            best = Some((n, strips, solid));
        }
        if n == 0 {
            break;
        }
    }
    if best.is_none() {
        return Err(why.into());
    }
    p.tell(job);
    Ok(best.map(|(fins, strips, solid)| {
        job.report.fins += fins;
        strips.finish(s, solid, base, unit_)
    }))
}

impl Pass<'_, '_> {
    fn picks(&self, h: usize) -> bool {
        if self.net.turn[h] != if self.hollow { -1 } else { 1 } {
            return false;
        }
        let part = |h: usize| self.net.s.style_of(self.net.facet(h / 3)).part;
        let (a, b) = (part(h), part(self.net.twin[h] as usize));
        if let Some([x, y]) = self.asked.between {
            return (a, b) == (Some(x), Some(y)) || (a, b) == (Some(y), Some(x));
        }
        self.asked.on.is_empty() || [a, b].iter().flatten().any(|p| self.asked.on.contains(p))
    }

    /// On a curved side what touches it may bow more than the edge does, so an edge there gets more corners.
    fn split_long(&mut self) {
        for h in 0..self.net.twin.len() {
            let o = self.net.twin[h] as usize;
            if h > o || !self.picks(h) {
                continue;
            }
            let l = len(sub(self.net.start(h), self.net.start(o)));
            if l > 2.0 * self.asked.width && (self.net.curved(h) || self.net.curved(o)) {
                let n = (l / self.asked.width / 2.0).ceil().min(16.0) as usize;
                (1..n).rev().for_each(|i| self.net.split(h, i as f64 / (i + 1) as f64));
            }
        }
    }

    fn find_rings(&mut self) {
        let picked: Vec<bool> = (0..self.net.twin.len()).map(|h| self.picks(h)).collect();
        let mut seen: FastMap<u32, (usize, usize)> = FastMap::default();
        for h in (0..picked.len()).filter(|h| picked[*h]) {
            if seen.contains_key(&(h as u32)) {
                continue;
            }
            let sides = self.net.around(h);
            let find = |f: &dyn Fn(usize) -> bool| (0..sides.len()).filter(|i| f(sides[*i] as usize)).collect::<Vec<_>>();
            let (mine, sharp) = (find(&|h| picked[h]), find(&|h| self.net.turn[h] != 0));
            mine.iter().enumerate().for_each(|(n, i)| _ = seen.insert(sides[*i], (self.rings.len(), n)));
            // With one other sharp side, or none, the edge goes on without a bevel, so the bevel must run out.
            let ends = mine.len() == 1 && sharp.len() <= 2;
            let to = vec![(0, 0, [0.0; 3]); mine.len()];
            self.rings.push(Ring { v: self.net.start(h), sides, picked: mine, sharp, to, kept: false, width: 0.0, ends, touches: Vec::new() });
        }
        for r in 0..self.rings.len() {
            for i in 0..self.rings[r].picked.len() {
                let h = self.rings[r].sides[self.rings[r].picked[i]];
                let (to, back) = seen[&self.net.twin[h as usize]];
                self.rings[r].to[i] = (to, back, [0.0; 3]);
            }
        }
    }

    /// Leaves out the corners an edge doesn't need, as a cut through curved shapes leaves very many.
    fn follow_chains(&mut self, touching: bool) {
        let mut done = vec![false; self.rings.len()];
        let mut strips: Vec<[(usize, usize, D3); 2]> = Vec::new();
        for pass in 0..2 {
            for r in 0..self.rings.len() {
                if touching && !self.rings[r].kept {
                    continue;
                }
                for i in 0..self.rings[r].picked.len() {
                    if self.rings[r].through() == (pass == 0) || self.rings[r].through() && done[r] {
                        continue;
                    }
                    // Per corner, the picked side that goes on and the one that came.
                    let mut chain = vec![(r, i, i)];
                    let (mut at, mut back, _) = self.rings[r].to[i];
                    while self.rings[at].through() && at != r {
                        done[at] = true;
                        chain.push((at, 1 - back, back));
                        (at, back, _) = self.rings[at].to[1 - back];
                    }
                    done[r] = true;
                    chain.push((at, back, back));
                    // Every open chain is found from both ends.
                    if (at, back) < (r, i) {
                        continue;
                    }
                    let keep = self.thin_out(&chain, touching);
                    strips.extend(keep.windows(2).map(|w| {
                        let (a, b) = (chain[w[0]], chain[w[1]]);
                        if touching {
                            return [(a.0, a.1, self.rings[a.0].to[a.1].2), (b.0, b.2, self.rings[b.0].to[b.2].2)];
                        }
                        [(a.0, a.1, self.ahead(&chain, w[0], 1)), (b.0, b.2, self.ahead(&chain, w[1], -1))]
                    }));
                }
            }
        }
        // A loop too small for a bevel gets none, so where it starts there is one strip less.
        let mut place: Vec<Vec<usize>> = self.rings.iter().map(|r| vec![usize::MAX; r.picked.len()]).collect();
        strips.iter().flatten().for_each(|(r, i, _)| place[*r][*i] = 0);
        for (ring, place) in self.rings.iter_mut().zip(&mut place) {
            let mut n = 0;
            for p in place.iter_mut().filter(|p| **p == 0) {
                *p = n;
                n += 1;
            }
            ring.kept = n > 0;
            if ring.kept && n < place.len() {
                let mut i = 0;
                ring.picked.retain(|_| {
                    i += 1;
                    place[i - 1] != usize::MAX
                });
                ring.to.truncate(n);
                ring.ends = n == 1 && ring.sharp.len() <= 2;
            }
        }
        for [(r, i, there), (o, j, back)] in strips {
            let (i, j) = (place[r][i], place[o][j]);
            self.rings[r].to[i] = (o, j, there);
            self.rings[o].to[j] = (r, i, back);
        }
    }

    /// Which way a chain goes from one of its corners. Corners may lie close together and a little off the true edge,
    /// so it looks some way ahead.
    fn ahead(&self, chain: &[(usize, usize, usize)], from: usize, step: isize) -> D3 {
        let v = |i: usize| self.rings[chain[i].0].v;
        let mut i = from;
        let mut d = 0.0;
        loop {
            let to = i as isize + step;
            if to < 0 || to as usize >= chain.len() || d > 0.5 * self.asked.width {
                return unit(sub(v(i), v(from)));
            }
            d += len(sub(v(to as usize), v(i)));
            i = to as usize;
        }
    }

    fn thin_out(&self, chain: &[(usize, usize, usize)], touching: bool) -> Vec<usize> {
        let w = self.asked.width;
        let n = chain.len();
        let v = |i: usize| self.rings[chain[i].0].v;
        let total: f64 = (1..n).map(|i| len(sub(v(i), v(i - 1)))).sum();
        let closed = chain[0].0 == chain[n - 1].0;
        if closed && total < 3.0 * w {
            return vec![];
        }
        // The lines the strip will run along: its edge and, once that is known, those on its sides.
        let mut lines: Vec<Vec<D3>> = vec![(0..n).map(v).collect()];
        if touching {
            for (side, row) in [(0, None), (1, None), (0, Some(0)), (1, Some(0))] {
                let at = |m: usize| {
                    let (r, i, back) = chain[m];
                    let r = &self.rings[r];
                    let t = &r.touches[if m + 1 < n { r.touching(i)[side] } else { r.touching(back)[1 - side] }.0];
                    row.map_or(t.at, |row: usize| t.rows[row].0)
                };
                lines.push((0..n).map(at).collect());
            }
        }
        let sides: Vec<[D3; 2]> = chain
            .iter()
            .map(|(r, i, _)| {
                let r = &self.rings[*r];
                let h = r.sides[r.picked[*i]] as usize;
                [h, self.net.twin[h] as usize].map(|h| self.net.normal(h / 3, r.v))
            })
            .collect();
        let same = cos_deg(2.0);
        let mut keep = vec![0];
        let mut from = 0;
        for i in 1..n - 1 {
            // Can the piece from the last one kept reach past this one?
            let (a, b) = (v(from), v(i + 1));
            let off = |l: &Vec<D3>| {
                let d = unit(sub(l[i + 1], l[from]));
                (from + 1..=i).map(|m| len(cross(sub(l[m], l[from]), d))).fold(0.0, f64::max)
            };
            let off = lines.iter().map(off).fold(0.0, f64::max);
            let near = len(sub(b, a)) < 0.1 * w;
            // The light runs evenly over a piece, so the normals beside the edge must too.
            let bent = (0..2).any(|k| {
                let (x, y) = (sides[from][k], sides[i + 1][k]);
                dot(x, y) < 0.95 || (from + 1..=i).any(|m| dot(sides[m][k], unit(lerp(x, y, len(sub(v(m), a)) / len(sub(b, a))))) < same)
            });
            let ring = closed && i + 1 - from > n / 3;
            if off > if near { 0.05 } else { OFF } * w || (bent || ring) && !near {
                keep.push(i);
                from = i;
            }
        }
        while keep.len() > if closed { 3 } else { 1 } && len(sub(v(keep[keep.len() - 1]), v(n - 1))) < 0.1 * w {
            keep.pop();
        }
        keep.push(n - 1);
        if touching {
            // Where strips meet, the patch between them reaches some way along each. What lies that near only pinches it.
            let taken = |(r, i): (usize, usize)| {
                let r = &self.rings[r];
                let used = |t: &Touch| -dot(t.back, r.to[i].2) * t.reach * r.width;
                if r.through() { 0.0 } else { 1.3 * r.touching(i).iter().map(|t| used(&r.touches[t.0])).fold(0.0, f64::max) }
            };
            // By the edge alone: its sides start beyond what is taken.
            let off = |a: usize, b: usize| (a + 1..b).map(|m| len(cross(sub(v(m), v(a)), unit(sub(v(b), v(a)))))).fold(0.0, f64::max);
            let (first, last) = (taken((chain[0].0, chain[0].1)), taken((chain[n - 1].0, chain[n - 1].2)));
            let least = if closed { 4 } else { 2 };
            while keep.len() > least && len(sub(v(keep[1]), v(0))) < first && off(0, keep[2]) < 0.1 * w {
                keep.remove(1);
            }
            while keep.len() > least && len(sub(v(keep[keep.len() - 2]), v(n - 1))) < last && off(keep[keep.len() - 3], n - 1) < 0.1 * w {
                keep.remove(keep.len() - 2);
            }
        }
        if closed && keep.len() < 4 {
            return vec![];
        }
        keep
    }

    fn settle_widths(&mut self) {
        for r in 0..self.rings.len() {
            if !self.rings[r].kept {
                continue;
            }
            let touches = self.touches(&self.rings[r], self.asked.width);
            let ring = &mut self.rings[r];
            ring.width = if ring.ends { 0.0 } else { touches.iter().map(|t| t.free / t.reach.max(1e-9)).fold(self.asked.width, f64::min) };
            ring.touches = touches;
        }
        self.follow_chains(true);
        self.smooth_widths();
        self.even_out();
    }

    /// What a facet or two leave free must not make a bevel's sides ragged: along an edge, each width is a mean of the
    /// least ones around it.
    fn smooth_widths(&mut self) {
        let w = self.asked.width;
        if self.rings.iter().all(|r| !r.kept || r.ends || r.width == w) {
            return;
        }
        let kept = |r: &Ring| r.kept && r.through();
        for least in [true, false, false] {
            let new: Vec<f64> = (0..self.rings.len())
                .map(|r| {
                    let ring = &self.rings[r];
                    if !kept(ring) {
                        return ring.width;
                    }
                    let (mut min, mut sum, mut n) = (ring.width, ring.width, 1.0);
                    for i in 0..2 {
                        let (mut at, mut back, _) = ring.to[i];
                        while kept(&self.rings[at]) && at != r && len(sub(self.rings[at].v, ring.v)) < w {
                            min = min.min(self.rings[at].width);
                            sum += self.rings[at].width;
                            n += 1.0;
                            (at, back, _) = self.rings[at].to[1 - back];
                        }
                    }
                    if least { min } else { sum / n }
                })
                .collect();
            self.rings.iter_mut().zip(new).for_each(|(r, w)| r.width = w);
        }
    }

    /// Widths change slowly along an edge, and no strip runs backwards on its shorter side.
    fn even_out(&mut self) {
        for _ in 0..40 {
            let mut changed = false;
            for r in 0..self.rings.len() {
                if !self.rings[r].kept {
                    continue;
                }
                for i in 0..self.rings[r].picked.len() {
                    let (o, j, _) = self.rings[r].to[i];
                    let (a, b) = (&self.rings[r], &self.rings[o]);
                    let l = len(sub(a.v, b.v));
                    let way = unit(sub(b.v, a.v));
                    let mut most = a.width.min(b.width + 0.5 * l);
                    let (ta, tb) = (a.touching(i), b.touching(j));
                    for side in 0..2 {
                        // How much of the strip's length its two ends use up, for each unit of width.
                        let (p, q) = (&a.touches[ta[side].0], &b.touches[tb[1 - side].0]);
                        let used = -dot(p.back, way) * p.reach * a.width + dot(q.back, way) * q.reach * b.width;
                        if used > 0.95 * l && -dot(p.back, way) > 0.0 {
                            most = most.min(a.width * 0.94 * l / used);
                        }
                    }
                    if most < a.width * 0.999 {
                        self.rings[r].width = if most < self.asked.width * 0.02 { 0.0 } else { most };
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
        }
    }

    fn touch_down(&mut self) {
        for r in 0..self.rings.len() {
            if self.rings[r].kept {
                let mut touches = self.touches(&self.rings[r], self.rings[r].width);
                if self.rings[r].width == 0.0 {
                    // One point to the last bit, or the grid could tear it apart.
                    let v = self.rings[r].v;
                    for t in &mut touches {
                        t.rows.iter_mut().chain([&mut t.skirt]).for_each(|p| p.0 = v);
                        t.at = v;
                    }
                }
                self.rings[r].touches = touches;
            }
        }
        // A round side bulges out between two corners of a strip. A round bevel runs into it so flatly that a little of
        // that uncovers much of the side, so it begins a little beyond it, and the skirt fills in.
        let mut lift: Vec<Vec<bool>> = self.rings.iter().map(|r| vec![false; r.touches.len()]).collect();
        for (r, ring) in self.rings.iter().enumerate().filter(|r| r.1.kept && r.1.width > 0.0) {
            for i in 0..ring.picked.len() {
                let (o, j, _) = ring.to[i];
                let (a, b) = (ring.touching(i), self.rings[o].touching(j));
                for side in 0..2 {
                    let ((t, x), (u, y)) = (a[side], b[1 - side]);
                    if dot(ring.touches[t].normals[x], self.rings[o].touches[u].normals[y]) < 0.9999 {
                        lift[r][t] = true;
                    }
                }
            }
        }
        for (ring, lift) in self.rings.iter_mut().zip(&lift) {
            let by = self.out * OFF * self.asked.round * ring.width;
            for (t, _) in ring.touches.iter_mut().zip(lift).filter(|l| *l.1) {
                t.at = sub(t.at, mul(unit(add(t.normals[0], t.normals[1])), by));
            }
        }
    }

    /// Between each two strips at a corner, where they touch the surface there.
    fn touches(&self, r: &Ring, width: f64) -> Vec<Touch> {
        let k = r.picked.len();
        let n = r.sides.len();
        let side = |i: usize| r.sides[i % n] as usize;
        let mut out = Vec::with_capacity(k.max(2));
        for i in 0..k {
            let (from, to) = (r.picked[i], if i + 1 < k { r.picked[i + 1] } else { r.picked[0] + n });
            let (t1, t2) = (side(from) / 3, side(to - 1) / 3);
            let (n1, n2) = (self.net.normal(t1, r.v), self.net.normal(t2, r.v));
            let (e1, e2) = (r.to[i].2, r.to[(i + 1) % k].2);
            // Sharp sides in between that get no strip.
            let creases: Vec<usize> = r.sharp.iter().map(|s| if *s <= from { s + n } else { *s }).filter(|s| *s > from && *s < to).collect();
            // A curved side is one there, whichever way its triangles run.
            let (n1, n2) = if creases.is_empty() { (unit(add(n1, n2)), unit(add(n1, n2))) } else { (n1, n2) };
            let (m1, m2) = (unit(cross(n1, e1)), unit(cross(e2, n2)));
            if k == 1 {
                // The two sides of a strip that stops here: each goes down the next edge it meets.
                for (m, normal, t, c) in [(m1, n1, t1, creases.iter().min()), (m2, n2, t2, creases.iter().max())] {
                    let crease = c.map(|c| (*c, self.net.along(side(*c)))).filter(|c| dot(c.1, m) > 0.25);
                    let by = crease.map_or(m, |(_, d)| mul(d, 1.0 / dot(d, m)));
                    let walk = match crease {
                        Some((c, d)) => self.down(side(c), d),
                        None => self.over(r, from, to, normal, by, len(by) * width * (1.0 + PAST)),
                    };
                    out.push(self.touch(&walk, by, width, [t, t]));
                }
                continue;
            }
            let mut asks = vec![(m1, 1.0, 1.0), (m2, 1.0, 1.0), (n1, 0.0, 10.0), (n2, 0.0, 10.0)];
            for c in &creases {
                asks.extend([side(*c), side(c - 1)].map(|h| (self.net.normal(h / 3, r.v), 0.0, 10.0)));
            }
            let mut by = meet(&asks);
            if len(by) > 4.0 {
                by = mul(by, 4.0 / len(by));
            }
            if len(by) < 0.2 {
                by = unit(add(m1, m2));
            }
            let crease = if let [c] = creases[..] { Some((c, self.net.along(side(c)))).filter(|(_, d)| dot(*d, unit(by)) > 0.9) } else { None };
            let (walk, tris) = match crease {
                Some((c, d)) => (self.down(side(c), d), [side(c - 1) / 3, side(c) / 3]),
                None if creases.is_empty() => (self.over(r, from, to, unit(add(n1, n2)), by, len(by) * width * (1.0 + PAST)), [NONE as usize; 2]),
                None => (Walk { stops: vec![(0.0, r.v, t1), (1.0, add(r.v, unit(by)), t1)], free: f64::MAX, last: f64::MAX }, [t1, t2]),
            };
            out.push(self.touch(&walk, by, width, tris));
        }
        out
    }

    fn touch(&self, walk: &Walk, by: D3, width: f64, tris: [usize; 2]) -> Touch {
        let reach = len(by);
        let (at, t, way) = walk.at(reach * width);
        let given = tris[0] != NONE as usize;
        let tris = if given { tris } else { [t; 2] };
        let normals = tris.map(|t| self.net.normal(t, at));
        let middle = unit(add(normals[0], normals[1]));
        let back = mul(unit(sub(way, mul(middle, dot(way, middle)))), -1.0);
        let out = |p: D3, t: usize| meet(&(if given { tris } else { [t; 2] }).map(|t| (self.net.normal(t, p), 1.0, 1.0)));
        let rows: Vec<(D3, D3)> = [((reach + PAST) * width).min(walk.last), reach * width * 0.75, reach * width * 0.5, reach * width * 0.25]
            .into_iter()
            .map(|d| {
                let (p, t, _) = walk.at(d);
                (p, out(p, t))
            })
            .collect();
        let v = walk.stops[0].1;
        let bow = rows[1..].iter().zip([0.75, 0.5, 0.25]).map(|((p, up), t)| dot(sub(*p, lerp(v, at, t)), *up) * self.out / width.max(1e-12)).fold(0.0, f64::max);
        let (p, t, _) = walk.at(((reach + SKIRT) * width).min((reach * width + walk.last) / 2.0));
        let skirt = (p, out(p, t));
        Touch { skirt, bow, at, back: if back == [0.0; 3] { mul(way, -1.0) } else { back }, tris, normals, rows, reach, free: walk.free }
    }

    /// Down a sharp edge, as long as it goes on.
    fn down(&self, mut h: usize, way: D3) -> Walk {
        let mut stops = vec![(0.0, self.net.start(h), h / 3)];
        let mut d = 0.0;
        for _ in 0..200 {
            let (a, b) = (self.net.start(h), self.net.end(h));
            d += len(sub(b, a));
            stops.push((d, b, h / 3));
            if d > self.asked.width * 8.0 {
                break;
            }
            let ring = self.net.around(self.net.twin[h] as usize);
            let mut on = ring[1..].iter().filter(|o| self.net.turn[**o as usize] != 0);
            match (on.next(), on.next()) {
                (Some(o), None) if dot(self.net.along(*o as usize), way) > 0.8 => h = *o as usize,
                _ => {
                    let mine = ring.iter().any(|o| self.picks(*o as usize)) ;
                    return Walk { stops, free: d * if mine { 0.47 } else { 0.95 }, last: d };
                }
            }
        }
        Walk { stops, free: f64::MAX, last: f64::MAX }
    }

    /// Straight over the surface, between two sides of a corner: where the plane through `by` and `up` cuts it.
    fn over(&self, r: &Ring, from: usize, to: usize, up: D3, by: D3, most: f64) -> Walk {
        let net = &self.net;
        let n = r.sides.len();
        let across = unit(cross(by, up));
        let right = |v: u32| dot(sub(net.points[v as usize], r.v), across);
        let straight = |t: usize| Walk { stops: vec![(0.0, r.v, t), (1.0, add(r.v, unit(by)), t)], free: f64::MAX, last: f64::MAX };
        let first = r.sides[from % n] as usize;
        let mut h = NONE as usize;
        for i in from..to {
            // The side across from the corner.
            let o = next(r.sides[i % n] as usize);
            let (a, b) = (net.tris[o / 3][o % 3], net.tris[o / 3][(o + 1) % 3]);
            let (x, y) = (right(a), right(b));
            if x >= 0.0 && y < 0.0 && dot(sub(lerp(net.points[a as usize], net.points[b as usize], x / (x - y)), r.v), by) > 0.0 {
                h = o;
                break;
            }
        }
        if h == NONE as usize {
            return straight(first / 3);
        }
        let start = net.normal(h / 3, r.v);
        let bent = cos_deg(BENT);
        let mut stops = vec![(0.0, r.v, h / 3)];
        let (mut d, mut free) = (0.0, f64::MAX);
        for _ in 0..4000 {
            let (a, b) = (net.tris[h / 3][h % 3], net.tris[h / 3][(h + 1) % 3]);
            let (x, y) = (right(a), right(b));
            let p = lerp(net.points[a as usize], net.points[b as usize], x / (x - y));
            let l = len(sub(p, stops[stops.len() - 1].1));
            if l > 1e-9 * most {
                d += l;
                stops.push((d, p, h / 3));
            }
            let o = net.twin[h] as usize;
            // What bends away from the strip's back can be left there. What bends into it must be followed on.
            let away = net.turn[h] == if self.hollow { -1 } else { 1 };
            if net.turn[h] != 0 {
                free = free.min(d * if self.picks(h) { 0.47 } else { 0.95 });
            } else if dot(net.normal(o / 3, p), start) < bent {
                free = free.min(d);
            }
            if d >= most || away {
                return if stops.len() > 1 { Walk { stops, free, last: f64::MAX } } else { Walk { free, ..straight(first / 3) } };
            }
            // On through the next triangle, by the side its third corner leaves open.
            let c = net.tris[o / 3][(o + 2) % 3];
            h = if right(c) >= 0.0 { before(o) } else { next(o) };
        }
        straight(first / 3)
    }

    fn tell(&self, job: &mut Job) {
        let kept = self.rings.iter().filter(|r| r.kept && !r.ends);
        let least = kept.clone().map(|r| r.width).fold(self.asked.width, f64::min);
        let narrow = kept.filter(|r| r.width < 0.9 * self.asked.width).count();
        if narrow > 0 {
            let to = if least == 0.0 { "nothing".into() } else { format!("{:.2}", least / self.asked.width * 100.0).trim_end_matches('0').trim_end_matches('.').to_string() + "% of it" };
            job.note(format!("the {} is narrower than `width` at {narrow} corners, down to {to}: the faces beside it are too small or too curved there", if self.hollow { "fillet" } else { "bevel" }));
        }
    }
}

/// The least-squares answer to `n . x = d`, each with its weight.
pub fn meet(asks: &[(D3, f64, f64)]) -> D3 {
    let mut a = [[1e-6, 0.0, 0.0], [0.0, 1e-6, 0.0], [0.0, 0.0, 1e-6]];
    let mut b = [0.0; 3];
    for (n, d, weight) in asks {
        for i in 0..3 {
            (0..3).for_each(|j| a[i][j] += weight * n[i] * n[j]);
            b[i] += weight * n[i] * d;
        }
    }
    Affine { m: a, at: [0.0; 3] }.inverse().dir(b)
}

/// The curve of a bevel from `a` to `b`, which leave along `ta` and `tb` towards each other's. For each step the point
/// and the way it goes. Flat at `round` 0. At 1 it is a part of a circle, or of an ellipse where the plane is oblique.
fn curve(a: D3, ta: D3, b: D3, tb: D3, half_turn: f64, round: f64, steps: usize) -> Vec<(D3, D3)> {
    let chord = sub(b, a);
    let l = len(chord);
    if l == 0.0 {
        return vec![(a, [0.0; 3]); steps + 1];
    }
    // Where the two ways meet, or come nearest.
    let (c, x, y) = (dot(ta, tb), dot(ta, chord), dot(tb, chord));
    let k = 1.0 - c * c;
    let mut top = lerp(a, b, 0.5);
    if k > 1e-6 {
        let (s, t) = ((x - c * y) / k, (c * x - y) / k);
        if s > 0.0 && t > 0.0 && s < 6.0 * l && t < 6.0 * l {
            top = lerp(add(a, mul(ta, s)), add(b, mul(tb, t)), 0.5);
        }
    }
    (0..=steps)
        .map(|i| {
            let t = i as f64 / steps as f64;
            let w = half_turn;
            let (d0, d1) = (1.0 - t + t * w, (1.0 - t) * w + t);
            let q0 = mul(add(mul(a, 1.0 - t), mul(top, t * w)), 1.0 / d0);
            let q1 = mul(add(mul(top, (1.0 - t) * w), mul(b, t)), 1.0 / d1);
            let arc = lerp(q0, q1, t * d1 / ((1.0 - t) * d0 + t * d1));
            (lerp(lerp(a, b, t), arc, round), unit(lerp(unit(chord), unit(sub(q1, q0)), round)))
        })
        .collect()
}

/// A corner of a strip's face.
#[derive(Clone, Copy)]
struct Spot {
    id: u32,
    at: D3,
    normal: D3,
}

#[derive(Default)]
struct Strips {
    points: Vec<D3>,
    /// Per network of edges, by its number.
    solids: Vec<(u32, Vec<([u32; 3], u32)>)>,
    /// How the new facets look. One without a plane stands for a whole network's back.
    facets: Vec<([Corner; 3], D3, Style)>,
    net_of: Vec<u32>,
}

impl Strips {
    fn point(&mut self, p: D3) -> u32 {
        self.points.push(p);
        self.points.len() as u32 - 1
    }

    /// A new facet, by its number among all.
    fn add(&mut self, net: u32, base: u32, mut c: [Corner; 3], style: Style) -> u32 {
        let mut plane = unit(cross(sub(c[1].at, c[0].at), sub(c[2].at, c[0].at)));
        if plane == [0.0; 3] {
            plane = c.iter().map(|c| c.normal).find(|n| *n != [0.0; 3]).unwrap_or([0.0, 1.0, 0.0]);
        }
        c.iter_mut().filter(|c| c.normal == [0.0; 3]).for_each(|c| c.normal = plane);
        self.facets.push((c, plane, style));
        self.net_of.push(net);
        base + self.facets.len() as u32 - 1
    }
}

impl Pass<'_, '_> {
    /// Which edges hang together.
    fn networks(&self) -> Vec<usize> {
        let mut root: Vec<usize> = (0..self.rings.len()).collect();
        let find = |root: &mut [usize], mut i: usize| {
            while root[i] != i {
                root[i] = root[root[i]];
                i = root[i];
            }
            i
        };
        for (r, ring) in self.rings.iter().enumerate().filter(|r| r.1.kept) {
            for (o, ..) in &ring.to {
                let (a, b) = (find(&mut root, r), find(&mut root, *o));
                root[a.max(b)] = a.min(b);
            }
        }
        (0..root.len()).map(|i| find(&mut root, i)).collect()
    }

    /// The loop of points around strip `i` where it leaves a ring, its bevel first, from right to left.
    fn strips(&self, base: u32) -> Strips {
        let steps = self.asked.segments;
        let mut out = Strips::default();
        // A back must clear the surface under it, so where that bulges it follows in smaller steps.
        let mut bows: FastMap<usize, f64> = FastMap::default();
        for (r, ring) in self.rings.iter().enumerate().filter(|r| r.1.kept) {
            let bow = bows.entry(self.net_of[r]).or_default();
            *bow = ring.touches.iter().map(|t| t.bow).fold(*bow, f64::max);
        }
        let mut slot: FastMap<usize, usize> = FastMap::default();

        // Per ring and picked side: the spots of the bevel, and the points of the back.
        let mut loops: Vec<Vec<(Vec<Spot>, Vec<u32>)>> = vec![Vec::new(); self.rings.len()];
        for (r, ring) in self.rings.iter().enumerate().filter(|r| r.1.kept) {
            let lift = BACK * ring.width * self.out;
            let ids: Vec<u32> = ring.touches.iter().map(|t| out.point(t.at)).collect();
            let steps_back: &[usize] = match bows[&self.net_of[r]] {
                b if b < 0.4 * BACK => &[0],
                b if b < 2.0 * BACK => &[0, 2],
                _ => &[0, 1, 2, 3],
            };
            let rows: Vec<Vec<u32>> = ring.touches.iter().map(|t| steps_back.iter().map(|i| t.rows[*i]).map(|(p, up)| out.point(add(p, mul(up, lift)))).collect()).collect();
            let skirts: Vec<u32> = ring.touches.iter().map(|t| out.point(add(t.skirt.0, mul(t.skirt.1, SKIRT * ring.width * self.out)))).collect();
            let mut ups: Vec<(D3, f64, f64)> = Vec::new();
            for s in &ring.sharp {
                let h = ring.sides[*s] as usize;
                ups.extend([h / 3, self.net.twin[h] as usize / 3].map(|t| (self.net.normal(t, ring.v), 1.0, 1.0)));
            }
            let up = meet(&ups);
            let top = out.point(if lift == 0.0 { ring.v } else { add(ring.v, mul(up, lift * (3.0 / len(up)).min(1.0))) });
            let k = ring.picked.len();
            let mut shared: Vec<u32> = Vec::new();
            for i in 0..k {
                let [(a, x), (b, y)] = ring.touching(i);
                let (p, q) = (&ring.touches[a], &ring.touches[b]);
                let along = if ring.through() { unit(sub(ring.to[i].2, ring.to[1 - i].2)) } else { ring.to[i].2 };
                let (na, nb) = (p.normals[x], q.normals[y]);
                let half = ((1.0 + dot(na, nb)) / 2.0).max(0.0).sqrt();
                // Where strips meet, each comes in square to its own edge, and the patch between them does the rest.
                let square = |t: &Touch, n: D3| {
                    let d = unit(cross(along, n));
                    let d = mul(d, dot(d, t.back).signum());
                    if k > 2 && dot(d, t.back) > 0.1 { d } else { t.back }
                };
                let (ba, bb) = (square(p, na), square(q, nb));
                let line = if k == 2 && i == 1 {
                    // The same curve seen from the other strip.
                    let mut l = curve(q.at, bb, p.at, ba, half, self.asked.round, steps);
                    l.reverse();
                    l.iter_mut().for_each(|s| s.1 = mul(s.1, -1.0));
                    l
                } else {
                    curve(p.at, ba, q.at, bb, half, self.asked.round, steps)
                };
                let up = |way: D3| unit(cross(along, way));
                // On a round bevel the light must run on from the faces beside it, which may be shaded round themselves.
                let (da, db) = (sub(na, up(ba)), sub(nb, up(mul(bb, -1.0))));
                let gentle = |d: D3| if len(d) < 0.5 { d } else { [0.0; 3] };
                let (da, db) = (gentle(da), gentle(db));
                let spots: Vec<Spot> = line
                    .iter()
                    .enumerate()
                    .map(|(j, (at, way))| {
                        let t = j as f64 / steps as f64;
                        let id = match j {
                            0 => ids[a],
                            j if j == steps => ids[b],
                            j if k == 2 && i == 1 => shared[steps - 1 - j],
                            _ => out.point(*at),
                        };
                        Spot { id, at: *at, normal: if *way == [0.0; 3] { unit(add(na, nb)) } else { unit(add(up(*way), add(mul(da, 1.0 - t), mul(db, t)))) } }
                    })
                    .collect();
                if i == 0 {
                    shared = spots[1..steps].iter().map(|s| s.id).collect();
                }
                let back: Vec<u32> = [skirts[b]].iter().chain(&rows[b]).chain(&[top]).chain(rows[a].iter().rev()).chain(&[skirts[a]]).copied().collect();
                loops[r].push((spots, back));
            }
        }

        for (r, ring) in self.rings.iter().enumerate().filter(|r| r.1.kept) {
            let net = self.net_of[r];
            let at = *slot.entry(net).or_insert_with(|| {
                out.solids.push((net as u32, Vec::new()));
                out.facets.push(Default::default());
                out.net_of.push(net as u32);
                out.solids.len() - 1
            });
            let mut tris = std::mem::take(&mut out.solids[at].1);
            for i in 0..ring.picked.len() {
                let (o, j, _) = ring.to[i];
                if (o, j) > (r, i) && (ring.width > 0.0 || self.rings[o].width > 0.0) {
                    self.strip(&mut out, &mut tris, net as u32, base, (r, i), (o, j), &loops);
                }
            }
            if ring.width > 0.0 {
                match ring.picked.len() {
                    1 => self.stop(&mut out, &mut tris, ring, &loops[r][0]),
                    2 => {}
                    _ => self.corner(&mut out, &mut tris, net as u32, base, ring, &loops[r]),
                }
            }
            out.solids[at].1 = tris;
        }
        out.solids.retain(|s| !s.1.is_empty());
        out
    }

    /// The looks of a bevel come from the side whose facet is the first: its part, and its UVs, which run on over it.
    fn side(&self, sides: [(&Touch, usize); 2]) -> usize {
        let key = |i: usize| {
            let f = self.net.facet(sides[i].0.tris[sides[i].1]);
            (self.net.s.style_of(f).part, f)
        };
        (key(1) < key(0)) as usize
    }

    fn look(&self, t: usize, p: D3) -> (D2, Style) {
        let style = self.net.s.style_of(self.net.facet(t));
        (self.net.s.look(self.net.of[t] as usize, p).uv, Style { part: self.asked.part.or(style.part), ..style })
    }

    #[allow(clippy::too_many_arguments)]
    fn strip(&self, out: &mut Strips, tris: &mut Vec<([u32; 3], u32)>, net: u32, base: u32, (r, i): (usize, usize), (o, j): (usize, usize), loops: &[Vec<(Vec<Spot>, Vec<u32>)>]) {
        let steps = self.asked.segments;
        let (a, b) = (&loops[r][i], &loops[o][j]);
        let (ra, rb) = (&self.rings[r], &self.rings[o]);
        let (ta, tb) = (ra.touching(i).map(|t| (&ra.touches[t.0], t.1)), rb.touching(j).map(|t| (&rb.touches[t.0], t.1)));
        let side = self.side(ta);
        // A touch can lie on a facet beyond the edge's own, with UVs that have nothing to do with it.
        let edges = ta.map(|(t, k)| {
            let h = ra.sides[ra.picked[i]] as usize;
            let facing = |tri: usize| dot(self.net.normal(tri, ra.v), t.normals[k]);
            let [tri, o] = [h / 3, self.net.twin[h] as usize / 3];
            if facing(tri) >= facing(o) { tri } else { o }
        });
        let own = |(t, k): (&Touch, usize), side: usize| if self.charts[t.tris[k]] == self.charts[edges[side]] { t.tris[k] } else { edges[side] };
        // UVs along each end, as if the bevel were unrolled onto the plane of that side.
        let laid = |spots: &[Spot], ring: &Ring, touch: (&Touch, usize), from_start: bool| -> (Vec<D2>, Style) {
            let t = touch.0;
            let tri = own(touch, side);
            let mut d = 0.0;
            let mut uvs = Vec::with_capacity(steps + 1);
            let mut style = Style::default();
            for n in 0..=steps {
                let at = |n: usize| spots[if from_start { n } else { steps - n }].at;
                if n > 0 {
                    d += len(sub(at(n), at(n - 1)));
                }
                // Where strips meet, as the patch between them is laid; along an edge, so that the next strip runs on.
                let p = if ring.picked.len() > 2 { unrolled(t, touch.1, &spots[if from_start { n } else { steps - n }]) } else { add(t.at, mul(t.back, d)) };
                let (uv, s) = self.look(tri, p);
                uvs.push(uv);
                style = s;
            }
            if !from_start {
                uvs.reverse();
            }
            (uvs, style)
        };
        let (ua, style) = laid(&a.0, ra, ta[side], side == 0);
        let (mut ub, _) = laid(&b.0, rb, tb[1 - side], side == 1);
        ub.reverse();
        let corner = |s: &Spot, uv: D2| Corner { at: s.at, normal: s.normal, uv };
        for n in 0..steps {
            let (p, q) = ((&a.0[n], ua[n]), (&a.0[n + 1], ua[n + 1]));
            let (u, v) = ((&b.0[steps - n], ub[n]), (&b.0[steps - n - 1], ub[n + 1]));
            // The shorter way across keeps a bent strip smooth.
            let halves = if len(sub(p.0.at, v.0.at)) <= len(sub(u.0.at, q.0.at)) { [[p, u, v], [p, v, q]] } else { [[p, u, q], [u, v, q]] };
            for t in halves {
                let c = t.map(|(s, uv)| corner(s, uv));
                tris.push((t.map(|s| s.0.id), out.add(net, base, c, style)));
            }
        }
        // The back, from the left end of the bevel around to the right one.
        let around = |l: &(Vec<Spot>, Vec<u32>)| [vec![l.0[steps].id], l.1.clone(), vec![l.0[0].id]].concat();
        let (x, mut y) = (around(a), around(b));
        y.reverse();
        let last = x.len() - 2;
        for n in 0..=last {
            for t in [[x[n], y[n], y[n + 1]], [x[n], y[n + 1], x[n + 1]]] {
                let mut surface = NONE;
                if n == 0 || n == last {
                    // The skirt, on the left and on the right.
                    let (p, q, side) = if n == 0 { (ta[1], tb[0], 1) } else { (ta[0], tb[1], 0) };
                    let c = t.map(|v| {
                        let t = if v == x[n] || v == x[n + 1] { p } else { q };
                        let at = out.points[v as usize];
                        Corner { at, normal: t.0.normals[t.1], uv: self.look(own(t, side), at).0 }
                    });
                    let t = if n == 0 { ta[1] } else { ta[0] };
                    let style = self.net.s.style_of(self.net.facet(t.0.tris[t.1]));
                    surface = out.add(net, base, c, style);
                }
                tris.push((t, surface));
            }
        }
    }

    /// Where a strip stops at a face: level with it, or on past it if there is nothing there.
    fn stop(&self, out: &mut Strips, tris: &mut Vec<([u32; 3], u32)>, ring: &Ring, (spots, back): &(Vec<Spot>, Vec<u32>)) {
        let ids: Vec<u32> = spots.iter().map(|s| s.id).chain(back.iter().copied()).collect();
        let n = ring.sides.len();
        let others: Vec<usize> = ring.sharp.iter().filter(|s| **s != 0).map(|s| ring.sides[*s] as usize).collect();
        let clear = others.iter().all(|h| self.net.turn[*h] == if self.hollow { -1 } else { 1 });
        let (p, q) = (sub(ring.touches[1].at, ring.v), sub(ring.touches[0].at, ring.v));
        let mut away = unit(cross(p, q));
        if dot(away, ring.to[0].2) > 0.0 {
            away = mul(away, -1.0);
        }
        let mut last = ids.clone();
        let mut middle = ring.v;
        let mut surface = self.net.facet(others.first().map_or(ring.sides[n / 2] as usize, |h| *h) / 3);
        if clear {
            let by = mul(away, BACK * ring.width);
            last = ids.iter().map(|i| out.point(add(out.points[*i as usize], by))).collect();
            middle = add(middle, by);
            surface = NONE;
            for k in 0..ids.len() {
                let m = (k + 1) % ids.len();
                tris.push(([last[k], ids[k], ids[m]], NONE));
                tris.push(([last[k], ids[m], last[m]], NONE));
            }
        }
        let c = out.point(middle);
        for k in 0..ids.len() {
            tris.push(([last[k], last[(k + 1) % ids.len()], c], surface));
        }
    }

    /// A triangle of a corner, with its looks from triangle `look` of the net.
    fn patch(&self, out: &mut Strips, tris: &mut Vec<([u32; 3], u32)>, (net, base): (u32, u32), touch: &Touch, s: [Spot; 3], flat: bool) {
        let look = touch.tris[0];
        let plane = unit(cross(sub(s[1].at, s[0].at), sub(s[2].at, s[0].at)));
        let c = s.map(|s| Corner { at: s.at, normal: if flat { plane } else { s.normal }, uv: self.look(look, unrolled(touch, 0, &s)).0 });
        tris.push((s.map(|s| s.id), out.add(net, base, c, self.look(look, s[0].at).1)));
    }

    /// The patch between three strips or more.
    fn corner(&self, out: &mut Strips, tris: &mut Vec<([u32; 3], u32)>, net: u32, base: u32, ring: &Ring, loops: &[(Vec<Spot>, Vec<u32>)]) {
        let steps = self.asked.segments;
        let k = loops.len();
        let round = self.asked.round;
        // Around it: each touch, then the bevel on to the next.
        let mut rim: Vec<Spot> = Vec::with_capacity(k * steps);
        for i in 0..k {
            let l = &loops[(i + 1) % k].0;
            rim.push(Spot { normal: unit(add(ring.touches[i].normals[0], ring.touches[i].normals[1])), ..l[0] });
            rim.extend(&l[1..steps]);
        }
        let n = rim.len();
        let first = (0..k).min_by_key(|i| self.net.facet(ring.touches[*i].tris[0])).unwrap();
        let look = &ring.touches[first];
        if round == 0.0 && k == 3 {
            return self.patch(out, tris, (net, base), look, [rim[0], rim[1], rim[2]], true);
        }
        let mean = mul(rim.iter().fold([0.0; 3], |a, s| add(a, s.at)), 1.0 / n as f64);
        let up = unit(rim.iter().fold([0.0; 3], |a, s| add(a, s.normal)));
        let high = rim
            .iter()
            .map(|s| {
                let d = sub(s.at, mean);
                let h = dot(d, up);
                let c = dot(s.normal, up).clamp(-0.5, 1.0);
                h + len(sub(d, mul(up, h))) * ((1.0 - c) / (1.0 + c)).sqrt() * self.out
            })
            .sum::<f64>()
            / n as f64;
        let centre = add(mean, mul(up, high * round));
        let rings = if round == 0.0 { 1 } else { steps.div_ceil(2) };
        let half = |s: &Spot| ((1.0 + dot(s.normal, up)) / 2.0).max(0.0).sqrt();
        let flat = |d: D3, n: D3| unit(sub(d, mul(n, dot(d, n))));
        let spokes: Vec<Vec<(D3, D3)>> =
            rim.iter().map(|s| curve(s.at, flat(sub(centre, s.at), s.normal), centre, flat(sub(s.at, centre), up), half(s), round, rings)).collect();
        let mut rows = vec![rim.clone()];
        for m in 1..rings {
            let t = m as f64 / rings as f64;
            rows.push((0..n).map(|i| (spokes[i][m].0, unit(lerp(rim[i].normal, up, t)))).map(|(at, normal)| Spot { id: 0, at, normal }).collect());
        }
        for row in &mut rows[1..] {
            row.iter_mut().for_each(|s| s.id = out.point(s.at));
        }
        let c = Spot { id: out.point(centre), at: centre, normal: up };
        let mut all: Vec<[Spot; 3]> = Vec::new();
        for w in rows.windows(2) {
            for i in 0..n {
                let j = (i + 1) % n;
                all.extend([[w[0][i], w[0][j], w[1][j]], [w[0][i], w[1][j], w[1][i]]]);
            }
        }
        let inner = &rows[rows.len() - 1];
        all.extend((0..n).map(|i| [inner[i], inner[(i + 1) % n], c]));
        all.into_iter().for_each(|s| self.patch(out, tris, (net, base), look, s, round == 0.0));
    }
}

/// Where a spot of the bevel lies on the plane of a side: as far from the touch as it is along the surface. Seen flat it
/// would run together towards the far side.
fn unrolled(t: &Touch, side: usize, s: &Spot) -> D3 {
    let (d, n) = (sub(s.at, t.at), t.normals[side]);
    let half = ((1.0 - dot(s.normal, n)) / 2.0).clamp(0.0, 1.0).sqrt();
    let arc = if half > 1e-6 { atan2(half, (1.0 - half * half).max(0.0).sqrt()) / half } else { 1.0 };
    add(t.at, mul(unit(sub(d, mul(n, dot(d, n)))), len(d) * arc))
}

impl Strips {
    /// One network on the grid. Its triangles face out of the finished solid, so what is taken away is turned over.
    fn solid(&self, net: u32, tris: &[([u32; 3], u32)], base: u32, unit: f64, turned: bool) -> Solid {
        let mut out = Solid::default();
        let hull = base + self.net_of.iter().position(|n| *n == net).unwrap() as u32;
        let mut seen: FastMap<V3, u32> = FastMap::default();
        for (t, surface) in tris {
            let mut t = t.map(|v| {
                let at = snap(self.points[v as usize], unit);
                *seen.entry(at).or_insert_with(|| {
                    out.verts.push(at);
                    out.verts.len() as u32 - 1
                })
            });
            if t[0] == t[1] || t[1] == t[2] || t[2] == t[0] {
                continue;
            }
            if turned {
                t.swap(1, 2);
            }
            out.tris.push(t);
            out.surface.push(if *surface == NONE { hull } else { *surface });
        }
        out
    }

    /// Where the back of a strip shows, or a strip's face looks the wrong way: the network, and where.
    fn fins(&self, s: &Solid, base: u32, unit: f64, thin: f64, turned: bool) -> Vec<(u32, D3)> {
        let mut out = Vec::new();
        for (t, surface) in s.surface.iter().enumerate() {
            let f = surface & !FLIPPED;
            let hull = f >= base && self.hull(f - base);
            if f < base || !hull && (surface & FLIPPED != 0) == turned {
                continue;
            }
            let p = s.corners(t).map(|v| v.map(|v| v as f64 * unit));
            let longest = [0, 1, 2].map(|k| len(sub(p[(k + 1) % 3], p[k]))).into_iter().fold(0.0, f64::max);
            if len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) < thin * longest {
                continue;
            }
            let middle = mul(add(add(p[0], p[1]), p[2]), 1.0 / 3.0);
            out.push((self.net_of[(f - base) as usize], middle));
        }
        out
    }

    fn hull(&self, facet: u32) -> bool {
        self.facets[facet as usize].1 == [0.0; 3]
    }

    fn finish(&self, s: &Surface, solid: Solid, base: u32, unit_: f64) -> Surface {
        let points: Vec<D3> = solid.verts.iter().map(|v| v.map(|v| v as f64 * unit_)).collect();
        let mut from = Surface { body: s.body.clone(), source: s.source.clone(), styles: s.styles.clone(), open: None };
        for (corners, plane, style) in &self.facets {
            let style = from.style(*style);
            from.facet(*corners, *plane, style, true);
        }
        let mut facets: Vec<u32> = solid.surface.iter().map(|f| f & !FLIPPED).collect();
        // What little shows of a back is flat.
        for (t, f) in facets.iter_mut().enumerate().filter(|f| *f.1 >= base && self.hull(*f.1 - base)) {
            let at = solid.tris[t].map(|v| points[v as usize]);
            let plane = unit(cross(sub(at[1], at[0]), sub(at[2], at[0])));
            *f = from.facet(at.map(|at| Corner { at, normal: plane, uv: [0.0; 2] }), plane, 0, true);
        }
        from.with(points, solid.tris, facets)
    }
}
