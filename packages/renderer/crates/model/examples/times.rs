//! Times the measured recipes natively: the best of several runs, in milliseconds.
use ms_model::{Solid, Stats, mesh::mesh, recipes, shapes};
use std::time::Instant;
fn best<T>(n: u32, mut f: impl FnMut() -> T) -> (f64, T) {
    let mut out = None;
    let mut best = f64::MAX;
    for _ in 0..n {
        let t = Instant::now();
        let v = f();
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
        out = Some(v);
    }
    (best, out.unwrap())
}
fn show(name: &str, n: u32, f: impl Fn() -> (Solid, Stats)) {
    let (ms, (s, stats)) = best(n, &f);
    let (draw, m) = best(n, || mesh(&s, 1.0 / recipes::METRE, 0.85));
    println!("{name}: {ms:.2} ms + mesh {draw:.2} ms, {} tris, {} corners, hash {:016x}, closed {}, {stats:?}", s.tris.len(), m.positions.len(), m.hash(), s.closed());
}
fn main() {
    show("small", 200, recipes::small);
    show("medium", 50, || recipes::medium(0.0));
    show("building, windows repeated", 3, || recipes::building(34, 20, false));
    show("building, one boolean", 3, || recipes::building(34, 20, true));
    let (ms, _) = best(5, || (0..100_000u32).map(|i| shapes::cuboid([1e6 + i as f64, 2e6, 3e6], &shapes::Place::HOME).verts.len()).sum::<usize>());
    let (all, _) = best(5, || (0..100_000u32).map(|i| mesh(&shapes::cuboid([1e6 + i as f64, 2e6, 3e6], &shapes::Place::HOME), 1e-6, 0.85).positions.len()).sum::<usize>());
    println!("box: {:.0} ns, with its mesh {:.0} ns", ms * 10.0, all * 10.0);
}
