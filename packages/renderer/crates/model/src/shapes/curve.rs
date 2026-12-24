//! A smooth curve through points, measured by its length: three's centripetal Catmull-Rom, as today's tube follows.

use crate::math::*;

const STEPS: usize = 200;

pub struct Curve {
    points: Vec<D3>,
    closed: bool,
    lengths: Vec<f64>,
}

impl Curve {
    /// Through at least two points.
    pub fn new(points: Vec<D3>, closed: bool) -> Curve {
        let mut c = Curve { points, closed, lengths: vec![0.0] };
        let (mut last, mut sum) = (c.point(0.0), 0.0);
        for p in 1..=STEPS {
            let cur = c.point(p as f64 / STEPS as f64);
            sum += len(sub(cur, last));
            c.lengths.push(sum);
            last = cur;
        }
        c
    }

    pub fn length(&self) -> f64 {
        self.lengths[STEPS]
    }

    /// `t` counts points evenly, not length.
    pub fn point(&self, t: f64) -> D3 {
        let pts = &self.points;
        let l = pts.len() as i64;
        let p = (l - if self.closed { 0 } else { 1 }) as f64 * t;
        let mut i = p.floor() as i64;
        let mut w = p - i as f64;
        if !self.closed && i >= l - 1 {
            (i, w) = (l - 2, 1.0);
        }
        let at = |i: i64| pts[i.rem_euclid(l) as usize];
        let beyond = |a: D3, b: D3| sub(mul(a, 2.0), b);
        let p0 = if self.closed || i > 0 { at(i - 1) } else { beyond(pts[0], pts[1]) };
        let (p1, p2) = (at(i), at(i + 1));
        let p3 = if self.closed || i + 2 < l { at(i + 2) } else { beyond(pts[l as usize - 1], pts[l as usize - 2]) };
        // The fourth root of the squared distance.
        let knot = |a: D3, b: D3| len(sub(a, b)).sqrt();
        let (mut d0, mut d1, mut d2) = (knot(p0, p1), knot(p1, p2), knot(p2, p3));
        if d1 < 1e-4 {
            d1 = 1.0;
        }
        if d0 < 1e-4 {
            d0 = d1;
        }
        if d2 < 1e-4 {
            d2 = d1;
        }
        [0, 1, 2].map(|k| {
            let (x0, x1, x2, x3) = (p0[k], p1[k], p2[k], p3[k]);
            let t1 = ((x1 - x0) / d0 - (x2 - x0) / (d0 + d1) + (x2 - x1) / d1) * d1;
            let t2 = ((x2 - x1) / d1 - (x3 - x1) / (d1 + d2) + (x3 - x2) / d2) * d1;
            let (c2, c3) = (-3.0 * x1 + 3.0 * x2 - 2.0 * t1 - t2, 2.0 * x1 - 2.0 * x2 + t1 + t2);
            x1 + t1 * w + c2 * w * w + c3 * w * w * w
        })
    }

    /// From a share of the length to `point`'s argument.
    fn even(&self, u: f64) -> f64 {
        let a = &self.lengths;
        let target = u * a[STEPS];
        let i = a.partition_point(|&l| l <= target).clamp(1, STEPS) - 1;
        let run = a[i + 1] - a[i];
        (i as f64 + if run > 0.0 { (target - a[i]) / run } else { 0.0 }) / STEPS as f64
    }

    /// At a share of the length.
    pub fn at(&self, u: f64) -> D3 {
        self.point(self.even(u))
    }

    pub fn tangent(&self, u: f64) -> D3 {
        let t = self.even(u);
        let (a, b) = ((t - 1e-4).max(0.0), (t + 1e-4).min(1.0));
        unit(sub(self.point(b), self.point(a)))
    }
}

/// Carries a direction square to the first tangent along the rest, turning no more than they do. On a closed path the
/// leftover turn is spread, so the last meets the first.
pub fn carry(tangents: &[D3], first: D3, closed: bool) -> Vec<D3> {
    let mut out = vec![first];
    for w in tangents.windows(2) {
        let n = out[out.len() - 1];
        let axis = cross(w[0], w[1]);
        let l = len(axis);
        out.push(if l > f64::EPSILON { turn_about(n, mul(axis, 1.0 / l), acos(dot(w[0], w[1]).clamp(-1.0, 1.0))) } else { n });
    }
    if closed && out.len() > 1 {
        let last = out.len() - 1;
        let mut by = acos(dot(out[0], out[last]).clamp(-1.0, 1.0)) / last as f64;
        if dot(tangents[0], cross(out[0], out[last])) > 0.0 {
            by = -by;
        }
        for i in 1..=last {
            out[i] = turn_about(out[i], tangents[i], by * i as f64);
        }
    }
    out
}

/// Square to `t` and as near to up as can be; for a path that runs straight up, towards -z.
pub fn up_beside(t: D3) -> D3 {
    let up = if t[1].abs() > 0.999 { [0.0, 0.0, -t[1].signum()] } else { [0.0, 1.0, 0.0] };
    unit(sub(up, mul(t, dot(up, t))))
}
