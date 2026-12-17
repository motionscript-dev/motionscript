//! Ribbons: a stroke's spine as the point records the ribbon shader
//! (`shaders/ribbon.part.txt`) draws quads between. Neighbouring quads share
//! their point, and so their cross edge, exactly. At a corner the spine splits
//! into legs that run past it and overlap, which fills its outside; an open
//! end runs on by its cap and by how far the brush reaches past the stroke.

/// One sample of a spine: x y, unit tangent, reach left and right, arc length
/// from the contour's start, and pressure (0–1) plus twice the stylus's tilt in
/// 255ths, `-1 -` that where the spine turns sharply, repeating the point
/// before it facing the new way.
pub type Point = [f32; 8];

#[derive(Clone, Debug, PartialEq)]
pub struct Spine {
    pub points: Vec<Point>,
    /// The whole of a closed contour.
    pub closed: bool,
    /// Arc length of the whole contour this is a stretch of.
    pub length: f32,
}

/// A `Kind::Ribbon` node.
#[derive(Clone, Debug)]
pub struct Ribbon {
    /// The brush program, as a paint (`scene::PAINT_BRUSH`).
    pub brush: u32,
    /// 0 butt, 1 round, 2 square.
    pub cap: u8,
    /// How far past the stroke's width the brush draws, px.
    pub reach: f32,
    /// Prints are laid per stretch of spine (`BRUSH_PRINTS`), each reaching all round it.
    pub prints: bool,
    pub spines: Vec<Spine>,
    /// Of the points and everything else that shapes the geometry, per spine.
    pub hashes: Vec<u64>,
    /// Records per spine.
    pub counts: Vec<u32>,
    pub bounds: [f32; 4],
}

/// Flags of a point record, carried over its pressure.
pub const BREAK: u32 = 1;
pub const START: u32 = 2;
pub const END: u32 = 4;
pub const CAPPED: u32 = 8;

/// The records of one spine: two vec4 per point, `x y tx ty` and
/// `left right d packed`, `packed` the bits of a float in [1, 2) (see `pack`).
pub fn records(s: &Spine, cap: u8, reach: f32, prints: bool) -> Vec<[f32; 4]> {
    let mut out: Vec<[f32; 4]> = Vec::with_capacity(s.points.len() * 2 + 8);
    let mut push = |p: &Point, flags: u32, along: f32| {
        out.push([p[0] + p[2] * along, p[1] + p[3] * along, p[2], p[3]]);
        out.push([p[4], p[5], p[6] + along, pack(flags, pressure(p), tilt(p))]);
    };
    if prints {
        for (i, p) in s.points.iter().enumerate() {
            push(p, if i == 0 || is_corner(p) { BREAK } else { 0 }, 0.0);
        }
        return out;
    }
    let n = s.points.len();
    let mut points = s.points.clone();
    // One point, so a smooth closed contour's seam is a shared edge like any other.
    if s.closed && n > 2 && joins(&points[n - 1], &points[0]) {
        let d = points[n - 1][6];
        points[n - 1] = points[0];
        points[n - 1][6] = d;
    }
    let seam = s.closed.then(|| run_on(&points[n - 1], &points[0], reach));
    let starts: Vec<usize> = (0..n).filter(|&i| i == 0 || is_corner(&points[i])).collect();
    for (k, &i) in starts.iter().enumerate() {
        let last = starts.get(k + 1).copied().unwrap_or(n) - 1;
        let (first, end) = (points[i], points[last]);
        let cap_run = |p: &Point| reach + if cap == 0 { 0.0 } else { p[4].max(p[5]) };
        let (before, opens) = match (i, seam) {
            (0, Some(run)) => (run, 0),
            (0, None) => (cap_run(&first), CAPPED),
            _ => (run_on(&points[i - 1], &first, reach), 0),
        };
        let (after, closes) = match (last + 1 == n, seam) {
            (true, Some(run)) => (run, 0),
            (true, None) => (cap_run(&end), CAPPED),
            _ => (run_on(&end, &points[last + 1], reach), 0),
        };
        let smooth = s.closed && starts.len() == 1 && before == 0.0;
        if smooth {
            push(&first, BREAK, 0.0);
        } else if before > 0.0 {
            push(&first, BREAK | START | opens, -before);
            push(&first, 0, 0.0);
        } else {
            push(&first, BREAK | START | opens, 0.0);
        }
        for p in points.get(i + 1..last).unwrap_or(&[]) {
            push(p, 0, 0.0);
        }
        if last > i {
            if smooth {
                push(&end, 0, 0.0);
            } else if after > 0.0 {
                push(&end, 0, 0.0);
                push(&end, END | closes, after);
            } else {
                push(&end, END | closes, 0.0);
            }
        }
    }
    out
}

