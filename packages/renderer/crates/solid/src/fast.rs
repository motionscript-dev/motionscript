//! A small map with a small hasher, and sorts, that share their code between types. Nothing may depend on a map's order.

use std::borrow::Borrow;
use std::cmp::Ordering;
use std::hash::{Hash, Hasher};

#[derive(Default, Clone, Copy)]
pub struct Mix(u64);

impl Mix {
    #[inline(always)]
    fn put(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
}

impl Hasher for Mix {
    #[inline(always)]
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 29)
    }
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|b| self.put(*b as u64));
    }
    #[inline(always)]
    fn write_u32(&mut self, v: u32) {
        self.put(v as u64);
    }
    #[inline(always)]
    fn write_i32(&mut self, v: i32) {
        self.put(v as u32 as u64);
    }
    #[inline(always)]
    fn write_u64(&mut self, v: u64) {
        self.put(v);
    }
    #[inline(always)]
    fn write_i64(&mut self, v: i64) {
        self.put(v as u64);
    }
    #[inline(always)]
    fn write_usize(&mut self, v: usize) {
        self.put(v as u64);
    }
}

/// Where items are in a list, by their hashes: a hash and one more than the place, or zero where nothing is.
#[derive(Default, Clone)]
struct Table {
    slots: Vec<(u32, u32)>,
    shift: u32,
}

impl Table {
    /// The slot of the item with that hash that is the `same`, and whether there is one. If not, where it would go.
    fn find(&self, hash: u32, same: &mut dyn FnMut(usize) -> bool) -> (usize, bool) {
        if self.slots.is_empty() {
            return (0, false);
        }
        let mut slot = self.seek(self.first(hash), hash);
        while self.slots[slot].1 != 0 {
            if same(self.slots[slot].1 as usize - 1) {
                return (slot, true);
            }
            slot = self.seek(self.next(slot), hash);
        }
        (slot, false)
    }

    /// The next item, where there are `items`, at a slot that `find` gave.
    fn add(&mut self, hash: u32, slot: usize, items: usize) {
        if items * 2 + 2 > self.slots.len() {
            self.grow(items + 1);
            self.put(hash, items as u32);
        } else {
            self.slots[slot] = (hash, items as u32 + 1);
        }
    }

    /// Every later slot that may hold this hash follows, round the end, up to an empty one.
    #[inline(always)]
    fn first(&self, hash: u32) -> usize {
        (hash >> self.shift) as usize
    }

    #[inline(always)]
    fn next(&self, slot: usize) -> usize {
        (slot + 1) & (self.slots.len() - 1)
    }

    /// The first slot from here on that is empty, or has this hash.
    #[inline(always)]
    fn seek(&self, mut slot: usize, hash: u32) -> usize {
        while self.slots[slot].1 != 0 && self.slots[slot].0 != hash {
            slot = self.next(slot);
        }
        slot
    }

    fn put(&mut self, hash: u32, at: u32) {
        let mut slot = self.first(hash);
        while self.slots[slot].1 != 0 {
            slot = self.next(slot);
        }
        self.slots[slot] = (hash, at + 1);
    }

    /// Makes room for this many items. One function for all maps, as each kind of it is 2 KB.
    #[inline(never)]
    fn grow(&mut self, items: usize) {
        let size = (items * 2).next_power_of_two().max(8);
        if size > self.slots.len() {
            let old = std::mem::replace(&mut self.slots, vec![(0, 0); size]);
            self.shift = 32 - size.trailing_zeros();
            old.into_iter().filter(|s| s.1 != 0).for_each(|(hash, at)| self.put(hash, at - 1));
        }
    }

    /// Empties a slot, moving up those after it that would no longer be found.
    #[inline(never)]
    fn free(&mut self, mut slot: usize) {
        let mut next = self.next(slot);
        while self.slots[next].1 != 0 {
            let first = self.first(self.slots[next].0);
            let mask = self.slots.len() - 1;
            if next.wrapping_sub(first) & mask >= next.wrapping_sub(slot) & mask {
                self.slots[slot] = self.slots[next];
                slot = next;
            }
            next = self.next(next);
        }
        self.slots[slot] = (0, 0);
    }
}

