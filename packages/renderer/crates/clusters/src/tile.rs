//! One piece of the mesh, made on one core from nothing but itself and the places on its edge that others have too.

use crate::groups::Links;
use crate::reduce::{Corners, MANY, Reducer, Sample, tint};
use crate::split::{At, split};
use crate::{Cluster, Group, NONE, TRIANGLES};

/// A tile as it is handed over: vertices of its own, and which of the mesh's they are.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Raw {
    pub points: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    /// `reduce::tint`.
    pub colors: Vec<u32>,
    pub names: Vec<u32>,
    pub tris: Vec<[u32; 3]>,
    /// What earlier tiles left, whose triangles these are. None in the first round.
    pub tops: Vec<Top>,
    /// Near vertices of this tile.
    pub samples: Vec<Sample>,
}

/// A cluster no group has been made of yet.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Top {
    pub id: u32,
    /// Its triangles and samples.
    pub first: u32,
    pub count: u32,
    pub first_sample: u32,
    pub samples: u32,
    pub level: u32,
    pub error: f32,
    pub sphere: [f32; 4],
}

/// What came of a tile.
#[derive(Default, Clone)]
pub struct Part {
    pub clusters: Vec<Cluster>,
    pub groups: Vec<Group>,
    pub vertices: Vec<u32>,
    pub triangles: Vec<u8>,
    /// Clusters of earlier parts, and the group of this one they went into.
    pub parents: Vec<(u32, u32)>,
    pub tops: Vec<Top>,
    /// Those of `tops`: vertices of the mesh.
    pub top_tris: Vec<[u32; 3]>,
    pub top_samples: Vec<Sample>,
}

#[derive(Clone, Copy)]
struct Live {
    top: Top,
    /// Whether its number counts from the first cluster of this part.
    new: bool,
}

/// Set in the number of a top that counts from the first cluster of its own part.
pub const OWN: u32 = 1 << 31;

/// How far a tile goes down on its own. Its edge, which stays whole, is a tenth of what is left then.
const LEVELS: usize = 4;
/// Samples to a cluster, about.
const SAMPLES: usize = 64;

pub struct Tile {
    raw: Raw,
    place: Vec<u32>,
    places: usize,
    live: Vec<Live>,
    /// Places on edges that only one triangle of the tile has.
    open: Vec<u32>,
}

const NO: u32 = u32::MAX;

fn hash(a: u32, b: u32, c: u32) -> u32 {
    let h = (a as u64 ^ (b as u64) << 32).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (c as u64).wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    ((h ^ h >> 29).wrapping_mul(0xbf58_476d_1ce4_e5b9) >> 32) as u32
}

fn bits(p: [f32; 3]) -> [u32; 3] {
    // Zero has one sign.
    p.map(|v| (v + 0.0).to_bits())
}

impl Tile {
    pub fn open(raw: Raw) -> Tile {
        let mut t = Tile { place: Vec::new(), places: 0, live: Vec::new(), open: Vec::new(), raw };
        t.weld();
        if t.raw.tops.is_empty() {
            let place = &t.place;
            t.raw.tris.retain(|t| {
                let [a, b, c] = t.map(|v| place[v as usize]);
                a != b && b != c && c != a
            });
            let mut at = centres(&t.raw.points, &t.raw.tris);
            let mut ends = Vec::new();
            split(&mut at, TRIANGLES, 0.5, &mut ends);
            t.raw.tris = at.iter().map(|a| t.raw.tris[a.item as usize]).collect();
            let mut first = 0;
            for end in ends.into_iter().filter(|e| *e > 0) {
                t.live.push(Live { top: Top { first, count: end as u32 - first, ..Top::default() }, new: true });
                first = end as u32;
            }
        } else {
            t.live = std::mem::take(&mut t.raw.tops).into_iter().map(|top| Live { top, new: false }).collect();
            t.raw.samples.iter_mut().for_each(|s| s.at = t.place[s.at as usize]);
        }
        let mut edges = Edges::default();
        let mut open = vec![false; t.places];
        for l in &t.live {
            edges.put(0, l.top.tris(&t.raw.tris), &t.place);
        }
        edges.meet(|_, _| {});
        edges.left().flatten().for_each(|p| open[p as usize] = true);
        t.open = (0..t.places as u32).filter(|p| open[*p as usize]).collect();
        t
    }

