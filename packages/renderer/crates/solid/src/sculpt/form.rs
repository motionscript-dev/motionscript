//! How far a point is from a form, and which way out. Every distance is a true one, or never more than one, so that what
//! is far from a place can be left out there (`field.rs`), and a blend is as wide as it says.

use super::quick::*;
use super::tris::Tris;
use crate::math::{Bounds, D2, D3, cross, unit, unit_or};
use std::sync::Arc;

/// A distance, below zero inside, and which way it grows.
pub type Far = (f64, D3);

/// Rows where the curve runs from one given point to the next, each a parabola: x, y, z, the radius and the thickness.
#[derive(Clone, Debug)]
pub struct Piece {
    /// `a + b t + c t²`.
    pub a: [f64; 5],
    pub b: [f64; 5],
    pub c: [f64; 5],
    /// Around the piece: how far it leaves the straight line between its ends, and its largest radius.
    pub sag: f64,
    pub most: f64,
    /// The straight line to its end, and its length squared.
    way: D3,
    per: f64,
}

/// Balls along a line, or flatter things than balls.
#[derive(Clone, Debug)]
pub struct Line {
    pub pieces: Vec<Piece>,
    /// Which way the flat side faces, and that of the mirror image.
    pub facing: Option<[D3; 2]>,
}

#[derive(Clone, Debug)]
pub enum Form {
    Ball(D3),
    /// Half its size, and how round its edges are.
    Box(D3, f64),
    Torus(f64, f64),
    /// A profile turned about y: the distance from the axis and the height. Then grown by a radius.
    Turned(Vec<D2>, f64),
    /// Rings from -z to z, and how far the rounding of the rim goes across and through.
    Flat { rings: Vec<Vec<D2>>, half: f64, round: D2 },
    Line(Line),
    Mesh(Arc<Tris>),
}

/// Exactly, as a guess would be off by half between the axes, and blends would be too.
pub fn ellipsoid(p: D3, r: D3) -> Far {
    if r[0] == r[1] && r[1] == r[2] {
        let l = len(p);
        return (l - r[0], if l > 0.0 { mul(p, 1.0 / l) } else { [0.0, 1.0, 0.0] });
    }
    let least = r[0].min(r[1]).min(r[2]);
    let q: D3 = std::array::from_fn(|i| p[i].abs().max(1e-9 * least));
    let (rr, rq) = ([r[0] * r[0], r[1] * r[1], r[2] * r[2]], [r[0] * q[0], r[1] * q[1], r[2] * q[2]]);
    // The nearest point is q r² / (t + r²) for one t, which is no less than this. A step ends on its left, wherever it
    // begins, and those from there never go too far.
    let low = (rq[0] - rr[0]).max(rq[1] - rr[1]).max(rq[2] - rr[2]);
    // Right on the surface, and close to it nearly.
    let u = [rq[0] / rr[0], rq[1] / rr[1], rq[2] / rr[2]];
    let v = [q[0] / rr[0], q[1] / rr[1], q[2] / rr[2]];
    let (uu, vv) = (dot(u, u), dot(v, v));
    let mut t = ((uu - uu.sqrt()) / vv).max(low);
    for _ in 0..12 {
        let (x, y, z) = (1.0 / (t + rr[0]), 1.0 / (t + rr[1]), 1.0 / (t + rr[2]));
        let (a, b, c) = (rq[0] * x, rq[1] * y, rq[2] * z);
        let (a, b, c) = (a * a, b * b, c * c);
        let w = a + b + c;
        let by = (w.sqrt() - 1.0) * w / (a * x + b * y + c * z);
        t = (t + by).max(low);
        // The next step is about the square of this one.
        if !(by.abs() > 1e-6 * (t.abs() + least * least)) {
            break;
        }
    }
    let m: D3 = std::array::from_fn(|i| q[i] / (t + r[i] * r[i]) * if p[i] < 0.0 { -1.0 } else { 1.0 });
    let l = len(m);
    (t * l, mul(m, 1.0 / l))
}

/// `ellipsoid` in the plane.
fn ellipse(p: D2, r: D2) -> (f64, D2) {
    let q = [p[0].abs().max(1e-9 * r[0]), p[1].abs().max(1e-9 * r[1])];
    let rr = [r[0] * r[0], r[1] * r[1]];
    let rq = [r[0] * q[0], r[1] * q[1]];
    let least = r[0].min(r[1]);
    let low = (rq[0] - rr[0]).max(rq[1] - rr[1]);
    let (u, v) = ([q[0] / r[0], q[1] / r[1]], [q[0] / rr[0], q[1] / rr[1]]);
    let (uu, vv) = (u[0] * u[0] + u[1] * u[1], v[0] * v[0] + v[1] * v[1]);
    let mut t = ((uu - uu.sqrt()) / vv).max(low);
    for _ in 0..12 {
        let (x, y) = (1.0 / (t + rr[0]), 1.0 / (t + rr[1]));
        let (a, b) = (rq[0] * x, rq[1] * y);
        let (a, b) = (a * a, b * b);
        let w = a + b;
        let by = (w.sqrt() - 1.0) * w / (a * x + b * y);
        t = (t + by).max(low);
        if !(by.abs() > 1e-6 * (t.abs() + least * least)) {
            break;
        }
    }
    let m = [q[0] / (t + rr[0]) * p[0].signum(), q[1] / (t + rr[1]) * p[1].signum()];
    let l = (m[0] * m[0] + m[1] * m[1]).sqrt();
    (t * l, [m[0] / l, m[1] / l])
}

