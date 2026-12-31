//! Exports for the modeler's module (`ms-model`): plain C, no bindings and no imports. One instance holds the mesh and the plan, and
//! others make the tiles. What goes between them is a `Blob`: copied out of one memory and into the other.

use crate::reduce::Sample;
use crate::tile::{Part, Raw, Tile, Top};
use crate::{Cluster, Group, Mesh, Plan};

/// What may be read from and written to plain bytes: only numbers of four bytes or less, and no gaps between them.
///
/// # Safety
/// As it says.
unsafe trait Plain: Copy {}
unsafe impl Plain for u8 {}
unsafe impl Plain for u32 {}
unsafe impl Plain for [f32; 2] {}
unsafe impl Plain for [f32; 3] {}
unsafe impl Plain for [u32; 3] {}
unsafe impl Plain for [u32; 2] {}
unsafe impl Plain for Cluster {}
unsafe impl Plain for Group {}
unsafe impl Plain for Top {}
unsafe impl Plain for Sample {}

/// Lists after each other, each behind how many bytes it has.
#[derive(Default)]
struct Out(Vec<u32>);

impl Out {
    fn list<T: Plain>(mut self, v: &[T]) -> Out {
        let bytes = size_of_val(v);
        let at = self.0.len() + 1;
        self.0.push(bytes as u32);
        self.0.resize(at + bytes.div_ceil(4), 0);
        // Its own words from `at` on, and `T` is plain.
        unsafe { std::ptr::copy_nonoverlapping(v.as_ptr() as *const u8, self.0[at..].as_mut_ptr() as *mut u8, bytes) };
        self
    }
    fn done(self) -> *mut Vec<u32> {
        Box::into_raw(Box::new(self.0))
    }
}

struct In<'a>(&'a [u32]);

impl In<'_> {
    fn list<T: Plain>(&mut self) -> Vec<T> {
        let bytes = self.0[0] as usize;
        let (list, rest) = self.0[1..].split_at(bytes.div_ceil(4));
        self.0 = rest;
        let n = bytes / size_of::<T>();
        let mut out = Vec::with_capacity(n);
        unsafe {
            std::ptr::copy_nonoverlapping(list.as_ptr() as *const T, out.as_mut_ptr(), n);
            out.set_len(n);
        }
        out
    }
}

/// Room for `words` numbers, to be filled from outside.
#[unsafe(no_mangle)]
pub extern "C" fn cluster_blob(words: usize) -> *mut Vec<u32> {
    Box::into_raw(Box::new(vec![0; words]))
}

/// # Safety
/// `b` is a blob of this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_blob_at(b: *const Vec<u32>) -> *const u32 {
    unsafe { &*b }.as_ptr()
}

/// # Safety
/// `b` is a blob of this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_blob_words(b: *const Vec<u32>) -> usize {
    unsafe { &*b }.len()
}

/// # Safety
/// `b` is a blob of this module, and it is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_blob_free(b: *mut Vec<u32>) {
    drop(unsafe { Box::from_raw(b) });
}

pub struct Session {
    plan: Plan<'static>,
    edges: Vec<Vec<[u32; 3]>>,
    shared: Vec<Vec<bool>>,
    parts: Vec<Part>,
    packed: Vec<u32>,
    done: [u32; 2],
}

impl Session {
    fn round(&mut self) {
        let n = self.plan.tiles();
        (self.edges, self.shared) = (vec![Vec::new(); n], Vec::new());
        self.parts = (0..n).map(|_| Part::default()).collect();
    }
}

/// The mesh, as five blobs that have to stay until `finish`: positions, normals, UVs, colours and indices. All but the first and last
/// may be empty.
///
/// # Safety
/// All five are blobs of this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_start(positions: *const Vec<u32>, normals: *const Vec<u32>, uvs: *const Vec<u32>, colors: *const Vec<u32>, indices: *const Vec<u32>, part: bool) -> *mut Session {
    unsafe fn list<T: Plain>(b: *const Vec<u32>) -> &'static [T] {
        let b: &'static Vec<u32> = unsafe { &*b };
        unsafe { std::slice::from_raw_parts(b.as_ptr() as *const T, b.len() * 4 / size_of::<T>()) }
    }
    let mesh = unsafe { Mesh { positions: list(positions), normals: list(normals), uvs: list(uvs), colors: list(colors), indices: list(indices), part } };
    let mut s = Session { plan: Plan::new(mesh, 1), edges: Vec::new(), shared: Vec::new(), parts: Vec::new(), packed: Vec::new(), done: [0; 2] };
    s.round();
    Box::into_raw(Box::new(s))
}

