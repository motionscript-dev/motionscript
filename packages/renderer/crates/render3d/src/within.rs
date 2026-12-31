//! What light that gets into a mesh meets there, measured per vertex: how curved the surface is, which says how far past the
//! edge of the shade it reaches, and how thick the body is behind it (`mesh/subsurface.wgsl`).
//!
//! A mesh that moves is measured each frame, so what hangs on its triangles alone is worked out once (`Net`), and a large one
//! is asked at a couple of thousand places, which its vertices share. Nothing hangs on what was drawn before.

use crate::geometry::MeshData;
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec3};
use ms_model::fast::FastMap;
use std::collections::HashMap;

/// A vertex's share, as `mesh/vertex.wgsl` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Pod, Zeroable)]
pub struct Within {
    /// One over the radius it is curved by, in the mesh's own units.
    pub curved: f32,
    /// How far it is straight in from here to where it ends. -1 on a mesh that is open: a sheet, or the face of something solid.
    /// [`TWICE`] on a sheet that has each of its triangles both ways around, as a blade of grass.
    pub depth: f32,
    /// Of a body that moves, the way it faces (`octahedral`, 2 on one that doesn't) and where it is before it does.
    pub facing: [f32; 2],
    pub at: [f32; 3],
}

impl Within {
    /// Of a mesh nobody measured.
    pub const UNKNOWN: Within = Within { curved: 0.0, depth: -2.0, facing: [2.0; 2], at: [0.0; 3] };
}

/// A direction as two numbers from -1 to 1: laid out on an octahedron, unfolded.
pub fn octahedral(n: Vec3) -> [f32; 2] {
    let n = n / (n.x.abs() + n.y.abs() + n.z.abs()).max(1e-20);
    if n.z >= 0.0 { [n.x, n.y] } else { [(1.0 - n.y.abs()).copysign(n.x), (1.0 - n.x.abs()).copysign(n.y)] }
}

const TWICE: f32 = -0.5;
const NONE: u32 = u32::MAX;
/// How many places of a mesh are asked, about.
const PLACES: usize = 2000;
/// How many vertices share one place of the next coarser net.
const SHARED: usize = 7;
/// How often what was found is evened out among neighbours: on the coarsest net, and on each finer one, where that is only what is
/// left of the steps between places.
const EVENED: [usize; 2] = [4, 2];

/// Each of `count` things as the first that is the same, by three numbers each.
fn weld(count: usize, of: impl Fn(usize) -> [u32; 3], into: &mut Vec<u32>) -> usize {
    let size = (count * 2).next_power_of_two().max(2);
    let mut table = vec![NONE; size];
    let mut firsts: Vec<[u32; 3]> = Vec::with_capacity(count);
    into.clear();
    for i in 0..count {
        let k = of(i);
        let mut h = k.iter().fold(0u64, |h, v| (h.rotate_left(5) ^ *v as u64).wrapping_mul(0x517c_c1b7_2722_0a95));
        h ^= h >> 32;
        let mut at = h as usize & (size - 1);
        loop {
            match table[at] {
                NONE => {
                    table[at] = firsts.len() as u32;
                    into.push(firsts.len() as u32);
                    firsts.push(k);
                    break;
                }
                f if firsts[f as usize] == k => {
                    into.push(f);
                    break;
                }
                _ => at = (at + 1) & (size - 1),
            }
        }
    }
    firsts.len()
}

fn bits(v: [f32; 3]) -> [u32; 3] {
    v.map(|v| (v + 0.0).to_bits())
}

/// Points and which are next to each other.
#[derive(Default)]
struct Graph {
    points: usize,
    edges: Vec<[u32; 2]>,
    over: Vec<f32>,
}