    /// Numbers the places, and makes vertices that are the same in all they have one.
    fn weld(&mut self) {
        let raw = &mut self.raw;
        let n = raw.points.len();
        let mask = (n * 2).next_power_of_two().max(8) as u32 - 1;
        let mut slots = vec![NO; mask as usize + 1];
        let mut same: Vec<u32> = (0..n as u32).collect();
        // Vertices of one place, each with the one before it.
        let mut before = vec![NO; n];
        let mut last: Vec<u32> = Vec::new();
        self.place = vec![0; n];
        let mut twins = false;
        for v in 0..n {
            let b = bits(raw.points[v]);
            let mut s = hash(b[0], b[1], b[2]) & mask;
            loop {
                let first = slots[s as usize];
                if first == NO {
                    slots[s as usize] = v as u32;
                    self.place[v] = last.len() as u32;
                    last.push(v as u32);
                    break;
                }
                if bits(raw.points[first as usize]) == b {
                    let place = self.place[first as usize];
                    self.place[v] = place;
                    let mut o = last[place as usize];
                    while o != NO && !(raw.normals.get(o as usize) == raw.normals.get(v) && raw.uvs.get(o as usize) == raw.uvs.get(v) && raw.colors.get(o as usize) == raw.colors.get(v)) {
                        o = before[o as usize];
                    }
                    if o != NO {
                        (same[v], twins) = (o, true);
                    } else {
                        before[v] = last[place as usize];
                        last[place as usize] = v as u32;
                    }
                    break;
                }
                s = (s + 1) & mask;
            }
        }
        if twins {
            raw.tris.iter_mut().for_each(|t| *t = t.map(|v| same[v as usize]));
        }
        self.places = last.len();
    }

    /// The places that another tile may have too, in the order `build` wants to be told of them.
    pub fn edge(&self) -> Vec<[u32; 3]> {
        let mut at = vec![0; self.places];
        self.place.iter().enumerate().for_each(|(v, p)| at[*p as usize] = v);
        self.open.iter().map(|p| bits(self.raw.points[at[*p as usize]])).collect()
    }