/// # Safety
/// `s` came from `start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_tiles(s: *const Session) -> usize {
    unsafe { &*s }.plan.tiles()
}

/// Tile `i` of this round, for `open`.
///
/// # Safety
/// `s` came from `start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_raw(s: *const Session, i: usize) -> *mut Vec<u32> {
    let r = unsafe { &*s }.plan.raw(i);
    Out::default().list(&r.points).list(&r.normals).list(&r.uvs).list(&r.colors).list(&r.names).list(&r.tris).list(&r.tops).list(&r.samples).done()
}

/// Takes the edge of tile `i`.
///
/// # Safety
/// `s` came from `start`, and `edge` is a blob, which is freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_put_edge(s: *mut Session, i: usize, edge: *mut Vec<u32>) {
    unsafe { &mut *s }.edges[i] = In(&unsafe { Box::from_raw(edge) }).list();
}

/// What `build` has to know of tile `i`, once all edges are there.
///
/// # Safety
/// `s` came from `start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_shared(s: *mut Session, i: usize) -> *mut Vec<u32> {
    let s = unsafe { &mut *s };
    if s.shared.is_empty() {
        s.shared = s.plan.shared(&s.edges);
    }
    let bytes: Vec<u8> = s.shared[i].iter().map(|b| *b as u8).collect();
    Out::default().list(&[s.plan.last() as u32]).list(&bytes).done()
}

/// Takes what came of tile `i`.
///
/// # Safety
/// `s` came from `start`, and `part` is a blob, which is freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_put_part(s: *mut Session, i: usize, part: *mut Vec<u32>) {
    let part = unsafe { Box::from_raw(part) };
    let mut p = In(&part);
    let parents: Vec<[u32; 2]>;
    let part = Part {
        clusters: p.list(),
        groups: p.list(),
        vertices: p.list(),
        triangles: p.list(),
        parents: {
            parents = p.list();
            parents.iter().map(|p| (p[0], p[1])).collect()
        },
        tops: p.list(),
        top_tris: p.list(),
        top_samples: p.list(),
    };
    unsafe { &mut *s }.parts[i] = part;
}

/// Ends the round. Whether there is another.
///
/// # Safety
/// `s` came from `start`, and has the parts of all tiles.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_next(s: *mut Session) -> bool {
    let s = unsafe { &mut *s };
    let more = s.plan.take(std::mem::take(&mut s.parts));
    s.round();
    more
}

/// All that was made, as `pack` has it: address and length in numbers.
///
/// # Safety
/// `s` came from `start`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_result(s: *mut Session) -> *const u32 {
    let s = unsafe { &mut *s };
    s.packed = crate::pack::pack(&s.plan.mesh, &s.plan.out);
    s.done = [s.packed.as_ptr() as usize as u32, s.packed.len() as u32];
    s.done.as_ptr()
}

/// # Safety
/// `s` came from `start`, and it is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_finish(s: *mut Session) {
    drop(unsafe { Box::from_raw(s) });
}

/// # Safety
/// `raw` is a blob, which is freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_open(raw: *mut Vec<u32>) -> *mut Tile {
    let raw = unsafe { Box::from_raw(raw) };
    let mut r = In(&raw);
    let r = Raw { points: r.list(), normals: r.list(), uvs: r.list(), colors: r.list(), names: r.list(), tris: r.list(), tops: r.list(), samples: r.list() };
    drop(raw);
    Box::into_raw(Box::new(Tile::open(r)))
}

/// For `put_edge`.
///
/// # Safety
/// `t` came from `open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_edge(t: *const Tile) -> *mut Vec<u32> {
    Out::default().list(&unsafe { &*t }.edge()).done()
}

/// For `put_part`.
///
/// # Safety
/// `t` came from `open` and `told`, of `shared`, is a blob. Both are freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cluster_build(t: *mut Tile, told: *mut Vec<u32>) -> *mut Vec<u32> {
    let (tile, told) = unsafe { (Box::from_raw(t), Box::from_raw(told)) };
    let mut told = In(&told);
    let last = told.list::<u32>()[0] != 0;
    let shared: Vec<bool> = told.list::<u8>().iter().map(|b| *b != 0).collect();
    let p = tile.build(&shared, last);
    let parents: Vec<[u32; 2]> = p.parents.iter().map(|p| [p.0, p.1]).collect();
    Out::default().list(&p.clusters).list(&p.groups).list(&p.vertices).list(&p.triangles).list(&parents).list(&p.tops).list(&p.top_tris).list(&p.top_samples).done()
}