impl Graph {
    fn new(points: usize, mut edges: Vec<[u32; 2]>) -> Graph {
        edges.iter_mut().for_each(|e| e.sort_unstable());
        edges.sort_unstable();
        edges.dedup();
        edges.retain(|e| e[0] != e[1]);
        let mut over = vec![0.0f32; points];
        edges.iter().flatten().for_each(|i| over[*i as usize] += 1.0);
        over.iter_mut().for_each(|n| *n = if *n > 0.0 { 1.0 / *n } else { 0.0 });
        Graph { points, edges, over }
    }

    /// Halfway to the average of each point's neighbours, so many `times`.
    fn even_out(&self, of: &mut [[f32; 2]], times: usize) {
        let mut around = vec![[0.0f32; 2]; self.points];
        for _ in 0..times {
            around.fill([0.0; 2]);
            for [a, b] in &self.edges {
                let (a, b) = (*a as usize, *b as usize);
                for k in 0..2 {
                    around[a][k] += of[b][k];
                    around[b][k] += of[a][k];
                }
            }
            for ((v, a), over) in of.iter_mut().zip(&around).zip(&self.over) {
                if *over > 0.0 {
                    *v = [0.5 * (v[0] + a[0] * over), 0.5 * (v[1] + a[1] * over)];
                }
            }
        }
    }

    /// Groups of about `SHARED` neighbours: whose each point is, and how those lie.
    fn coarser(&self) -> (Vec<u32>, Graph) {
        let mut from = vec![0u32; self.points + 1];
        self.edges.iter().flatten().for_each(|i| from[*i as usize + 1] += 1);
        (0..self.points).for_each(|i| from[i + 1] += from[i]);
        let mut next = from.clone();
        let mut near = vec![0u32; self.edges.len() * 2];
        for [a, b] in &self.edges {
            for (i, j) in [(*a, *b), (*b, *a)] {
                near[next[i as usize] as usize] = j;
                next[i as usize] += 1;
            }
        }
        let mut group = vec![NONE; self.points];
        let mut count = 0;
        let mut found = Vec::new();
        for i in 0..self.points {
            if group[i] != NONE {
                continue;
            }
            found.clear();
            found.push(i as u32);
            group[i] = count;
            let mut at = 0;
            while at < found.len() && found.len() < SHARED {
                let p = found[at] as usize;
                for j in &near[from[p] as usize..from[p + 1] as usize] {
                    if group[*j as usize] == NONE && found.len() < SHARED {
                        group[*j as usize] = count;
                        found.push(*j);
                    }
                }
                at += 1;
            }
            count += 1;
        }
        let edges = self.edges.iter().map(|e| e.map(|i| group[i as usize])).collect();
        let graph = Graph::new(count as usize, edges);
        (group, graph)
    }
}

/// What of a mesh hangs on its triangles, and on which of its corners lie in one place.
pub struct Net {
    /// Its triangles by place, in the order of `tree`. The points of `fine` are its corners: those of one place that share a normal are one.
    tris: Vec<[u32; 3]>,
    tree: Vec<Node>,
    fine: Graph,
    /// Whose each point of the net before is, and each coarser net.
    coarse: Vec<(Vec<u32>, Graph)>,
    /// The triangles to ask at, whose point of the coarsest net each tells of, and which piece that is of.
    asked: Vec<(u32, u32)>,
    piece: Vec<u32>,
    pieces: usize,
    /// The pieces that have each triangle both ways around.
    twice: Vec<bool>,
    /// Those whose corners all lie on their rim, as a leaf's: they hold nothing in, and a way in only meets what is behind.
    flat: Vec<bool>,
}

/// Nets by their triangles, and the frame each was last used in.
#[derive(Default)]
pub struct Nets(HashMap<u64, (std::sync::Arc<Net>, u64)>);

impl Nets {
    pub fn retire(&mut self, frame: u64) {
        self.0.retain(|_, n| n.1 + 60 > frame);
    }
}