fn cuboid(p: D3, half: D3, round: f64) -> Far {
    let sign = p.map(|v| if v < 0.0 { -1.0 } else { 1.0 });
    let q: D3 = std::array::from_fn(|i| p[i].abs() - (half[i] - round));
    let out = q.map(|v| v.max(0.0));
    let l = len(out);
    if l > 0.0 {
        return (l - round, std::array::from_fn(|i| out[i] / l * sign[i]));
    }
    let k = if q[0] >= q[1] && q[0] >= q[2] { 0 } else if q[1] >= q[2] { 1 } else { 2 };
    (q[k] - round, std::array::from_fn(|i| if i == k { sign[i] } else { 0.0 }))
}

/// To rings in the plane, where one inside another is a hole.
fn rings(p: D2, all: &[Vec<D2>]) -> (f64, D2) {
    let (mut best, mut way, mut inside) = (f64::MAX, [0.0, 1.0], false);
    let mut on = None;
    for ring in all {
        let mut a = ring[ring.len() - 1];
        for &b in ring {
            let (e, w) = ([a[0] - b[0], a[1] - b[1]], [p[0] - b[0], p[1] - b[1]]);
            let (v, long) = to_side(e, w);
            let d = v[0] * v[0] + v[1] * v[1];
            if d < best {
                (best, way) = (d, v);
                on = (d < 1e-18 * long).then_some([-e[1], e[0]]);
            }
            let (above, below, left) = (p[1] >= b[1], p[1] < a[1], e[0] * w[1] > e[1] * w[0]);
            inside ^= above == below && below == left;
            a = b;
        }
    }
    if let Some(side) = on {
        // On the line itself, the way out is told from beside it.
        return (0.0, rings([p[0] + 1e-6 * side[0], p[1] + 1e-6 * side[1]], all).1);
    }
    let l = (way[0] * way[0] + way[1] * way[1]).sqrt().max(f64::MIN_POSITIVE);
    let s = if inside { -1.0 } else { 1.0 };
    (best.sqrt() * s, [way[0] / l * s, way[1] / l * s])
}

/// The way there from the nearest place on a side that goes along `e`, and how long that is, squared.
#[inline(always)]
fn to_side(e: D2, w: D2) -> (D2, f64) {
    let long = e[0] * e[0] + e[1] * e[1];
    let t = if long > 0.0 { ((w[0] * e[0] + w[1] * e[1]) / long).clamp(0.0, 1.0) } else { 0.0 };
    ([w[0] - e[0] * t, w[1] - e[1] * t], long)
}

/// Which way out of rings it is, by all their sides that are nearly as near as the nearest.
fn ring_faces(p: D2, all: &[Vec<D2>], turn: f64, (d, n): (f64, D2)) -> D2 {
    let s = if d < 0.0 { -1.0 } else { 1.0 };
    let (mut sum, mut share) = ([0.0; 2], 0.0);
    let most = d.abs() + turn;
    for ring in all {
        let mut a = ring[ring.len() - 1];
        for &b in ring {
            let (v, long) = to_side([a[0] - b[0], a[1] - b[1]], [p[0] - b[0], p[1] - b[1]]);
            a = b;
            let far = v[0] * v[0] + v[1] * v[1];
            if far > most * most {
                continue;
            }
            let far = far.sqrt();
            let by = 1.0 - (far - d.abs()) / turn;
            if by > 0.0 && far > 1e-8 * long.sqrt() {
                // On the outline itself only the side it is on has a say, as there the others turn around.
                let by = by * by * d.abs() / far;
                sum = [sum[0] + v[0] / far * s * by, sum[1] + v[1] / far * s * by];
                share += by;
            }
        }
    }
    if share > 1e-9 { [sum[0] / share, sum[1] / share] } else { n }
}

/// What there is to know about the nearest place on a line.
pub struct Near {
    /// The way in which the radius grows, and how fast. And the thickness.
    pub widens: D3,
    pub thickens: D3,
    /// From there to the point, how long that is, and how thick the line is there.
    pub away: D3,
    pub long: f64,
    pub radius: f64,
    pub thickness: f64,
    pub along: D3,
    /// The piece it is on, and how far along it.
    pub at: (usize, f64),
    /// What `far` gives, where the search had to know.
    known: Option<Far>,
}

/// The part of `v` that is square to `n`, one long.
fn square(v: D3, n: D3) -> D3 {
    unit_or(sub(v, mul(n, dot(v, n))), [1.0, 0.0, 0.0])
}

/// Which way the flat side of a line faces, square to the way it goes there.
fn facing_across(along: D3, facing: D3) -> D3 {
    let x = unit_or(along, [1.0, 0.0, 0.0]);
    let z = sub(facing, mul(x, dot(facing, x)));
    if dot(z, z) > 1e-6 { unit(z) } else { unit(cross(x, if x[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] })) }
}

impl Piece {
    fn along(&self, t: f64) -> D3 {
        std::array::from_fn(|k| self.b[k] + 2.0 * t * self.c[k])
    }

    /// How long it is up to there, about.
    fn long(&self, t: f64) -> f64 {
        let (from, to) = (len(self.along(0.0)), len(self.along(1.0)));
        t * (from + (to - from) * t / 2.0)
    }

    #[inline(always)]
    fn at(&self, t: f64) -> D3 {
        let (a, b, c) = (&self.a, &self.b, &self.c);
        [a[0] + t * (b[0] + t * c[0]), a[1] + t * (b[1] + t * c[1]), a[2] + t * (b[2] + t * c[2])]
    }

