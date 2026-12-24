//! Plain exports for the measurements: no bindings, no imports.

#[cfg(feature = "cases")]
use crate::{cases, recipes, solid::Solid};
use crate::mesh::{Mesh, mesh};
#[cfg(feature = "cases")]
use crate::shapes;
use crate::stream;

/// Room for a recipe of `words` numbers.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(words: usize) -> *mut f64 {
    Box::leak(vec![0.0; words].into_boxed_slice()).as_mut_ptr()
}

/// Builds the recipe at `at`, which `reserve` gave, and frees it. Null if it is not valid.
///
/// # Safety
/// `at` and `words` are what `reserve` was called with and returned.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn build(at: *mut f64, words: usize, unit: f64, crease: f64) -> *mut Mesh {
    let recipe = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, words)) };
    match stream::solid(&recipe, unit) {
        Ok(s) => Box::into_raw(Box::new(mesh(&s, unit, crease))),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Where the buffers of a mesh are: `out` takes positions, normals, indices, and the two counts.
///
/// # Safety
/// `m` came from `build` and `out` has room for five words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buffers(m: *const Mesh, out: *mut usize) {
    let m = unsafe { &*m };
    let words = [m.positions.as_ptr() as usize, m.normals.as_ptr() as usize, m.indices.as_ptr() as usize, m.positions.len(), m.indices.len()];
    unsafe { std::slice::from_raw_parts_mut(out, 5) }.copy_from_slice(&words);
}

/// # Safety
/// `m` came from `build` and is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(m: *mut Mesh) {
    drop(unsafe { Box::from_raw(m) });
}

#[cfg(feature = "cases")]
static mut TRIS: u32 = 0;

/// Triangles in the last result.
#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn tris() -> u32 {
    unsafe { TRIS }
}

#[cfg(feature = "cases")]
fn done(s: Solid, draw: bool) -> u64 {
    unsafe { TRIS = s.tris.len() as u32 };
    if draw { mesh(&s, 1.0 / recipes::METRE, 0.85).hash() } else { s.hash() }
}

#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn case_hash(family: u32, seed: u32) -> u64 {
    cases::run(cases::case(family, seed as u64)).map_or(0, |r| done(r.0, false))
}

#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn building(floors: u32, bays: u32, whole: u32) -> u64 {
    done(recipes::building(floors, bays, whole != 0).0, true)
}

#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn small() -> u64 {
    done(recipes::small().0, true)
}

#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn medium(turn: f64) -> u64 {
    done(recipes::medium(turn).0, true)
}

/// The hash of a round shape before and after the snap to the grid.
#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn round_hash(seed: u32, snapped: u32) -> u64 {
    shapes::round_hash(seed as u64, snapped != 0)
}

#[cfg(feature = "cases")]
#[unsafe(no_mangle)]
pub extern "C" fn boxes(n: u32) -> u32 {
    let mut v = 0;
    for i in 0..n {
        let s = shapes::cuboid([1e6 + i as f64, 2e6, 3e6], &shapes::Place::HOME);
        v += mesh(&s, 1e-6, 0.85).positions.len() as u32;
    }
    v
}
