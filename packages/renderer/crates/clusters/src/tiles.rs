//! The mesh in pieces that are made apart from each other, so that it can be done on several cores, or in workers that
//! share no memory. Each goes down a few levels with its edge held still; what is left of all is cut anew, elsewhere.

use crate::split::{At, split};
use crate::tile::{Names, Raw, Top};
use crate::{Mesh, TRIANGLES, each};

/// Triangles to a tile, about.
const SIZE: usize = 1 << 17;
const CHUNK: usize = 1 << 18;
/// A few steps of a float as large as the mesh reaches.
const NEAR: f32 = 1.0 / (1 << 20) as f32;
const CELLS: f64 = (1 << 18) as f64;

/// Which triangles are in which tile.
#[derive(Default)]
pub struct Tiling {
    /// Per run of triangles, those of each tile.
    chunks: Vec<Vec<Vec<u32>>>,
    pub tiles: usize,
    /// How far apart two places may be that rounding alone keeps from being one.
    pub near: f32,
}

impl Tiling {
    pub fn raw(&self, mesh: &Mesh, tile: usize) -> Raw {
        let count: usize = self.chunks.iter().map(|c| c[tile].len()).sum();
        let mut raw = Raw { tris: Vec::with_capacity(count), ..Raw::default() };
        let mut names = Names::new(count * 3);
        for t in self.chunks.iter().flat_map(|c| &c[tile]) {
            let t = *t as usize * 3;
            raw.tris.push([0, 1, 2].map(|k| names.number(mesh.indices[t + k])));
        }
        raw.take(mesh, names.names);
        raw
    }
}

struct Grid {
    lo: [f32; 3],
    by: [f32; 3],
    n: [usize; 3],
}

impl Grid {
    #[inline(always)]
    fn cell(&self, p: [f32; 3]) -> usize {
        let c = [0, 1, 2].map(|k| (((p[k] - self.lo[k]) * self.by[k]) as usize).min(self.n[k] - 1));
        (c[2] * self.n[1] + c[1]) * self.n[0] + c[0]
    }
}

pub fn tiling(mesh: &Mesh, threads: usize) -> Tiling {
    let tris = mesh.indices.len() / 3;
    let vertices = mesh.positions.len();
    let runs = |n: usize| (0..n.div_ceil(CHUNK)).map(|c| (c * CHUNK)..((c + 1) * CHUNK).min(n)).collect::<Vec<_>>();
    let boxes = each(runs(vertices), threads, |r| {
        mesh.positions[r].iter().filter(|p| p.iter().all(|v| v.is_finite())).fold(([f32::MAX; 3], [f32::MIN; 3]), |(lo, hi), p| ([0, 1, 2].map(|k| lo[k].min(p[k])), [0, 1, 2].map(|k| hi[k].max(p[k]))))
    });
    let (lo, hi) = boxes.into_iter().fold(([f32::MAX; 3], [f32::MIN; 3]), |(lo, hi), (a, b)| ([0, 1, 2].map(|k| lo[k].min(a[k])), [0, 1, 2].map(|k| hi[k].max(b[k]))));
    // Cells as near to cubes as can be.
    let wide = [0, 1, 2].map(|k| (hi[k] - lo[k]).max(0.0) as f64);
    let most = wide.into_iter().fold(0.0, f64::max).max(1e-30);
    let near = lo.iter().chain(&hi).fold(0.0, |m: f32, v| m.max(v.abs())) * NEAR;
    let (mut few, mut many) = (1.0f64, CELLS);
    for _ in 0..40 {
        let n = (few + many) * 0.5;
        if wide.iter().map(|w| (w / most * n).ceil().max(1.0)).product::<f64>() <= CELLS { few = n } else { many = n }
    }
    let n = wide.map(|w| (w / most * few).ceil().max(1.0) as usize);
    let grid = Grid { lo, n, by: [0, 1, 2].map(|k| if wide[k] > 0.0 { (n[k] as f64 / wide[k]) as f32 } else { 0.0 }) };
    let cells = each(runs(tris), threads, |r| {
        let mut count = vec![0u32; n[0] * n[1] * n[2]];
        let cell: Vec<u32> = r
            .map(|t| {
                let v = [0, 1, 2].map(|k| mesh.indices[t * 3 + k] as usize);
                if v.iter().any(|v| *v >= vertices || !mesh.positions[*v].iter().all(|v| v.is_finite())) {
                    return u32::MAX;
                }
                let [a, b, c] = v.map(|v| mesh.positions[v]);
                let c = grid.cell([0, 1, 2].map(|k| (a[k] + b[k] + c[k]) * (1.0 / 3.0)));
                count[c] += 1;
                c as u32
            })
            .collect();
        (cell, count)
    });
    let mut count = vec![0u32; n[0] * n[1] * n[2]];
    cells.iter().for_each(|(_, c)| count.iter_mut().zip(c).for_each(|(a, b)| *a += b));
    let mut tile_of = vec![0u32; count.len()];
    let mut tiles = 0;
    let all = count.iter().map(|c| *c as usize).sum();
    pieces(&count, n, [[0, n[0]], [0, n[1]], [0, n[2]]], all, wide, &mut tile_of, &mut tiles);
    let chunks = each(cells.into_iter().enumerate().collect(), threads, |(c, (cell, _))| {
        let mut of = vec![Vec::new(); tiles];
        for (i, cell) in cell.iter().enumerate().filter(|c| *c.1 != u32::MAX) {
            of[tile_of[*cell as usize] as usize].push((c * CHUNK + i) as u32);
        }
        of
    });
    Tiling { chunks, tiles, near }
}

