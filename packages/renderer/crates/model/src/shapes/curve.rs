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
        self.way(self.even(u))
    }

    /// The way on at `point`'s argument.
    pub fn way(&self, t: f64) -> D3 {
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

/// The same for every direction of a path in turn. Where the path passes straight up or down it keeps its sides where
/// they are, so nothing that follows it flips over.
pub fn ups_beside(ways: &[D3]) -> Vec<D3> {
    let mut out: Vec<D3> = Vec::with_capacity(ways.len());
    let mut side = [0.0; 3];
    for (i, w) in ways.iter().enumerate() {
        if i == 0 {
            side = cross(up_beside(*w), *w);
        } else {
            let level = cross([0.0, 1.0, 0.0], *w);
            side = if len(level) < 0.04 { unit(sub(side, mul(*w, dot(side, *w)))) } else { mul(unit(level), if dot(level, side) < 0.0 { -1.0 } else { 1.0 }) };
        }
        out.push(cross(*w, side));
    }
    out
}

/// A smooth line through points, `steps` for every stretch. A point given twice is a corner, where it starts anew.
pub fn through(points: &[D2], closed: bool, steps: u32) -> Vec<D2> {
    let same = |a: D2, b: D2| dist2(a, b) < 1e-12;
    let n = points.len();
    let corner = if closed { (0..n).find(|&i| same(points[i], points[(i + 1) % n])) } else { None };
    let mut all: Vec<D3> = points.iter().map(|p| [p[0], p[1], 0.0]).collect();
    let mut runs: Vec<Vec<D3>> = Vec::new();
    match (closed, corner) {
        (true, None) => runs.push(all),
        _ => {
            all.rotate_left(corner.map_or(0, |c| c + 1) % n);
            for p in all {
                match runs.last_mut() {
                    Some(r) if r[r.len() - 1] != p => r.push(p),
                    _ => runs.push(vec![p]),
                }
            }
        }
    }
    let mut out = Vec::new();
    for run in runs {
        let whole = closed && corner.is_none();
        let stretches = run.len() as u32 - !whole as u32;
        match run.len() {
            0..=2 => out.extend(run.iter().map(|p| [p[0], p[1]])),
            _ => {
                let last = run[run.len() - 1];
                let curve = Curve::new(run, whole);
                let count = stretches * steps;
                out.extend((0..count).map(|i| curve.point(i as f64 / count as f64)).map(|p| [p[0], p[1]]));
                if !whole {
                    out.push([last[0], last[1]]);
                }
            }
        }
    }
    out
}

/// The same line with `steps` for every stretch.
pub fn divided(points: &[D2], steps: u32) -> Vec<D2> {
    let mut out = Vec::with_capacity((points.len() - 1) * steps as usize + 1);
    for w in points.windows(2) {
        out.push(w[0]);
        if w[0] != w[1] {
            out.extend((1..steps).map(|i| i as f64 / steps as f64).map(|t| [0, 1].map(|k| w[0][k] + (w[1][k] - w[0][k]) * t)));
        }
    }
    out.push(points[points.len() - 1]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_through_the_vertical_does_not_flip() {
        let ways: Vec<D3> = (0..=40).map(|i| sin_cos(i as f64 * 0.08)).map(|(s, c)| [c, s, 0.0]).collect();
        for ups in [ups_beside(&ways), carry(&ways, up_beside(ways[0]), false)] {
            assert!(ups.windows(2).all(|w| dot(w[0], w[1]) > 0.99));
            assert!(ups.iter().zip(&ways).all(|(u, w)| dot(*u, *w).abs() < 1e-9 && (len(*u) - 1.0).abs() < 1e-9));
        }
    }

    #[test]
    fn a_point_given_twice_is_a_corner() {
        let line = through(&[[0.0, 0.0], [1.0, 0.0], [2.0, 1.0], [2.0, 1.0], [2.0, 3.0]], false, 4);
        assert_eq!(line.len(), 9 + 2);
        assert_eq!((line[0], line[8], line[9], line[10]), ([0.0, 0.0], [2.0, 1.0], [2.0, 1.0], [2.0, 3.0]));
        assert_eq!(through(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]], true, 4).len(), 12);
    }
}
