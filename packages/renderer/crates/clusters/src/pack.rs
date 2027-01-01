//! Clusters as the graphics card reads them, in one list of numbers: a head for whoever picks chunks of them, then two
//! lists that go to the card as they are. It is what a worker hands over and what is saved.

use crate::{Cluster, Clusters, Mesh, NONE};

/// Goes up when what `pack` writes changes, or what the builder makes of a mesh. `CLUSTERS_VERSION` in web/src/r3d/gltf.ts goes with it.
const FORM: u32 = 0x4d43_0005;
/// Numbers a group has.
const GROUP: usize = 6;
/// How many clusters one workgroup looks at (`clusters.wgsl`).
pub const CHUNK: usize = 64;
/// Whoever picks leaves out what the card would, less what rounding may make of it.
pub const SLACK: f32 = 1.01;
const FIXED: usize = 16;
/// How many steps a mesh has at most.
const STEPS: usize = 1024;

/// Clusters one after another whose errors are alike: the smallest that made any, and the largest a parent has.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub made: f32,
    pub parent: f32,
    /// The longest edge a parent's surface has.
    pub edge: f32,
}

/// What a smooth bend of the mesh adds to an error: it grows by so much, and by so much for the square of its longest
/// edge, as a triangle stays flat where the mesh under it bends.
#[derive(Clone, Copy, Debug)]
pub struct Bend {
    pub stretch: f32,
    pub bent: f32,
}

impl Bend {
    pub const NONE: Bend = Bend { stretch: 1.0, bent: 0.0 };
}

impl Span {
    const NOTHING: Span = Span { made: f32::INFINITY, parent: 0.0, edge: 0.0 };

    fn with(self, o: Span) -> Span {
        Span { made: self.made.min(o.made), parent: self.parent.max(o.parent), edge: self.edge.max(o.edge) }
    }

    /// The largest error a parent of it has, where the mesh is bent.
    fn parent_in(&self, by: Bend) -> f32 {
        self.parent * by.stretch + by.bent * self.edge * self.edge
    }

