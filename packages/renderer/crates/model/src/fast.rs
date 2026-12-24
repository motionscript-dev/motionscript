//! A small hasher for integer keys. Nothing may depend on a map's order.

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

/// FNV-1a.
pub struct Fnv(pub u64);

impl Default for Fnv {
    fn default() -> Self {
        Fnv(0xcbf29ce484222325)
    }
}

impl Fnv {
    pub fn word(&mut self, v: u32) {
        for b in v.to_le_bytes() {
            self.0 = (self.0 ^ b as u64).wrapping_mul(0x100000001b3);
        }
    }
}
