//! What many overlapping contours fill together, worked out in groups of neighbours, then groups of those. A brushed
//! stroke is hundreds of pieces in the order they were drawn, so one still being drawn finds every group but its last
//! ones already done.

use std::cell::RefCell;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::single::SingleFloatOverlay;

use crate::fxhash::FxHashMap;

pub type Contours = Vec<Vec<[f64; 2]>>;

const GROUP: usize = 8;
/// Contours below which one pass over all of them is as quick.
const MIN: usize = 3 * GROUP;
const MAX_POINTS: usize = 1 << 20;
/// Unions a group is held for unused once there are too many.
const RECENT: u64 = 64;

/// The contours of one winding a group fills. `None`: it winds both ways, so what it fills depends on its neighbours.
type Filled = Option<(bool, Rc<Contours>)>;

#[derive(Default)]
struct Kept {
    groups: FxHashMap<u64, (Filled, u64)>,
    points: usize,
    clock: u64,
}

#[derive(Default)]
pub struct Unions(RefCell<Kept>);

impl Unions {
    /// What `contours` fill under the non-zero rule. Winding both ways by less than `speck`, an area, counts as one.
    pub fn non_zero(&self, contours: Contours, speck: f64) -> Contours {
        if contours.len() < MIN {
            return merge(&contours, FillRule::NonZero);
        }
        self.grouped(&contours, speck).unwrap_or_else(|| merge(&contours, FillRule::NonZero))
    }

    /// No region winds against the rest, so a point is filled by all together exactly where one group fills it.
    fn grouped(&self, contours: &Contours, speck: f64) -> Option<Contours> {
        let mut kept = self.0.borrow_mut();
        kept.begin();
        let mut level: Vec<(u64, Rc<Contours>)> = Vec::new();
        let mut way = None;
        for group in contours.chunks(GROUP) {
            let key = key_of(group.iter().flat_map(|c| std::iter::once(c.len() as u64).chain(c.iter().flatten().map(|v| v.to_bits()))), speck.to_bits());
            let (positive, filled) = kept.get(key, || one_way(group, speck))?;
            if !filled.is_empty() && *way.get_or_insert(positive) != positive {
                return None;
            }
            level.push((key, filled));
        }
        while level.len() > 1 {
            level = level
                .chunks(GROUP)
                .map(|group| {
                    if let [only] = group {
                        return only.clone();
                    }
                    let key = key_of(group.iter().map(|g| g.0), group.len() as u64);
                    let all = || Some((true, Rc::new(merge(&group.iter().flat_map(|g| g.1.iter().cloned()).collect(), FillRule::NonZero))));
                    (key, kept.get(key, all).expect("a union of filled groups").1)
                })
                .collect();
        }
        level.pop().map(|(_, all)| Rc::unwrap_or_clone(all))
    }
}

impl Kept {
    fn begin(&mut self) {
        self.clock += 1;
        if self.points > MAX_POINTS {
            let oldest = self.clock.saturating_sub(RECENT);
            self.groups.retain(|_, g| g.1 >= oldest);
            self.points = self.groups.values().map(|g| size(&g.0)).sum();
            if self.points > MAX_POINTS {
                self.groups.clear();
                self.points = 0;
            }
        }
    }

    fn get(&mut self, key: u64, make: impl FnOnce() -> Filled) -> Filled {
        let clock = self.clock;
        let points = &mut self.points;
        let group = self.groups.entry(key).or_insert_with(|| {
            let made = make();
            *points += size(&made);
            (made, clock)
        });
        group.1 = clock;
        group.0.clone()
    }
}

fn size(filled: &Filled) -> usize {
    8 + filled.as_ref().map_or(0, |f| f.1.iter().map(Vec::len).sum())
}

fn key_of(words: impl Iterator<Item = u64>, seed: u64) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    seed.hash(&mut h);
    words.for_each(|w| h.write_u64(w));
    h.finish()
}