    /// Whether any of it may be drawn with an error of `most` at the farthest and `least` at the nearest.
    fn may(&self, least: f32, most: f32) -> bool {
        self.made <= most && self.parent > least
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Level {
    pub span: Span,
    pub chunks: std::ops::Range<u32>,
}

/// What of it stays with whoever picks.
#[derive(Clone, Debug, PartialEq)]
pub struct Head {
    /// Clusters, with those that only fill up a chunk.
    pub clusters: u32,
    /// Where groups and triangles begin in `mesh`.
    pub groups_at: u32,
    pub triangles_at: u32,
    /// What all groups are inside.
    pub sphere: [f32; 4],
    pub chunks: Vec<Span>,
    pub levels: Vec<Level>,
    pub steps: Vec<Step>,
    /// How many triangles and clusters it has at its finest.
    pub finest: [u32; 2],
    /// Where in the list clusters, groups and triangles are, and then the vertex of each corner.
    pub mesh: std::ops::Range<usize>,
    pub corners: std::ops::Range<usize>,
}

impl Head {
    /// How many numbers `read` takes, of the first [`Head::FIRST`]. Nothing where it is of another form.
    pub fn len(first: &[u32]) -> Option<usize> {
        (first.len() >= FIXED && first[0] == FORM).then(|| (first[8] as usize).saturating_mul(3).saturating_add((first[9] as usize).saturating_mul(2)).saturating_add((first[12] as usize).saturating_mul(4)).saturating_add(FIXED))
    }

    pub const FIRST: usize = FIXED;

    /// Nothing where it says what can't be: a list may come from a file.
    pub fn read(list: &[u32]) -> Option<Head> {
        let len = Head::len(list).filter(|n| *n <= list.len())?;
        let f = f32::from_bits;
        let (chunks, rest) = list[FIXED..len].split_at(list[8] as usize * 3);
        let (levels, steps) = rest.split_at(list[9] as usize * 2);
        let mesh = len..len.checked_add(list[10] as usize)?;
        let corners = mesh.end..mesh.end.checked_add(list[11] as usize)?;
        let (clusters, groups_at, triangles_at) = (list[1] as u64, list[2] as u64, list[3] as u64);
        let whole = clusters == list[8] as u64 * CHUNK as u64 && clusters * 10 <= groups_at && groups_at <= triangles_at && triangles_at <= mesh.len() as u64;
        if !whole || !levels.chunks_exact(2).all(|l| l[0] <= l[1] && l[1] <= list[8]) || list[13] as u64 > mesh.len() as u64 - triangles_at || list[14] > list[1] {
            return None;
        }
        let chunks: Vec<Span> = chunks.chunks_exact(3).map(|c| Span { made: f(c[0]), parent: f(c[1]), edge: f(c[2]) }).collect();
        let levels: Vec<Level> = levels
            .chunks_exact(2)
            .map(|l| Level { span: chunks[l[0] as usize..l[1] as usize].iter().copied().fold(Span::NOTHING, Span::with), chunks: l[0]..l[1] })
            .collect();
        Some(Head {
            clusters: list[1],
            groups_at: list[2],
            triangles_at: list[3],
            sphere: [4, 5, 6, 7].map(|i| f(list[i])),
            chunks,
            levels,
            steps: steps.chunks_exact(4).map(|s| Step { error: f(s[0]), edge: f(s[1]), fewer: [s[2], s[3]] }).collect(),
            finest: [list[13], list[14]],
            corners,
            mesh,
        })
    }

    /// Which chunks a view may draw where an error may be `least` at the nearest and `most` at the farthest.
    pub fn chosen(&self, least: f32, most: f32) -> impl Iterator<Item = u32> + '_ {
        let near = move |s: &Span| s.may(least, most);
        self.levels.iter().filter(move |l| near(&l.span)).flat_map(|l| l.chunks.clone()).filter(move |k| near(&self.chunks[*k as usize]))
    }

    /// For [`Most::of`].
    pub fn most(&self, by: Bend) -> Most {
        let mut parents: Vec<f32> = self.chunks.iter().map(|c| c.parent_in(by)).collect();
        let mut made: Vec<f32> = self.chunks.iter().map(|c| c.made * by.stretch).collect();
        [&mut parents, &mut made].iter_mut().for_each(|l| l.sort_by(f32::total_cmp));
        let mut steps: Vec<(f32, [u32; 2])> = self.steps.iter().map(|s| (s.error * by.stretch + by.bent * s.edge * s.edge, s.fewer)).collect();
        steps.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut left = self.finest;
        for (_, fewer) in &mut steps {
            left = [0, 1].map(|k| left[k].saturating_sub(fewer[k]));
            *fewer = left;
        }
        Most { finest: self.finest, parents, made, steps }
    }
}

/// How much of a mesh a view may draw at most.
pub struct Most {
    finest: [u32; 2],
    parents: Vec<f32>,
    made: Vec<f32>,
    /// From each error on, the triangles and clusters that are left.
    steps: Vec<(f32, [u32; 2])>,
}

impl Most {
    /// Chunks, then triangles and clusters, where an error may be `least` at the nearest and `most` at the farthest. What is fine enough even at
    /// the nearest is drawn everywhere, and each group that is leaves fewer than it was made from.
    pub fn of(&self, least: f32, most: f32) -> [u32; 3] {
        let coarse = self.parents.len() - self.parents.partition_point(|p| *p <= least);
        let finer = self.made.len() - self.made.partition_point(|m| *m <= most);
        let [triangles, clusters] = self.steps[..self.steps.partition_point(|s| s.0 <= least)].last().map_or(self.finest, |s| s.1);
        [coarse.saturating_sub(finer) as u32, triangles, clusters]
    }
}

/// The groups of a mesh by their errors, alike ones together: the largest error and edge of them, and how many fewer triangles and
/// clusters come of them than they were made from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Step {
    pub error: f32,
    pub edge: f32,
    pub fewer: [u32; 2],
}