/// Where a spine's records can draw, local px.
pub fn bounds(records: &[[f32; 4]], reach: f32) -> [f32; 4] {
    let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for r in records.chunks_exact(2) {
        let side = r[1][0].max(r[1][1]) + reach;
        b = [b[0].min(r[0][0] - side), b[1].min(r[0][1] - side), b[2].max(r[0][0] + side), b[3].max(r[0][1] + side)];
    }
    b
}

fn is_corner(p: &Point) -> bool {
    p[7] < 0.0
}

fn carried(p: &Point) -> f32 {
    if is_corner(p) { -1.0 - p[7] } else { p[7] }
}

fn pressure(p: &Point) -> f32 {
    let c = carried(p);
    (c - 2.0 * (c * 0.5).floor()).clamp(0.0, 1.0)
}

fn tilt(p: &Point) -> f32 {
    ((carried(p) * 0.5).floor() / 255.0).clamp(0.0, 1.0)
}

/// Flags (4 bits), tilt (8) and pressure (11) in the mantissa of a float in [1, 2), which is never a NaN or a
/// denormal a GPU might flush; the ribbon shader reads them back with `bitcast`.
pub fn pack(flags: u32, pressure: f32, tilt: f32) -> f32 {
    let p = (pressure.clamp(0.0, 1.0) * 2047.0).round() as u32;
    let t = (tilt.clamp(0.0, 1.0) * 255.0).round() as u32;
    f32::from_bits(0x3F80_0000 | (flags & 15) << 19 | t << 11 | p)
}

/// Whether `b` carries on where `a` ends, without a corner.
fn joins(a: &Point, b: &Point) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-2 && a[2] * b[2] + a[3] * b[3] > 0.98
}

