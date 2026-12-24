//! A model made with what earlier ones left is the same model, says the same, and costs less.

use ms_model::cache::Cache;
use ms_model::cases::{RECIPES, each, recipe};
use ms_model::{Built, Issue, build, build_with};

fn said(b: &Result<Built, Vec<Issue>>) -> String {
    match b {
        Ok(b) => {
            let mut notes: Vec<String> = b.notes.iter().map(|n| format!("{:?} {}", n.step, n.message)).collect();
            notes.sort();
            format!("{:x} {} {} {} {notes:?}", b.mesh.hash(), b.report.booleans, b.report.fallbacks, b.report.cut)
        }
        Err(e) => format!("{:?}", e.iter().map(|e| (&e.step, &e.message)).collect::<Vec<_>>()),
    }
}

#[test]
fn the_same_as_without() {
    let mut cache = Cache::new(64 << 20);
    let of_families = (0..RECIPES.len() as u32).flat_map(|f| (0..3).map(move |s| recipe(f, s)));
    for text in of_families.chain(each().into_iter().map(|e| e.1)) {
        let fresh = said(&build(&text));
        assert_eq!(said(&build_with(&text, &mut cache)), fresh, "{text}");
        assert_eq!(said(&build_with(&text, &mut cache)), fresh, "again: {text}");
        assert!(cache.room() <= 64 << 20);
    }
    assert!(cache.found > 50, "{}", cache.found);
}

fn wall(windows: u32, door: f64) -> String {
    format!(
        r#"{{"v":1,"root":"front","nodes":{{
        "wall":{{"op":"box","width":20,"height":12,"depth":0.4,"part":"brick"}},
        "window":{{"op":"box","width":0.8,"height":1.2,"depth":1,"part":"reveal"}},
        "row":{{"op":"array","of":"window","count":{windows},"step":[1.2,0,0],"position":[-9,3,0]}},
        "open":{{"op":"subtract","from":"wall","cut":["row"]}},
        "eased":{{"op":"bevel","of":"open","width":0.02}},
        "hole":{{"op":"box","width":1,"height":2,"depth":1,"position":[{door},-4,0],"name":"door"}},
        "front":{{"op":"subtract","from":"eased","cut":["hole"]}}}}}}"#
    )
    .replace(r#","name":"door""#, "")
}

#[test]
fn moving_a_cutter_keeps_the_steps_before_it() {
    let mut cache = Cache::new(64 << 20);
    build_with(&wall(12, 0.0), &mut cache).unwrap();
    let missed = cache.missed;
    for i in 1..20 {
        let text = wall(12, i as f64 * 0.25);
        assert_eq!(said(&build_with(&text, &mut cache)), said(&build(&text)));
    }
    // Only the last cut each time: the windows and their bevel stay.
    assert_eq!(cache.missed - missed, 19);
}

#[test]
fn stays_within_its_size() {
    let most = 2 << 20;
    let mut cache = Cache::new(most);
    for i in 0..500 {
        build_with(&wall(3 + i % 10, i as f64 * 0.01), &mut cache).unwrap();
        assert!(cache.room() <= most);
    }
    assert!(cache.room() > most / 4);
}