    #[inline(always)]
    fn wide(&self, t: f64, k: usize) -> f64 {
        (self.a[k] + t * (self.b[k] + t * self.c[k])).max(0.0)
    }

    pub fn ends(&self) -> [D3; 2] {
        [self.at(0.0), self.at(1.0)]
    }

    /// The share of the straight line between its ends that is nearest.
    #[inline(always)]
    fn guess(&self, p: D3) -> f64 {
        ((p[0] - self.a[0]) * self.way[0] + (p[1] - self.a[1]) * self.way[1] + (p[2] - self.a[2]) * self.way[2]).max(0.0).min(self.per) / self.per
    }

    /// Never more than the distance to the piece's surface. And the guess.
    #[inline(always)]
    fn least(&self, p: D3) -> (f64, f64) {
        let t = self.guess(p);
        let (x, y, z) = (p[0] - self.a[0] - self.way[0] * t, p[1] - self.a[1] - self.way[1] * t, p[2] - self.a[2] - self.way[2] * t);
        ((x * x + y * y + z * z).sqrt() - self.sag - self.most, t)
    }

    /// Where the ball there comes nearest, and by how much.
    fn nearest(&self, p: D3, guess: f64) -> (f64, f64) {
        let (b, c) = ([self.b[0], self.b[1], self.b[2]], [self.c[0], self.c[1], self.c[2]]);
        let mut t = guess;
        let mut best = (f64::MAX, t);
        // Only one that bends can have more than one place that is near.
        if self.sag * self.sag > 0.0025 * self.per {
            for s in [0.0, 0.5, 1.0, t] {
                let f = len(sub(self.at(s), p)) - self.wide(s, 3);
                best = if f < best.0 { (f, s) } else { best };
            }
            t = best.1;
        }
        for n in 0..10 {
            let e = sub(self.at(t), p);
            let l = len(e).max(1e-300);
            let f = l - self.wide(t, 3);
            best = if f < best.0 { (f, t) } else { best };
            if n == 9 {
                break;
            }
            // Where |e| - r is level, times |e|: close to the line |e| has a kink, and that has none.
            let way = add(b, mul(c, 2.0 * t));
            let (slope, widens) = (dot(e, way), self.b[3] + 2.0 * t * self.c[3]);
            let rise = slope - widens * l;
            let straight = dot(way, way);
            let bend = straight + 2.0 * dot(e, c) - 2.0 * self.c[3] * l - widens * slope / l;
            // From beyond the middle of a bend it goes as if the line were straight.
            let bend = if bend > 0.1 * straight { bend } else { straight.max(1e-300) };
            let next = (t - rise / bend).max(0.0).min(1.0);
            // What is left of it is about the square of this.
            if (next - t).abs() < 1e-6 {
                break;
            }
            t = next;
        }
        best
    }
}

impl Line {
    /// Smooth through the points, whose 4th and 5th numbers are the radius and the thickness. The radius is never beyond
    /// those given on both sides.
    pub fn through(points: &[[f64; 5]], closed: bool, facing: Option<D3>) -> Line {
        let n = points.len();
        let at = |i: i64| points[if closed { i.rem_euclid(n as i64) } else { i.clamp(0, n as i64 - 1) } as usize];
        let place = |p: [f64; 5]| [p[0], p[1], p[2]];
        let knot = |i: i64| len(sub(place(at(i + 1)), place(at(i)))).sqrt().max(1e-9);
        let slope = |i: i64| -> [f64; 5] {
            let ends = !closed && (i == 0 || i == n as i64 - 1);
            if ends && n == 2 {
                return std::array::from_fn(|k| (at(1)[k] - at(0)[k]) / knot(0));
            }
            // Centripetal, so that points near each other make no loop.
            let of = |i: i64, k: usize| {
                let (d0, d1) = (knot(i - 1), knot(i));
                let (v0, v1) = ((at(i)[k] - at(i - 1)[k]) / d0, (at(i + 1)[k] - at(i)[k]) / d1);
                if k < 3 {
                    v0 + v1 - (at(i + 1)[k] - at(i - 1)[k]) / (d0 + d1)
                } else if v0 * v1 <= 0.0 {
                    0.0
                } else {
                    2.0 * v0 * v1 / (v0 + v1)
                }
            };
            std::array::from_fn(|k| {
                if !ends {
                    return of(i, k);
                }
                // So that the end runs on as the curve does.
                let (j, o) = if i == 0 { (0, 1) } else { (i - 1, i - 1) };
                let straight = (at(j + 1)[k] - at(j)[k]) / knot(j);
                let v = 1.5 * straight - 0.5 * of(o, k);
                if k < 3 { v } else if v * straight <= 0.0 { 0.0 } else { v }
            })
        };
        let mut pieces = Vec::with_capacity(2 * n);
        for i in 0..n as i64 - !closed as i64 {
            let (p, q, d) = (at(i), at(i + 1), knot(i));
            let (s, e) = (slope(i).map(|v| v * d), slope(i + 1).map(|v| v * d));
            // A cubic, as two parabolas that meet smoothly.
            let (h, j): ([f64; 5], [f64; 5]) = (std::array::from_fn(|k| p[k] + s[k] / 4.0), std::array::from_fn(|k| q[k] - e[k] / 4.0));
            let mid = std::array::from_fn(|k| (h[k] + j[k]) / 2.0);
            pieces.push(Piece::of(p, h, mid));
            pieces.push(Piece::of(mid, j, q));
        }
        Line { pieces, facing: facing.map(|f| [unit(f); 2]) }
    }