pub fn measure(m: &MeshData, nets: &mut Nets, frame: u64) -> Vec<Within> {
    let count = m.positions.len();
    let mut place = Vec::with_capacity(count);
    let places = weld(count, |i| bits(m.positions[i]), &mut place);
    let mut corner = Vec::with_capacity(count);
    let has_normals = m.normals.len() == count;
    let corners = weld(count, |i| if has_normals { let n = bits(m.normals[i]); [place[i], n[0] ^ n[2].rotate_left(11), n[1]] } else { [place[i], 0, 0] }, &mut corner);
    let key = [&place, &corner].into_iter().chain(&m.indices).fold(count as u64, |h, of| {
        let (pairs, rest) = of.as_chunks::<2>();
        pairs.iter().copied().chain(rest.first().map(|v| [*v, NONE])).fold(h, |h, [a, b]| (h.rotate_left(5) ^ a as u64 ^ (b as u64) << 32).wrapping_mul(0x517c_c1b7_2722_0a95))
    });

    let mut points = vec![Vec3::ZERO; places];
    let mut normals = vec![Vec3::ZERO; corners];
    for i in 0..count {
        points[place[i] as usize] = Vec3::from(m.positions[i]);
        if has_normals {
            normals[corner[i] as usize] = Vec3::from(m.normals[i]).normalize_or_zero();
        }
    }
    let of = nets.0.entry(key).or_insert_with(|| (std::sync::Arc::new(Net::new(m, &points, &place, &corner, corners)), frame));
    of.1 = frame;
    let net = of.0.clone();

    // How curved: by how the normals of neighbours part. Those smoothed over a hard edge stand for no round shape.
    let mut at = vec![NONE; corners];
    (0..count).for_each(|i| at[corner[i] as usize] = place[i]);
    let mut found = vec![[0.0f32; 2]; corners];
    if has_normals {
        let mut sums = vec![[0.0f32; 2]; corners];
        for [a, b] in &net.fine.edges {
            let (a, b) = (*a as usize, *b as usize);
            let along = points[at[b] as usize] - points[at[a] as usize];
            let square = along.length_squared();
            if normals[a].dot(normals[b]) > 0.5 && square > 0.0 {
                let bend = (normals[b] - normals[a]).dot(along).abs() / square;
                for i in [a, b] {
                    sums[i] = [sums[i][0] + bend, sums[i][1] + 1.0];
                }
            }
        }
        found.iter_mut().zip(&sums).for_each(|(f, s)| f[0] = s[0] / s[1].max(1.0));
    }
    let mut all = vec![found];
    for (group, graph) in &net.coarse {
        let from = all.last().unwrap();
        let mut sums = vec![[0.0f32; 2]; graph.points];
        for (v, g) in from.iter().zip(group) {
            let s = &mut sums[*g as usize];
            *s = [s[0] + v[0], s[1] + 1.0];
        }
        all.push(sums.iter().map(|s| [s[0] / s[1].max(1.0), 0.0]).collect());
    }

    // How thick: from inside faces, straight in.
    let tree = Tree { points: &points, tris: &net.tris, nodes: net.fitted(&points) };
    let size = m.vertices().bounding_sphere().1;
    // Aside a little, or rays along a mesh's own edges slip between its triangles.
    let aside = Vec3::new(0.0131, 0.0077, 0.0109);
    let last = all.last_mut().unwrap();
    let mut sums = vec![[0.0f32; 2]; last.len()];
    let mut pieces = vec![(0u32, 0u32, 0.0f32); net.pieces];
    // `None` for a triangle that isn't asked. The corners of one, asked one after the other, share what is found.
    let ask = |(t, whose): &(u32, u32)| {
        let p = net.tris[*t as usize].map(|i| points[i as usize]);
        let face = (p[1] - p[0]).cross(p[2] - p[0]).normalize_or_zero();
        let piece = net.piece[*whose as usize] as usize;
        (face != Vec3::ZERO && !net.twice[piece] && !net.flat[piece]).then(|| tree.out((p[0] + p[1] + p[2]) / 3.0, (aside - face).normalize(), *t, size * 1e-5))
    };
    let depths = shared_out(&net.asked, |some| {
        let mut last = (NONE, None);
        some.iter()
            .map(|a| {
                if last.0 != a.0 {
                    last = (a.0, ask(a));
                }
                last.1
            })
            .collect()
    });
    for ((_, whose), depth) in net.asked.iter().zip(depths) {
        let Some(depth) = depth else { continue };
        let piece = net.piece[*whose as usize] as usize;
        pieces[piece].0 += 1;
        if let Some(d) = depth {
            pieces[piece] = (pieces[piece].0, pieces[piece].1 + 1, pieces[piece].2 + d);
            let s = &mut sums[*whose as usize];
            *s = [s[0] + d, s[1] + 1.0];
        }
    }
    for (i, v) in last.iter_mut().enumerate() {
        let piece = net.piece[i] as usize;
        let (asked, found, sum) = pieces[piece];
        // A piece most ways in never come out of is open.
        v[1] = match () {
            _ if net.twice[piece] => TWICE,
            _ if found == 0 || found * 2 < asked => -1.0,
            _ if sums[i][1] > 0.0 => sums[i][0] / sums[i][1],
            _ => sum / found as f32,
        };
    }
    for i in (0..all.len()).rev() {
        let graph = if i == 0 { &net.fine } else { &net.coarse[i - 1].1 };
        graph.even_out(&mut all[i], EVENED[(i < net.coarse.len()) as usize]);
        if i > 0 {
            let (finer, coarser) = all.split_at_mut(i);
            finer[i - 1].iter_mut().zip(&net.coarse[i - 1].0).for_each(|(v, g)| *v = coarser[0][*g as usize]);
        }
    }
    corner.iter().map(|i| Within { curved: all[0][*i as usize][0], depth: all[0][*i as usize][1], ..Within::UNKNOWN }).collect()
}

