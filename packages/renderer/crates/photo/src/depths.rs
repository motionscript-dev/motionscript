/// What one alike-ness of 1 counts in the costs.
pub const SCALE: f32 = 2000.0;
/// What a square off its pixel costs more.
const SHIFTED: u16 = 40;

pub struct Search<'a> {
    pub width: usize,
    pub height: usize,
    /// Pixels with something to find.
    pub used: usize,
    pub count: usize,
    pub radius: usize,
    /// Of the other photos, how many count, the ones most alike at each depth: something stands before the rest. 0 for all.
    pub best: usize,
    /// Steps by which a wrong depth has to look less alike to say anything: along an edge in the way the camera moved every depth looks the same. 0 for not to ask.
    pub apart: usize,
    /// Pixels by which the compared square may lie off its pixel, whichever place is most alike: beside an edge it then keeps to the pixel's own side (shiftable windows, Bobick and Intille 1999). 0 for not at all.
    pub shift: usize,
    pub small: u16,
    pub large: u16,
    pub first: f32,
    pub step: f32,
    pub jump: f32,
    /// Which used pixel each of the picture is, or -1.
    pub place: &'a [i32],
    pub own: &'a [f32],
    /// How light the photo is: a change of depth is cheaper where that changes too.
    pub light: &'a [f32],
    /// By used pixel.
    pub base: &'a [f32],
    pub from: &'a [f32],
    pub to: &'a [f32],
}

pub struct Other<'a> {
    pub width: usize,
    pub height: usize,
    pub picture: &'a [f32],
    pub weight: &'a [f32],
    /// Three numbers for each used pixel, then three for all: at a depth `d` it is seen at `(a0 d + b0, a1 d + b1) / (a2 d + b2)`.
    pub line: &'a [f32],
}

type Four = [f32; 4];

#[inline(always)]
fn add(a: &mut Four, b: &Four) {
    for k in 0..4 {
        a[k] += b[k];
    }
}

#[inline(always)]
fn less(a: &mut Four, b: &Four) {
    for k in 0..4 {
        a[k] -= b[k];
    }
}

/// Sums over a square around each pixel, row by row: `fill` writes a row, `take` gets the sums of one.
struct Squares {
    width: usize,
    radius: usize,
    rows: Vec<Four>,
    column: Vec<Four>,
    line: Vec<Four>,
}

impl Squares {
    fn new(width: usize, radius: usize) -> Self {
        let deep = 2 * radius + 1;
        Self { width, radius, rows: vec![[0.0; 4]; width * deep], column: vec![[0.0; 4]; width], line: vec![[0.0; 4]; width + deep] }
    }

    fn run(&mut self, height: usize, mut fill: impl FnMut(usize, &mut [Four]), mut take: impl FnMut(usize, &[Four])) {
        let (w, r, deep) = (self.width, self.radius, 2 * self.radius + 1);
        self.rows.fill([0.0; 4]);
        self.column.fill([0.0; 4]);
        for y in 0..height + r {
            let row = &mut self.rows[(y % deep) * w..][..w];
            for (c, old) in self.column.iter_mut().zip(row.iter()) {
                less(c, old);
            }
            if y < height {
                // `line` starts `r + 1` before the row and ends `r` after it.
                self.line.fill([0.0; 4]);
                fill(y, &mut self.line[r + 1..r + 1 + w]);
                let mut sum = [0.0; 4];
                for x in 0..r {
                    add(&mut sum, &self.line[r + 1 + x]);
                }
                for (x, out) in row.iter_mut().enumerate() {
                    if x + r < w {
                        add(&mut sum, &self.line[x + 2 * r + 1]);
                    }
                    less(&mut sum, &self.line[x]);
                    *out = sum;
                }
                for (c, new) in self.column.iter_mut().zip(row.iter()) {
                    add(c, new);
                }
            } else {
                row.fill([0.0; 4]);
            }
            if y >= r {
                take(y - r, &self.column);
            }
        }
    }
}

