//! What light that gets into a mesh meets there, measured once per vertex: how curved the surface is, which says how far past the
//! edge of the shade it reaches, and how thick the body is behind it (`mesh/subsurface.wgsl`).

use crate::geometry::MeshData;
use bytemuck::{Pod, Zeroable};
use glam::Vec3;
use std::collections::{HashMap, HashSet};

/// A vertex's share, as `mesh/vertex.wgsl` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Pod, Zeroable)]
pub struct Within {
    /// One over the radius it is curved by, in the mesh's own units.
    pub curved: f32,
    /// How far it is straight in from here to where it ends. -1 on a mesh that is open: a sheet, or the face of something solid.
    /// [`TWICE`] on a sheet that has each of its triangles both ways around, as a blade of grass.
    pub depth: f32,
    /// How near an edge and a crease are: 1 on one, 0 as far from it as the mesh was looked at, less beyond.
    pub near: [f32; 2],
}

impl Within {
    /// Of a mesh nobody measured.
    pub const UNKNOWN: Within = Within { curved: 0.0, depth: -2.0, near: [FAR; 2] };
}

/// Where nothing bends.
const FAR: f32 = -0.6;

/// What `ms_model::detail::wear` found, as a distance: from a clean edge of 90 degrees it falls in a straight line from 0.75 to 0.2
/// at half the radius, and a line is what triangles say exactly, however large they are. A blunter edge begins lower.
pub fn near(bend: f32) -> f32 {
    if bend > 0.2 { (bend - 0.2) / 0.55 } else { 3.0 * bend + FAR }
}

const TWICE: f32 = -0.5;

/// How often what the vertices found is evened out among neighbours: one way in says little of the light that takes all of them.
const EVENED: usize = 4;

pub fn measure(m: &MeshData) -> Vec<Within> {
    let count = m.positions.len();
    let indices: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..count as u32).collect());
    // Corners in one place are one, whatever their normals and uvs.
    let mut places: HashMap<[u32; 3], u32> = HashMap::with_capacity(count);
    let mut points: Vec<Vec3> = Vec::new();
    let place: Vec<u32> = m
        .positions
        .iter()
        .map(|p| {
            *places.entry(p.map(|v| (v + 0.0).to_bits())).or_insert_with(|| {
                points.push(Vec3::from(*p));
                points.len() as u32 - 1
            })
        })
        .collect();
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(indices.len() / 3);
    let mut facing = vec![Vec3::ZERO; points.len()];
    let mut curved = vec![(0.0f32, 0.0f32); points.len()];
    let mut whole: Vec<u32> = (0..points.len() as u32).collect();
    for t in indices.as_chunks::<3>().0 {
        if t.iter().any(|i| *i as usize >= count) {
            continue;
        }
        let at = t.map(|i| place[i as usize]);
        let p = at.map(|i| points[i as usize]);
        let area = (p[1] - p[0]).cross(p[2] - p[0]);
        let face = area.normalize_or_zero();
        if face == Vec3::ZERO {
            continue;
        }
        tris.push(at);
        at.iter().for_each(|i| facing[*i as usize] += area);
        let first = root(&mut whole, at[0]);
        for i in &at[1..] {
            let other = root(&mut whole, *i);
            whole[other as usize] = first;
        }
        let n = t.map(|i| m.normals.get(i as usize).map_or(face, |n| Vec3::from(*n).normalize_or_zero()));
        // Normals smoothed over a hard edge stand for no round shape.
        if n.iter().all(|n| n.dot(face).abs() > 0.7) {
            for (a, b) in [(0, 1), (1, 2), (2, 0)] {
                let along = p[b] - p[a];
                let bend = (n[b] - n[a]).dot(along).abs() / along.length_squared().max(1e-30);
                for i in [at[a], at[b]] {
                    curved[i as usize].0 += bend;
                    curved[i as usize].1 += 1.0;
                }
            }
        }
    }
    let mut curved: Vec<f32> = curved.iter().map(|(sum, n)| sum / n.max(1.0)).collect();

    let tree = Tree::new(&points, &tris);
    let size = m.bounding_sphere().1;
    // Aside a little, or rays along a mesh's own edges slip between its triangles.
    let aside = Vec3::new(0.0131, 0.0077, 0.0109);
    let mut depth: Vec<Option<f32>> = (0..points.len())
        .map(|i| {
            let into = (-facing[i].normalize_or_zero() + aside).normalize_or_zero();
            tree.out(points[i], into, i as u32, size * 1e-5)
        })
        .collect();
    let from_least = |t: &[u32; 3]| {
        let first = (0..3).min_by_key(|i| t[*i]).unwrap();
        [t[first], t[(first + 1) % 3], t[(first + 2) % 3]]
    };
    let known: HashSet<[u32; 3]> = tris.iter().map(from_least).collect();
    let once: HashSet<u32> = tris
        .iter()
        .filter(|t| !known.contains(&from_least(&[t[0], t[2], t[1]])))
        .map(|t| root(&mut whole, t[0]))
        .collect();
    // A piece most ways in never come out of is open.
    let mut pieces: HashMap<u32, (u32, u32, f32)> = HashMap::new();
    for (i, d) in depth.iter().enumerate() {
        let piece = pieces.entry(root(&mut whole, i as u32)).or_default();
        piece.0 += 1;
        if let Some(d) = d {
            piece.1 += 1;
            piece.2 += d;
        }
    }
    for i in 0..points.len() {
        let (all, found, sum) = pieces[&root(&mut whole, i as u32)];
        if !once.contains(&root(&mut whole, i as u32)) {
            depth[i] = Some(TWICE);
        } else if found * 2 < all || found == 0 {
            depth[i] = None;
        } else if depth[i].is_none() {
            depth[i] = Some(sum / found as f32);
        }
    }
    let mut depth: Vec<f32> = depth.into_iter().map(|d| d.unwrap_or(-1.0)).collect();
    for _ in 0..EVENED {
        even_out(&mut curved, &tris);
        even_out(&mut depth, &tris);
    }
    place.iter().map(|i| Within { curved: curved[*i as usize], depth: depth[*i as usize], ..Within::UNKNOWN }).collect()
}

