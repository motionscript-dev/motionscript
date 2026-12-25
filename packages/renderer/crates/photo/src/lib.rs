//! Plain C exports, no bindings and no imports: `reserve`, write there, call, read, `release`.

mod depths;
mod surface;

use depths::{Other, Search, find};

#[unsafe(no_mangle)]
pub extern "C" fn reserve(bytes: usize) -> *mut u64 {
    Box::leak(vec![0u64; bytes.div_ceil(8)].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `reserve(bytes)` returned `at`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(at: *mut u64, bytes: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, bytes.div_ceil(8))) });
}

unsafe fn list<'a, T>(at: u32, count: usize) -> &'a [T] {
    if count == 0 { &[] } else { unsafe { std::slice::from_raw_parts(at as usize as *const T, count) } }
}

/// The words at `head`: width, height, used, count, radius, small, large, others; then the addresses of `place`, `own`,
/// `base`, `from`, `to`, `depth`, `sure`, `light`; then `best`, `apart`, `shift`; then for each other photo width, height, and the addresses of its picture,
/// weights and lines. `numbers`: first, step, jump.
///
/// # Safety
/// Each address holds as many numbers as [`Search`] says.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_depths(head: *const u32, numbers: *const f32) {
    let (h, n) = unsafe { (std::slice::from_raw_parts(head, 19), std::slice::from_raw_parts(numbers, 3)) };
    let (width, height, used, count) = (h[0] as usize, h[1] as usize, h[2] as usize, h[3] as usize);
    let rest = unsafe { std::slice::from_raw_parts(head.add(19), h[7] as usize * 5) };
    let others: Vec<Other> = rest
        .chunks_exact(5)
        .map(|o| {
            let (w, h) = (o[0] as usize, o[1] as usize);
            unsafe { Other { width: w, height: h, picture: list(o[2], w * h), weight: list(o[3], used), line: list(o[4], used * 3 + 3) } }
        })
        .collect();
    let search = unsafe {
        Search {
            width, height, used, count, radius: h[4] as usize, best: h[16] as usize, apart: h[17] as usize, shift: h[18] as usize, small: h[5] as u16, large: h[6] as u16, first: n[0], step: n[1], jump: n[2],
            place: list(h[8], width * height), light: list(h[15], width * height), own: list(h[9], width * height), base: list(h[10], used), from: list(h[11], used), to: list(h[12], used),
        }
    };
    let (depth, sure) = unsafe { (std::slice::from_raw_parts_mut(h[13] as usize as *mut f32, used), std::slice::from_raw_parts_mut(h[14] as usize as *mut f32, used)) };
    find(&search, &others, depth, sure);
}

/// Four numbers a vertex, each moved towards the mean of its neighbours', `times` over.
///
/// # Safety
/// `values` holds four numbers for each of `count` vertices, `start` one more than there are, `list` as many as the last of it says.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ease(values: *mut [f32; 4], count: usize, start: *const u32, list_at: *const u32, share: f32, times: usize) {
    let start = unsafe { std::slice::from_raw_parts(start, count + 1) };
    let list = unsafe { std::slice::from_raw_parts(list_at, start[count] as usize) };
    surface::ease(unsafe { std::slice::from_raw_parts_mut(values, count) }, start, list, share, times);
}

/// The words at `head`: vertices, triangles (0 for no bend); then the addresses of `start`, `list`, `x`, `weight`, `right`,
/// `index` and `bend`. See [`surface::Moves`].
///
/// # Safety
/// Each address holds as many numbers as [`surface::Moves`] says.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn moves(head: *const u32, stiff: f64, times: usize) {
    let h = unsafe { std::slice::from_raw_parts(head, 9) };
    let (n, triangles) = (h[0] as usize, h[1] as usize);
    let start: &[u32] = unsafe { list(h[2], n + 1) };
    let problem = unsafe { surface::Moves { start, list: list(h[3], start[n] as usize), weight: list(h[5], n), right: list(h[6], n), index: list(h[7], triangles * 3), bend: list(h[8], triangles), stiff } };
    surface::solve(&problem, unsafe { std::slice::from_raw_parts_mut(h[4] as usize as *mut f64, n) }, times);
}
