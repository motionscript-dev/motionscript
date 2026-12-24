use ms_model::cases::*;
use ms_model::{Expr, evaluate};
/// steps <family> <seed>: a chain, one step at a time.
fn main() {
    let a: Vec<u64> = std::env::args().skip(1).map(|v| v.parse().unwrap()).collect();
    let Case::Steps(mut at, steps) = case(a[0] as u32, a[1]) else { panic!() };
    for (op, s) in steps {
        let t = std::time::Instant::now();
        println!("op {op}, {} + {} tris", at.tris.len(), s.tris.len());
        let (m, st) = evaluate(&combine(op, Expr::Solid(at), Expr::Solid(s))).unwrap();
        println!("  {:?} {st:?} {:?}", t.elapsed(), m.check());
        at = m;
    }
}