#[derive(Clone)]
pub struct FastMap<K, V> {
    table: Table,
    items: Vec<(K, V)>,
}

impl<K, V> Default for FastMap<K, V> {
    fn default() -> Self {
        FastMap { table: Table::default(), items: Vec::new() }
    }
}

impl<K: Hash + Eq, V> FastMap<K, V> {
    pub fn with_room(items: usize) -> Self {
        let mut out = FastMap { table: Table::default(), items: Vec::with_capacity(items) };
        out.table.grow(items);
        out
    }

    #[inline(always)]
    fn hash<Q: Hash + ?Sized>(key: &Q) -> u32 {
        let mut mix = Mix::default();
        key.hash(&mut mix);
        (mix.finish() >> 32) as u32
    }

    /// Its slot and whether it is there. If not, the slot is where it would go.
    fn find<Q: Hash + Eq + ?Sized>(&self, key: &Q, hash: u32) -> (usize, bool)
    where
        K: Borrow<Q>,
    {
        self.table.find(hash, &mut |i| self.items[i].0.borrow() == key)
    }

    fn place<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> Option<usize>
    where
        K: Borrow<Q>,
    {
        let (slot, there) = self.find(key, Self::hash(key));
        there.then(|| self.table.slots[slot].1 as usize - 1)
    }

    /// `slot` as `find` gave it.
    fn add(&mut self, key: K, value: V, hash: u32, slot: usize) -> &mut V {
        self.table.add(hash, slot, self.items.len());
        self.items.push((key, value));
        &mut self.items.last_mut().unwrap().1
    }

    pub fn get<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> Option<&V>
    where
        K: Borrow<Q>,
    {
        self.place(key).map(|i| &self.items[i].1)
    }

    pub fn get_mut<Q: Hash + Eq + ?Sized>(&mut self, key: &Q) -> Option<&mut V>
    where
        K: Borrow<Q>,
    {
        self.place(key).map(|i| &mut self.items[i].1)
    }

    pub fn contains_key<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
    {
        self.place(key).is_some()
    }

    /// Gives back what was there.
    pub fn insert(&mut self, key: K, value: V) -> Option<V> {
        let hash = Self::hash(&key);
        let (slot, there) = self.find(&key, hash);
        if there {
            return Some(std::mem::replace(&mut self.items[self.table.slots[slot].1 as usize - 1].1, value));
        }
        self.add(key, value, hash, slot);
        None
    }

    pub fn remove<Q: Hash + Eq + ?Sized>(&mut self, key: &Q) -> Option<V>
    where
        K: Borrow<Q>,
    {
        let (slot, true) = self.find(key, Self::hash(key)) else { return None };
        let at = self.table.slots[slot].1 as usize - 1;
        let last = self.items.len() - 1;
        if at != last {
            // The last item takes its place in the list.
            let hash = Self::hash(&self.items[last].0);
            let mut s = self.table.first(hash);
            while self.table.slots[s].1 as usize != last + 1 {
                s = self.table.next(s);
            }
            self.table.slots[s].1 = at as u32 + 1;
        }
        self.table.free(slot);
        Some(self.items.swap_remove(at).1)
    }

    pub fn entry(&mut self, key: K) -> Entry<'_, K, V> {
        let hash = Self::hash(&key);
        let (slot, there) = self.find(&key, hash);
        Entry { map: self, key, hash, slot, there }
    }
}

impl<K, V> FastMap<K, V> {
    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.items.iter().map(|(k, v)| (k, v))
    }

    pub fn keys(&self) -> impl Iterator<Item = &K> {
        self.items.iter().map(|i| &i.0)
    }

    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.items.iter().map(|i| &i.1)
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn clear(&mut self) {
        self.items.clear();
        self.table.slots.fill((0, 0));
    }
}

impl<K, V> IntoIterator for FastMap<K, V> {
    type Item = (K, V);
    type IntoIter = std::vec::IntoIter<(K, V)>;
    fn into_iter(self) -> Self::IntoIter {
        self.items.into_iter()
    }
}

