//! The separate module's exports: plain C, no bindings and no imports. All text is UTF-8.
//!
//! `reserve(n)`, write the recipe there, `build(at, n)`, then `buffers(built, out)` for where everything is, and
//! `release(built)`. Built or not, there is a result to read and release.

use crate::detail::wear::Worn;
use crate::{Built, Issue};

pub struct Outcome {
    built: Option<Built>,
    /// See `told`.
    text: String,
}

/// Room for a recipe of `bytes` bytes.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(bytes: usize) -> *mut u8 {
    Box::leak(vec![0u8; bytes].into_boxed_slice()).as_mut_ptr()
}

/// Builds the recipe at `at`, and frees it.
///
/// # Safety
/// `reserve(bytes)` returned `at`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn build(at: *mut u8, bytes: usize) -> *mut Outcome {
    let recipe = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, bytes)) };
    let built = match std::str::from_utf8(&recipe) {
        Ok(text) => crate::build_kept(text),
        Err(_) => Err(vec![Issue { step: None, message: "the recipe is not UTF-8".into() }]),
    };
    let text = crate::told(&built);
    Box::into_raw(Box::new(Outcome { built: built.ok(), text }))
}

/// Fills `out` with six pairs of address and length: positions, normals, UVs, indices, groups (start, count and part
/// each) and the text. Lengths are in numbers, and in bytes for the text. A recipe that wasn't built has only that.
///
/// # Safety
/// `build` returned `o`, and `out` has room for twelve words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buffers(o: *const Outcome, out: *mut usize) {
    let o = unsafe { &*o };
    let mut words = [0; 12];
    if let Some(m) = o.built.as_ref().map(|b| &b.mesh) {
        words[..10].copy_from_slice(&[
            m.positions.as_ptr() as usize,
            m.positions.len() * 3,
            m.normals.as_ptr() as usize,
            m.normals.len() * 3,
            m.uvs.as_ptr() as usize,
            m.uvs.len() * 2,
            m.indices.as_ptr() as usize,
            m.indices.len(),
            m.groups.as_ptr() as usize,
            m.groups.len() * 3,
        ]);
    }
    (words[10], words[11]) = (o.text.as_ptr() as usize, o.text.len());
    unsafe { std::slice::from_raw_parts_mut(out, 12) }.copy_from_slice(&words);
}

/// How a mesh wears (`detail::wear::wear`): of so many corners the positions, then the normals, then the indices of all
/// triangles, at `at`, which it frees. Null if there are too many.
///
/// # Safety
/// `reserve(24 * corners + 4 * indices)` returned `at`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wear(at: *mut u8, corners: usize, indices: usize, out: f64, into: f64, most: usize) -> *mut Worn {
    let words = unsafe { std::slice::from_raw_parts(at as *const u32, 6 * corners + indices) };
    let (floats, words) = words.split_at(6 * corners);
    // Bits are bits, and the memory behind a page's is aligned for all of them.
    let floats = unsafe { std::slice::from_raw_parts(floats.as_ptr() as *const [f32; 3], 2 * corners) };
    let worn = crate::detail::wear::wear(&floats[..corners], &floats[corners..], words, [out, into], most);
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, 24 * corners + 4 * indices)) });
    worn.map_or(std::ptr::null_mut(), |w| Box::into_raw(Box::new(w)))
}

/// Fills `out` with where the arrays of `Worn` are and how many numbers they have: `added`, `between` and `shares`, all as
/// long, `indices`, `ends`, one per triangle there was, and `wear`; and whether it is `full`.
///
/// # Safety
/// `wear` returned `o`, and `out` has room for ten words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn worn(o: *const Worn, out: *mut usize) {
    let w = unsafe { &*o };
    let words = [
        w.added.as_ptr() as usize,
        w.between.as_ptr() as usize,
        w.shares.as_ptr() as usize,
        w.added.len() * 3,
        w.indices.as_ptr() as usize,
        w.indices.len(),
        w.ends.as_ptr() as usize,
        w.wear.as_ptr() as usize,
        w.wear.len() * 2,
        w.full as usize,
    ];
    unsafe { std::slice::from_raw_parts_mut(out, 10) }.copy_from_slice(&words);
}

/// # Safety
/// `wear` returned `o`, and it is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release_worn(o: *mut Worn) {
    drop(unsafe { Box::from_raw(o) });
}

/// Level `i` of `Mesh::levels`: address and length of its indices and of its groups. Gives how far it moved the
/// surface, or a number below 0 if there is no such level.
///
/// # Safety
/// `build` returned `o`, and `out` has room for four words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn level(o: *const Outcome, i: usize, out: *mut usize) -> f32 {
    let Some(l) = unsafe { &*o }.built.as_ref().and_then(|b| b.mesh.levels.get(i)) else { return -1.0 };
    let words = [l.indices.as_ptr() as usize, l.indices.len(), l.groups.as_ptr() as usize, l.groups.len() * 3];
    unsafe { std::slice::from_raw_parts_mut(out, 4) }.copy_from_slice(&words);
    l.error
}

/// # Safety
/// `build` returned `o`, and it is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(o: *mut Outcome) {
    drop(unsafe { Box::from_raw(o) });
}

#[cfg(feature = "cases")]
mod compared {
    use crate::cases;

    /// The low half of a hash; the whole of it doesn't fit through the door.
    #[unsafe(no_mangle)]
    pub extern "C" fn case_hash(family: u32, seed: u32) -> u64 {
        cases::hash(family, seed as u64)
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn case_count(family: u32, asked: u32) -> u32 {
        cases::count(family, asked as u64) as u32
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn families() -> u32 {
        cases::families()
    }
}