    pub fn all(&self) -> (u16, u16) {
        (0, self.pieces.len() as u16)
    }

    /// Whether it is surely farther than that.
    #[inline]
    pub fn is_beyond(&self, p: D3, (from, to): (u16, u16), far: f64) -> bool {
        self.pieces[from as usize..to as usize].iter().all(|q| q.least(p).0 > far)
    }

    /// Whether it is surely outside, or outside one that is twice as wide.
    pub fn is_past(&self, p: D3, (from, to): (u16, u16), twice: bool) -> bool {
        self.pieces[from as usize..to as usize].iter().all(|q| q.least(p).0 > 1e-9 + if twice { q.most } else { 0.0 })
    }

    /// For what runs along it: at the start of each piece a way across that turns no more than the line does, how long
    /// the line is up to there, and which way round its third axis goes. `sides` is how many images of it there are.
    pub fn grain(&self, sides: usize) -> Vec<(D3, f64, f64)> {
        let n = self.pieces.len() / sides;
        let mut out: Vec<(D3, f64, f64)> = Vec::with_capacity(self.pieces.len());
        let (mut across, mut long) = ([0.0; 3], 0.0);
        for piece in &self.pieces[..n] {
            let along = unit_or(piece.along(0.0), [0.0, 1.0, 0.0]);
            let least = if along[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
            across = square(if long == 0.0 { least } else { across }, along);
            out.push((across, long, 1.0));
            across = square(across, unit_or(piece.along(1.0), along));
            long += piece.long(1.0);
        }
        // An image has the image of all that, so that both sides look alike.
        for (i, piece) in self.pieces[n..].iter().enumerate() {
            let own = &self.pieces[i];
            let k = (0..3).fold(0, |k, a| if (own.a[a] - piece.a[a]).abs() + (own.b[a] - piece.b[a]).abs() > (own.a[k] - piece.a[k]).abs() + (own.b[k] - piece.b[k]).abs() { a } else { k });
            let mut o = out[i];
            o.0[k] = -o.0[k];
            out.push((o.0, o.1, -1.0));
        }
        out
    }

    /// Where a point is as seen from the line: across it on two axes, and along it. With those axes.
    pub fn within_grain(&self, near: &Near, grain: &[(D3, f64, f64)]) -> (D3, [D3; 3]) {
        let (i, t) = near.at;
        let (across, long, round) = grain[i];
        let along = unit_or(near.along, [0.0, 1.0, 0.0]);
        let u = square(across, along);
        let v = mul(cross(along, u), round);
        ([dot(near.away, u), dot(near.away, v), long + self.pieces[i].long(t)], [u, v, along])
    }

    /// Among some of the pieces, as the line's `side` faces.
    pub fn nearest(&self, p: D3, (from, to): (u16, u16), side: usize) -> Near {
        let mut best = (f64::MAX, from as usize, 0.0);
        if self.facing.is_none() {
            for i in from as usize..to as usize {
                let (least, guess) = self.pieces[i].least(p);
                if least < best.0 {
                    let (f, t) = self.pieces[i].nearest(p, guess);
                    best = if f < best.0 { (f, i, t) } else { best };
                }
            }
            return self.about(p, best.1, best.2);
        }
        // Each piece of a flat one by its balls, but which piece by its surface: by balls the place would leap to one
        // whose surface is no nearer there, and leave a step.
        let mut one: Option<Near> = None;
        let mut span = [f64::MAX; 2];
        for i in from as usize..to as usize {
            let (least, guess) = self.pieces[i].least(p);
            if least >= span[1] {
                continue;
            }
            let mut near = self.about(p, i, self.pieces[i].nearest(p, guess).1);
            let mut new = self.span(&near, side);
            if let Some(o) = &mut one {
                let joint = o.at.1 == 1.0 && near.at == (o.at.0 + 1, 0.0);
                if joint || new[0] >= span[1] {
                    continue;
                }
                if new[1] > span[0] {
                    for (near, span) in [(o, &mut span), (&mut near, &mut new)] {
                        let far = self.far(near, side);
                        (near.known, *span) = (Some(far), [far.0; 2]);
                    }
                    if new[0] >= span[0] {
                        continue;
                    }
                }
            }
            (one, span) = (Some(near), new);
        }
        let range = (from as usize, to as usize);
        let first = one.unwrap_or_else(|| self.about(p, range.0, 0.0));
        let (d, i) = (self.far(&first, side).0, first.at.0);
        let mut best = self.flat(first, p, range, side);
        let mut far = self.far(&best, side).0;
        if d - far > 0.03 * best.radius {
            // It came much nearer on the way, and so may the others.
            for j in (range.0..range.1).filter(|j| *j != i) {
                let (least, guess) = self.pieces[j].least(p);
                if least < far {
                    let near = self.flat(self.about(p, j, self.pieces[j].nearest(p, guess).1), p, range, side);
                    let new = self.far(&near, side).0;
                    if new < far {
                        (best, far) = (near, new);
                    }
                }
            }
        }
        best
    }

    /// The place on a line that is so far on from another, by the length of its piece.
    fn onward(&self, (mut i, t): (usize, f64), by: f64, (from, to): (usize, usize)) -> (usize, f64) {
        let mut t = t + by;
        while t > 1.0 && i + 1 < to {
            t = (t - 1.0) * (self.pieces[i].per / self.pieces[i + 1].per).sqrt();
            i += 1;
        }
        while t < 0.0 && i > from {
            t = 1.0 + t * (self.pieces[i].per / self.pieces[i - 1].per).sqrt();
            i -= 1;
        }
        (i, t.max(0.0).min(1.0))
    }

    /// Where a flat line comes nearest, by going down from a place on it. Where its balls do is another place: by those
    /// it would leap to one whose surface is no nearer, and leave a step.
    fn flat(&self, mut near: Near, p: D3, range: (usize, usize), side: usize) -> Near {
        const H: f64 = 1e-3;
        let mut far = self.far(&near, side);
        for _ in 0..6 {
            let ((i, t), n) = (near.at, far.1);
            // The plane that touches it there goes along with it for a little.
            let [a, b, c] = [t - H, t, t + H].map(|t| self.past(p, i, t, side, n));
            let (rise, along) = ((c - a) / (2.0 * H), dot(near.along, n));
            // How round it is there along the line, as seen from the point.
            let wheel = (far.0 + near.radius * near.radius / (dot(near.away, n) - far.0).max(1e-9)).max(1e-9);
            let round = (dot(near.along, near.along) - along * along).max(1e-300) / wheel;
            let bend = ((a - 2.0 * b + c) / (H * H) + round).max(0.3 * round);
            // Not so far that it would leap a valley, or that it matters which pieces are left out.
            let mut by = (-rise / bend).max(-0.5).min(0.5);
            let mut to = self.onward((i, t), by, range);
            if to == (i, t) {
                break;
            }
            by = if to.0 == i { to.1 - t } else { by };
            let gain = by * (rise + bend * by / 2.0);
            if gain > -0.004 * near.radius {
                // As good as there.
                far = (far.0 + gain.min(0.0), unit_or(sub(n, mul(sub(near.along, mul(n, along)), by / wheel)), n));
                break;
            }
            let mut better = false;
            for _ in 0..2 {
                let next = self.about(p, to.0, to.1);
                let new = self.far(&next, side);
                if new.0 < far.0 {
                    (near, far, better) = (next, new, true);
                    break;
                }
                by *= 0.3;
                to = self.onward((i, t), by, range);
            }
            if !better {
                break;
            }
        }
        near.known = Some(far);
        near
    }

    /// How far a point is past the plane square to `n` that touches a flat line there. Never more than it is from the line.
    fn past(&self, p: D3, i: usize, t: f64, side: usize, n: D3) -> f64 {
        let (piece, facing) = (&self.pieces[i], self.facing.map_or([0.0; 3], |f| f[side]));
        let x = piece.along(t);
        let z = sub(facing, mul(x, dot(facing, x) / dot(x, x).max(1e-300)));
        let z = if dot(z, z) > 1e-6 { z } else { facing_across(x, facing) };
        let up = dot(n, z);
        let (r, h, up) = (piece.wide(t, 3), piece.wide(t, 4), up * up / dot(z, z));
        dot(sub(p, piece.at(t)), n) - (r * r * (1.0 - up).max(0.0) + h * h * up).sqrt()
    }

    /// The least and the most that `far` can be there for a flat line, for much less work.
    fn span(&self, near: &Near, side: usize) -> [f64; 2] {
        let facing = self.facing.map_or([0.0; 3], |f| f[side]);
        // As in `facing_across`, but for its length.
        let x = near.along;
        let z = sub(facing, mul(x, dot(facing, x) / dot(x, x).max(1e-300)));
        let z = if dot(z, z) > 1e-6 { z } else { facing_across(x, facing) };
        let up = dot(near.away, z);
        let up = up * up / dot(z, z);
        let (r, h) = (near.radius.max(1e-9), near.thickness.max(1e-9));
        let flat = (near.long * near.long - up).max(0.0);
        let (rr, hh) = (r * r, h * h);
        // How many times its size it would reach the point. A plane that touches it there has it all on one side.
        let share = (flat / rr + up / hh).sqrt();
        let steep = (flat / (rr * rr) + up / (hh * hh)).sqrt();
        if share < 1e-6 {
            return [-r.min(h), 0.0];
        }
        let most = if share > 1.0 { near.long * (1.0 - 1.0 / share) } else { (share - 1.0) * r.min(h) };
        [share * (share - 1.0) / steep - 1e-9, most + 1e-9]
    }

    /// Of that place on it.
    fn about(&self, p: D3, i: usize, t: f64) -> Near {
        let piece = &self.pieces[i];
        let away = sub(p, piece.at(t));
        let along = piece.along(t);
        // Past an end it stays as wide as it is there.
        let grows = |k: usize| if t > 0.0 && t < 1.0 { mul(along, (piece.b[k] + 2.0 * t * piece.c[k]) / dot(along, along).max(1e-300)) } else { [0.0; 3] };
        Near { away, long: len(away), radius: piece.wide(t, 3), widens: grows(3), thickens: grows(4), thickness: piece.wide(t, 4), along, at: (i, t), known: None }
    }

    /// How far apart two of its places are at most, on both sides of a bend, that share in which way it faces. 0 if
    /// it hardly bends.
    pub fn turn(&self) -> f64 {
        let ways: Vec<D3> = self.pieces.iter().flat_map(|q| [0.0, 1.0].map(|t| unit_or(q.along(t), [0.0; 3]))).collect();
        let bend: f64 = ways.windows(2).map(|w| len(sub(w[1], w[0]))).sum();
        if bend > 1.5 { 0.25 * self.most_radius() } else { 0.0 }
    }

    /// Which way it faces, by all its places that are nearly as near as the nearest: inside of a bend that one leaps
    /// from one side to the other.
    pub fn faces(&self, p: D3, (from, to): (u16, u16), best: &Near, (least, n): Far, side: usize, turn: f64) -> D3 {
        let (mut sum, mut all) = (n, 1.0);
        for i in (from as usize..to as usize).filter(|i| *i != best.at.0) {
            let (low, guess) = self.pieces[i].least(p);
            if low >= least + turn {
                continue;
            }
            let near = self.about(p, i, self.pieces[i].nearest(p, guess).1);
            if self.facing.is_some() && self.span(&near, side)[0] >= least + turn {
                continue;
            }
            let (f, way) = self.far(&near, side);
            let w = (1.0 - (f - least).max(0.0) / turn).max(0.0);
            if w > 0.0 {
                sum = add(sum, mul(way, w * w));
                all += w * w;
            }
        }
        mul(sum, 1.0 / all)
    }

    /// `side` 1 is the mirror image.
    pub fn far(&self, near: &Near, side: usize) -> Far {
        if let Some(far) = near.known {
            return far;
        }
        let Some(facing) = self.facing.map(|f| f[side]) else {
            let out = if near.long > 0.0 { mul(near.away, 1.0 / near.long) } else { [0.0, 1.0, 0.0] };
            return (near.long - near.radius, out);
        };
        let z = facing_across(near.along, facing);
        let least = 1e-6 * near.radius.max(near.thickness) + 1e-12;
        // It is round but for that way, so there are two ways to look at.
        let up = dot(near.away, z);
        let flat = sub(near.away, mul(z, up));
        let out = len(flat);
        let (d, n) = ellipse([out, up], [near.radius.max(least), near.thickness.max(least)]);
        let flat = if out > 0.0 { mul(flat, n[0] / out) } else { [0.0; 3] };
        (d, unit(add(flat, mul(z, n[1]))))
    }

    /// Which pieces may be within `most` of a point, and the least distance of any.
    pub fn within(&self, p: D3, (from, to): (u16, u16), most: f64) -> Option<(u16, u16, f64)> {
        let (mut first, mut last, mut least) = (u16::MAX, 0, f64::MAX);
        for i in from..to {
            let d = self.pieces[i as usize].least(p).0;
            if d < most {
                (first, last) = (first.min(i), i + 1);
                least = least.min(d);
            }
        }
        (first < last).then_some((first, last, least))
    }

    /// No less than the distance to the surface: from the best of a few places on it.
    pub fn most(&self, p: D3, (from, to): (u16, u16)) -> f64 {
        let pieces = &self.pieces[from as usize..to as usize];
        let round = pieces.iter().map(|q| {
            let t = q.guess(p);
            len(sub(q.at(t), p)) - q.wide(t, 3)
        });
        // A flat one is measured where a round one would be nearest.
        let flat = pieces.iter().filter(|_| self.facing.is_some()).map(|q| q.most);
        round.fold(f64::MAX, f64::min) + flat.fold(0.0, f64::max)
    }

    pub fn most_radius(&self) -> f64 {
        self.pieces.iter().map(|p| p.most).fold(0.0, f64::max)
    }

    /// The most of the other radius of a region's line: how much it does there.
    pub fn most_full(&self) -> f64 {
        self.pieces.iter().map(|p| p.wide(0.0, 4).max(p.wide(1.0, 4))).fold(1e-9, f64::max)
    }

    pub fn thickest(&self) -> f64 {
        let thin = |p: &Piece, t: f64| if self.facing.is_some() { p.wide(t, 3).min(p.wide(t, 4)) } else { p.wide(t, 3) };
        self.pieces.iter().map(|p| thin(p, 0.0).max(thin(p, 1.0))).fold(0.0, f64::max)
    }

    /// Of a flat one, but for ends that run out.
    fn thinnest(&self) -> f64 {
        let most = self.thickest();
        let ends = self.pieces.iter().flat_map(|p| [p.wide(0.0, 4), p.wide(1.0, 4)]);
        ends.filter(|t| *t > 0.2 * most).fold(self.most_radius(), f64::min)
    }
}

impl Piece {
    /// From its ends and the point its slopes meet in.
    fn of(p: [f64; 5], h: [f64; 5], q: [f64; 5]) -> Piece {
        let b: [f64; 5] = std::array::from_fn(|k| 2.0 * (h[k] - p[k]));
        let c: [f64; 5] = std::array::from_fn(|k| p[k] - 2.0 * h[k] + q[k]);
        let wide = |v: &[f64; 5]| v[3].max(v[4]);
        let way = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        Piece { a: p, b, c, way, per: dot(way, way).max(1e-300), sag: len([c[0], c[1], c[2]]) / 4.0, most: wide(&p).max(wide(&h)).max(wide(&q)) }
    }
}

impl Form {
    pub fn far(&self, p: D3) -> Far {
        self.eased(p, 0.0)
    }