impl<K: Hash + Eq, V> FromIterator<(K, V)> for FastMap<K, V> {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(items: I) -> Self {
        let mut out = FastMap::default();
        out.extend(items);
        out
    }
}

impl<K: Hash + Eq, V> Extend<(K, V)> for FastMap<K, V> {
    fn extend<I: IntoIterator<Item = (K, V)>>(&mut self, items: I) {
        items.into_iter().for_each(|(k, v)| _ = self.insert(k, v));
    }
}

impl<K: Hash + Eq + Borrow<Q>, Q: Hash + Eq + ?Sized, V> std::ops::Index<&Q> for FastMap<K, V> {
    type Output = V;
    fn index(&self, key: &Q) -> &V {
        self.get(key).unwrap()
    }
}

pub struct Entry<'a, K, V> {
    map: &'a mut FastMap<K, V>,
    key: K,
    hash: u32,
    slot: usize,
    there: bool,
}

impl<'a, K: Hash + Eq, V> Entry<'a, K, V> {
    pub fn and_modify(self, change: impl FnOnce(&mut V)) -> Self {
        if self.there {
            change(&mut self.map.items[self.map.table.slots[self.slot].1 as usize - 1].1);
        }
        self
    }

    pub fn or_insert_with(self, value: impl FnOnce() -> V) -> &'a mut V {
        if self.there {
            return &mut self.map.items[self.map.table.slots[self.slot].1 as usize - 1].1;
        }
        self.map.add(self.key, value(), self.hash, self.slot)
    }

    pub fn or_insert(self, value: V) -> &'a mut V {
        self.or_insert_with(|| value)
    }

    pub fn or_default(self) -> &'a mut V
    where
        V: Default,
    {
        self.or_insert_with(V::default)
    }
}

/// Sorts numbers of things, equal ones staying as they are. One function for all, as each kind of sort is 5 KB.
#[inline(never)]
pub fn sort_ids(ids: &mut [u32], order: &mut dyn FnMut(u32, u32) -> Ordering) {
    ids.sort_by(|a, b| order(*a, *b));
}

pub fn sort_numbers(numbers: &mut [u32]) {
    sort_ids(numbers, &mut |a, b| a.cmp(&b));
}

/// Puts things in order by a number of each, those with the same number staying as they are.
pub fn sort_by_number<T: Copy>(things: &mut Vec<T>, number: impl Fn(&T) -> f64) {
    let mut ids: Vec<u32> = (0..things.len() as u32).collect();
    sort_ids(&mut ids, &mut |a, b| number(&things[a as usize]).total_cmp(&number(&things[b as usize])));
    *things = ids.iter().map(|i| things[*i as usize]).collect();
}

/// Each pair once, in order.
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn a_map_does_what_the_standard_one_does() {
        let (mut ours, mut theirs) = (FastMap::default(), HashMap::new());
        let mut seed = 7u64;
        for i in 0..200_000u32 {
            seed = seed.wrapping_mul(0x5851F42D4C957F2D).wrapping_add(0x14057B7EF767814F);
            // Few keys, so that they are often there, and more over time.
            let key = ((seed >> 40) as u32 % (8 + i / 64), (seed >> 60) as u32);
            match (seed >> 32) % 5 {
                0 | 1 => assert_eq!(ours.remove(&key), theirs.remove(&key)),
                2 => assert_eq!(ours.insert(key, i), theirs.insert(key, i)),
                3 => assert_eq!(ours.entry(key).and_modify(|v| *v += 1).or_insert(i), theirs.entry(key).and_modify(|v| *v += 1).or_insert(i)),
                _ => assert_eq!(ours.get(&key), theirs.get(&key)),
            }
            assert_eq!(ours.len(), theirs.len());
            if i % 50_000 == 40_000 {
                assert!(theirs.iter().all(|(k, v)| ours[k] == *v) && ours.iter().all(|(k, v)| theirs[k] == *v));
                ours.clear();
                theirs.clear();
            }
        }
    }
}
