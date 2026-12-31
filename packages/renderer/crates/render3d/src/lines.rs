//! What a line is drawn as: a round tube where its width is a length, and where it is in pixels the records `lines.wgsl`
//! makes a band of, which faces whoever looks.

use std::f32::consts::PI;

use glam::{Quat, Vec3};

use crate::geometry::MeshData;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Cap {
    #[default]
    Butt,
    Round,
    Square,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Join {
    #[default]
    Miter,
    Round,
    Bevel,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LineDesc {
    /// 0 strip, 1 segments, 2 loop, 3 segments that go on where the one before ends.
    pub mode: u32,
    /// In the picture's pixels, or in the line's own units where `solid`.
    pub width: f32,
    pub solid: bool,
    pub cap: Cap,
    pub start_cap: Cap,
    pub end_cap: Cap,
    pub join: Join,
    pub miter_limit: f32,
    /// In the line's own units.
    pub dash: Vec<f32>,
    pub dash_offset: f32,
}

impl Default for LineDesc {
    fn default() -> Self {
        LineDesc { mode: 0, width: 1.0, solid: false, cap: Cap::Butt, start_cap: Cap::Butt, end_cap: Cap::Butt, join: Join::Miter, miter_limit: 4.0, dash: Vec::new(), dash_offset: 0.0 }
    }
}

impl LineDesc {
    /// How many pixels a corner or a cap reaches past its point, or past where a tube is.
    pub fn reach(&self) -> f32 {
        let corner = if self.join == Join::Miter { self.miter_limit.max(1.5) } else { 1.5 };
        0.5 * corner * if self.solid { 1.0 } else { self.width.max(1.0) }
    }
}

/// A point of a line, and how far along it is, from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stop {
    at: Vec3,
    color: Vec3,
    along: f32,
}

/// A piece drawn in one go.
struct Run {
    stops: Vec<Stop>,
    closed: bool,
    caps: [Cap; 2],
}

/// More dashes than anybody can tell apart are drawn as one line.
const MOST_DASHES: f32 = 65_536.0;
/// Shorter than this, a piece has no direction.
const NO_LENGTH: f32 = 1e-9;
/// Sides of a tube, and of one with many points.
const SIDES: usize = 16;
const FEW_SIDES: usize = 8;
const MANY_POINTS: usize = 4096;
/// Steps in half a turn of a round end or corner of a tube.
const STEPS: usize = 8;

impl LineDesc {
    /// What of it decides the shape: a band's width doesn't, but for how many steps its round corners take.
    pub fn words(&self) -> Vec<u32> {
        let size = if self.solid { self.width.to_bits() } else { self.steps() * (self.width > 0.0) as u32 };
        let mut out = vec![self.mode, size, self.solid as u32, self.cap as u32, self.start_cap as u32, self.end_cap as u32, self.join as u32];
        out.extend([self.miter_limit, self.dash_offset].iter().chain(&self.dash).map(|v| v.to_bits()));
        out
    }

    /// Steps in half a turn, a tenth of a pixel off at most.
    fn steps(&self) -> u32 {
        let half = (self.width * 0.5).max(0.5);
        let step = 2.0 * (1.0 - (0.1 / half).min(1.0)).acos();
        // By fours, so that a line that grows is not made anew each frame.
        ((PI / step.max(1e-3)).ceil() as u32).next_multiple_of(4).min(32)
    }

    pub fn mesh(&self, of: &MeshData) -> MeshData {
        let (runs, flaw) = self.runs(of);
        let mut out = if self.solid { self.tube(&runs) } else { self.band(&runs) };
        if of.colors.is_none() {
            out.colors = None;
        }
        out.flaw = of.flaw.clone().or(flaw);
        out
    }

    fn runs(&self, of: &MeshData) -> (Vec<Run>, Option<String>) {
        let order: Vec<u32> = of.indices.clone().unwrap_or_else(|| (0..of.vertex_count()).collect());
        let stop = |i: u32| {
            let at = Vec3::from(*of.positions.get(i as usize)?);
            let color = of.colors.as_ref().and_then(|c| c.get(i as usize)).map_or(Vec3::ONE, |c| Vec3::from(*c));
            at.is_finite().then_some(Stop { at, color, along: 0.0 })
        };
        let mut lines: Vec<(Vec<Stop>, bool)> = Vec::new();
        if matches!(self.mode, 1 | 3) {
            for pair in order.chunks_exact(2) {
                let (Some(a), Some(b)) = (stop(pair[0]), stop(pair[1])) else { continue };
                match lines.last_mut() {
                    Some((line, _)) if self.mode == 3 && line.last().is_some_and(|l| l.at == a.at) => line.push(b),
                    _ => lines.push((vec![a, b], false)),
                }
            }
            if self.mode == 3 {
                for (line, closed) in &mut lines {
                    *closed = line.len() > 3 && line[0].at == line[line.len() - 1].at;
                }
            }
        } else {
            // A point that is nowhere ends the line, and the next begins another.
            let mut line = Vec::new();
            let mut whole = self.mode == 2;
            for i in order {
                match stop(i) {
                    Some(s) => line.push(s),
                    None => {
                        whole = false;
                        lines.push((std::mem::take(&mut line), false));
                    }
                }
            }
            lines.push((line, whole));
        }
        let mut out = Vec::new();
        let mut flaw = None;
        for (mut line, mut closed) in lines {
            line.dedup_by(|b, a| a.at.distance(b.at) <= NO_LENGTH);
            while closed && line.len() > 1 && line[0].at.distance(line[line.len() - 1].at) <= NO_LENGTH {
                line.pop();
            }
            if line.len() < 2 {
                continue;
            }
            closed &= line.len() > 2;
            let mut length = 0.0f64;
            for i in 1..line.len() {
                length += line[i - 1].at.distance(line[i].at) as f64;
                line[i].along = length as f32;
            }
            let total = length as f32 + if closed { line[line.len() - 1].at.distance(line[0].at) } else { 0.0 };
            let caps = [self.start_cap, self.end_cap];
            match self.pattern() {
                Some(pattern) if total / pattern.iter().sum::<f32>() * (pattern.len() / 2) as f32 <= MOST_DASHES => self.dashed(&line, closed, total, &pattern, &mut out),
                pattern => {
                    if pattern.is_some() {
                        flaw = Some("a line of more than 65,536 dashes is drawn without them".into());
                    }
                    line.iter_mut().for_each(|s| s.along /= total);
                    out.push(Run { stops: line, closed, caps });
                }
            }
        }
        (out, flaw)
    }

    /// An odd list runs twice, as in SVG.
    fn pattern(&self) -> Option<Vec<f32>> {
        let mut p: Vec<f32> = self.dash.iter().map(|d| if d.is_finite() { d.max(0.0) } else { 0.0 }).collect();
        if p.len() % 2 == 1 {
            p.extend_from_within(..);
        }
        (p.iter().sum::<f32>() > NO_LENGTH).then_some(p)
    }

    /// The pieces of a line, whose stops say how far along they are in its units, that a pattern draws.
    fn dashed(&self, line: &[Stop], closed: bool, total: f32, pattern: &[f32], out: &mut Vec<Run>) {
        let mut line = line.to_vec();
        if closed {
            line.push(Stop { along: total, ..line[0] });
        }
        let period: f32 = pattern.iter().sum();
        let offset = if self.dash_offset.is_finite() { self.dash_offset.rem_euclid(period) } else { 0.0 };
        let first = out.len();
        let mut from = 0;
        let (mut at, mut k) = (-offset as f64, 0usize);
        while at < total as f64 {
            let long = pattern[k % pattern.len()];
            let drawn = k % 2 == 0 && (long > 0.0 || self.cap != Cap::Butt);
            // A dash of no length is a dot, which still has a way it faces.
            let (a, b) = ((at as f32).max(0.0), ((at + long as f64) as f32).max(at as f32 + if long > 0.0 { 0.0 } else { period * 1e-3 }).min(total));
            if drawn && b > a {
                while from + 2 < line.len() && line[from + 1].along <= a {
                    from += 1;
                }
                let mut stops = vec![between(&line, from, a)];
                let mut i = from + 1;
                while i < line.len() - 1 && line[i].along < b {
                    if line[i].along > a {
                        stops.push(line[i]);
                    }
                    i += 1;
                }
                stops.push(between(&line, i - 1, b));
                stops.dedup_by(|b, a| a.at.distance(b.at) <= NO_LENGTH);
                if stops.len() > 1 {
                    let end = |real: bool, own: Cap| if real && !closed { own } else { self.cap };
                    out.push(Run { stops, closed: false, caps: [end(a <= 0.0, self.start_cap), end(b >= total, self.end_cap)] });
                }
            }
            at += long as f64;
            k += 1;
        }
        // Around the place where a closed line begins, one dash.
        let last = out.len();
        if closed && last > first + 1 && out[first].stops[0].along <= 0.0 && out[last - 1].stops.last().unwrap().along >= total {
            let mut end = out.pop().unwrap();
            end.stops.pop();
            end.stops.append(&mut out[first].stops);
            end.caps[1] = out[first].caps[1];
            out[first] = end;
        }
        out[first..].iter_mut().flat_map(|r| &mut r.stops).for_each(|s| s.along /= total);
    }
}

fn between(line: &[Stop], i: usize, along: f32) -> Stop {
    let (a, b) = (line[i], line[i + 1]);
    let t = ((along - a.along) / (b.along - a.along)).clamp(0.0, 1.0);
    Stop { at: a.at.lerp(b.at, t), color: a.color.lerp(b.color, t), along }
}

// ─── A tube ─────────────────────────────────────────────────────────────────

struct Tube {
    out: MeshData,
    index: Vec<u32>,
    sides: usize,
    radius: f32,
    /// Cosine and sine of each side.
    turns: [(f32, f32); SIDES],
}

impl Tube {
    /// The ways out of a piece that runs along `w`, from `u` on turned by `spin`.
    fn circle(&self, u: Vec3, w: Vec3, spin: f32) -> [Vec3; SIDES] {
        let v = w.cross(u);
        let (s, c) = spin.sin_cos();
        let (u, v) = (u * c + v * s, v * c - u * s);
        self.turns.map(|(c, s)| u * c + v * s)
    }

    /// `sides` vertices around, each where `at` says and facing where it does.
    fn ring(&mut self, stop: &Stop, at: impl Fn(usize) -> (Vec3, Vec3)) -> u32 {
        let first = self.out.positions.len() as u32;
        for k in 0..self.sides {
            let (p, n) = at(k);
            self.push(stop, p, n, k as f32 / self.sides as f32);
        }
        first
    }

    fn push(&mut self, stop: &Stop, p: Vec3, n: Vec3, v: f32) {
        self.out.positions.push(p.to_array());
        self.out.normals.push(n.to_array());
        self.out.uvs.push([stop.along, v]);
        self.out.middles.push(stop.at.extend(0.0).to_array());
        self.out.colors.as_mut().unwrap().push(stop.color.to_array());
    }

    /// The faces from one ring to the next, whose vertices come `turn` later.
    fn skin(&mut self, a: u32, b: u32, turn: usize) {
        let n = self.sides as u32;
        for k in 0..n {
            let l = (k + 1) % n;
            let (p, q) = ((k + turn as u32) % n, (l + turn as u32) % n);
            self.index.extend([a + k, a + l, b + q, a + k, b + q, b + p]);
        }
    }

    /// An end facing `way`, over the ring of points `around` it.
    fn cap(&mut self, stop: &Stop, way: Vec3, around: &[Vec3], cap: Cap, start: bool) {
        let radius = self.radius;
        let from = if cap == Cap::Square { stop.at + way * radius } else { stop.at };
        let mut last = self.ring(stop, |k| (from + around[k] * radius, if cap == Cap::Round { around[k] } else { way }));
        let skin = |t: &mut Tube, a, b| if start { t.skin(b, a, 0) } else { t.skin(a, b, 0) };
        if cap == Cap::Round {
            for step in 1..STEPS / 2 {
                let (s, c) = (step as f32 / (STEPS / 2) as f32 * PI * 0.5).sin_cos();
                let next = self.ring(stop, |k| (from + (around[k] * c + way * s) * radius, around[k] * c + way * s));
                skin(self, last, next);
                last = next;
            }
        }
        let tip = self.out.positions.len() as u32;
        self.push(stop, if cap == Cap::Round { from + way * radius } else { from }, way, 0.5);
        for k in 0..self.sides as u32 {
            let (a, b) = (last + k, last + (k + 1) % self.sides as u32);
            self.index.extend(if start { [b, a, tip] } else { [a, b, tip] });
        }
    }
}

impl LineDesc {
    fn tube(&self, runs: &[Run]) -> MeshData {
        let points: usize = runs.iter().map(|r| r.stops.len()).sum();
        let sides = if points > MANY_POINTS { FEW_SIDES } else { SIDES };
        // Seen from any side, as wide on average as it says.
        let flat = (PI / sides as f32).sin() / (PI / sides as f32);
        let turns = std::array::from_fn(|k| (k as f32 * 2.0 * PI / sides as f32).sin_cos()).map(|(s, c)| (c, s));
        let mut t = Tube { out: MeshData { colors: Some(Vec::new()), ..Default::default() }, index: Vec::new(), sides, radius: self.width * 0.5 / flat, turns };
        if !(self.width > 0.0 && self.width.is_finite()) {
            return t.out;
        }
        let vertices = points * sides;
        t.out.positions.reserve(vertices);
        t.out.normals.reserve(vertices);
        t.out.uvs.reserve(vertices);
        t.out.colors.as_mut().unwrap().reserve(vertices);
        t.out.middles.reserve(vertices);
        t.index.reserve(vertices * 6);
        for run in runs {
            self.lay(&mut t, run);
        }
        t.out.indices = Some(t.index);
        t.out
    }

    fn lay(&self, t: &mut Tube, run: &Run) {
        let s = &run.stops;
        let n = s.len();
        let pieces = if run.closed { n } else { n - 1 };
        let ways: Vec<Vec3> = (0..pieces).map(|i| (s[(i + 1) % n].at - s[i].at).normalize()).collect();
        let lengths: Vec<f32> = (0..pieces).map(|i| s[(i + 1) % n].at.distance(s[i].at)).collect();
        let radius = t.radius;
        let sides = t.sides;
        // Carried from piece to piece by the least turn between them.
        let mut u = ways[0].any_orthonormal_vector();
        let first_u = u;
        // A closed line comes back turned: it is spread over all of it.
        let mut spin = 0.0;
        if run.closed {
            let mut back = u;
            for i in 0..pieces {
                back = turn(ways[i], ways[(i + 1) % pieces]) * back;
            }
            let v = ways[0].cross(first_u);
            spin = -back.dot(v).atan2(back.dot(first_u));
        }
        let spun = |i: usize| spin * i as f32 / n as f32;

        let mut last = None;
        let mut first = 0;
        if !run.closed {
            let around = t.circle(u, ways[0], 0.0);
            t.cap(&s[0], -ways[0], &around, run.caps[0], true);
            let back = if run.caps[0] == Cap::Square { ways[0] * radius } else { Vec3::ZERO };
            last = Some(t.ring(&s[0], |k| (s[0].at - back + around[k] * radius, around[k])));
        }
        for i in if run.closed { 0..n } else { 1..n - 1 } {
            let (into, out) = ((i + pieces - 1) % pieces, i);
            let (a, b) = (ways[into], ways[out]);
            let least = turn(a, b);
            if run.closed && i == 0 {
                u = least.inverse() * first_u;
            }
            let before = t.circle(u, a, spun(i));
            u = (least * u).reject_from_normalized(b).normalize_or(b.any_orthonormal_vector());
            let half = a.angle_between(b) * 0.5;
            let axis = a.cross(b).normalize_or_zero();
            // Which way is the outside of the corner.
            let outer = axis.cross(a) * -1.0;
            let stop = s[i];
            let reach = radius * half.tan();
            let fits = reach <= lengths[into].min(lengths[out]);
            // Where the two pieces' sides meet, for one so far out.
            let met = |e: Vec3| e + a * (e.dot(outer) * half.tan());
            let flat = axis == Vec3::ZERO || half < 1e-3;
            let sharp = half > PI * 0.5 - 1e-3;
            let miter = !sharp && self.join == Join::Miter && 1.0 / half.cos() <= self.miter_limit;
            if flat && !sharp || (fits && miter) {
                let ring = t.ring(&stop, |k| (stop.at + if flat { before[k] } else { met(before[k]) } * radius, before[k]));
                match last {
                    Some(l) => t.skin(l, ring, 0),
                    None => first = ring,
                }
                last = Some(ring);
                continue;
            }
            // A step for each ring around the outside; the inside stays where the pieces meet.
            let steps = if self.join == Join::Round || sharp { ((2.0 * half / PI * STEPS as f32).ceil() as usize).max(1) } else { 1 };
            let around = if axis == Vec3::ZERO { a.any_orthonormal_vector() } else { axis };
            for j in 0..=steps {
                let by = Quat::from_axis_angle(around, 2.0 * half * j as f32 / steps as f32);
                let ring = t.ring(&stop, |k| {
                    let e = before[k];
                    let inside = e.dot(outer) < 0.0 && fits && !sharp;
                    (stop.at + if inside { met(e) } else { by * e } * radius, by * e)
                });
                match last {
                    Some(l) => t.skin(l, ring, 0),
                    None => first = ring,
                }
                last = Some(ring);
            }
            if miter {
                // The tip a corner too tight for one ring still has.
                let (from, to) = (last.unwrap() - (steps * sides) as u32, last.unwrap());
                let tip = t.ring(&stop, |k| (stop.at + if before[k].dot(outer) > 0.0 { met(before[k]) } else { before[k] } * radius, before[k]));
                t.skin(from, tip, 0);
                t.skin(tip, to, 0);
            }
        }
        if run.closed {
            t.skin(last.unwrap(), first, 0);
        } else {
            let (w, end) = (ways[pieces - 1], s[n - 1]);
            let around = t.circle(u, w, 0.0);
            let on = if run.caps[1] == Cap::Square { w * radius } else { Vec3::ZERO };
            let ring = t.ring(&end, |k| (end.at + on + around[k] * radius, around[k]));
            t.skin(last.unwrap(), ring, 0);
            t.cap(&end, w, &around, run.caps[1], false);
        }
    }
}

fn turn(a: Vec3, b: Vec3) -> Quat {
    Quat::from_rotation_arc(a, b)
}

// ─── A band ─────────────────────────────────────────────────────────────────

/// What `lines.wgsl` makes each vertex of a band from.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Band {
    /// Where, and how far along.
    pub points: Vec<[f32; 4]>,
    /// The points before, at both ends of and after each piece.
    pub pieces: Vec<[u32; 4]>,
    /// Which piece, and what of it (`role`).
    pub vertices: Vec<[u32; 2]>,
}