fn root(whole: &mut [u32], mut i: u32) -> u32 {
    while whole[i as usize] != i {
        whole[i as usize] = whole[whole[i as usize] as usize];
        i = whole[i as usize];
    }
    i
}

/// Halfway to the average of each point's neighbours.
fn even_out(of: &mut [f32], tris: &[[u32; 3]]) {
    let mut around = vec![(0.0f32, 0.0f32); of.len()];
    for t in tris {
        let sum: f32 = t.iter().map(|i| of[*i as usize]).sum();
        for i in t {
            let a = &mut around[*i as usize];
            a.0 += sum - of[*i as usize];
            a.1 += 2.0;
        }
    }
    of.iter_mut().zip(around).filter(|(_, a)| a.1 > 0.0).for_each(|(v, a)| *v = 0.5 * (*v + a.0 / a.1));
}

/// Triangles by where they are, for rays.
struct Tree<'a> {
    points: &'a [Vec3],
    tris: Vec<[u32; 3]>,
    nodes: Vec<Node>,
}

struct Node {
    lo: Vec3,
    hi: Vec3,
    /// Its triangles; with none, its second child, whose sibling comes right after itself.
    first: u32,
    count: u32,
}

const LEAF: usize = 4;

impl<'a> Tree<'a> {
    fn new(points: &'a [Vec3], tris: &[[u32; 3]]) -> Tree<'a> {
        let mut tree = Tree { points, tris: Vec::with_capacity(tris.len()), nodes: Vec::with_capacity(tris.len()) };
        let mut parts: Vec<(Vec3, [u32; 3])> = tris.iter().map(|t| (t.iter().map(|i| points[*i as usize]).sum::<Vec3>(), *t)).collect();
        if !parts.is_empty() {
            tree.grow(&mut parts);
        }
        tree
    }

    fn grow(&mut self, parts: &mut [(Vec3, [u32; 3])]) {
        let (mut lo, mut hi) = (Vec3::INFINITY, Vec3::NEG_INFINITY);
        let (mut from, mut to) = (lo, hi);
        for (middle, t) in parts.iter() {
            (from, to) = (from.min(*middle), to.max(*middle));
            for i in t {
                (lo, hi) = (lo.min(self.points[*i as usize]), hi.max(self.points[*i as usize]));
            }
        }
        let at = self.nodes.len();
        self.nodes.push(Node { lo, hi, first: self.tris.len() as u32, count: parts.len() as u32 });
        if parts.len() <= LEAF {
            self.tris.extend(parts.iter().map(|p| p.1));
            return;
        }
        let axis = (to - from).max_position();
        let half = parts.len() / 2;
        parts.select_nth_unstable_by(half, |a, b| a.0[axis].total_cmp(&b.0[axis]));
        let (left, right) = parts.split_at_mut(half);
        self.grow(left);
        self.nodes[at].first = self.nodes.len() as u32;
        self.nodes[at].count = 0;
        self.grow(right);
    }

    /// How far it is from `p`, a point of the mesh, along `way` to where a ray leaves it. None where it doesn't, or meets a face from outside first.
    fn out(&self, p: Vec3, way: Vec3, own: u32, nearest: f32) -> Option<f32> {
        if self.nodes.is_empty() || way == Vec3::ZERO {
            return None;
        }
        let over = way.recip();
        let mut best = (f32::INFINITY, false);
        let mut stack = [0u32; 64];
        let mut n = 1;
        while n > 0 {
            n -= 1;
            let at = stack[n];
            let node = &self.nodes[at as usize];
            let (a, b) = ((node.lo - p) * over, (node.hi - p) * over);
            if a.min(b).max_element().max(0.0) > a.max(b).min_element().min(best.0) {
                continue;
            }
            if node.count == 0 {
                let near_first = self.nodes[at as usize + 1].lo.dot(way) + self.nodes[at as usize + 1].hi.dot(way) < self.nodes[node.first as usize].lo.dot(way) + self.nodes[node.first as usize].hi.dot(way);
                let (near, far) = if near_first { (at + 1, node.first) } else { (node.first, at + 1) };
                stack[n] = far;
                stack[n + 1] = near;
                n += 2;
                continue;
            }
            for t in &self.tris[node.first as usize..(node.first + node.count) as usize] {
                if t.contains(&own) {
                    continue;
                }
                let [a, b, c] = t.map(|i| self.points[i as usize]);
                let (ab, ac) = (b - a, c - a);
                let q = way.cross(ac);
                let det = ab.dot(q);
                if det == 0.0 {
                    continue;
                }
                let to = p - a;
                let u = to.dot(q) / det;
                let r = to.cross(ab);
                let v = way.dot(r) / det;
                let d = ac.dot(r) / det;
                if u >= 0.0 && v >= 0.0 && u + v <= 1.0 && d > nearest && d < best.0 {
                    best = (d, ab.cross(ac).dot(way) > 0.0);
                }
            }
        }
        best.1.then_some(best.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ball(radius: f32, n: u32) -> MeshData {
        let mut m = MeshData::default();
        for j in 0..=n {
            for i in 0..=2 * n {
                let (up, turn) = (std::f32::consts::PI * j as f32 / n as f32, std::f32::consts::PI * (i % (2 * n)) as f32 / n as f32);
                let d = [up.sin() * turn.cos(), up.cos(), up.sin() * turn.sin()];
                // Both poles are one point each.
                let d = if j == 0 || j == n { [0.0, d[1].signum(), 0.0] } else { d };
                m.normals.push(d);
                m.positions.push(d.map(|v| v * radius));
            }
        }
        let row = 2 * n + 1;
        m.indices = Some((0..n).flat_map(|j| (0..2 * n).flat_map(move |i| [j * row + i, j * row + i + 1, (j + 1) * row + i, j * row + i + 1, (j + 1) * row + i + 1, (j + 1) * row + i])).collect());
        m
    }

    #[test]
    fn a_ball_is_as_thick_as_it_is_wide() {
        for radius in [0.02, 3.0] {
            for w in measure(&ball(radius, 24)) {
                assert!((w.curved * radius - 1.0).abs() < 0.05, "{w:?}");
                assert!((w.depth / radius - 2.0).abs() < 0.1, "{w:?}");
            }
        }
    }

    #[test]
    fn a_sheet_has_no_far_side() {
        let sheet = MeshData {
            positions: vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
            normals: vec![[0.0, 0.0, 1.0]; 4],
            indices: Some(vec![0, 1, 2, 0, 2, 3]),
            ..Default::default()
        };
        assert!(measure(&sheet).iter().all(|w| *w == Within { depth: -1.0, ..Within::UNKNOWN }));
        let both = MeshData { indices: Some(vec![0, 1, 2, 0, 2, 3, 2, 1, 0, 0, 3, 2]), ..sheet };
        assert!(measure(&both).iter().all(|w| *w == Within { depth: TWICE, ..Within::UNKNOWN }));
        assert!(measure(&MeshData::default()).is_empty());
    }
}
