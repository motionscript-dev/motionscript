//! A static box tree: items in Morton order, boxes over runs of four, over runs of four of those.

use crate::exact::V3;

#[derive(Clone, Copy, Debug)]
pub struct Aabb {
    pub lo: V3,
    pub hi: V3,
}

impl Aabb {
    pub const EMPTY: Aabb = Aabb { lo: [i32::MAX; 3], hi: [i32::MIN; 3] };

    pub fn of(points: &[V3]) -> Aabb {
        let mut b = Aabb::EMPTY;
        for p in points {
            for i in 0..3 {
                b.lo[i] = b.lo[i].min(p[i]);
                b.hi[i] = b.hi[i].max(p[i]);
            }
        }
        b
    }

    pub fn join(&mut self, o: &Aabb) {
        for i in 0..3 {
            self.lo[i] = self.lo[i].min(o.lo[i]);
            self.hi[i] = self.hi[i].max(o.hi[i]);
        }
    }

    /// Touching counts.
    #[inline]
    pub fn meets(&self, o: &Aabb) -> bool {
        (0..3).all(|i| self.lo[i] <= o.hi[i] && o.lo[i] <= self.hi[i])
    }
}

pub struct Bvh {
    items: Vec<u32>,
    /// Level 0 holds the items' own boxes, in `items` order.
    levels: Vec<Vec<Aabb>>,
}

fn spread(v: u64) -> u64 {
    let mut x = v & 0x1f_ffff;
    x = (x | x << 32) & 0x1f00000000ffff;
    x = (x | x << 16) & 0x1f0000ff0000ff;
    x = (x | x << 8) & 0x100f00f00f00f00f;
    x = (x | x << 4) & 0x10c30c30c30c30c3;
    (x | x << 2) & 0x1249249249249249
}

impl Bvh {
    pub fn new(boxes: &[Aabb]) -> Bvh {
        let mut all = Aabb::EMPTY;
        for b in boxes {
            all.join(b);
        }
        let mut keyed: Vec<(u64, u32)> = boxes
            .iter()
            .enumerate()
            .map(|(i, b)| {
                // Sums of two 27-bit corners, brought to 21 bits per axis.
                let c = |k: usize| ((b.lo[k] as i64 + b.hi[k] as i64 - 2 * all.lo[k] as i64) >> 8) as u64;
                (spread(c(0)) | spread(c(1)) << 1 | spread(c(2)) << 2, i as u32)
            })
            .collect();
        keyed.sort_unstable();
        let items: Vec<u32> = keyed.iter().map(|k| k.1).collect();
        let mut levels = vec![items.iter().map(|&i| boxes[i as usize]).collect::<Vec<_>>()];
        while levels[levels.len() - 1].len() > 4 {
            let up = levels[levels.len() - 1]
                .chunks(4)
                .map(|c| {
                    let mut b = c[0];
                    c[1..].iter().for_each(|o| b.join(o));
                    b
                })
                .collect();
            levels.push(up);
        }
        Bvh { items, levels }
    }

    pub fn query(&self, q: &Aabb, stack: &mut Vec<(u32, u32)>, mut hit: impl FnMut(u32)) {
        stack.clear();
        let top = self.levels.len() - 1;
        for i in 0..self.levels[top].len() {
            stack.push((top as u32, i as u32));
        }
        while let Some((level, i)) = stack.pop() {
            if !self.levels[level as usize][i as usize].meets(q) {
                continue;
            }
            if level == 0 {
                hit(self.items[i as usize]);
            } else {
                let below = self.levels[level as usize - 1].len() as u32;
                for c in i * 4..(i * 4 + 4).min(below) {
                    stack.push((level - 1, c));
                }
            }
        }
    }
}