/// What `make` gives for each of `all`, in order, by several threads where there are many.
fn shared_out<T: Sync, R: Send>(all: &[T], make: impl Fn(&[T]) -> Vec<R> + Sync) -> Vec<R> {
    const EACH: usize = 6000;
    let threads = if cfg!(target_arch = "wasm32") { 1 } else { std::thread::available_parallelism().map_or(1, |n| n.get() / 2).min(8).min(all.len() / EACH) };
    if threads < 2 {
        return make(all);
    }
    std::thread::scope(|s| {
        let parts: Vec<_> = all.chunks(all.len().div_ceil(threads)).map(|some| s.spawn(|| make(some))).collect();
        parts.into_iter().flat_map(|p| p.join().unwrap()).collect()
    })
}

impl Net {
    fn new(m: &MeshData, points: &[Vec3], place: &[u32], corner: &[u32], corners: usize) -> Net {
        let count = place.len();
        let indices: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..count as u32).collect());
        let mut whole: Vec<u32> = (0..points.len() as u32).collect();
        let mut parts: Vec<(Vec3, [u32; 3], u32)> = Vec::with_capacity(indices.len() / 3);
        let mut by_corner = Vec::with_capacity(indices.len() / 3);
        for t in indices.as_chunks::<3>().0 {
            if t.iter().any(|i| *i as usize >= count) {
                continue;
            }
            let at = t.map(|i| place[i as usize]);
            if at[0] == at[1] || at[1] == at[2] || at[2] == at[0] {
                continue;
            }
            parts.push((at.iter().map(|i| points[*i as usize]).sum(), at, by_corner.len() as u32));
            by_corner.push(t.map(|i| corner[i as usize]));
            let first = root(&mut whole, at[0]);
            for i in &at[1..] {
                let other = root(&mut whole, *i);
                whole[other as usize] = first;
            }
        }
        let mut tree = Vec::new();
        let (mut tris, mut order) = (Vec::with_capacity(parts.len()), Vec::with_capacity(parts.len()));
        if !parts.is_empty() {
            grow(&mut parts, &mut tree, &mut tris, &mut order);
        }

        let from_least = |t: &[u32; 3]| {
            let first = (0..3).min_by_key(|i| t[*i]).unwrap();
            [t[first], t[(first + 1) % 3], t[(first + 2) % 3]]
        };
        let mut known: FastMap<[u32; 3], ()> = FastMap::default();
        tris.iter().for_each(|t| {
            known.insert(from_least(t), ());
        });
        let mut names = vec![NONE; points.len()];
        let mut twice = Vec::new();
        let mut of_place = vec![0u32; points.len()];
        for (i, p) in of_place.iter_mut().enumerate() {
            let name = &mut names[root(&mut whole, i as u32) as usize];
            if *name == NONE {
                *name = twice.len() as u32;
                twice.push(true);
            }
            *p = *name;
        }
        // A disc without a corner inside has two triangles less than corners, and nothing closed or bent around has so few.
        let mut room = vec![-2i64; twice.len()];
        of_place.iter().for_each(|p| room[*p as usize] += 1);
        for t in &tris {
            let piece = of_place[t[0] as usize] as usize;
            room[piece] -= 1;
            let twice = &mut twice[piece];
            *twice = *twice && known.contains_key(&from_least(&[t[0], t[2], t[1]]));
        }

        let edges = by_corner.iter().flat_map(|t| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]).collect();
        let fine = Graph::new(corners, edges);
        let mut coarse: Vec<(Vec<u32>, Graph)> = Vec::new();
        let mut whose: Vec<u32> = (0..corners as u32).collect();
        while whose.iter().max().map_or(0, |m| *m as usize + 1) > PLACES {
            let (group, graph) = coarse.last().map_or(&fine, |c| &c.1).coarser();
            // Loose triangles come together no further.
            if group.is_empty() || graph.points * 2 > group.len() {
                break;
            }
            whose.iter_mut().for_each(|w| *w = group[*w as usize]);
            coarse.push((group, graph));
        }
        let last = coarse.last().map_or(corners, |c| c.1.points);
        let mut piece = vec![0u32; last];
        for (c, p) in corner.iter().zip(place) {
            piece[whose[*c as usize] as usize] = of_place[*p as usize];
        }
        // Every triangle of a small mesh, and of a large one two at each place. In the order of the mesh: that of the tree hangs on where
        // the points were when this was made.
        let mut in_tree = vec![0u32; order.len()];
        order.iter().enumerate().for_each(|(at, t): (usize, &u32)| in_tree[*t as usize] = at as u32);
        let mut asked = Vec::new();
        let mut had = vec![0u8; last];
        for (t, c) in by_corner.iter().enumerate() {
            for c in if coarse.is_empty() { &c[..] } else { &c[..1] } {
                let w = whose[*c as usize];
                if coarse.is_empty() || had[w as usize] < 2 {
                    had[w as usize] += 1;
                    asked.push((in_tree[t], w));
                }
            }
        }
        Net { tris, tree, fine, coarse, asked, piece, pieces: twice.len(), flat: room.iter().map(|r| *r >= 0).collect(), twice }
    }

    /// The tree around where the points are now.
    fn fitted(&self, points: &[Vec3]) -> Vec<Node> {
        let mut nodes = self.tree.clone();
        for at in (0..nodes.len()).rev() {
            let n = nodes[at];
            let (lo, hi) = if n.count == 0 {
                let (a, b) = (&nodes[at + 1], &nodes[n.first as usize]);
                (a.lo.min(b.lo), a.hi.max(b.hi))
            } else {
                self.tris[n.first as usize..(n.first + n.count) as usize].iter().flatten().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(lo, hi), i| (lo.min(points[*i as usize]), hi.max(points[*i as usize])))
            };
            (nodes[at].lo, nodes[at].hi) = (lo, hi);
        }
        nodes
    }
}

