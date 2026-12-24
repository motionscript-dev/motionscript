use ms_model::cases::*;
use std::io::Write;
/// dbg <family> <from> <to>: prints each case before it runs, so a hang names itself.
fn main() {
    let a: Vec<u64> = std::env::args().skip(1).map(|v| v.parse().unwrap()).collect();
    std::panic::set_hook(Box::new(|_| {}));
    let f = a[0] as u32;
    let mut n = 0;
    for s in a[1]..a[2] {
        eprint!("\r{f} {s} ");
        std::io::stderr().flush().unwrap();
        let what = match std::panic::catch_unwind(|| run(case(f, s))) {
            Err(_) => "PANIC".into(),
            Ok(Err(e)) => format!("ERR {e}"),
            Ok(Ok((m, st))) => { let c = m.check(); if c.open_edges > 0 { format!("OPEN {}", c.open_edges) } else if m.check().flat_tris > 0 { "flat".into() } else if let Some(w) = st.resolved { format!("resolved: {w}") } else { continue } }
        };
        n += 1;
        println!("{f} {s} {what}");
    }
    println!("family {f}: {n} bad");
}
