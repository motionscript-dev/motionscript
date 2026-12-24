//! A small hasher for integer keys. Nothing may depend on a map's order.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

#[derive(Default, Clone, Copy)]
pub struct Mix(u64);

impl Mix {
    #[inline]
    fn put(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x517cc1b727220a95);
    }
}

impl Hasher for Mix {
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 29)
    }
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|b| self.put(*b as u64));
    }
    fn write_u32(&mut self, v: u32) {
        self.put(v as u64);
    }
    fn write_i32(&mut self, v: i32) {
        self.put(v as u32 as u64);
    }
    fn write_u64(&mut self, v: u64) {
        self.put(v);
    }
    fn write_i64(&mut self, v: i64) {
        self.put(v as u64);
    }
    fn write_usize(&mut self, v: usize) {
        self.put(v as u64);
    }
}

pub type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<Mix>>;

/// Sorts numbers of things, equal ones staying as they are. One function for all, as each kind of sort is 5 KB.
#[inline(never)]
pub fn sort_ids(ids: &mut [u32], order: &mut dyn FnMut(u32, u32) -> Ordering) {
    ids.sort_by(|a, b| order(*a, *b));
}

pub fn sort_numbers(numbers: &mut [u32]) {
    sort_ids(numbers, &mut |a, b| a.cmp(&b));
}

/// Puts things in order by a number of each, those with the same number staying as they are.
#[cfg(feature = "boolean")]
pub fn sort_by_number<T: Copy>(things: &mut Vec<T>, number: impl Fn(&T) -> f64) {
    let mut ids: Vec<u32> = (0..things.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| number(&things[a as usize]).total_cmp(&number(&things[b as usize])));
    *things = ids.iter().map(|i| things[*i as usize]).collect();
}

/// Each pair once, in order.
#[cfg(feature = "boolean")]
pub fn sort_pairs(pairs: &mut Vec<(u32, u32)>) {
    let mut ids: Vec<u32> = (0..pairs.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| pairs[a as usize].cmp(&pairs[b as usize]));
    *pairs = ids.iter().map(|i| pairs[*i as usize]).collect();
    pairs.dedup();
}

/// FNV-1a, in 128 bits: a hash names a recipe or a mesh, so two must never share one.
#[derive(Clone)]
pub struct Fnv(pub u128);

impl Default for Fnv {
    fn default() -> Self {
        Fnv(0x6c62272e07bb014262b821756295c58d)
    }
}

impl Fnv {
    pub fn bytes(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 = (self.0 ^ *b as u128).wrapping_mul(0x0000000001000000000000000000013B);
        }
    }
    pub fn word(&mut self, v: u32) {
        self.bytes(&v.to_le_bytes());
    }
    /// Zero has one sign.
    pub fn number(&mut self, v: f64) {
        self.bytes(&(v + 0.0).to_bits().to_le_bytes());
    }
    pub fn text(&mut self, s: &str) {
        self.word(s.len() as u32);
        self.bytes(s.as_bytes());
    }
}