/// How far `p` is from the mesh as it stands in the world, 0 inside of it.
pub fn away(m: &MeshData, world: &Mat4, p: Vec3) -> f32 {
    let points: Vec<Vec3> = m.positions.iter().map(|v| world.transform_point3(Vec3::from(*v)) - p).collect();
    let own: Vec<u32>;
    let indices = match &m.indices {
        Some(i) => i,
        None => {
            own = (0..points.len() as u32).collect();
            &own
        }
    };
    // Ways no edge of a made thing lies along.
    let ways = [Vec3::new(0.5377, 0.7321, 0.4186), Vec3::new(-0.6613, 0.2897, 0.6919), Vec3::new(0.1931, -0.8713, 0.4512)];
    let mut inside = [0i32; 3];
    let mut least = f32::INFINITY;
    for t in indices.as_chunks::<3>().0 {
        if t.iter().any(|i| *i as usize >= points.len()) {
            continue;
        }
        let [a, b, c] = t.map(|i| points[i as usize]);
        least = least.min(nearest(a, b, c).length_squared());
        for (n, way) in inside.iter_mut().zip(ways) {
            let (ab, ac) = (b - a, c - a);
            let q = way.cross(ac);
            let det = ab.dot(q);
            if det == 0.0 {
                continue;
            }
            let u = -a.dot(q) / det;
            let r = (-a).cross(ab);
            let v = way.dot(r) / det;
            if u >= 0.0 && v >= 0.0 && u + v <= 1.0 && ac.dot(r) / det > 0.0 {
                *n += if det > 0.0 { 1 } else { -1 };
            }
        }
    }
    if inside.iter().filter(|n| **n != 0).count() >= 2 { 0.0 } else { least.sqrt() }
}