/// No point there.
const NONE: u32 = u32::MAX;

/// What a vertex is, as `lines.wgsl` reads it: 0 a corner of the piece, 1 the middle of a join or cap, 2 its rim. `end`: 0 or 1.
fn role(what: u32, end: u32, side: u32, cap: bool, step: u32, steps: u32, square: bool) -> u32 {
    what | end << 2 | side << 3 | (cap as u32) << 4 | (square as u32) << 5 | step << 8 | steps << 16
}

impl LineDesc {
    fn band(&self, runs: &[Run]) -> MeshData {
        let mut out = MeshData { colors: Some(Vec::new()), ..Default::default() };
        if !(self.width > 0.0) {
            return out;
        }
        let mut band = Band::default();
        let mut index = Vec::new();
        let corner = match self.join {
            Join::Miter => 2,
            Join::Round => self.steps(),
            Join::Bevel => 1,
        };
        for run in runs {
            let first = band.points.len() as u32;
            let n = run.stops.len() as u32;
            band.points.extend(run.stops.iter().map(|s| s.at.extend(s.along).to_array()));
            let at = |i: i64| match run.closed {
                true => first + i.rem_euclid(n as i64) as u32,
                false if i < 0 || i >= n as i64 => NONE,
                false => first + i as u32,
            };
            for i in 0..if run.closed { n } else { n - 1 } as i64 {
                let piece = band.pieces.len() as u32;
                let ends = [at(i), at(i + 1)];
                band.pieces.push([at(i - 1), ends[0], ends[1], at(i + 2)]);
                let mut vertex = |end: usize, role: u32| {
                    let s = &run.stops[(ends[end] - first) as usize];
                    out.positions.push(s.at.to_array());
                    out.colors.as_mut().unwrap().push(s.color.to_array());
                    band.vertices.push([piece, role]);
                    band.vertices.len() as u32 - 1
                };
                let caps = [i == 0 && !run.closed, i == n as i64 - 2 && !run.closed];
                let square = |end: usize| caps[end] && run.caps[end] == Cap::Square;
                let v = [(0, 0), (0, 1), (1, 0), (1, 1)].map(|(end, side)| vertex(end as usize, role(0, end, side, false, 0, 0, square(end as usize))));
                index.extend([v[0], v[1], v[2], v[2], v[1], v[3]]);
                let mut fan = |end: usize, cap: bool, steps: u32| {
                    let middle = vertex(end, role(1, end as u32, 0, cap, 0, steps, false));
                    for k in 0..=steps {
                        let rim = vertex(end, role(2, end as u32, 0, cap, k, steps, false));
                        if k > 0 {
                            index.extend([middle, rim - 1, rim]);
                        }
                    }
                };
                for end in 0..2 {
                    if caps[end] && run.caps[end] == Cap::Round {
                        fan(end, true, self.steps());
                    }
                }
                if !caps[1] {
                    fan(1, false, corner);
                }
            }
        }
        out.normals = vec![[0.0, 0.0, 1.0]; out.positions.len()];
        out.uvs = vec![[0.0; 2]; out.positions.len()];
        out.indices = Some(index);
        out.band = Some(Box::new(band));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec4;

    fn along(points: &[[f32; 3]]) -> MeshData {
        MeshData { positions: points.to_vec(), ..Default::default() }
    }

    const CORNER: [[f32; 3]; 3] = [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [2.0, 2.0, 0.0]];

    fn box_of(m: &MeshData) -> (Vec3, Vec3) {
        m.positions.iter().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), p| (lo.min(Vec3::from(*p)), hi.max(Vec3::from(*p))))
    }

    /// Six times what is inside it, where all its faces look out.
    fn holds(m: &MeshData) -> f32 {
        let p = |i: u32| Vec3::from(m.positions[i as usize]);
        m.indices.as_ref().unwrap().chunks_exact(3).map(|t| p(t[0]).dot(p(t[1]).cross(p(t[2])))).sum()
    }

    fn close(a: f32, b: f32, by: f32) {
        assert!((a - b).abs() <= by, "{a} is not {b}");
    }

    #[test]
    fn a_tube_is_as_wide_as_it_says_and_faces_out() {
        let line = LineDesc { solid: true, width: 0.2, ..Default::default() };
        let m = line.mesh(&along(&[[0.0, 0.0, 0.0], [3.0, 0.0, 0.0]]));
        let (lo, hi) = box_of(&m);
        close(hi.x - lo.x, 3.0, 1e-5);
        close(hi.y - lo.y, 0.2, 0.004);
        close(holds(&m) / 6.0, PI * 0.01 * 3.0, 0.002);
        for (cap, more) in [(Cap::Square, 0.2), (Cap::Round, 0.2)] {
            let m = LineDesc { start_cap: cap, end_cap: cap, ..line.clone() }.mesh(&along(&[[0.0, 0.0, 0.0], [3.0, 0.0, 0.0]]));
            let (lo, hi) = box_of(&m);
            close(hi.x - lo.x, 3.0 + more, 0.004);
            assert!(holds(&m) / 6.0 > PI * 0.01 * 3.05);
        }
    }

    #[test]
    fn a_tube_knows_its_middle() {
        let line = LineDesc { solid: true, width: 0.2, start_cap: Cap::Round, join: Join::Round, dash: vec![1.0, 0.5], ..Default::default() };
        let m = line.mesh(&along(&CORNER));
        assert_eq!(m.middles.len(), m.positions.len());
        for (p, c) in m.positions.iter().zip(&m.middles) {
            assert!(Vec3::from(*p).distance(Vec4::from(*c).truncate()) < 0.15);
        }
        assert!(LineDesc { solid: false, ..line }.mesh(&along(&CORNER)).middles.is_empty());
    }

    #[test]
    fn corners_of_a_tube_are_as_the_join_says() {
        let reach = |join| {
            let m = LineDesc { solid: true, width: 0.2, join, ..Default::default() }.mesh(&along(&CORNER));
            m.positions.iter().map(|p| p[0] - p[1]).fold(f32::MIN, f32::max)
        };
        close(reach(Join::Miter), 2.2, 0.01);
        close(reach(Join::Round), 2.0 + 0.1 * 2f32.sqrt(), 0.01);
        close(reach(Join::Bevel), 2.1, 0.01);
        // Past its limit a miter is cut off.
        let m = LineDesc { solid: true, width: 0.2, miter_limit: 1.2, ..Default::default() }.mesh(&along(&CORNER));
        close(m.positions.iter().map(|p| p[0] - p[1]).fold(f32::MIN, f32::max), 2.1, 0.01);
    }

    #[test]
    fn a_closed_tube_closes_wherever_it_goes() {
        let knot: Vec<[f32; 3]> = (0..40).map(|i| i as f32 / 40.0 * 2.0 * PI).map(|a| [a.cos() * (2.0 + (3.0 * a).cos()), a.sin() * (2.0 + (3.0 * a).cos()), (3.0 * a).sin() + (2.0 * a).cos()]).collect();
        for join in [Join::Miter, Join::Round, Join::Bevel] {
            let m = LineDesc { solid: true, width: 0.1, mode: 2, join, ..Default::default() }.mesh(&along(&knot));
            assert!(m.positions.iter().flatten().all(|v| v.is_finite()));
            // Each edge has a face on both sides.
            let mut edges = std::collections::HashMap::new();
            for t in m.indices.as_ref().unwrap().chunks_exact(3) {
                for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                    *edges.entry((a, b)).or_insert(0) += 1;
                    *edges.entry((b, a)).or_insert(0) -= 1;
                }
            }
            assert!(edges.values().all(|n| *n == 0));
            assert!(holds(&m) > 0.0);
        }
    }

    #[test]
    fn dashes_run_on_around_corners_and_start_anew_on_another_line() {
        let line = LineDesc { dash: vec![1.0, 0.5], ..Default::default() };
        let spans = |line: &LineDesc, m: &MeshData| line.runs(m).0.iter().map(|r| (r.stops[0].at.to_array(), r.stops.last().unwrap().at.to_array(), r.stops.len())).collect::<Vec<_>>();
        assert_eq!(spans(&line, &along(&CORNER)), [([0.0; 3], [1.0, 0.0, 0.0], 2), ([1.5, 0.0, 0.0], [2.0, 0.5, 0.0], 3), ([2.0, 1.0, 0.0], [2.0, 2.0, 0.0], 2)]);
        let pairs = along(&[[0.0, 0.0, 0.0], [1.2, 0.0, 0.0], [1.2, 0.0, 0.0], [2.4, 0.0, 0.0]]);
        assert_eq!(spans(&LineDesc { mode: 1, ..line.clone() }, &pairs).iter().map(|s| s.0[0]).collect::<Vec<_>>(), [0.0, 1.2]);
        assert_eq!(spans(&LineDesc { mode: 3, ..line.clone() }, &pairs).iter().map(|s| s.0[0]).collect::<Vec<_>>(), [0.0, 1.5]);
        // Moved on, and back.
        assert_eq!(spans(&LineDesc { dash_offset: 1.0, ..line.clone() }, &along(&CORNER))[0].0, [0.5, 0.0, 0.0]);
        assert_eq!(spans(&LineDesc { dash_offset: -0.25, ..line.clone() }, &along(&CORNER))[0].0, [0.25, 0.0, 0.0]);
        // A square of 8 around, whose last dash goes on into its first.
        let square = along(&[[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [2.0, 2.0, 0.0], [0.0, 2.0, 0.0]]);
        let around = LineDesc { mode: 2, dash: vec![1.0, 1.0], dash_offset: 0.5, ..line.clone() };
        assert_eq!(spans(&around, &square)[0], ([0.0, 0.5, 0.0], [0.5, 0.0, 0.0], 3));
        assert_eq!(spans(&around, &square).len(), 4);
        // Dots, where there is an end to see.
        let dots = LineDesc { dash: vec![0.0, 1.0], ..line };
        assert_eq!((spans(&dots, &along(&CORNER)).len(), spans(&LineDesc { cap: Cap::Round, ..dots.clone() }, &along(&CORNER)).len()), (0, 4));
    }

    #[test]
    fn a_line_with_nothing_to_draw_draws_nothing() {
        let line = LineDesc { solid: true, width: 0.1, ..Default::default() };
        for points in [&[][..], &[[1.0; 3]], &[[1.0; 3], [1.0; 3]], &[[f32::NAN, 0.0, 0.0], [1.0; 3]]] {
            assert_eq!(line.mesh(&along(points)).positions.len(), 0);
            assert_eq!(LineDesc { solid: false, ..line.clone() }.mesh(&along(points)).positions.len(), 0);
        }
        let dashes = LineDesc { dash: vec![1e-6, 1e-6], ..line };
        let m = dashes.mesh(&along(&CORNER));
        assert!(m.flaw.is_some() && !m.positions.is_empty());
    }

    #[test]
    fn a_band_is_made_anew_for_its_shape_and_not_for_its_width() {
        let line = LineDesc { width: 2.0, ..Default::default() };
        assert_eq!(line.words(), LineDesc { width: 2.1, ..line.clone() }.words());
        assert_ne!(line.words(), LineDesc { width: 200.0, ..line.clone() }.words());
        let m = line.mesh(&along(&CORNER));
        let band = m.band.unwrap();
        assert_eq!(band.pieces, [[NONE, 0, 1, 2], [0, 1, 2, NONE]]);
        assert_eq!((band.vertices.len(), m.positions.len()), (4 + 4 + 4, 12));
    }
}