pub fn find(s: &Search, others: &[Other], depth: &mut [f32], sure: &mut [f32]) {
    let (w, h, used, count) = (s.width, s.height, s.used, s.count);
    let mut squares = Squares::new(w, s.radius);
    // How many pixels a square has, their mean and 1 over how much they vary.
    let mut own = vec![[0.0f32; 4]; w * h];
    squares.run(
        h,
        |y, row| {
            for (x, out) in row.iter_mut().enumerate() {
                if s.place[y * w + x] >= 0 {
                    let v = s.own[y * w + x];
                    *out = [1.0, v, v * v, 0.0];
                }
            }
        },
        |y, sums| {
            for (x, q) in sums.iter().enumerate() {
                if s.place[y * w + x] >= 0 && q[0] >= 3.5 {
                    let mean = q[1] / q[0];
                    own[y * w + x] = [1.0 / q[0], mean, 1.0 / ((q[2] / q[0] - mean * mean).max(0.0) + 12.0), 1.0];
                }
            }
        },
    );
    let mut cost = vec![SCALE as u16; used * count];
    let (mut sum, mut share) = (vec![0.0f32; used], vec![0.0f32; used]);
    let picks = if s.best == 0 || s.best >= others.len() { 0 } else { s.best };
    let mut top = vec![-2.0f32; used * picks];
    let mut slice = vec![0u16; if s.shift > 0 { used } else { 0 }];
    // The pixels around each one that lie on the same surface.
    let mut beside: Vec<[u32; 8]> = Vec::new();
    if s.shift > 0 {
        beside.resize(used, [0; 8]);
        for y in 0..h {
            for x in 0..w {
                let u = s.place[y * w + x];
                if u < 0 {
                    continue;
                }
                let mut k = 0;
                for j in [-1isize, 0, 1] {
                    for i in [-1isize, 0, 1] {
                        if i == 0 && j == 0 {
                            continue;
                        }
                        let (a, b) = (x as isize + i * s.shift as isize, y as isize + j * s.shift as isize);
                        let mut near = u;
                        if a >= 0 && b >= 0 && a < w as isize && b < h as isize {
                            let q = s.place[b as usize * w + a as usize];
                            if q >= 0 && (s.base[q as usize] - s.base[u as usize]).abs() <= s.jump {
                                near = q;
                            }
                        }
                        beside[u as usize][k] = near as u32;
                        k += 1;
                    }
                }
            }
        }
    }
    for k in 0..count {
        let by = (s.first + k as f32) * s.step;
        sum.fill(0.0);
        share.fill(0.0);
        top.fill(-2.0);
        for o in others {
            let tail = &o.line[used * 3..];
            let (wide, high) = ((o.width - 1) as f32, (o.height - 1) as f32);
            squares.run(
                h,
                |y, row| {
                    for (x, out) in row.iter_mut().enumerate() {
                        let u = s.place[y * w + x];
                        if u < 0 {
                            continue;
                        }
                        let u = u as usize;
                        let (d, a) = (s.base[u] + by, &o.line[u * 3..u * 3 + 3]);
                        let z = 1.0 / (a[2] * d + tail[2]);
                        let (px, py) = ((a[0] * d + tail[0]) * z - 0.5, (a[1] * d + tail[1]) * z - 0.5);
                        if !(px >= 0.0 && py >= 0.0 && px < wide && py < high) {
                            continue;
                        }
                        let (i, j) = (px as usize, py as usize);
                        let (p, q, at) = (px - i as f32, py - j as f32, j * o.width + i);
                        let (Some(a), Some(b)) = (o.picture.get(at..at + 2), o.picture.get(at + o.width..at + o.width + 2)) else { continue };
                        let v = (a[0] * (1.0 - p) + a[1] * p) * (1.0 - q) + (b[0] * (1.0 - p) + b[1] * p) * q;
                        *out = [v, v * s.own[y * w + x], v * v, 0.0];
                    }
                },
                |y, sums| {
                    for (x, q) in sums.iter().enumerate() {
                        let u = s.place[y * w + x];
                        let m = own[y * w + x];
                        if u < 0 || m[3] == 0.0 {
                            continue;
                        }
                        let u = u as usize;
                        let c = o.weight[u];
                        let mean = q[0] * m[0];
                        let spread = (q[2] * m[0] - mean * mean).max(0.0) + 12.0;
                        let alike = (q[1] * m[0] - m[1] * mean) * (m[2] / spread).sqrt();
                        if picks > 0 {
                            // A photo from further round has to be a little more alike.
                            let mut v = if c > 0.0 { alike - 0.15 * (1.0 - c) } else { -2.0 };
                            for t in &mut top[u * picks..][..picks] {
                                if v > *t {
                                    std::mem::swap(t, &mut v);
                                }
                            }
                            continue;
                        }
                        sum[u] += c * alike;
                        share[u] += c;
                    }
                },
            );
        }
        for u in 0..used {
            for t in top[u * picks..][..picks].iter().filter(|t| **t > -1.5) {
                sum[u] += t;
                share[u] += 1.0;
            }
            if share[u] > 0.0 {
                let d = s.base[u] + by;
                cost[u * count + k] = if d < s.from[u] || d > s.to[u] { 2.0 * SCALE } else { (1.0 - sum[u] / share[u]).clamp(0.0, 2.0) * SCALE } as u16;
            }
        }
        if s.shift > 0 {
            for u in 0..used {
                slice[u] = cost[u * count + k];
            }
            for u in 0..used {
                cost[u * count + k] = beside[u].iter().fold(slice[u], |m, q| m.min(slice[*q as usize].saturating_add(SHIFTED)));
            }
        }
    }
    let total = agree(s, &cost);
    for u in 0..used {
        let (t, c) = (&total[u * count..][..count], &cost[u * count..][..count]);
        let best = (1..count).fold(0, |b, k| if t[k] < t[b] { k } else { b });
        let edge = best == 0 || best == count - 1;
        let part = if edge {
            0.0
        } else {
            let (p, q, r) = (t[best - 1] as f32, t[best] as f32, t[best + 1] as f32);
            (0.5 * (p - r) / (p - 2.0 * q + r).max(1.0)).clamp(-1.0, 1.0)
        };
        depth[u] = s.base[u] + (s.first + best as f32 + part) * s.step;
        let clear = if s.apart == 0 {
            1.0
        } else {
            let worse = c[best.saturating_sub(s.apart)].min(c[(best + s.apart).min(count - 1)]) as f32 - c[best] as f32;
            (worse / (0.05 * SCALE)).clamp(0.0, 1.0)
        };
        sure[u] = if edge { 0.0 } else { (1.0 - c[best] as f32 / SCALE).max(0.0) * clear };
    }
}

