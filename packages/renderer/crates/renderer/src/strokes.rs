//! Strokes as segments: each curve is walked once, and both edges of the band
//! are stepped along its normals straight into line segments. The joins, caps
//! and miter limit are kurbo's, which still cuts the dashes.

use kurbo::{BezPath, CubicBez, ParamCurve, PathEl, Point, Stroke as KStroke, Vec2};
use kurbo::{Cap, Join};

/// The most a piece of curve may turn (radians, roughly) and be stepped evenly.
pub const MOST_TURN: f64 = 0.8;
pub const MOST_HALVINGS: u32 = 8;

/// Appends the outline of `path` stroked with `style` (dashes included) to `out`, within `tolerance`, as
/// [`push_segments`](crate::paths::push_segments) would.
pub fn push_stroke(path: &BezPath, style: &KStroke, tolerance: f64, out: &mut Vec<[f32; 4]>) {
    let mut s = Stroker {
        half: 0.5 * style.width,
        style,
        tolerance,
        join_from: 2.0 * tolerance / style.width,
        arc_step: 2.0 * (1.0 - (2.0 * tolerance / style.width).min(0.5)).acos(),
        out,
        p: Point::ZERO,
        first: Point::ZERO,
        tan: Vec2::ZERO,
        first_tan: Vec2::ZERO,
        left: Point::ZERO,
        right: Point::ZERO,
        begun: false,
    };
    if style.dash_pattern.is_empty() {
        s.walk(path.iter());
    } else {
        s.walk(kurbo::dash(path.iter(), style.dash_offset, &style.dash_pattern));
    }
}

struct Stroker<'a> {
    half: f64,
    style: &'a KStroke,
    tolerance: f64,
    /// Sine of the least turn that gets a join.
    join_from: f64,
    /// Radians a round join or cap turns per segment.
    arc_step: f64,
    out: &'a mut Vec<[f32; 4]>,
    p: Point,
    first: Point,
    /// Unit direction at `p`, and at `first`.
    tan: Vec2,
    first_tan: Vec2,
    /// Where each edge has got to.
    left: Point,
    right: Point,
    begun: bool,
}

fn unit(v: Vec2) -> Option<Vec2> {
    let l = v.hypot2().sqrt();
    (l > 0.0 && l.is_finite()).then(|| v / l)
}

fn normal(tan: Vec2) -> Vec2 {
    Vec2::new(-tan.y, tan.x)
}

/// About how far `a` turns to `b`; a half turn or anything near it counts as a lot.
fn turn(a: Vec2, b: Vec2) -> f64 {
    let (cross, dot) = (a.cross(b).abs(), a.dot(b));
    if dot > 0.0 {
        cross / dot
    } else if a == Vec2::ZERO || b == Vec2::ZERO {
        0.0
    } else {
        f64::INFINITY
    }
}

/// About how far a curve turns, start to end.
pub fn turned(c: &CubicBez) -> f64 {
    let (a, b, d) = (c.p1 - c.p0, c.p2 - c.p1, c.p3 - c.p2);
    turn(a, b) + turn(b, d)
}

/// How far a curve that turns by `turned` bends sideways between its handles: even steps leave it by up to 0.75 of this
/// over their square.
pub fn bow(c: &CubicBez, turned: f64) -> f64 {
    let (a, b, d) = (c.p1 - c.p0, c.p2 - c.p1, c.p3 - c.p2);
    let (e, f) = (b - a, d - b);
    match unit(c.p3 - c.p0) {
        // Sideways to the curve, which may head half its turn away from the chord.
        Some(along) => {
            let lean = 0.5 * turned.min(MOST_TURN);
            let side = |v: Vec2| along.cross(v).abs() + lean * along.dot(v).abs();
            side(e).max(side(f))
        }
        None => e.hypot().max(f.hypot()),
    }
}

