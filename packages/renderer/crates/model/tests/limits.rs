//! Small recipes that ask for a lot end in an error that names the step, before the memory is full.
#![cfg(feature = "boolean")]

use ms_model::build;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

struct Counted;
static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        PEAK.fetch_max(NOW.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        NOW.fetch_sub(l.size(), Relaxed);
        unsafe { System.dealloc(p, l) }
    }
}

#[global_allocator]
static COUNTED: Counted = Counted;

const BOX: &str = r#""op":"box","width":1,"height":1,"depth":1"#;

/// What it says, and the most megabytes it held.
fn told(root: &str, nodes: &str) -> (String, usize) {
    let recipe = format!(r#"{{"v":1,"root":"{root}","nodes":{{"b":{{{BOX}}},{nodes}}}}}"#);
    PEAK.store(NOW.load(Relaxed), Relaxed);
    let before = NOW.load(Relaxed);
    let said = match build(&recipe) {
        Ok(b) => format!("{} triangles", b.mesh.indices.len() / 3),
        Err(e) => format!("`{}`: {}", e[0].step.as_deref().unwrap_or(""), e[0].message),
    };
    (said, (PEAK.load(Relaxed) - before) >> 20)
}

fn each(count: usize, step: impl Fn(usize) -> String) -> String {
    (0..count).map(step).collect::<Vec<_>>().join(",")
}

// One test, as what others hold would count too.
#[test]
fn a_small_recipe_never_takes_much() {
    let unused = each(400, |i| format!(r#""a{i}":{{"op":"array","of":"b","count":100000,"step":[1,0,0]}}"#));
    assert_eq!(told("b", &unused), ("12 triangles".into(), 0));
    let named = each(20, |i| format!(r#""s{i}":{{"op":"sphere","radius":1,"segments":[1000,900],"faces":{{"side":"x"}}}}"#));
    assert_eq!(told("b", &named), ("12 triangles".into(), 0));

    // Two million names to look for the nearest of.
    let missing = each(2_000, |i| format!(r#""m{i}":{{"op":"union","of":[{}]}}"#, vec![r#""missing""#; 1_000].join(",")));
    let started = std::time::Instant::now();
    assert!(told("b", &missing).0.contains("there is no such step"));
    assert!(started.elapsed().as_secs() < 10);

    let surfaces = "`r`: too many surfaces meet";
    let shapes = "`r`: too many shapes to lay out";
    let stack = |count: u32| format!(r#""r":{{"op":"array","of":"b","count":{count},"step":[0,0,0.00001]}}"#);
    let comb = |count: u32| {
        format!(
            r#""x":{{"op":"array","of":"b","count":{count},"step":[0,0,0.00001],"join":false}},
            "y":{{"op":"array","of":"b","count":{count},"step":[0,0.00001,0],"join":false,"position":[0.5,0.5,0.5]}},"r":{{"op":"subtract","from":"x","cut":["y"]}}"#
        )
    };
    let grille = r#""p":{"op":"box","width":100,"height":0.5,"depth":100},"h":{"op":"cylinder","radius":0.35,"height":2,"segments":24},
        "row":{"op":"array","of":"h","count":100,"step":[1,0,0]},"g":{"op":"array","of":"row","count":100,"step":[0,0,1],"position":[-49.5,0,-49.5]},"r":{"op":"subtract","from":"p","cut":["g"]}"#;
    // 2 to the power of 60 steps to look at, and not one shape.
    let nothing = r#""s0":{"op":"array","of":"b","count":0,"step":[1,0,0]},"#.to_string()
        + &each(60, |i| format!(r#""s{}":{{"op":"group","of":["s{i}","s{i}"]}}"#, i + 1))
        + r#","r":{"op":"group","of":["s60"]}"#;
    for (says, nodes) in [(surfaces, stack(3_000)), (surfaces, stack(10_000)), (shapes, stack(20_000)), (surfaces, comb(1_000)), (shapes, comb(4_000)), (surfaces, grille.into())] {
        let (said, peak) = told("r", &nodes);
        assert!(said.starts_with(says) && peak < 500, "{said}, {peak} MB, {}", &nodes[..150]);
    }
    assert!(told("r", &nothing).0.contains("too many shapes to lay out"));

    // Each union is allowed, and together they are too much.
    let ball = |i: usize, count: u32| {
        format!(
            r#""s{i}":{{"op":"sphere","radius":1.00{i},"segments":[24,12]}},"u{i}":{{"op":"radial","of":"s{i}","count":{count},"startAngle":1,"rise":0.01,"position":[{},0,0]}}"#,
            i * 10
        )
    };
    let balls = |n: usize| each(n, |i| ball(i, 24)) + &format!(r#","r":{{"op":"group","of":[{}]}}"#, each(n, |i| format!(r#""u{i}""#)));
    assert!(told("r", &balls(1)).0.ends_with(" triangles"));
    let said = told("r", &balls(12)).0;
    assert!(said.contains("`: too many surfaces meet") && !said.starts_with("`u0`"), "{said}");

    // Bars that cross have more triangles once joined, and so do their copies.
    let lattice = r#""x":{"op":"box","width":100,"height":1,"depth":1},"z":{"op":"box","width":1,"height":0.8,"depth":100},
        "xs":{"op":"array","of":"x","count":40,"step":[0,0,2],"position":[0,0,-39]},"zs":{"op":"array","of":"z","count":40,"step":[2,0,0],"position":[-39,0,0]},
        "one":{"op":"union","of":["xs","zs"]},"r":{"op":"array","of":"one","count":1000,"step":[0,2,0]}"#;
    let (said, peak) = told("r", lattice);
    assert!(said.starts_with("`one`: the model has more than 8000000 triangles by here") && peak < 500, "{said}, {peak} MB");

    // Detail steps spend from the same budget, whatever little they leave.
    let fine = r#""s":{"op":"sphere","radius":1,"segments":[300,200]},"#;
    let many = |how: &dyn Fn(usize) -> String| {
        fine.to_string() + &each(40, |i| format!(r#""d{i}":{{{},"position":[{},0,0]}}"#, how(i), 3 * i)) + &format!(r#","r":{{"op":"group","of":[{}]}}"#, each(40, |i| format!(r#""d{i}""#)))
    };
    let noise = |i: usize, detail: f64| format!(r#""op":"displace","of":"b","noise":"cellular","octaves":8,"size":0.2,"amount":0.01,"seed":{i},"detail":{detail}"#);
    let (much, room) = ("it is too much for", "it would need more than");
    let cases: [(&str, String); 6] = [
        (much, many(&|i| format!(r#""op":"simplify","of":"s","error":0.01{i}"#))),
        (much, many(&|i| format!(r#""op":"shell","of":"s","thickness":0.1{i}"#))),
        ("counting the steps", many(&|i| format!(r#""op":"inset","of":"s","width":0.001,"depth":0.001{i}"#))),
        (much, many(&|i| format!(r#""op":"taper","of":"s","factor":0.5{i}"#))),
        (room, many(&|i| noise(i, 0.007))),
        (much, r#""s":{"op":"sphere","radius":1,"segments":[600,400]},"r":{"op":"shell","of":"s","thickness":0.1}"#.into()),
    ];
    for (says, nodes) in cases {
        let (said, peak) = told("r", &nodes);
        assert!(said.contains(says) && !said.starts_with("``") && peak < 550, "{said}, {peak} MB");
    }
    // Too fine is known from the area, before there is a triangle.
    let (said, peak) = told("r", &format!(r#""r":{{{}}}"#, noise(0, 0.0001)));
    assert!(said.contains(room) && peak < 2, "{said}, {peak} MB");
    let whole = |field: &str| build(&format!(r#"{{"v":1,"root":"s","nodes":{{"s":{{"op":"sphere","radius":1,"segments":[1000,900]}}}},{field}}}"#)).err().unwrap()[0].message.clone();
    assert!(whole(r#""levels":[0.5]"#).starts_with("`levels` is too much for 1798000 triangles"));
    assert!(whole(r#""wear":0.1"#).starts_with("`wear` is too much for 1798000 triangles"));
}