/// And how many triangles and clusters the mesh has at its finest, with those that some group has more of than it was made from.
fn steps(c: &Clusters, edges: &[f32]) -> (Vec<Step>, [u32; 2]) {
    let mut fewer = vec![[0i64; 2]; c.groups.len()];
    let mut finest = [0i64; 2];
    for own in &c.clusters {
        let has = [own.triangles as i64, 1];
        for k in 0..2 {
            if own.made == NONE { finest[k] += has[k] } else { fewer[own.made as usize][k] -= has[k] }
            if own.parent != NONE { fewer[own.parent as usize][k] += has[k] }
        }
    }
    let mut by: Vec<usize> = (0..c.groups.len()).collect();
    by.sort_by(|a, b| c.groups[*a].error.total_cmp(&c.groups[*b].error));
    for f in &mut fewer {
        for k in 0..2 {
            finest[k] -= f[k].min(0);
            f[k] = f[k].max(0);
        }
    }
    let step = |of: &[usize]| Step {
        error: of.iter().map(|g| c.groups[*g].error).fold(0.0, f32::max),
        edge: of.iter().map(|g| edges[*g]).fold(0.0, f32::max),
        fewer: [0, 1].map(|k| of.iter().map(|g| fewer[*g][k]).sum::<i64>() as u32),
    };
    (by.chunks(by.len().div_ceil(STEPS).max(1)).map(step).collect(), finest.map(|n| n as u32))
}

/// The longest edge of what became of each group, or of any it was made from: where a bend adds to its error, it never adds less than
/// to one below it.
fn longest(mesh: &Mesh, c: &Clusters) -> Vec<f32> {
    let mut out = vec![0.0f32; c.groups.len()];
    for (i, own) in c.clusters.iter().enumerate().filter(|(_, own)| own.made != NONE) {
        let long = c.corners(i).flat_map(|t| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]).map(|e| {
            let [a, b] = e.map(|v| mesh.positions[v as usize]);
            (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f32>()
        });
        out[own.made as usize] = long.fold(out[own.made as usize], f32::max);
    }
    out.iter_mut().for_each(|e| *e = e.sqrt());
    let mut up: Vec<&Cluster> = c.clusters.iter().filter(|c| c.made != NONE && c.parent != NONE).collect();
    up.sort_by_key(|c| c.level);
    for own in up {
        out[own.parent as usize] = out[own.parent as usize].max(out[own.made as usize]);
    }
    out
}

/// `clusters` as they are looked through: level by level, those of large errors first.
fn in_order(c: &Clusters, edges: &[f32]) -> (Vec<Cluster>, Vec<Span>, Vec<Level>) {
    let error = |g: u32, none: f32| if g == NONE { none } else { c.groups[g as usize].error };
    let edge = |g: u32| if g == NONE { 0.0 } else { edges[g as usize] };
    let span = |c: &Cluster| Span { made: error(c.made, 0.0), parent: error(c.parent, f32::INFINITY), edge: edge(c.parent) };
    let mut all: Vec<Cluster> = c.clusters.clone();
    all.sort_by(|a, b| a.level.cmp(&b.level).then(span(b).parent.total_cmp(&span(a).parent)));
    let (mut sorted, mut chunks, mut levels) = (Vec::with_capacity(all.len()), Vec::new(), Vec::new());
    for level in all.chunk_by(|a, b| a.level == b.level) {
        let first = chunks.len() as u32;
        chunks.extend(level.chunks(CHUNK).map(|l| l.iter().map(span).fold(Span::NOTHING, Span::with)));
        levels.push(Level { span: chunks[first as usize..].iter().copied().fold(Span::NOTHING, Span::with), chunks: first..chunks.len() as u32 });
        sorted.extend_from_slice(level);
        // A chunk is of one level: what fills it up is never drawn.
        sorted.resize(chunks.len() * CHUNK, Cluster { made: NONE, parent: NONE, ..Default::default() });
    }
    (sorted, chunks, levels)
}

/// What a mesh's clusters are kept by: the same for the same corners in the same order, on any machine.
pub fn key(mesh: &Mesh) -> u64 {
    const BY: u64 = 0x9e37_79b9_7f4a_7c15;
    let turn = |h: u64, v: u64| (h ^ v).wrapping_mul(BY).rotate_left(29);
    let mut lanes = [FORM as u64, mesh.positions.len() as u64, mesh.uvs.len() as u64, (mesh.indices.len() as u64) << 1 | mesh.part as u64];
    let mut take = |words: &mut dyn Iterator<Item = u32>| {
        let mut at = 0;
        while let Some(a) = words.next() {
            lanes[at] = turn(lanes[at], a as u64 | (words.next().unwrap_or(0) as u64) << 32);
            at = (at + 1) & 3;
        }
    };
    take(&mut mesh.positions.iter().flatten().map(|v| v.to_bits()));
    take(&mut mesh.normals.iter().flatten().map(|v| v.to_bits()));
    take(&mut mesh.uvs.iter().flatten().map(|v| v.to_bits()));
    // Left out where there are none, lest they and UVs were taken for each other.
    if !mesh.colors.is_empty() {
        take(&mut std::iter::once(NONE).chain(mesh.colors.iter().flatten().map(|v| v.to_bits())));
    }
    take(&mut mesh.indices.iter().copied());
    lanes.iter().fold(0, |h, l| { let h = turn(h, *l); h ^ h >> 32 })
}