/// The point of a triangle nearest to the origin.
fn nearest(a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let (ab, ac) = (b - a, c - a);
    let (d1, d2) = (-ab.dot(a), -ac.dot(a));
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let (d3, d4) = (-ab.dot(b), -ac.dot(b));
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return a + ab * (d1 / (d1 - d3));
    }
    let (d5, d6) = (-ab.dot(c), -ac.dot(c));
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return a + ac * (d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
        return b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
    }
    let over = 1.0 / (va + vb + vc);
    a + ab * (vb * over) + ac * (vc * over)
}

fn root(whole: &mut [u32], mut i: u32) -> u32 {
    while whole[i as usize] != i {
        whole[i as usize] = whole[whole[i as usize] as usize];
        i = whole[i as usize];
    }
    i
}

/// Triangles by where they are, for rays.
struct Tree<'a> {
    points: &'a [Vec3],
    tris: &'a [[u32; 3]],
    nodes: Vec<Node>,
}

#[derive(Clone, Copy)]
struct Node {
    lo: Vec3,
    hi: Vec3,
    /// Its triangles; with none, its second child, whose sibling comes right after itself.
    first: u32,
    count: u32,
}

const LEAF: usize = 4;

/// The tree of `parts`, each with its middle, whose boxes `Net::fitted` fills in.
fn grow(parts: &mut [(Vec3, [u32; 3], u32)], nodes: &mut Vec<Node>, tris: &mut Vec<[u32; 3]>, order: &mut Vec<u32>) {
    let at = nodes.len();
    nodes.push(Node { lo: Vec3::ZERO, hi: Vec3::ZERO, first: tris.len() as u32, count: parts.len() as u32 });
    if parts.len() <= LEAF {
        tris.extend(parts.iter().map(|p| p.1));
        order.extend(parts.iter().map(|p| p.2));
        return;
    }
    let (from, to) = parts.iter().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(a, b), p| (a.min(p.0), b.max(p.0)));
    let axis = (to - from).max_position();
    let half = parts.len() / 2;
    parts.select_nth_unstable_by(half, |a, b| a.0[axis].total_cmp(&b.0[axis]));
    let (left, right) = parts.split_at_mut(half);
    grow(left, nodes, tris, order);
    nodes[at].first = nodes.len() as u32;
    nodes[at].count = 0;
    grow(right, nodes, tris, order);
}