    /// With edges at least so round, for those that have a formula for it. It is nowhere more than 0.75 of that farther.
    pub fn eased(&self, p: D3, soft: f64) -> Far {
        self.ringed(p, soft).0
    }

    /// And how far its outline is, which `faces` asks for, or the part of a mesh there.
    pub fn ringed(&self, p: D3, soft: f64) -> (Far, (f64, D2)) {
        let mut outline = (0.0, [0.0; 2]);
        let far = match self {
            Form::Ball(r) => ellipsoid(p, *r),
            Form::Box(half, round) => cuboid(p, *half, round.max(soft.min(half[0]).min(half[1]).min(half[2]))),
            Form::Torus(radius, thick) => {
                let out = (p[0] * p[0] + p[1] * p[1]).sqrt();
                let k = if out > 0.0 { (out - radius) / out } else { 0.0 };
                let v = [p[0] * k, p[1] * k, p[2]];
                let l = if out > 0.0 { len(v) } else { (radius * radius + p[2] * p[2]).sqrt() };
                (l - thick, if l > 0.0 { mul(v, 1.0 / l) } else { [0.0, 0.0, 1.0] })
            }
            Form::Turned(points, grown) => {
                let out = (p[0] * p[0] + p[2] * p[2]).sqrt();
                outline = rings([out, p[1]], std::slice::from_ref(points));
                let (d, n) = outline;
                let k = if out > 0.0 { n[0] / out } else { 0.0 };
                (d - grown, [p[0] * k, n[1], p[2] * k])
            }
            Form::Flat { rings: all, half, round } => {
                let round = [round[0].max(soft), round[1].max(soft.min(*half))];
                outline = rings([p[0], p[1]], all);
                let (d, n) = outline;
                let sign = if p[2] < 0.0 { -1.0 } else { 1.0 };
                let (x, z) = (d + round[0], p[2].abs() - (half - round[1]));
                if round[0] > 0.0 && x > 0.0 && z > 0.0 {
                    let (d, m) = ellipsoid([x, z, 0.0], [round[0], round[1], round[0]]);
                    return ((d, [n[0] * m[0], n[1] * m[0], sign * m[1]]), outline);
                }
                let z = p[2].abs() - half;
                if d > 0.0 && z > 0.0 {
                    let l = (d * d + z * z).sqrt();
                    return ((l, [n[0] * d / l, n[1] * d / l, sign * z / l]), outline);
                }
                if d > z { (d, [n[0], n[1], 0.0]) } else { (z, [0.0, 0.0, sign]) }
            }
            Form::Line(l) => l.far(&l.nearest(p, l.all(), 0), 0),
            Form::Mesh(m) => {
                let (far, part) = m.far(p);
                outline.0 = part as f64;
                far
            }
        };
        (far, outline)
    }