/// `made` of `mesh` as one list, whose head [`Head::read`] gives.
pub fn pack(mesh: &Mesh, made: &Clusters) -> Vec<u32> {
    let edges = longest(mesh, made);
    let (clusters, chunks, levels) = in_order(made, &edges);
    let (steps, finest) = steps(made, &edges);
    let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    mesh.positions.iter().for_each(|p| (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]))));
    let middle = [0, 1, 2].map(|k| if lo[k] <= hi[k] { (lo[k] + hi[k]) * 0.5 } else { 0.0 });
    let off = |s: &[f32; 4]| (0..3).map(|k| (s[k] - middle[k]).powi(2)).sum::<f32>().sqrt() + s[3];
    let reach = made.groups.iter().map(|g| off(&g.sphere)).chain(made.clusters.iter().map(|c| off(&c.sphere))).fold(0.0, f32::max);
    let (groups_at, triangles_at) = (clusters.len() * 10, clusters.len() * 10 + made.groups.len() * GROUP);
    let words = triangles_at + made.triangles.len() / 3;
    let mut out: Vec<u32> = Vec::with_capacity(FIXED + chunks.len() * 3 + levels.len() * 2 + steps.len() * 4 + words + made.vertices.len());
    out.extend([FORM, clusters.len() as u32, groups_at as u32, triangles_at as u32]);
    out.extend([middle[0], middle[1], middle[2], reach].map(f32::to_bits));
    out.extend([chunks.len() as u32, levels.len() as u32, words as u32, made.vertices.len() as u32]);
    out.extend([steps.len() as u32, finest[0], finest[1], 0]);
    out.extend(chunks.iter().flat_map(|c| [c.made, c.parent, c.edge].map(f32::to_bits)));
    out.extend(levels.iter().flat_map(|l| [l.chunks.start, l.chunks.end]));
    out.extend(steps.iter().flat_map(|s| [s.error.to_bits(), s.edge.to_bits(), s.fewer[0], s.fewer[1]]));
    for c in &clusters {
        out.extend(c.sphere.map(f32::to_bits));
        out.push(u32::from_le_bytes(c.cone.map(|v| v as u8)));
        out.extend([c.made, c.parent, c.first_vertex, c.first_triangle, u32::from_le_bytes([c.vertices, c.triangles, c.level, 0])]);
    }
    out.extend(made.groups.iter().zip(&edges).flat_map(|(g, e)| [g.sphere[0], g.sphere[1], g.sphere[2], g.sphere[3], g.error, *e]).map(f32::to_bits));
    out.extend(made.triangles.chunks_exact(3).map(|t| u32::from_le_bytes([t[0], t[1], t[2], 0])));
    out.extend_from_slice(&made.vertices);
    out
}

/// The mesh as triangles no farther off than `error`, for what needs it once and from everywhere, such as rays: three of its own
/// vertices each, closed where it is. Nothing where the list is none.
pub fn coarse(list: &[u32], error: f32) -> Option<Vec<u32>> {
    let head = Head::read(list).filter(|h| h.corners.end == list.len())?;
    let (mesh, corners) = (&list[head.mesh.clone()], &list[head.corners.clone()]);
    let fine = |g: u32| mesh.get(head.groups_at as usize + g as usize * GROUP + 4).is_some_and(|e| f32::from_bits(*e) <= error);
    let mut out = Vec::new();
    for c in mesh[..head.clusters as usize * 10].chunks_exact(10) {
        if (c[5] != NONE && !fine(c[5])) || (c[6] != NONE && fine(c[6])) {
            continue;
        }
        let first = head.triangles_at as usize + c[8] as usize;
        for t in mesh.get(first..first + (c[9] >> 8 & 0xff) as usize)? {
            for k in 0..3 {
                out.push(*corners.get(c[7] as usize + (t >> (k * 8) & 0xff) as usize)?);
            }
        }
    }
    Some(out)
}
