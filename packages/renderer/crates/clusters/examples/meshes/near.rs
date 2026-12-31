//! How far a point is from a surface, for checking what the builder says.
#![allow(dead_code)]

type D3 = [f64; 3];
fn sub(a: D3, b: D3) -> D3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: D3, b: D3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub struct Surface {
    tris: Vec<[D3; 3]>,
    lo: D3,
    cell: f64,
    n: [usize; 3],
    start: Vec<u32>,
    list: Vec<u32>,
}

impl Surface {
    pub fn new(points: &[[f32; 3]], tris: impl Iterator<Item = [u32; 3]>) -> Surface {
        let tris: Vec<[D3; 3]> = tris.map(|t| t.map(|v| points[v as usize].map(|v| v as f64))).collect();
        let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
        tris.iter().flatten().for_each(|p| (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]))));
        let wide = [0, 1, 2].map(|k| hi[k] - lo[k] + 1e-9);
        let area = wide[0] * wide[1] + wide[1] * wide[2] + wide[2] * wide[0];
        let mut cell = (area / tris.len() as f64 * 2.0).sqrt();
        while wide.iter().map(|w| (w / cell).ceil()).product::<f64>() > 2e7 {
            cell *= 1.3;
        }
        let n = wide.map(|w| (w / cell).ceil() as usize);
        let mut s = Surface { tris, lo, cell, n, start: vec![0; n[0] * n[1] * n[2] + 1], list: Vec::new() };
        let mut start = std::mem::take(&mut s.start);
        (0..s.tris.len()).for_each(|t| s.cells(t, &mut |c| start[c + 1] += 1));
        (1..start.len()).for_each(|i| start[i] += start[i - 1]);
        let mut list = vec![0; *start.last().unwrap() as usize];
        let mut at = start.clone();
        (0..s.tris.len()).for_each(|t| s.cells(t, &mut |c| (list[at[c] as usize], at[c]) = (t as u32, at[c] + 1)));
        (s.start, s.list) = (start, list);
        s
    }

    fn cells(&self, t: usize, with: &mut dyn FnMut(usize)) {
        let t = &self.tris[t];
        let at = |v: f64, k: usize| (((v - self.lo[k]) / self.cell).max(0.0) as usize).min(self.n[k] - 1);
        let lo = [0, 1, 2].map(|k| at(t[0][k].min(t[1][k]).min(t[2][k]), k));
        let hi = [0, 1, 2].map(|k| at(t[0][k].max(t[1][k]).max(t[2][k]), k));
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    with((z * self.n[1] + y) * self.n[0] + x);
                }
            }
        }
    }

    pub fn far(&self, p: [f32; 3]) -> f64 {
        let p = p.map(|v| v as f64);
        let at = [0, 1, 2].map(|k| ((p[k] - self.lo[k]) / self.cell).floor() as i64);
        let mut best = f64::MAX;
        for r in 0..1i64 << 20 {
            for z in (at[2] - r).max(0)..=(at[2] + r).min(self.n[2] as i64 - 1) {
                for y in (at[1] - r).max(0)..=(at[1] + r).min(self.n[1] as i64 - 1) {
                    let rim = (z - at[2]).abs() == r || (y - at[1]).abs() == r;
                    let mut x = at[0] - r;
                    while x <= at[0] + r {
                        if x >= 0 && x < self.n[0] as i64 {
                            let c = (z as usize * self.n[1] + y as usize) * self.n[0] + x as usize;
                            for t in &self.list[self.start[c] as usize..self.start[c + 1] as usize] {
                                best = best.min(from_triangle(p, self.tris[*t as usize]));
                            }
                        }
                        x += if rim || r == 0 { 1 } else { 2 * r };
                    }
                }
            }
            if best.sqrt() <= r as f64 * self.cell || r as usize > self.n[0] + self.n[1] + self.n[2] {
                break;
            }
        }
        best.sqrt()
    }
}

fn from_triangle(p: D3, [a, b, c]: [D3; 3]) -> f64 {
    let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
    let (d00, d01, d11, d20, d21) = (dot(ab, ab), dot(ab, ac), dot(ac, ac), dot(ap, ab), dot(ap, ac));
    let all = d00 * d11 - d01 * d01;
    let (v, w) = (d11 * d20 - d01 * d21, d00 * d21 - d01 * d20);
    if v >= 0.0 && w >= 0.0 && v + w <= all && all > 0.0 {
        let d = sub(ap, [0, 1, 2].map(|k| (ab[k] * v + ac[k] * w) / all));
        return dot(d, d);
    }
    let edge = |ab: D3, ap: D3| {
        let t = (dot(ap, ab) / dot(ab, ab).max(1e-300)).clamp(0.0, 1.0);
        let d = sub(ap, ab.map(|v| v * t));
        dot(d, d)
    };
    edge(ab, ap).min(edge(ac, ap)).min(edge(sub(c, b), sub(p, b)))
}