    /// Level after level. `shared` says which of `edge()` others have. The `last` tile there is goes on to the end.
    pub fn build(mut self, shared: &[bool], last: bool) -> Part {
        let mut part = Part::default();
        let mut held = vec![false; self.places];
        self.open.iter().zip(shared).filter(|s| *s.1).for_each(|(p, _)| held[*p as usize] = true);
        let mut writer = Writer { number: vec![NO; self.raw.points.len()], used: Vec::new() };
        for l in self.live.iter_mut().filter(|l| l.new) {
            l.top.id = part.clusters.len() as u32;
            l.top.sphere = writer.put(&mut part, &self.raw, l.top.tris(&self.raw.tris), NONE, 0);
        }
        let mut reducer = Reducer::new(self.raw.points.len());
        let mut owner = vec![NO; self.places];
        let (mut links, mut edges) = (Links::default(), Edges::default());
        let (mut next, mut ends, mut at) = (Vec::<[u32; 3]>::new(), Vec::new(), Vec::new());
        let (mut old, mut new) = (Vec::<[u32; 3]>::new(), Vec::<[u32; 3]>::new());
        let (mut old_samples, mut next_samples) = (Vec::<Sample>::new(), Vec::<Sample>::new());
        let mut force = false;
        for _ in 0..if last { usize::MAX } else { LEVELS } {
            if self.live.len() < 2 {
                break;
            }
            links.clear();
            edges.rim.clear();
            for (i, l) in self.live.iter().enumerate() {
                edges.put(i as u32, l.top.tris(&self.raw.tris), &self.place);
            }
            edges.meet(|a, b| links.put(a, b));
            let (group, groups) = links.groups(self.live.len());
            let mut members: Vec<Vec<u32>> = vec![Vec::new(); groups];
            owner.fill(NO);
            for (i, g) in group.iter().enumerate() {
                members[*g as usize].push(i as u32);
                let l = &self.live[i];
                for v in l.top.tris(&self.raw.tris).iter().flatten() {
                    let o = &mut owner[self.place[*v as usize] as usize];
                    *o = if *o == NO || *o == *g { *g } else { MANY };
                }
            }
            next.clear();
            next_samples.clear();
            let mut live = Vec::with_capacity(self.live.len() / 2 + 8);
            let mut fewer = false;
            for g in members {
                old.clear();
                old_samples.clear();
                for m in &g {
                    let l = &self.live[*m as usize];
                    old.extend_from_slice(l.top.tris(&self.raw.tris));
                    old_samples.extend_from_slice(l.top.samples(&self.raw.samples));
                }
                // Full clusters come of it, or as good as.
                let most = (old.len() / 2).div_ceil(TRIANGLES) * TRIANGLES;
                new.clear();
                let corners = Corners { points: &self.raw.points, normals: &self.raw.normals, uvs: &self.raw.uvs, colors: &self.raw.colors, place: &self.place };
                let floor = g.iter().map(|m| self.live[*m as usize].top.error).fold(0.0, f32::max);
                let error = if most < old.len() {
                    reducer.reduce(&corners, &old, &old_samples, most / TRIANGLES * SAMPLES, floor, |p| owner[p as usize] == MANY || held[p as usize], most, force, &mut new)
                } else {
                    0.0
                };
                if most >= old.len() || new.len() * 10 > old.len() * 9 || new.len().div_ceil(TRIANGLES) >= g.len() {
                    // Another group may do better the next time.
                    for m in g {
                        let l = &self.live[m as usize];
                        let first = next.len() as u32;
                        next.extend_from_slice(l.top.tris(&self.raw.tris));
                        let first_sample = next_samples.len() as u32;
                        next_samples.extend_from_slice(l.top.samples(&self.raw.samples));
                        live.push(Live { top: Top { first, first_sample, ..l.top }, new: l.new });
                    }
                    continue;
                }
                fewer = true;
                let id = part.groups.len() as u32;
                let sphere = around(g.iter().map(|m| self.live[*m as usize].top.sphere));
                let level = 1 + g.iter().map(|m| self.live[*m as usize].top.level).max().unwrap();
                part.groups.push(Group { sphere, error });
                for m in &g {
                    let l = &self.live[*m as usize];
                    if l.new {
                        part.clusters[l.top.id as usize].parent = id;
                    } else {
                        part.parents.push((l.top.id, id));
                    }
                }
                at.clear();
                at.extend(centres(&self.raw.points, &new));
                ends.clear();
                split(&mut at, TRIANGLES, 0.5, &mut ends);
                let mut from = 0;
                for end in ends.iter().filter(|e| **e > 0) {
                    let first = next.len();
                    next.extend(at[from..*end].iter().map(|a| new[a.item as usize]));
                    let first_sample = next_samples.len();
                    for a in &at[from..*end] {
                        next_samples.extend_from_slice(reducer.kept_by(a.item as usize));
                    }
                    from = *end;
                    let own = part.clusters.len() as u32;
                    writer.put(&mut part, &self.raw, &next[first..], id, level);
                    let top = Top {
                        id: own,
                        first: first as u32,
                        count: (next.len() - first) as u32,
                        first_sample: first_sample as u32,
                        samples: (next_samples.len() - first_sample) as u32,
                        level,
                        error,
                        sphere,
                    };
                    live.push(Live { top, new: true });
                }
            }
            self.live = live;
            std::mem::swap(&mut self.raw.tris, &mut next);
            std::mem::swap(&mut self.raw.samples, &mut next_samples);
            if !fewer && (force || !last) {
                break;
            }
            force = !fewer;
        }
        if !last {
            let mut vertex = vec![NO; self.places];
            self.place.iter().enumerate().for_each(|(v, p)| vertex[*p as usize] = v as u32);
            let names = &self.raw.names;
            part.top_tris = self.raw.tris.iter().map(|t| t.map(|v| names[v as usize])).collect();
            part.top_samples = self.raw.samples.iter().map(|s| Sample { at: names[vertex[s.at as usize] as usize], ..*s }).collect();
            part.tops = self.live.iter().map(|l| Top { id: if l.new { l.top.id | OWN } else { l.top.id }, ..l.top }).collect();
        }
        part
    }
}

