//! Broken and odd recipes: whatever comes in, the modeler answers with a sound mesh or with errors that say what to
//! change, soon, and never panics. `CASES` sets how many per test and `SEED` the first.

use ms_model::cases::{RECIPES, Rng, recipe};
use ms_model::{Issue, build};
use std::panic::catch_unwind;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SLOW: Duration = Duration::from_secs(1);
const LONGEST: Duration = Duration::from_secs(20);

const EXAMPLES: [&str; 8] = [
    include_str!("../examples/recipes/facade.json"),
    include_str!("../examples/recipes/flange.json"),
    include_str!("../examples/recipes/vase.json"),
    include_str!("../examples/recipes/bottle.json"),
    include_str!("../examples/recipes/facade-bevel.json"),
    include_str!("../examples/recipes/window.json"),
    include_str!("../examples/recipes/mug.json"),
    include_str!("../examples/recipes/machine-part.json"),
];

const NUMBERS: [&str; 26] = [
    "0", "-0", "1", "-1", "2", "3", "0.5", "1e-6", "1e-7", "1e6", "-1e6", "1e7", "1e308", "1e999", "-1e-300", "0.001", "0.1", "90", "180", "360", "-360",
    "359.999999", "100", "1.0000001", "0.333333333333", "null",
];

const WORDS: [&str; 65] = [
    "box", "sphere", "cylinder", "cone", "torus", "torusKnot", "capsule", "polyhedron", "plane", "circle", "ring", "lathe", "tube", "extrude", "sweep", "loft",
    "union", "intersect", "subtract", "group", "copy", "array", "radial", "along", "mirror", "x", "y", "z", "of", "from", "cut", "position", "rotation", "height", "scale", "segments",
    "smooth", "closed", "count", "ends", "path", "points", "part",
    "bevel", "inset", "shell", "solidify", "subdivide", "bend", "twist", "taper", "displace", "simplify", "width", "depth", "thickness", "angle", "levels", "wear",
    "amount", "size", "on", "open", "", "é\\u0000",
];

const VALUES: [&str; 14] = [
    "true", "false", "null", "[]", "{}", "[0,0]", "[0,0,0]", "[1,1,1]", "[[0,0],[1,0],[1,1]]", "[[0,0],[1,1],[1,0],[0,1]]", "[[0,0,0],[0,0,1],[0,0,0]]",
    r#"{"circle":1}"#, r#"[{"rect":[2,2]},{"circle":0.5}]"#, r#""box""#,
];

/// Where the numbers and the texts of a JSON are.
fn tokens(s: &str) -> (Vec<(usize, usize)>, Vec<(usize, usize)>) {
    let b = s.as_bytes();
    let (mut numbers, mut texts, mut i) = (vec![], vec![], 0);
    while i < b.len() {
        let from = i;
        if b[i] == b'"' {
            i += 1 + b[i + 1..].iter().position(|c| *c == b'"').unwrap_or(b.len() - i - 1);
            texts.push((from + 1, i.min(b.len())));
        } else if b[i] == b'-' || b[i].is_ascii_digit() {
            while i + 1 < b.len() && (b[i + 1].is_ascii_digit() || b".eE+-".contains(&b[i + 1])) {
                i += 1;
            }
            numbers.push((from, i + 1));
        }
        i += 1;
    }
    (numbers, texts)
}

fn pick<'a, T>(r: &mut Rng, of: &'a [T]) -> &'a T {
    &of[r.below(of.len() as u32) as usize]
}

/// One change that leaves it JSON, more or less.
fn change(r: &mut Rng, s: &mut String) {
    let (numbers, texts) = tokens(s);
    if numbers.is_empty() || texts.len() < 2 {
        return;
    }
    match r.below(12) {
        0..=7 => {
            let (a, b) = *pick(r, &numbers);
            let old: f64 = s[a..b].parse().unwrap_or(1.0);
            let new = if r.below(4) == 0 { pick(r, &NUMBERS).to_string() } else { (old * [-1.0, 0.0, 0.5, 1.000001, 2.0, 3.0, 10.0, 0.01][r.below(8) as usize]).to_string() };
            s.replace_range(a..b, &new);
        }
        8 => {
            let (a, b) = *pick(r, &texts);
            s.replace_range(a..b, pick(r, &WORDS));
        }
        9 => {
            let ((a, b), (c, d)) = (*pick(r, &texts), *pick(r, &texts));
            let other = s[c..d].to_string();
            s.replace_range(a..b, &other);
        }
        10 => {
            let (a, b) = *pick(r, &numbers);
            s.replace_range(a..b, pick(r, &VALUES));
        }
        _ => {
            // Some value or other, of any kind: from a colon to the end of what follows.
            let colons: Vec<usize> = s.match_indices(':').map(|m| m.0 + 1).collect();
            let from = *pick(r, &colons);
            let (mut depth, mut to) = (0, s.len());
            for (i, c) in s[from..].char_indices() {
                match c {
                    '[' | '{' => depth += 1,
                    ']' | '}' if depth == 0 => to = from + i,
                    ']' | '}' => depth -= 1,
                    ',' if depth == 0 => to = from + i,
                    _ => continue,
                }
                if to < s.len() {
                    break;
                }
            }
            s.replace_range(from..to, pick(r, &VALUES));
        }
    }
}