impl Stroker<'_> {
    fn walk(&mut self, path: impl Iterator<Item = PathEl>) {
        for el in path {
            let p0 = self.p;
            match el {
                PathEl::MoveTo(p) => {
                    self.end();
                    self.first = p;
                    self.p = p;
                }
                PathEl::LineTo(p) => self.line(p),
                PathEl::QuadTo(a, b) => {
                    if a != p0 || b != p0 {
                        self.curve(CubicBez::new(p0, p0.lerp(a, 2.0 / 3.0), b.lerp(a, 2.0 / 3.0), b));
                    }
                }
                PathEl::CurveTo(a, b, c) => {
                    if a != p0 || b != p0 || c != p0 {
                        self.curve(CubicBez::new(p0, a, b, c));
                    }
                }
                PathEl::ClosePath => {
                    self.line(self.first);
                    if self.begun {
                        self.join(self.first_tan);
                        let n = normal(self.first_tan) * self.half;
                        self.edges_to(self.first, n);
                        self.begun = false;
                    }
                }
            }
        }
        self.end();
    }

    fn push(&mut self, a: Point, b: Point) {
        if (a.y - b.y).abs() >= 1e-9 {
            self.out.push([a.x as f32, a.y as f32, b.x as f32, b.y as f32]);
        }
    }

    fn left_to(&mut self, p: Point) {
        self.push(self.left, p);
        self.left = p;
    }

    /// The right edge runs back, so that the two close one outline.
    fn right_to(&mut self, p: Point) {
        self.push(p, self.right);
        self.right = p;
    }

    fn edges_to(&mut self, p: Point, n: Vec2) {
        self.left_to(p - n);
        self.right_to(p + n);
    }

    fn line(&mut self, to: Point) {
        let Some(tan) = unit(to - self.p) else { return };
        self.join(tan);
        self.edges_to(to, normal(tan) * self.half);
        self.p = to;
        self.tan = tan;
    }

    fn curve(&mut self, c: CubicBez) {
        let ahead = unit(c.p1 - c.p0).or_else(|| unit(c.p2 - c.p0)).or_else(|| unit(c.p3 - c.p0));
        let Some(tan) = ahead else { return };
        self.join(tan);
        self.tan = tan;
        self.piece(c, 0);
        // The last step's direction is the curve's own at its end, wherever that has one.
        let last = unit(c.p3 - c.p2).or_else(|| unit(c.p3 - c.p1)).or_else(|| unit(c.p3 - c.p0));
        self.tan = last.unwrap_or(self.tan);
    }

    /// Steps evenly along a piece that turns little, else along its halves.
    fn piece(&mut self, c: CubicBez, halved: u32) {
        let (a, b, d) = (c.p1 - c.p0, c.p2 - c.p1, c.p3 - c.p2);
        let turned = turned(&c);
        if turned > MOST_TURN && halved < MOST_HALVINGS {
            let (l, r) = c.subdivide();
            self.piece(l, halved + 1);
            self.piece(r, halved + 1);
            return;
        }
        // How far the chords leave the curve sideways, then what the turn adds at the band's edge.
        let off = bow(&c, turned);
        let t = turned.min(MOST_TURN);
        let steps = ((0.75 * off + 0.125 * self.half * t * t) / self.tolerance).sqrt().ceil().max(1.0);
        let dt = 1.0 / steps;
        for i in 1..=steps as u32 {
            let t = i as f64 * dt;
            let m = 1.0 - t;
            let to = if i as f64 == steps { c.p3 } else { c.eval(t) };
            let tan = unit(a * (m * m) + b * (2.0 * m * t) + d * (t * t)).unwrap_or(self.tan);
            if tan.dot(self.tan) < 0.0 {
                // A cusp: the band swings round its point.
                self.round_join(tan);
            }
            self.edges_to(to, normal(tan) * self.half);
            self.p = to;
            self.tan = tan;
        }
    }

    /// Turns the band at `p` to head along `tan`, or starts it there.
    fn join(&mut self, tan: Vec2) {
        let (p, n) = (self.p, normal(tan) * self.half);
        if !self.begun {
            self.begun = true;
            self.first_tan = tan;
            self.left = p - n;
            self.right = p + n;
            return;
        }
        let (cross, dot) = (self.tan.cross(tan), self.tan.dot(tan));
        if dot > 0.0 && cross.abs() < self.join_from {
            return;
        }
        match self.style.join {
            Join::Round => return self.round_join(tan),
            Join::Miter if 2.0 < (1.0 + dot) * self.style.miter_limit * self.style.miter_limit && cross != 0.0 => {
                let reach = (n + normal(self.tan) * self.half) / (1.0 + dot);
                if cross > 0.0 {
                    self.left_to(p - reach);
                    self.right_to(p);
                } else {
                    self.right_to(p + reach);
                    self.left_to(p);
                }
            }
            _ => {}
        }
        self.edges_to(p, n);
    }

    fn round_join(&mut self, tan: Vec2) {
        let (p, from, n) = (self.p, normal(self.tan) * self.half, normal(tan) * self.half);
        let angle = self.tan.cross(tan).atan2(self.tan.dot(tan));
        self.arc(p, if angle > 0.0 { -from } else { from }, angle, angle > 0.0);
        self.edges_to(p, n);
    }

    /// One edge round `centre`, from `arm` out, `angle` on, up to its last step.
    fn arc(&mut self, centre: Point, arm: Vec2, angle: f64, left: bool) {
        let steps = (angle.abs() / self.arc_step).ceil().max(1.0) as u32;
        let (s, c) = (angle / steps as f64).sin_cos();
        let mut v = arm;
        for _ in 1..steps {
            v = Vec2::new(v.x * c - v.y * s, v.x * s + v.y * c);
            if left {
                self.left_to(centre + v);
            } else {
                self.right_to(centre + v);
            }
        }
    }

    /// Closes an open line with its caps.
    fn end(&mut self) {
        if !self.begun {
            return;
        }
        self.begun = false;
        let (p, n, tan) = (self.p, normal(self.tan) * self.half, self.tan);
        self.edges_to(p, n);
        self.cap(self.style.end_cap, p, -n, tan);
        self.left_to(p + n);
        // Back at the start, where the right edge set out.
        let (p, n, tan) = (self.first, normal(self.first_tan) * self.half, self.first_tan);
        self.left = p + n;
        self.cap(self.style.start_cap, p, n, -tan);
        self.left_to(p - n);
    }

    fn cap(&mut self, cap: Cap, p: Point, arm: Vec2, out: Vec2) {
        match cap {
            Cap::Butt => {}
            Cap::Round => self.arc(p, arm, std::f64::consts::PI, true),
            Cap::Square => {
                let reach = out * self.half;
                self.left_to(p + arm + reach);
                self.left_to(p - arm + reach);
            }
        }
    }
}