    /// Of its outline, all of which each distance goes through.
    pub fn corners(&self) -> usize {
        match self {
            Form::Turned(points, _) => points.len(),
            Form::Flat { rings, .. } => rings.iter().map(Vec::len).sum(),
            Form::Mesh(_) => 90,
            _ => 0,
        }
    }

    /// Which way it faces as seen from there, without a leap: where two of its sides are as near, both have a say.
    /// `turn` is by how much nearer one is that is alone.
    pub fn faces(&self, p: D3, soft: f64, turn: f64, n: D3, outline: (f64, D2)) -> D3 {
        let sign = p.map(|v| if v < 0.0 { -1.0 } else { 1.0 });
        // So that nothing leaps across the middle either.
        let from_middle = |out: f64| (out / turn).min(1.0);
        match self {
            Form::Box(half, round) => {
                let round = round.max(soft.min(half[0]).min(half[1]).min(half[2]));
                let deep: D3 = std::array::from_fn(|i| half[i] - round - p[i].abs());
                if deep[0].min(deep[1]).min(deep[2]) <= 0.0 {
                    return n;
                }
                let w = deep.map(|a| 1.0 / (a * a));
                std::array::from_fn(|i| sign[i] * from_middle(p[i].abs()) * w[i] / (w[0] + w[1] + w[2]))
            }
            Form::Torus(..) => {
                let k = from_middle((p[0] * p[0] + p[1] * p[1]).sqrt());
                [n[0] * k, n[1] * k, n[2]]
            }
            Form::Turned(points, _) => {
                let out = (p[0] * p[0] + p[2] * p[2]).sqrt();
                let m = ring_faces([out, p[1]], std::slice::from_ref(points), turn, outline);
                let k = if out > 0.0 { m[0] / out * from_middle(out) } else { 0.0 };
                [p[0] * k, m[1], p[2] * k]
            }
            Form::Flat { rings: all, half, round } => {
                let round = [round[0].max(soft), round[1].max(soft.min(*half))];
                let m = ring_faces([p[0], p[1]], all, turn, outline);
                let (x, z) = (outline.0 + round[0], p[2].abs() - (half - round[1]));
                // How much of it is up or down, and how much is across.
                let (up, across) = match (x > 0.0, z > 0.0) {
                    (true, true) => {
                        // As on the rim itself: inside of one that isn't round the nearest place leaps.
                        let [a, b] = if round[0] > 0.0 { [x / (round[0] * round[0]), z / (round[1] * round[1]).max(1e-300)] } else { [x, z] };
                        let l = (a * a + b * b).sqrt();
                        (b / l, a / l)
                    }
                    (true, false) => (0.0, 1.0),
                    (false, true) => (1.0, 0.0),
                    _ => {
                        let (a, b) = (x * x, z * z);
                        (a / (a + b).max(1e-300), b / (a + b).max(1e-300))
                    }
                };
                [m[0] * across, m[1] * across, sign[2] * up * from_middle(p[2].abs())]
            }
            _ => n,
        }
    }