pub fn merge(contours: &Contours, rule: FillRule) -> Contours {
    let none: Contours = Vec::new();
    contours.overlay(&none, OverlayRule::Subject, rule).into_iter().flatten().collect()
}

fn one_way(group: &[Vec<[f64; 2]>], speck: f64) -> Filled {
    let group = group.to_vec();
    let [up, down] = [FillRule::Positive, FillRule::Negative].map(|rule| merge(&group, rule));
    let [a, b] = [&up, &down].map(area);
    match a.min(b) <= speck {
        true if a >= b => Some((true, Rc::new(up))),
        true => Some((false, Rc::new(down))),
        false => None,
    }
}

fn area(contours: &Contours) -> f64 {
    let ring = |c: &Vec<[f64; 2]>| (0..c.len()).map(|i| (c[i], c[(i + 1) % c.len()])).map(|(p, q)| p[0] * q[1] - q[0] * p[1]).sum::<f64>();
    contours.iter().map(ring).sum::<f64>().abs() / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, y: f64, side: f64, clockwise: bool) -> Vec<[f64; 2]> {
        let mut c = vec![[x, y], [x + side, y], [x + side, y + side], [x, y + side]];
        if clockwise {
            c.reverse();
        }
        c
    }

    /// Overlapping squares along a wave, as a stroke's pieces lie.
    fn stroke(n: usize, clockwise: bool) -> Contours {
        (0..n).map(|i| square(i as f64 * 3.1, (i as f64 / 9.0).sin() * 40.0, 12.0, clockwise)).collect()
    }

    fn same(a: &Contours, b: &Contours) {
        let none: Contours = Vec::new();
        let apart: Contours = a.overlay(b, OverlayRule::Xor, FillRule::NonZero).into_iter().flatten().collect();
        assert!(area(&apart) < 1e-3, "{} apart", area(&apart));
        assert!(a.is_empty() == b.is_empty() && *a != none);
    }

    #[test]
    fn a_growing_stroke_fills_what_one_pass_says() {
        let unions = Unions::default();
        for clockwise in [false, true] {
            for n in [5, 24, 100, 101, 107, 300] {
                same(&unions.non_zero(stroke(n, clockwise), 1e-3), &merge(&stroke(n, clockwise), FillRule::NonZero));
            }
        }
    }

    #[test]
    fn only_the_end_of_a_stroke_is_worked_out_again() {
        let unions = Unions::default();
        unions.non_zero(stroke(512, false), 1e-3);
        let before = unions.0.borrow().groups.len();
        unions.non_zero(stroke(513, false), 1e-3);
        assert!(unions.0.borrow().groups.len() - before <= 4);
    }

    #[test]
    fn contours_that_cut_each_other_are_taken_together() {
        let unions = Unions::default();
        // A hole wound against what it is in, far along the list from it, and one that crosses itself both ways.
        let mut holed = stroke(40, false);
        holed.insert(0, square(-200.0, -200.0, 100.0, false));
        holed.push(square(-180.0, -180.0, 40.0, true));
        same(&unions.non_zero(holed.clone(), 1e-3), &merge(&holed, FillRule::NonZero));
        let mut eight = stroke(40, false);
        eight.push(vec![[0.0, 0.0], [60.0, 60.0], [60.0, 0.0], [0.0, 60.0]]);
        same(&unions.non_zero(eight.clone(), 1e-3), &merge(&eight, FillRule::NonZero));
    }

    #[test]
    fn what_is_kept_stays_within_bounds() {
        let unions = Unions::default();
        for i in 0..40 {
            let far: Contours = stroke(2000, false).into_iter().map(|c| c.into_iter().map(|p| [p[0], p[1] + i as f64 * 1000.0]).collect()).collect();
            unions.non_zero(far, 1e-3);
        }
        assert!(unions.0.borrow().points <= 2 * MAX_POINTS);
    }
}