/// What it costs to come to each pixel at each depth, from eight ways added up (semi-global matching, Hirschmüller 2005).
fn agree(s: &Search, cost: &[u16]) -> Vec<u16> {
    let (w, h, n) = (s.width, s.height, s.count);
    // A number more on either side of each pixel's, larger than any cost.
    const FAR: u16 = 30_000;
    let wide = n + 2;
    let mut total = vec![0u16; cost.len()];
    let mut above = vec![FAR; 3 * w * wide];
    let mut here = above.clone();
    let mut lows = vec![0u16; 3 * w];
    let mut next = lows.clone();
    let mut beside = vec![FAR; wide];
    let mut spare = beside.clone();
    let mut low = 0u16;
    let base = |u: i32| s.base[u as usize];
    for down in [true, false] {
        for r in 0..h {
            let y = if down { r } else { h - 1 - r };
            for t in 0..w {
                let x = if down { t } else { w - 1 - t };
                let u = s.place[y * w + x];
                if u < 0 {
                    continue;
                }
                let at = u as usize * n;
                let (c, sum) = (&cost[at..at + n], &mut total[at..at + n]);
                let from = |x: isize, y: isize| {
                    if x < 0 || y < 0 || x >= w as isize || y >= h as isize {
                        return false;
                    }
                    let p = s.place[y as usize * w + x as usize];
                    p >= 0 && (base(p) - base(u)).abs() <= s.jump
                };
                let way: isize = if down { 1 } else { -1 };
                let (xi, yi) = (x as isize, y as isize);
                let light = s.light[y * w + x];
                let large = |x: isize, y: isize| {
                    let change = (s.light[y as usize * w + x as usize] - light).abs();
                    s.small + ((s.large - s.small) as f32 / (1.0 + change * change / 64.0)).max(0.15 * s.large as f32) as u16
                };
                let side = from(xi - way, yi);
                low = come(c, side.then_some((&beside[..], low)), &mut spare, sum, s.small, if side { large(xi - way, yi) } else { 0 });
                std::mem::swap(&mut beside, &mut spare);
                for k in 0..3usize {
                    let px = xi - (k as isize - 1);
                    let up = from(px, yi - way);
                    let last = up.then(|| { let i = 3 * px as usize + k; (&above[i * wide..][..wide], lows[i]) });
                    let i = 3 * x + k;
                    next[i] = come(c, last, &mut here[i * wide..][..wide], sum, s.small, if up { large(px, yi - way) } else { 0 });
                }
            }
            std::mem::swap(&mut above, &mut here);
            std::mem::swap(&mut lows, &mut next);
        }
    }
    total
}

#[inline(always)]
fn come(cost: &[u16], last: Option<(&[u16], u16)>, into: &mut [u16], total: &mut [u16], small: u16, large: u16) -> u16 {
    let n = cost.len();
    let (into, total) = (&mut into[1..n + 1], &mut total[..n]);
    let mut least = u16::MAX;
    match last {
        None => {
            for k in 0..n {
                into[k] = cost[k];
                total[k] = total[k].wrapping_add(cost[k]);
                least = least.min(cost[k]);
            }
        }
        Some((last, low)) => {
            let far = low + large;
            let (a, b, c) = (&last[..n], &last[1..n + 1], &last[2..n + 2]);
            for k in 0..n {
                let v = cost[k] + b[k].min(a[k].min(c[k]) + small).min(far) - low;
                into[k] = v;
                total[k] = total[k].wrapping_add(v);
                least = least.min(v);
            }
        }
    }
    least
}