    /// A ball around it.
    pub fn around(&self) -> (D3, f64) {
        match self {
            Form::Ball(r) => ([0.0; 3], r[0].max(r[1]).max(r[2])),
            Form::Box(half, _) => ([0.0; 3], len(*half)),
            Form::Torus(r, t) => ([0.0; 3], r + t),
            Form::Mesh(m) => m.bounds.ball(),
            Form::Turned(points, grown) => middle(points.iter().map(|p| [0.0, p[1], 0.0]), |c| points.iter().map(|p| len(sub([p[0], p[1], 0.0], c))).fold(0.0, f64::max) + grown),
            Form::Flat { rings, half, .. } => middle(rings.iter().flatten().map(|p| [p[0], p[1], 0.0]), |c| {
                let l = rings.iter().flatten().map(|p| len(sub([p[0], p[1], 0.0], c))).fold(0.0, f64::max);
                (l * l + half * half).sqrt()
            }),
            Form::Line(l) => middle(l.pieces.iter().flat_map(|p| p.ends()), |c| {
                l.pieces.iter().map(|p| len(sub(p.at(0.0), c)).max(len(sub(p.at(1.0), c))) + p.sag + p.most).fold(0.0, f64::max)
            }),
        }
    }

    pub fn bounds(&self) -> Bounds {
        let wide = |half: D3| Bounds { lo: mul(half, -1.0), hi: half };
        match self {
            Form::Ball(r) => wide(*r),
            Form::Box(half, _) => wide(*half),
            Form::Torus(r, t) => wide([r + t, r + t, *t]),
            Form::Mesh(m) => m.bounds,
            Form::Turned(points, grown) => Bounds::of(&points.iter().flat_map(|p| [-1.0, 1.0].map(|s| [s * (p[0].abs() + grown), p[1] + s * grown, s * (p[0].abs() + grown)])).collect::<Vec<_>>()),
            Form::Flat { rings, half, .. } => Bounds::of(&rings.iter().flatten().flat_map(|p| [[p[0], p[1], -half], [p[0], p[1], *half]]).collect::<Vec<_>>()),
            Form::Line(l) => {
                let mut b = Bounds::EMPTY;
                for p in &l.pieces {
                    let r = p.sag + p.most;
                    p.ends().iter().for_each(|e| [-r, r].iter().for_each(|r| b.add(e.map(|v| v + r))));
                }
                b
            }
        }
    }

