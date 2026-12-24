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

fn figure(nose: f64, wall: f64, first: &str) -> String {
    format!(
        r#"{{"v":1,"root":"all","nodes":{{
        "wall":{{"op":"box","width":{wall},"height":2,"depth":0.2,"position":[0,0,-2],"part":"{first}"}},
        "head":{{"op":"sculpt","symmetry":"x","edits":[
            {{"op":"sphere","radius":[0.8,1,0.9],"part":"skin"}},
            {{"op":"sphere","name":"nose","radius":0.2,"position":[0,0,{nose}],"blend":0.1}},
            {{"op":"sphere","radius":0.1,"position":[0.3,0.3,0],"onto":"front","blend":0,"part":"eye"}},
            {{"op":"crease","points":[[0,-0.4,0],[0.3,-0.38,0]],"radius":0.1,"depth":0.05,"onto":"front"}}]}},
        "hole":{{"op":"cylinder","radius":0.2,"height":3}},
        "bored":{{"op":"subtract","from":"head","cut":["hole"]}},
        "eased":{{"op":"displace","of":"bored","size":0.5,"amount":0.01,"detail":0.1}},
        "all":{{"op":"group","of":["wall","eased","head"]}}}}}}"#
    )
}

#[test]
fn a_sculpture_is_the_same_from_what_is_kept() {
    let mut cache = Cache::new(64 << 20);
    for i in 0..12 {
        // The nose moves, then only the wall, then the wall's part gets the first number, a new name or one of the head's.
        let (nose, wall) = (0.9 + 0.01 * (i / 3) as f64, 1.0 + 0.1 * (i % 3) as f64);
        let text = figure(nose, wall, ["brick", "eye", "stone"][i % 3]);
        assert_eq!(said(&build_with(&text, &mut cache)), said(&build(&text)), "{i}");
        let blocks = &cache.sculpts;
        assert_eq!(blocks.turn, 1 + i as u32 / 3, "it isn't looked at again while it stays the same");
        assert!(i < 3 || blocks.made < blocks.used / 3, "{} of {}", blocks.made, blocks.used);
    }
}

#[test]
fn what_is_kept_of_sculptures_stays_within_its_size() {
    let most = 4 << 20;
    let mut cache = Cache::new(most);
    for i in 0..40 {
        build_with(&figure(0.9 + i as f64 * 0.01, 1.0, "brick"), &mut cache).unwrap();
        assert!(cache.sculpts.room() <= most && cache.room() <= most);
    }
    assert!(cache.sculpts.room() > most / 4);
}
