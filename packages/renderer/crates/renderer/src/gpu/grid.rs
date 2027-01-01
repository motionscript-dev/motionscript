//! Where things lie: which ops touch a region, and how regions are packed into pages.

use super::*;

/// A target's ops bucketed by the grid cells their bounds touch, for
/// replaying just the ops under a rect.
pub(super) struct OpGrid {
    origin: [i32; 2],
    cols: i32,
    rows: i32,
    /// Per cell, its range of `items`.
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl OpGrid {
    const CELL: i32 = 128;
    const MAX_CELLS: i32 = 64;

    pub(super) fn new(bounds: &[[f32; 4]]) -> OpGrid {
        let mut ext = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        for b in bounds {
            if b[0] < b[2] && b[1] < b[3] {
                ext = [ext[0].min(b[0].floor() as i32), ext[1].min(b[1].floor() as i32), ext[2].max(b[2].ceil() as i32), ext[3].max(b[3].ceil() as i32)];
            }
        }
        if ext[0] >= ext[2] {
            ext = [0, 0, 1, 1];
        }
        let cols = ((ext[2] - ext[0] + Self::CELL - 1) / Self::CELL).clamp(1, Self::MAX_CELLS);
        let rows = ((ext[3] - ext[1] + Self::CELL - 1) / Self::CELL).clamp(1, Self::MAX_CELLS);
        let mut g = OpGrid { origin: [ext[0], ext[1]], cols, rows, starts: vec![0; (cols * rows + 1) as usize], items: Vec::new() };
        // Two passes: count per cell, then fill.
        for b in bounds {
            if let Some((c0, r0, c1, r1)) = g.cells(*b) {
                for r in r0..=r1 {
                    for c in c0..=c1 {
                        g.starts[(r * cols + c + 1) as usize] += 1;
                    }
                }
            }
        }
        for i in 1..g.starts.len() {
            g.starts[i] += g.starts[i - 1];
        }
        g.items = vec![0; *g.starts.last().unwrap() as usize];
        let mut fill = g.starts.clone();
        for (k, b) in bounds.iter().enumerate() {
            if let Some((c0, r0, c1, r1)) = g.cells(*b) {
                for r in r0..=r1 {
                    for c in c0..=c1 {
                        let cell = (r * cols + c) as usize;
                        g.items[fill[cell] as usize] = k as u32;
                        fill[cell] += 1;
                    }
                }
            }
        }
        g
    }

    /// Cells (inclusive column/row range) a rect touches; cells past the edge
    /// clamp to the border ones (the grid spans the ops' extent, but a capped
    /// cell count makes border cells cover the rest).
    fn cells(&self, b: [f32; 4]) -> Option<(i32, i32, i32, i32)> {
        if !(b[0] < b[2] && b[1] < b[3]) {
            return None;
        }
        let c = |v: f32, o: i32, n: i32| ((v.floor() as i64 - o as i64).div_euclid(Self::CELL as i64)).clamp(0, n as i64 - 1) as i32;
        Some((c(b[0], self.origin[0], self.cols), c(b[1], self.origin[1], self.rows), c(b[2], self.origin[0], self.cols), c(b[3], self.origin[1], self.rows)))
    }

    /// Sorted, deduplicated indices below `prefix` of ops whose cells touch `r`.
    pub(super) fn query(&self, r: [i32; 4], prefix: u32, out: &mut Vec<u32>) {
        out.clear();
        let Some((c0, r0, c1, r1)) = self.cells([r[0] as f32, r[1] as f32, r[2] as f32, r[3] as f32]) else { return };
        for row in r0..=r1 {
            for col in c0..=c1 {
                let cell = (row * self.cols + col) as usize;
                out.extend(self.items[self.starts[cell] as usize..self.starts[cell + 1] as usize].iter().copied().filter(|&k| k < prefix));
            }
        }
        out.sort_unstable();
        out.dedup();
    }
}

/// Shelf packing. Returns, per item, (page index, x, y) and the page sizes.
pub(super) fn pack(sizes: &[[u32; 2]], max_dim: u32) -> (Vec<(usize, u32, u32)>, Vec<[u32; 2]>) {
    let mut order: Vec<usize> = (0..sizes.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(sizes[i][1]));
    let mut out = vec![(0usize, 0u32, 0u32); sizes.len()];
    let mut pages: Vec<[u32; 2]> = Vec::new();
    let limit = PAGE.min(max_dim);
    let mut shelf_page: Option<usize> = None;
    let (mut x, mut y, mut shelf) = (0u32, 0u32, 0u32);
    for i in order {
        let w = sizes[i][0] + GUTTER * 2;
        let h = sizes[i][1] + GUTTER * 2;
        if w > limit || h > limit {
            // Too big to share: a page of its own.
            pages.push([w.min(max_dim), h.min(max_dim)]);
            out[i] = (pages.len() - 1, GUTTER, GUTTER);
            continue;
        }
        if shelf_page.is_some() && x + w > limit {
            x = 0;
            y += shelf;
            shelf = 0;
        }
        if shelf_page.is_none() || y + h > limit {
            pages.push([0, 0]);
            shelf_page = Some(pages.len() - 1);
            (x, y, shelf) = (0, 0, 0);
        }
        let p = shelf_page.unwrap();
        out[i] = (p, x + GUTTER, y + GUTTER);
        x += w;
        shelf = shelf.max(h);
        pages[p][0] = pages[p][0].max(x);
        pages[p][1] = pages[p][1].max(y + shelf);
    }
    (out, pages)
}