impl Top {
    pub fn tris<'a>(&self, all: &'a [[u32; 3]]) -> &'a [[u32; 3]] {
        &all[self.first as usize..(self.first + self.count) as usize]
    }
    pub fn samples<'a>(&self, all: &'a [Sample]) -> &'a [Sample] {
        &all[self.first_sample as usize..(self.first_sample + self.samples) as usize]
    }
}

fn centres(points: &[[f32; 3]], tris: &[[u32; 3]]) -> Vec<At> {
    tris.iter()
        .enumerate()
        .map(|(i, t)| {
            let [a, b, c] = t.map(|v| points[v as usize]);
            At { p: [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) * (1.0 / 3.0)), item: i as u32 }
        })
        .collect()
}

/// A sphere that holds them all, if not the smallest.
pub fn around(spheres: impl Iterator<Item = [f32; 4]> + Clone) -> [f32; 4] {
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    for s in spheres.clone() {
        for k in 0..3 {
            lo[k] = lo[k].min(s[k] - s[3]);
            hi[k] = hi[k].max(s[k] + s[3]);
        }
    }
    let m = [0, 1, 2].map(|k| (lo[k] + hi[k]) * 0.5);
    let far = |s: [f32; 4]| (0..3).map(|k| (s[k] - m[k]) * (s[k] - m[k])).sum::<f32>().sqrt() + s[3];
    // A little more, for what rounding takes.
    [m[0], m[1], m[2], spheres.map(far).fold(0.0, f32::max) * 1.000_01]
}

struct Writer {
    number: Vec<u32>,
    used: Vec<u32>,
}

impl Writer {
    /// Gives its sphere.
    fn put(&mut self, part: &mut Part, raw: &Raw, tris: &[[u32; 3]], made: u32, level: u32) -> [f32; 4] {
        let (first_vertex, first_triangle) = (part.vertices.len() as u32, part.triangles.len() as u32 / 3);
        self.used.clear();
        for v in tris.iter().flatten() {
            let n = &mut self.number[*v as usize];
            if *n == NO {
                *n = self.used.len() as u32;
                self.used.push(*v);
                part.vertices.push(raw.names[*v as usize]);
            }
            part.triangles.push(*n as u8);
        }
        let sphere = around(self.used.iter().map(|v| {
            let p = raw.points[*v as usize];
            [p[0], p[1], p[2], 0.0]
        }));
        self.used.iter().for_each(|v| self.number[*v as usize] = NO);
        part.clusters.push(Cluster {
            sphere,
            cone: cone(&raw.points, tris),
            made,
            parent: NONE,
            first_vertex,
            first_triangle,
            vertices: self.used.len() as u8,
            triangles: tris.len() as u8,
            level: level as u8,
            pad: 0,
        });
        sphere
    }
}