/// How far legs meeting at a corner from `a`'s direction to `b`'s run past it: to the point of the corner, or the
/// ribbon's own half width where that is further.
fn run_on(a: &Point, b: &Point, reach: f32) -> f32 {
    if joins(a, b) {
        return 0.0;
    }
    let side = a[4].max(a[5]).max(b[4]).max(b[5]) + reach;
    let cos = (a[2] * b[2] + a[3] * b[3]).clamp(-1.0, 1.0);
    // tan(half the turn).
    let half = ((1.0 - cos) / (1.0 + cos).max(1e-4)).sqrt();
    side * half.min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(x: f32, y: f32, t: [f32; 2], d: f32) -> Point {
        [x, y, t[0], t[1], 5.0, 5.0, d, 1.0]
    }

    #[test]
    fn a_point_carries_its_pressure_and_tilt_through_a_corner() {
        let carried = 0.25 + 2.0 * 128.0;
        for p in [[0.0, 0.0, 1.0, 0.0, 5.0, 5.0, 0.0, carried], [0.0, 0.0, 1.0, 0.0, 5.0, 5.0, 0.0, -1.0 - carried]] {
            assert_eq!(pressure(&p), 0.25);
            assert!((tilt(&p) - 128.0 / 255.0).abs() < 1e-6);
        }
        let packed = pack(END | CAPPED, 0.25, 128.0 / 255.0);
        assert!((1.0..2.0).contains(&packed));
        let bits = packed.to_bits();
        assert_eq!((bits >> 19) & 15, END | CAPPED);
        assert_eq!((bits >> 11) & 255, 128);
        assert_eq!(bits & 2047, 512);
    }

    fn flags(r: &[[f32; 4]]) -> Vec<u32> {
        r.chunks_exact(2).map(|p| (p[1][3].to_bits() >> 19) & 15).collect()
    }

    fn line() -> Spine {
        Spine { points: vec![point(0.0, 0.0, [1.0, 0.0], 0.0), point(10.0, 0.0, [1.0, 0.0], 10.0), point(20.0, 0.0, [1.0, 0.0], 20.0)], closed: false, length: 20.0 }
    }

    #[test]
    fn neighbouring_quads_share_their_points() {
        let r = records(&line(), 0, 0.0, false);
        assert_eq!(flags(&r), vec![BREAK | START | CAPPED, 0, END | CAPPED]);
        assert_eq!(r[2], [10.0, 0.0, 1.0, 0.0]);
    }

    #[test]
    fn open_ends_run_on_by_the_cap_and_the_reach() {
        let r = records(&line(), 1, 3.0, false);
        // Half the width and the reach, the arc length running on with it.
        assert_eq!((r[0][0], r[1][2]), (-8.0, -8.0));
        let end = r.len() - 2;
        assert_eq!((r[end][0], r[end + 1][2]), (28.0, 28.0));
        assert_eq!(bounds(&r, 3.0), [-16.0, -8.0, 36.0, 8.0]);
        // Prints reach past the ends by themselves.
        let p = records(&line(), 1, 3.0, true);
        assert_eq!(flags(&p), vec![BREAK, 0, 0]);
    }

    #[test]
    fn a_corner_splits_into_legs_that_run_to_its_point() {
        let mut s = line();
        s.points.push(point(20.0, 0.0, [0.0, 1.0], 20.0));
        s.points[3][7] = -2.0;
        s.points.push(point(20.0, 20.0, [0.0, 1.0], 40.0));
        let r = records(&s, 0, 0.0, false);
        let f = flags(&r);
        assert_eq!(f, vec![BREAK | START | CAPPED, 0, 0, END, BREAK | START, 0, END | CAPPED]);
        // A right angle: both legs run on by half the width.
        assert!((r[6][0] - 25.0).abs() < 1e-3, "{:?}", r[6]);
        assert!((r[8][1] + 5.0).abs() < 1e-3, "{:?}", r[8]);
        // The corner keeps its own pressure.
        assert_eq!(r[9][3], pack(BREAK | START, 1.0, 0.0));
        // Doubled back, no leg runs on further than half its width.
        let mut back = line();
        back.points.push([20.0, 0.0, -1.0, 0.0, 5.0, 5.0, 20.0, -2.0]);
        back.points.push(point(0.0, 0.0, [-1.0, 0.0], 40.0));
        assert!((records(&back, 0, 0.0, false)[6][0] - 25.0).abs() < 1e-3);
    }

    #[test]
    fn a_smooth_closed_contour_has_no_ends() {
        let n = 32;
        let points = (0..=n)
            .map(|i| {
                let a = i as f32 / n as f32 * std::f32::consts::TAU;
                point(a.cos() * 50.0, a.sin() * 50.0, [-a.sin(), a.cos()], a * 50.0)
            })
            .collect();
        let s = Spine { points, closed: true, length: std::f32::consts::TAU * 50.0 };
        let r = records(&s, 1, 4.0, false);
        assert_eq!(flags(&r), std::iter::once(BREAK).chain(std::iter::repeat_n(0, n)).collect::<Vec<_>>());
        // The seam is one edge: the same point to the bit.
        assert_eq!(r[0], r[r.len() - 2]);
    }

    #[test]
    fn a_closed_contour_that_starts_on_a_corner_overlaps_there() {
        let mut s = line();
        s.closed = true;
        s.points[2] = point(0.0, 0.0, [0.0, 1.0], 20.0);
        let f = flags(&records(&s, 0, 0.0, false));
        assert_eq!((f[0], *f.last().unwrap()), (BREAK | START, END));
    }
}
