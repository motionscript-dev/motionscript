//! A static box tree: items in an order that keeps near ones together, boxes over runs of four, over runs of four of
//! those.

use crate::exact::V3;
use crate::math::D3;
use std::cell::Cell;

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
        let on = |i: usize| (self.lo[i] <= o.hi[i]) & (o.lo[i] <= self.hi[i]);
        on(0) & on(1) & on(2)
    }
}

/// Around a triangle: its box, and the planes through its sides. The box of a long sliver holds much that is nowhere near.
pub struct Reach {
    pub around: Aabb,
    /// Normals that face in, and what to add for how far inside something is.
    sides: [(D3, f64); 3],
}

impl Reach {
    pub fn new(around: Aabb, sides: [(D3, f64); 3]) -> Reach {
        // More than floating point is off for any box, and still far less than a step of the grid.
        let slack = |(n, d): (D3, f64)| (n, d + 1e-13 * (d.abs() + (n[0].abs() + n[1].abs() + n[2].abs()) * (1u64 << 31) as f64));
        Reach { around, sides: sides.map(slack) }
    }

    fn beyond(&self, b: &Aabb) -> bool {
        self.sides.iter().any(|(n, d)| {
            let most = |k: usize| n[k] * if n[k] > 0.0 { b.hi[k] } else { b.lo[k] } as f64;
            d + most(0) + most(1) + most(2) < 0.0
        })
    }
}

pub struct Bvh {
    items: Vec<u32>,
    /// Level 0 holds the items' own boxes, in `items` order.
    levels: Vec<Vec<Aabb>>,
    /// How many runs of boxes were looked at since this was last taken.
    pub looks: Cell<u64>,
}

/// Orders the items so that every run of four, sixteen and so on lies together: halved where they spread most, at a
/// whole number of runs.
fn halve(items: &mut [([i64; 3], u32)]) {
    if items.len() <= 4 {
        return;
    }
    let (mut lo, mut hi) = ([i64::MAX; 3], [i64::MIN; 3]);
    for (c, _) in items.iter() {
        (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(c[k]), hi[k].max(c[k])));
    }
    let k = (0..3).max_by_key(|&k| hi[k] - lo[k]).unwrap();
    let mut run = 4;
    while run * 4 < items.len() {
        run *= 4;
    }
    let at = items.len().div_ceil(run).div_ceil(2) * run;
    items.select_nth_unstable_by_key(at, |i| (i.0[k], i.1));
    let (a, b) = items.split_at_mut(at);
    halve(a);
    halve(b);
}

impl Bvh {
    pub fn new(boxes: &[Aabb]) -> Bvh {
        let mut keyed: Vec<([i64; 3], u32)> =
            boxes.iter().enumerate().map(|(i, b)| (std::array::from_fn(|k| b.lo[k] as i64 + b.hi[k] as i64), i as u32)).collect();
        halve(&mut keyed);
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
        Bvh { items, levels, looks: Cell::new(0) }
    }

    pub fn query(&self, q: &Aabb, stack: &mut Vec<(u32, u32)>, mut hit: impl FnMut(u32)) {
        self.any(|b| b.meets(q), stack, |t| {
            hit(t);
            false
        });
    }

    /// The same for a triangle.
    pub fn reach(&self, q: &Reach, stack: &mut Vec<(u32, u32)>, mut hit: impl FnMut(u32)) {
        self.any(|b| b.meets(&q.around) && !q.beyond(b), stack, |t| {
            hit(t);
            false
        });
    }

    /// Whether `is` holds for one whose box, and all those around it, `meets` lets through. It stops at the first.
    pub fn any(&self, meets: impl Fn(&Aabb) -> bool, stack: &mut Vec<(u32, u32)>, mut is: impl FnMut(u32) -> bool) -> bool {
        stack.clear();
        let mut look = |level: usize, from: usize, to: usize, stack: &mut Vec<(u32, u32)>| {
            let boxes = &self.levels[level];
            for (i, b) in boxes[from..to.min(boxes.len())].iter().enumerate() {
                if !meets(b) {
                    continue;
                }
                if level == 0 {
                    if is(self.items[from + i]) {
                        return true;
                    }
                } else {
                    stack.push((level as u32 - 1, (from + i) as u32));
                }
            }
            false
        };
        let mut looks = 1;
        let mut found = look(self.levels.len() - 1, 0, 4, stack);
        while !found && let Some((level, i)) = stack.pop() {
            found = look(level as usize, i as usize * 4, i as usize * 4 + 4, stack);
            looks += 1;
        }
        self.looks.set(self.looks.get() + looks);
        found
    }
}
