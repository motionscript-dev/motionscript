pub fn ease(values: &mut [[f32; 4]], start: &[u32], list: &[u32], share: f32, times: usize) {
    let mut from = values.to_vec();
    let to = values;
    for _ in 0..times {
        for (i, out) in to.iter_mut().enumerate() {
            let near = &list[start[i] as usize..start[i + 1] as usize];
            let mut sum = [0.0f32; 4];
            for &k in near {
                let v = &from[k as usize];
                for c in 0..4 {
                    sum[c] += v[c];
                }
            }
            let (a, b) = if near.is_empty() { (1.0, 0.0) } else { (1.0 - share, share / near.len() as f32) };
            for c in 0..4 {
                out[c] = a * from[i][c] + b * sum[c];
            }
        }
        from.copy_from_slice(to);
    }
}

/// `(weight + bend + stiff LᵀL) x = right`, where L takes from each vertex the mean of its neighbours: how far to move
/// each so that it comes near where it is pulled and the moves of neighbours go together.
pub struct Moves<'a> {
    pub start: &'a [u32],
    pub list: &'a [u32],
    pub weight: &'a [f64],
    pub right: &'a [f64],
    pub index: &'a [u32],
    /// By triangle, what its corners' moves cost: aa, ab, ac, bb, bc, cc.
    pub bend: &'a [[f32; 6]],
    pub stiff: f64,
}

impl Moves<'_> {
    fn apply(&self, x: &[f64], l: &mut [f64], out: &mut [f64]) {
        let mean = |v: &[f64], i: usize| {
            let near = &self.list[self.start[i] as usize..self.start[i + 1] as usize];
            (near.iter().map(|&k| v[k as usize]).sum::<f64>(), near.len().max(1) as f64)
        };
        for (i, l) in l.iter_mut().enumerate() {
            let (sum, count) = mean(x, i);
            // Already over the count, which is what its transpose adds up.
            *l = (x[i] - sum / count) / count;
        }
        for (i, o) in out.iter_mut().enumerate() {
            let (sum, count) = mean(l, i);
            *o = self.weight[i] * x[i] + self.stiff * (l[i] * count - sum);
        }
        for (t, q) in self.index.chunks_exact(3).zip(self.bend) {
            let [i, j, k] = [t[0] as usize, t[1] as usize, t[2] as usize];
            let (a, b, c) = (x[i], x[j], x[k]);
            let q = q.map(f64::from);
            out[i] += q[0] * a + q[1] * b + q[2] * c;
            out[j] += q[1] * a + q[3] * b + q[4] * c;
            out[k] += q[2] * a + q[4] * b + q[5] * c;
        }
    }
}

/// By conjugate gradients from `x`, at most `times` rounds.
pub fn solve(m: &Moves, x: &mut [f64], times: usize) {
    let n = x.len();
    let mut d: Vec<f64> = m.weight.iter().map(|w| w + 1.3 * m.stiff).collect();
    for (t, q) in m.index.chunks_exact(3).zip(m.bend) {
        d[t[0] as usize] += q[0] as f64;
        d[t[1] as usize] += q[3] as f64;
        d[t[2] as usize] += q[5] as f64;
    }
    d.iter_mut().for_each(|d| *d = 1.0 / *d);
    let (mut l, mut q) = (vec![0.0; n], vec![0.0; n]);
    m.apply(x, &mut l, &mut q);
    let mut r: Vec<f64> = m.right.iter().zip(&q).map(|(b, q)| b - q).collect();
    let mut p: Vec<f64> = r.iter().zip(&d).map(|(r, d)| r * d).collect();
    let mut rz: f64 = r.iter().zip(&p).map(|(r, p)| r * p).sum();
    let first = rz;
    for _ in 0..times {
        if rz <= first * 1e-7 || rz == 0.0 {
            break;
        }
        m.apply(&p, &mut l, &mut q);
        let a = rz / p.iter().zip(&q).map(|(p, q)| p * q).sum::<f64>();
        let mut next = 0.0;
        for i in 0..n {
            x[i] += a * p[i];
            r[i] -= a * q[i];
            next += r[i] * r[i] * d[i];
        }
        let b = next / rz;
        for i in 0..n {
            p[i] = r[i] * d[i] + b * p[i];
        }
        rz = next;
    }
}