fn scramble(r: &mut Rng, s: &mut String) {
    let mut bytes = std::mem::take(s).into_bytes();
    for _ in 0..1 + r.below(3) {
        if bytes.is_empty() {
            break;
        }
        let at = r.below(bytes.len() as u32) as usize;
        match r.below(4) {
            0 => bytes[at] = r.below(256) as u8,
            1 => _ = bytes.remove(at),
            2 => bytes.insert(at, *pick(r, b"{}[],:\"\\-.0e")),
            _ => bytes.truncate(at.max(1)),
        }
    }
    *s = String::from_utf8_lossy(&bytes).into_owned();
}

fn sound(text: &str) -> Result<bool, String> {
    let m = match build(text) {
        Err(issues) if issues.is_empty() => return Err("refused without a reason".into()),
        Err(issues) => return if issues.iter().all(|i| i.message.len() > 10) { Ok(false) } else { Err(format!("{issues:?}")) },
        Ok(b) => b.mesh,
    };
    let count = m.positions.len();
    if m.normals.len() != count || m.uvs.len() != count || m.indices.iter().any(|i| *i as usize >= count) {
        return Err("arrays that don't belong together".into());
    }
    if m.groups.iter().map(|g| g.count as usize).sum::<usize>() != m.indices.len() {
        return Err("groups that don't cover the triangles".into());
    }
    if m.positions.iter().chain(&m.normals).flatten().chain(m.uvs.iter().flatten()).any(|v| !v.is_finite()) {
        return Err("a number that isn't one".into());
    }
    if m.normals.iter().any(|n| !((n.iter().map(|v| v * v).sum::<f32>() - 1.0).abs() <= 1e-3)) {
        return Err("a normal that isn't a unit long".into());
    }
    Ok(true)
}

fn run(name: &str, default: u64, make: impl Fn(&mut Rng, u64) -> String) {
    let of = |key: &str, or: u64| std::env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(or);
    let (first, count) = (of("SEED", 0), of("CASES", default));
    let now: &'static Mutex<Option<(u64, Instant)>> = Box::leak(Box::new(Mutex::new(None)));
    let watched = name.to_string();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            if let Some((seed, since)) = *now.lock().unwrap()
                && since.elapsed() > LONGEST
            {
                eprintln!("{watched}: seed {seed} takes more than {LONGEST:?}");
                std::process::exit(1);
            }
        }
    });
    let (mut built, mut longest, mut bad) = (0, (Duration::ZERO, 0), vec![]);
    for seed in first..first + count {
        let text = make(&mut Rng::new(seed * 131 + 7), seed);
        let t = Instant::now();
        *now.lock().unwrap() = Some((seed, t));
        match catch_unwind(|| sound(&text)) {
            Ok(Ok(b)) => built += b as u32,
            Ok(Err(e)) => bad.push(format!("seed {seed}: {e}\n{text}")),
            Err(_) => bad.push(format!("seed {seed}: panicked\n{text}")),
        }
        if t.elapsed() > SLOW {
            println!("{name}: seed {seed} took {:?}", t.elapsed());
            if std::env::var("SHOW").is_ok() {
                println!("{text}");
            }
        }
        longest = longest.max((t.elapsed(), seed));
    }
    *now.lock().unwrap() = None;
    println!("{name}: {count} recipes, {built} built, the slowest {:?} (seed {})", longest.0, longest.1);
    assert!(bad.is_empty(), "{} bad:\n{}", bad.len(), bad[..bad.len().min(5)].join("\n"));
}

#[test]
fn changed_cases() {
    run("changed cases", 3000, |r, seed| {
        let mut s = recipe(seed as u32 % RECIPES.len() as u32, seed);
        (0..1 + r.below(3)).for_each(|_| change(r, &mut s));
        s
    });
}

#[test]
fn changed_examples() {
    run("changed examples", 500, |r, seed| {
        let mut s = EXAMPLES[seed as usize % EXAMPLES.len()].to_string();
        (0..1 + r.below(3)).for_each(|_| change(r, &mut s));
        s
    });
}

#[test]
fn broken_text() {
    run("broken text", 6000, |r, seed| {
        let mut s = recipe(seed as u32 % RECIPES.len() as u32, seed);
        scramble(r, &mut s);
        s
    });
}

#[test]
fn deep_and_long() {
    for text in ["[".repeat(1 << 20), "{\"a\":".repeat(1 << 18), format!("\"{}", "a".repeat(1 << 20)), "9".repeat(1 << 20), String::new()] {
        assert_eq!(sound(&text), Ok(false));
    }
    let chain = |n: usize| {
        let steps: Vec<String> = (1..n).map(|i| format!(r#""s{i}":{{"op":"group","of":["s{}","s{}"]}}"#, i - 1, i - 1)).collect();
        format!(r#"{{"v":1,"root":"s{}","nodes":{{"s0":{{"op":"box","width":1,"height":1,"depth":1}},{}}}}}"#, n - 1, steps.join(","))
    };
    // Every step doubles the one before it.
    let told: Vec<Issue> = build(&chain(60)).err().unwrap();
    assert!(told[0].message.contains("shapes"), "{told:?}");
    assert_eq!(sound(&chain(10)), Ok(true));
}