/// Cuts a box of cells until each part holds a tile or can't be cut.
fn pieces(count: &[u32], n: [usize; 3], b: [[usize; 2]; 3], all: usize, wide: [f64; 3], out: &mut [u32], tiles: &mut usize) {
    let long = |k: usize| (b[k][1] - b[k][0]) as f64 * wide[k] / n[k] as f64;
    let k = (0..3).filter(|k| b[*k][1] - b[*k][0] > 1).max_by(|x, y| long(*x).total_cmp(&long(*y)).then(y.cmp(x)));
    let parts = all.div_ceil(SIZE);
    let cells = |b: [[usize; 2]; 3], with: &mut dyn FnMut(usize, [usize; 3])| {
        for z in b[2][0]..b[2][1] {
            for y in b[1][0]..b[1][1] {
                for x in b[0][0]..b[0][1] {
                    with((z * n[1] + y) * n[0] + x, [x, y, z]);
                }
            }
        }
    };
    let Some(k) = k.filter(|_| parts > 1) else {
        cells(b, &mut |c, _| out[c] = *tiles as u32);
        *tiles += 1;
        return;
    };
    let mut along = vec![0usize; b[k][1] - b[k][0]];
    cells(b, &mut |c, at| along[at[k] - b[k][0]] += count[c] as usize);
    let goal = all * (parts / 2) / parts;
    let (mut at, mut left) = (0, 0);
    while at + 2 < along.len() && left + along[at] / 2 < goal {
        left += along[at];
        at += 1;
    }
    if at == 0 {
        left = along[0];
        at = 1;
    }
    let (mut l, mut r) = (b, b);
    l[k][1] = b[k][0] + at;
    r[k][0] = b[k][0] + at;
    pieces(count, n, l, left, wide, out, tiles);
    pieces(count, n, r, all - left, wide, out, tiles);
}

/// Per tile, which of its `edge()` other tiles have too, or are the other side of a seam that is closed but for rounding: each side would
/// be thinned its own way, which opens it.
pub fn shared(edges: &[Vec<[u32; 3]>], near: f32) -> Vec<Vec<bool>> {
    let mut all: Vec<([u32; 3], u32, u32)> = edges.iter().enumerate().flat_map(|(t, e)| e.iter().enumerate().map(move |(i, p)| (*p, t as u32, i as u32))).collect();
    all.sort_unstable();
    let mut out: Vec<Vec<bool>> = edges.iter().map(|e| vec![false; e.len()]).collect();
    for same in all.chunk_by(|a, b| a.0 == b.0).filter(|s| s.len() > 1) {
        same.iter().for_each(|(_, t, i)| out[*t as usize][*i as usize] = true);
    }
    // Along a line that is askew to what meshes are laid out by, so that few others are as far.
    let mut along: Vec<(f32, [f32; 3], u32)> = all.iter().enumerate().map(|(n, (p, ..))| (p.map(f32::from_bits), n as u32)).map(|(p, n)| (p[0] * 0.36 + p[1] * 0.48 + p[2] * 0.8, p, n)).collect();
    along.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    for (i, (far, p, n)) in along.iter().enumerate() {
        for (_, q, m) in along[i + 1..].iter().take(64).take_while(|o| o.0 - far <= near * 2.0) {
            if p != q && (0..3).all(|k| (p[k] - q[k]).abs() <= near) {
                [n, m].iter().map(|n| all[**n as usize]).for_each(|(_, t, i)| out[t as usize][i as usize] = true);
            }
        }
    }
    out
}

/// What is left of all tiles as the tiles of the next round, with their edges somewhere else.
pub fn join(tops: &[Top], round: usize) -> Vec<Vec<u32>> {
    let mut at: Vec<At> = tops.iter().enumerate().map(|(i, t)| At { p: [t.sphere[0], t.sphere[1], t.sphere[2]], item: i as u32 }).collect();
    let mut ends = Vec::new();
    split(&mut at, SIZE / TRIANGLES, if round % 2 == 0 { 0.38 } else { 0.62 }, &mut ends);
    let mut from = 0;
    ends.into_iter()
        .map(|end| {
            let out = at[from..end].iter().map(|a| a.item).collect();
            from = end;
            out
        })
        .collect()
}