    /// Half of how thin it is where it is thickest: what the grid must be able to hold.
    pub fn thin(&self) -> f64 {
        match self {
            Form::Ball(r) => r[0].min(r[1]).min(r[2]),
            Form::Box(half, _) => half[0].min(half[1]).min(half[2]),
            Form::Torus(_, t) => *t,
            Form::Turned(points, grown) => {
                let b = Bounds::of(&points.iter().map(|p| [p[0], p[1], 0.0]).collect::<Vec<_>>());
                ((b.hi[0] - b.lo[0]) / 2.0).min((b.hi[1] - b.lo[1]) / 2.0) + grown
            }
            Form::Flat { half, .. } => *half,
            Form::Mesh(m) => (0..3).map(|k| (m.bounds.hi[k] - m.bounds.lo[k]) / 2.0).fold(f64::MAX, f64::min),
            Form::Line(l) => l.thickest(),
        }
    }

    /// How large a triangle may be for it to look round. A round edge that is far smaller may as well be sharp.
    pub fn smooth(&self, cell: f64) -> f64 {
        let edge = |r: f64| if r < 0.4 * cell { f64::MAX } else { 0.51 * r };
        match self {
            // By the middle one of its three.
            Form::Ball([a, b, c]) => 0.5 * a.max(*b).min(a.min(*b).max(*c)),
            Form::Box(_, r) => edge(*r),
            Form::Torus(_, t) => 0.5 * t,
            Form::Turned(points, grown) => 0.5 * (points.iter().map(|p| p[0]).fold(0.0, f64::max) + grown),
            Form::Flat { round, .. } => edge(round[1]),
            Form::Mesh(_) => f64::MAX,
            // The rim of a flat one is as sharp as it is thin, and its ends are often thinner than the rest.
            Form::Line(l) => 0.5 * if l.facing.is_some() { l.thinnest() } else { l.most_radius() },
        }
    }
}

fn middle(points: impl Iterator<Item = D3>, reach: impl FnOnce(D3) -> f64) -> (D3, f64) {
    let mut b = Bounds::EMPTY;
    points.for_each(|p| b.add(p));
    let c = lerp(b.lo, b.hi, 0.5);
    (c, reach(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_flat_line_that_bends_and_changes_width_has_no_step() {
        // A knee: sections closer together than the line is wide, and thicker than wide.
        let knee = [
            [0.177, 0.569, -0.105, 0.073, 0.071],
            [0.184, 0.532, -0.107, 0.066, 0.074],
            [0.189, 0.495, -0.099, 0.060, 0.072],
            [0.196, 0.458, -0.095, 0.057, 0.065],
            [0.203, 0.421, -0.124, 0.052, 0.066],
            [0.206, 0.384, -0.151, 0.056, 0.069],
            [0.204, 0.347, -0.168, 0.060, 0.070],
        ];
        let line = Line::through(&knee, false, Some([0.0, 0.0, 1.0]));
        let far = |p: D3| line.far(&line.nearest(p, line.all(), 0), 0).0;
        let step = 0.0005;
        for turn in 0..60 {
            for out in 2..10 {
                let (s, c) = crate::math::sin_cos(turn as f64 * 0.105);
                let at = |k: usize| [0.195 + 0.01 * out as f64 * c, 0.36 + step * k as f64, -0.12 + 0.01 * out as f64 * s];
                for k in 0..400 {
                    let (a, b) = (far(at(k)), far(at(k + 1)));
                    // Deep inside nothing is drawn.
                    assert!(a.min(b) < -0.02 || (a - b).abs() < 1.05 * step + 0.0005, "{a} to {b} at {:?}", at(k));
                }
            }
        }
    }
}
