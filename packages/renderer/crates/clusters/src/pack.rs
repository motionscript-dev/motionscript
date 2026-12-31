//! Clusters as the graphics card reads them, in one list of numbers: a head for whoever picks chunks of them, then two
//! lists that go to the card as they are. It is what a worker hands over and what is saved.

use crate::{Cluster, Clusters, Mesh, NONE};

/// Goes up when what `pack` writes changes, or what the builder makes of a mesh.
const FORM: u32 = 0x4d43_0002;
/// How many clusters one workgroup looks at (`clusters.wgsl`).
pub const CHUNK: usize = 64;
/// Whoever picks leaves out what the card would, less what rounding may make of it.
pub const SLACK: f32 = 1.01;
const FIXED: usize = 12;

/// Clusters one after another whose errors are alike: the smallest that made any, and the largest a parent has.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub made: f32,
    pub parent: f32,
}

impl Span {
    const NOTHING: Span = Span { made: f32::INFINITY, parent: 0.0 };

    fn with(self, o: Span) -> Span {
        Span { made: self.made.min(o.made), parent: self.parent.max(o.parent) }
    }

    /// Whether any of it may be drawn with an error of `most` at the farthest and `least` at the nearest.
    pub fn may(&self, least: f32, most: f32) -> bool {
        self.made <= most && self.parent > least
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Level {
    pub span: Span,
    pub chunks: std::ops::Range<u32>,
    /// How many triangles the mesh has where nothing finer than this is drawn: no choice from here on has more.
    pub triangles: u32,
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
    /// Where in the list clusters, groups and triangles are, and then the vertex of each corner.
    pub mesh: std::ops::Range<usize>,
    pub corners: std::ops::Range<usize>,
}

impl Head {
    /// How many numbers `read` takes, of the first [`Head::FIRST`]. Nothing where it is of another form.
    pub fn len(first: &[u32]) -> Option<usize> {
        (first.len() >= FIXED && first[0] == FORM).then(|| (first[8] as usize).saturating_mul(2).saturating_add((first[9] as usize).saturating_mul(5)).saturating_add(FIXED))
    }

    pub const FIRST: usize = FIXED;

    /// Nothing where it says what can't be: a list may come from a file.
    pub fn read(list: &[u32]) -> Option<Head> {
        let len = Head::len(list).filter(|n| *n <= list.len())?;
        let f = f32::from_bits;
        let (chunks, levels) = list[FIXED..len].split_at(list[8] as usize * 2);
        let mesh = len..len.checked_add(list[10] as usize)?;
        let corners = mesh.end..mesh.end.checked_add(list[11] as usize)?;
        let (clusters, groups_at, triangles_at) = (list[1] as u64, list[2] as u64, list[3] as u64);
        let whole = clusters == list[8] as u64 * CHUNK as u64 && clusters * 10 <= groups_at && groups_at <= triangles_at && triangles_at <= mesh.len() as u64;
        if !whole || !levels.chunks_exact(5).all(|l| l[2] <= l[3] && l[3] <= list[8] && (l[4] as u64) <= mesh.len() as u64 - triangles_at) {
            return None;
        }
        Some(Head {
            clusters: list[1],
            groups_at: list[2],
            triangles_at: list[3],
            sphere: [4, 5, 6, 7].map(|i| f(list[i])),
            chunks: chunks.chunks_exact(2).map(|c| Span { made: f(c[0]), parent: f(c[1]) }).collect(),
            levels: levels.chunks_exact(5).map(|l| Level { span: Span { made: f(l[0]), parent: f(l[1]) }, chunks: l[2]..l[3], triangles: l[4] }).collect(),
            corners,
            mesh,
        })
    }

    /// Which chunks a view may draw where an error may be `least` at the nearest and `most` at the farthest, and the triangles that is at most.
    pub fn chosen(&self, least: f32, most: f32, mut take: impl FnMut(u32)) -> u32 {
        let mut bound = None;
        for l in self.levels.iter().filter(|l| l.span.may(least, most)) {
            for k in l.chunks.clone().filter(|k| self.chunks[*k as usize].may(least, most)) {
                bound.get_or_insert(l.triangles);
                take(k);
            }
        }
        bound.unwrap_or(0)
    }
}

/// `clusters` as they are looked through: level by level, those of large errors first.
fn in_order(c: &Clusters) -> (Vec<Cluster>, Vec<Span>, Vec<Level>) {
    let error = |g: u32, none: f32| if g == NONE { none } else { c.groups[g as usize].error };
    let span = |c: &Cluster| Span { made: error(c.made, 0.0), parent: error(c.parent, f32::INFINITY) };
    let mut all: Vec<Cluster> = c.clusters.clone();
    all.sort_by(|a, b| a.level.cmp(&b.level).then(span(b).parent.total_cmp(&span(a).parent)));
    let (mut sorted, mut chunks, mut levels) = (Vec::with_capacity(all.len()), Vec::new(), Vec::new());
    let mut roots = 0;
    for level in all.chunk_by(|a, b| a.level == b.level) {
        let first = chunks.len() as u32;
        chunks.extend(level.chunks(CHUNK).map(|l| l.iter().map(span).fold(Span::NOTHING, Span::with)));
        let own = |only: bool| level.iter().filter(|c| !only || c.parent == NONE).map(|c| c.triangles as u32).sum::<u32>();
        levels.push(Level { span: chunks[first as usize..].iter().copied().fold(Span::NOTHING, Span::with), chunks: first..chunks.len() as u32, triangles: own(false) + roots });
        roots += own(true);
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
    let (clusters, chunks, levels) = in_order(made);
    let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    mesh.positions.iter().for_each(|p| (0..3).for_each(|k| (lo[k], hi[k]) = (lo[k].min(p[k]), hi[k].max(p[k]))));
    let middle = [0, 1, 2].map(|k| if lo[k] <= hi[k] { (lo[k] + hi[k]) * 0.5 } else { 0.0 });
    let off = |s: &[f32; 4]| (0..3).map(|k| (s[k] - middle[k]).powi(2)).sum::<f32>().sqrt() + s[3];
    let reach = made.groups.iter().map(|g| off(&g.sphere)).chain(made.clusters.iter().map(|c| off(&c.sphere))).fold(0.0, f32::max);
    let (groups_at, triangles_at) = (clusters.len() * 10, clusters.len() * 10 + made.groups.len() * 5);
    let words = triangles_at + made.triangles.len() / 3;
    let mut out: Vec<u32> = Vec::with_capacity(FIXED + chunks.len() * 2 + levels.len() * 5 + words + made.vertices.len());
    out.extend([FORM, clusters.len() as u32, groups_at as u32, triangles_at as u32]);
    out.extend([middle[0], middle[1], middle[2], reach].map(f32::to_bits));
    out.extend([chunks.len() as u32, levels.len() as u32, words as u32, made.vertices.len() as u32]);
    out.extend(chunks.iter().flat_map(|c| [c.made.to_bits(), c.parent.to_bits()]));
    out.extend(levels.iter().flat_map(|l| [l.span.made.to_bits(), l.span.parent.to_bits(), l.chunks.start, l.chunks.end, l.triangles]));
    for c in &clusters {
        out.extend(c.sphere.map(f32::to_bits));
        out.push(u32::from_le_bytes(c.cone.map(|v| v as u8)));
        out.extend([c.made, c.parent, c.first_vertex, c.first_triangle, u32::from_le_bytes([c.vertices, c.triangles, c.level, 0])]);
    }
    out.extend(made.groups.iter().flat_map(|g| [g.sphere[0], g.sphere[1], g.sphere[2], g.sphere[3], g.error]).map(f32::to_bits));
    out.extend(made.triangles.chunks_exact(3).map(|t| u32::from_le_bytes([t[0], t[1], t[2], 0])));
    out.extend_from_slice(&made.vertices);
    out
}

/// The mesh as triangles no farther off than `error`, for what needs it once and from everywhere, such as rays: three of its own
/// vertices each, closed where it is. Nothing where the list is none.
pub fn coarse(list: &[u32], error: f32) -> Option<Vec<u32>> {
    let head = Head::read(list).filter(|h| h.corners.end == list.len())?;
    let (mesh, corners) = (&list[head.mesh.clone()], &list[head.corners.clone()]);
    let fine = |g: u32| mesh.get(head.groups_at as usize + g as usize * 5 + 4).is_some_and(|e| f32::from_bits(*e) <= error);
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