fn cone(points: &[[f32; 3]], tris: &[[u32; 3]]) -> [i8; 4] {
    let mut normals = [[0.0f32; 3]; TRIANGLES];
    let mut sum = [0.0f32; 3];
    for (n, t) in normals.iter_mut().zip(tris) {
        let [a, b, c] = t.map(|v| points[v as usize]);
        let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
        let x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let l = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
        if l > 0.0 {
            *n = x.map(|v| v / l);
            (0..3).for_each(|k| sum[k] += n[k]);
        }
    }
    let l = (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt();
    const NEVER: [i8; 4] = [0, 0, 0, 127];
    if l < 1e-3 {
        return NEVER;
    }
    let axis = sum.map(|v| (v / l * 127.0).round() as i8);
    let a = axis.map(|v| v as f32 / 127.0);
    let least = normals[..tris.len()].iter().filter(|n| **n != [0.0; 3]).map(|n| n[0] * a[0] + n[1] * a[1] + n[2] * a[2]).fold(1.0, f32::min);
    if least <= 0.1 {
        return NEVER;
    }
    // The sine of the angle they spread by, rounded up past what the rounded axis is off.
    let sine = (1.0 - least * least).max(0.0).sqrt() + 0.02;
    [axis[0], axis[1], axis[2], ((sine * 127.0).ceil() as i32).min(127) as i8]
}

/// Edges between clusters: those that a cluster has only one side of.
#[derive(Default)]
struct Edges {
    own: Vec<(u64, u32)>,
    rim: Vec<(u64, u32)>,
    slots: Vec<(u64, u32)>,
}

const EMPTY: u64 = u64::MAX;

impl Edges {
    fn put(&mut self, cluster: u32, tris: &[[u32; 3]], place: &[u32]) {
        self.own.clear();
        self.own.resize(512, (EMPTY, 0));
        let mut kept = [0u16; TRIANGLES * 3];
        let mut edges = 0;
        for t in tris {
            let p = t.map(|v| place[v as usize]);
            for (a, b) in [(p[0], p[1]), (p[1], p[2]), (p[2], p[0])] {
                let key = (a.min(b) as u64) << 32 | a.max(b) as u64;
                let mut s = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 55) as usize;
                while self.own[s].0 != key && self.own[s].0 != EMPTY {
                    s = (s + 1) & 511;
                }
                if self.own[s].0 == EMPTY {
                    kept[edges] = s as u16;
                    edges += 1;
                }
                self.own[s] = (key, self.own[s].1 + 1);
            }
        }
        self.rim.extend(kept[..edges].iter().map(|s| self.own[*s as usize]).filter(|e| e.1 == 1).map(|e| (e.0, cluster)));
    }

    /// Tells of every two clusters with an edge in common, and then has only the edges that met no other.
    fn meet(&mut self, mut with: impl FnMut(u32, u32)) {
        let mask = (self.rim.len() * 2).next_power_of_two().max(8) - 1;
        self.slots.clear();
        self.slots.resize(mask + 1, (EMPTY, 0));
        for (key, cluster) in &self.rim {
            let mut s = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 32) as usize & mask;
            while self.slots[s].0 != *key && self.slots[s].0 != EMPTY {
                s = (s + 1) & mask;
            }
            let slot = &mut self.slots[s];
            if slot.0 == EMPTY {
                *slot = (*key, *cluster);
            } else {
                if slot.1 != NO {
                    with(slot.1, *cluster);
                }
                slot.1 = NO;
            }
        }
    }

    fn left(&self) -> impl Iterator<Item = [u32; 2]> + '_ {
        self.slots.iter().filter(|s| s.0 != EMPTY && s.1 != NO).map(|s| [(s.0 >> 32) as u32, s.0 as u32])
    }
}

/// The mesh's vertices in numbers of a tile's own.
pub struct Names {
    slots: Vec<(u32, u32)>,
    mask: u32,
    pub names: Vec<u32>,
}

impl Names {
    pub fn new(most: usize) -> Names {
        let size = (most * 2).next_power_of_two().max(8);
        Names { slots: vec![(NO, 0); size], mask: size as u32 - 1, names: Vec::new() }
    }

    #[inline(always)]
    pub fn number(&mut self, v: u32) -> u32 {
        let mut s = v.wrapping_mul(0x9e37_79b1) >> 7 & self.mask;
        loop {
            let slot = self.slots[s as usize];
            if slot.0 == v {
                return slot.1;
            }
            if slot.0 == NO {
                self.slots[s as usize] = (v, self.names.len() as u32);
                self.names.push(v);
                return self.names.len() as u32 - 1;
            }
            s = (s + 1) & self.mask;
        }
    }
}

impl Raw {
    pub fn take(&mut self, mesh: &crate::Mesh, names: Vec<u32>) {
        self.points = names.iter().map(|v| mesh.positions[*v as usize]).collect();
        if !mesh.normals.is_empty() {
            self.normals = names.iter().map(|v| mesh.normals[*v as usize]).collect();
        }
        if !mesh.uvs.is_empty() {
            self.uvs = names.iter().map(|v| mesh.uvs[*v as usize]).collect();
        }
        if !mesh.colors.is_empty() {
            self.colors = names.iter().map(|v| tint(mesh.colors[*v as usize])).collect();
        }
        self.names = names;
    }
}