impl Tree<'_> {
    /// How far it is from `p`, on the triangle `own`, along `way` to where a ray leaves it. None where it doesn't, or meets a face from outside first.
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
            for i in node.first..node.first + node.count {
                if i == own {
                    continue;
                }
                let t = &self.tris[i as usize];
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

    fn measured(m: &MeshData) -> Vec<Within> {
        measure(m, &mut Nets::default(), 0)
    }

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
            for w in measured(&ball(radius, 24)) {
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
        assert!(measured(&sheet).iter().all(|w| *w == Within { depth: -1.0, ..Within::UNKNOWN }));
        let both = MeshData { indices: Some(vec![0, 1, 2, 0, 2, 3, 2, 1, 0, 0, 3, 2]), ..sheet };
        assert!(measured(&both).iter().all(|w| *w == Within { depth: TWICE, ..Within::UNKNOWN }));
        assert!(measured(&MeshData::default()).is_empty());
    }

    /// A box with faces of its own on each side.
    fn slab(size: Vec3) -> MeshData {
        let mut m = MeshData { indices: Some(Vec::new()), ..Default::default() };
        for axis in 0..3 {
            for sign in [-1.0, 1.0] {
                let n = Vec3::AXES[axis] * sign;
                let (u, v) = (Vec3::AXES[(axis + 1) % 3], Vec3::AXES[(axis + 2) % 3] * sign);
                let at = m.positions.len() as u32;
                for (a, b) in [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)] {
                    m.positions.push(((n + u * a + v * b) * 0.5 * size).to_array());
                    m.normals.push(n.to_array());
                }
                m.indices.as_mut().unwrap().extend([0, 1, 2, 0, 2, 3].map(|i| at + i));
            }
        }
        m
    }

    #[test]
    fn a_leaf_is_a_sheet_whatever_is_behind_it() {
        let mut m = MeshData::default();
        for k in 0..40 {
            let z = k as f32 * 0.1;
            m.positions.extend([[0.0, 0.0, z], [1.0, 0.0, z], [1.0, 1.0, z], [0.0, 1.0, z]]);
            m.normals.extend([[0.0, 0.0, 1.0]; 4]);
            m.indices.get_or_insert_default().extend([0, 1, 2, 0, 2, 3].map(|i| i + 4 * k));
        }
        assert!(measured(&m).iter().all(|w| w.depth == -1.0));
    }

    #[test]
    fn a_thin_box_is_as_thick_as_it_is_whatever_its_size() {
        for size in [0.01, 1.0, 100.0] {
            let within = measured(&slab(Vec3::new(1.0, 1.0, 0.02) * size));
            // Its two wide faces.
            for w in &within[16..] {
                assert!((w.depth / size - 0.02).abs() < 0.002, "{size} {w:?}");
            }
        }
    }

    #[test]
    fn a_mesh_that_moves_is_measured_as_if_it_were_new() {
        let mut nets = Nets::default();
        // Large enough to be asked at only some of its triangles.
        measure(&ball(1.0, 48), &mut nets, 0);
        let mut moved = ball(1.0, 48);
        for p in &mut moved.positions {
            p[1] *= 0.4 + 0.2 * p[0];
        }
        assert_eq!(measure(&moved, &mut nets, 1), measured(&moved));
    }

    #[test]
    fn a_point_is_as_far_from_a_mesh_as_from_its_nearest_side() {
        let m = slab(Vec3::new(1.0, 1.0, 0.2));
        let twice = Mat4::from_scale(Vec3::splat(2.0));
        assert!((away(&m, &twice, Vec3::new(0.0, 0.0, 0.5)) - 0.3).abs() < 1e-4);
        assert!((away(&m, &twice, Vec3::new(1.3, 0.0, 0.0)) - 0.3).abs() < 1e-4);
        assert_eq!(away(&m, &twice, Vec3::new(0.4, 0.3, 0.1)), 0.0);
    }
}
