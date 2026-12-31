//! Which clusters are simplified together: those that share the most edges, so that few of them are held still, and so
//! that an edge held still this time lies inside a group the next time.

use crate::NONE;

pub const CLUSTERS: usize = 16;
const MOST: usize = 24;

/// Pairs of neighbours and how many edges they share.
#[derive(Default)]
pub struct Links {
    pairs: Vec<u64>,
    start: Vec<u32>,
    to: Vec<(u32, u32)>,
}

impl Links {
    pub fn clear(&mut self) {
        self.pairs.clear();
    }

    pub fn put(&mut self, a: u32, b: u32) {
        self.pairs.extend([(a as u64) << 32 | b as u64, (b as u64) << 32 | a as u64]);
    }

    fn settle(&mut self, clusters: usize) {
        self.pairs.sort_unstable();
        self.start.clear();
        self.to.clear();
        let mut at = 0;
        for c in 0..clusters as u32 {
            self.start.push(self.to.len() as u32);
            while at < self.pairs.len() && (self.pairs[at] >> 32) as u32 == c {
                let pair = self.pairs[at];
                let same = self.pairs[at..].iter().take_while(|p| **p == pair).count();
                self.to.push((pair as u32, same as u32));
                at += same;
            }
        }
        self.start.push(self.to.len() as u32);
    }

    fn of(&self, c: u32) -> &[(u32, u32)] {
        &self.to[self.start[c as usize] as usize..self.start[c as usize + 1] as usize]
    }

    /// Per cluster its group. Clusters that are near each other should have near numbers.
    pub fn groups(&mut self, clusters: usize) -> (Vec<u32>, usize) {
        self.settle(clusters);
        let mut group = vec![NONE; clusters];
        let mut sizes: Vec<usize> = Vec::new();
        let mut near: Vec<(u32, u32)> = Vec::new();
        for seed in 0..clusters as u32 {
            if group[seed as usize] != NONE {
                continue;
            }
            let g = sizes.len() as u32;
            near.clear();
            let (mut next, mut size) = (Some(seed), 0);
            while let Some(c) = next {
                group[c as usize] = g;
                size += 1;
                near.retain(|n| n.0 != c);
                for (o, w) in self.of(c) {
                    if group[*o as usize] == NONE {
                        match near.iter_mut().find(|n| n.0 == *o) {
                            Some(n) => n.1 += w,
                            None => near.push((*o, *w)),
                        }
                    }
                }
                // Among equals the one with the least left outside, or stragglers are left all over.
                next = (size < CLUSTERS).then(|| near.iter().max_by_key(|n| (n.1, std::cmp::Reverse(n.0))).map(|n| n.0)).flatten();
            }
            sizes.push(size);
        }
        // Small ones join the neighbour they share the most with, or without one the group before.
        for g in 0..sizes.len() {
            if sizes[g] == 0 || sizes[g] * 2 > CLUSTERS {
                continue;
            }
            near.clear();
            for c in (0..clusters as u32).filter(|c| group[*c as usize] == g as u32) {
                for (o, w) in self.of(c) {
                    let o = group[*o as usize];
                    if o != g as u32 && sizes[o as usize] + sizes[g] <= MOST {
                        match near.iter_mut().find(|n| n.0 == o) {
                            Some(n) => n.1 += w,
                            None => near.push((o, *w)),
                        }
                    }
                }
            }
            let alone = || (0..g as u32).rev().chain(g as u32 + 1..sizes.len() as u32).find(|o| sizes[*o as usize] > 0 && sizes[*o as usize] + sizes[g] <= MOST);
            if let Some(o) = near.iter().max_by_key(|n| (n.1, std::cmp::Reverse(n.0))).map(|n| n.0).or_else(alone) {
                group.iter_mut().filter(|x| **x == g as u32).for_each(|x| *x = o);
                sizes[o as usize] += std::mem::take(&mut sizes[g]);
            }
        }
        let mut number = vec![NONE; sizes.len()];
        let mut groups = 0;
        for g in &mut group {
            if number[*g as usize] == NONE {
                number[*g as usize] = groups;
                groups += 1;
            }
            *g = number[*g as usize];
        }
        (group, groups as usize)
    }
}
