//! A mesh as clusters of at most 64 triangles, at every level of detail. `docs-3d-clusters.md` says how it works.
//!
//! A cluster is drawn where its own error is too small to see and that of the group it went into is not. Both are asked
//! of a sphere and an error that all clusters of a group share, so a group and what it became never show together.

mod cut;
mod groups;
pub mod pack;
mod plan;
mod reduce;
mod split;
mod tile;
mod tiles;
#[cfg(feature = "wasm")]
pub mod wasm;

pub use cut::{Eye, cut, faces_away};
pub use reduce::Sample;
pub use plan::Plan;
pub use tile::{Part, Raw, Tile, Top};

/// Triangles in a cluster, at most.
pub const TRIANGLES: usize = 64;
/// No group: the mesh itself has no error, and what is left at the end has no parent.
pub const NONE: u32 = u32::MAX;

/// Corners as the mesh has them. Normals, UVs and colours may be missing.
#[derive(Clone, Copy, Default)]
pub struct Mesh<'a> {
    pub positions: &'a [[f32; 3]],
    pub normals: &'a [[f32; 3]],
    pub uvs: &'a [[f32; 2]],
    pub colors: &'a [[f32; 3]],
    pub indices: &'a [u32],
    /// It is part of another: its open edges stay as they are, for what goes on there.
    pub part: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
#[repr(C)]
pub struct Cluster {
    /// Middle and radius of what it draws.
    pub sphere: [f32; 4],
    /// The way its triangles face, and how far from it an eye may be that sees none of them: 127 where that is never so.
    pub cone: [i8; 4],
    /// The group it was made from, whose error is its own, and the one it went into.
    pub made: u32,
    pub parent: u32,
    pub first_vertex: u32,
    pub first_triangle: u32,
    pub vertices: u8,
    pub triangles: u8,
    pub level: u8,
    pub pad: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
#[repr(C)]
pub struct Group {
    /// Holds those of all it was made from, so an error never looks smaller than one below it.
    pub sphere: [f32; 4],
    /// How far its surface is from the mesh, at most.
    pub error: f32,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Clusters {
    pub clusters: Vec<Cluster>,
    pub groups: Vec<Group>,
    /// Into the mesh's vertices.
    pub vertices: Vec<u32>,
    /// Three to a triangle, into its cluster's vertices.
    pub triangles: Vec<u8>,
}

impl Clusters {
    pub fn bytes(&self) -> usize {
        size_of_val(&self.clusters[..]) + size_of_val(&self.groups[..]) + size_of_val(&self.vertices[..]) + self.triangles.len()
    }

    /// The corners of a cluster's triangles.
    pub fn corners(&self, c: usize) -> impl Iterator<Item = [u32; 3]> + '_ {
        let c = &self.clusters[c];
        let at = c.first_triangle as usize * 3;
        self.triangles[at..at + c.triangles as usize * 3].chunks_exact(3).map(|t| [0, 1, 2].map(|k| self.vertices[c.first_vertex as usize + t[k] as usize]))
    }
}

/// Does `jobs` on up to `threads` threads. What comes back is in the order of the jobs.
fn each<T: Send, J: Send>(jobs: Vec<J>, threads: usize, work: impl Fn(J) -> T + Sync) -> Vec<T> {
    if threads <= 1 || jobs.len() <= 1 {
        return jobs.into_iter().map(work).collect();
    }
    let jobs: Vec<_> = jobs.into_iter().map(|j| std::sync::Mutex::new((Some(j), None))).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| {
        for _ in 0..threads.min(jobs.len()) {
            s.spawn(|| {
                while let Some(slot) = jobs.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                    let job = slot.lock().unwrap().0.take().unwrap();
                    let done = work(job);
                    slot.lock().unwrap().1 = Some(done);
                }
            });
        }
    });
    jobs.into_iter().map(|j| j.into_inner().unwrap().1.unwrap()).collect()
}

/// The same bytes for the same mesh, however many threads there are.
pub fn build(mesh: &Mesh, threads: usize) -> Clusters {
    let mut plan = Plan::new(*mesh, threads);
    loop {
        let (tiles, last) = (plan.tiles(), plan.last());
        let open = each((0..tiles).collect(), threads, |t| Tile::open(plan.raw(t)));
        let shared = plan.shared(&open.iter().map(|t| t.edge()).collect::<Vec<_>>());
        let parts = each(open.into_iter().zip(shared).collect(), threads, |(tile, shared)| tile.build(&shared, last));
        if !plan.take(parts) {
            return plan.out;
        }
    }
}
