//! Which part a surface belongs to, above all those a cutter leaves.
#![cfg(feature = "boolean")]

use ms_model::math::*;
use ms_model::{Mesh, build};

/// Two unit boxes side by side, "wall" from x = 0 to 1 and "roof" from 1 to 2, and what is made of them.
fn made(root: &str, more: &str) -> Mesh {
    let text = format!(
        r#"{{"v":1,"root":"{root}","nodes":{{
        "wall":{{"op":"box","width":1,"height":1,"depth":1,"position":[0.5,0,0],"part":"wall"}},
        "roof":{{"op":"box","width":1,"height":1,"depth":1,"position":[1.5,0,0],"part":"roof"}},
        "bare":{{"op":"box","width":1,"height":1,"depth":1,"position":[0.5,0,0]}},
        "both":{{"op":"union","of":["wall","roof"]}},
        "pin":{{"op":"box","width":0.2,"height":4,"depth":0.2}},
        "bar":{{"op":"box","width":4,"height":0.2,"depth":0.2,"position":[1,0,0]}},
        {more}}}}}"#
    );
    build(&text).unwrap_or_else(|e| panic!("{e:?}")).mesh
}

/// The part of the surface that `p` lies on.
fn part(m: &Mesh, p: D3) -> &str {
    let corner = |i: u32| m.positions[i as usize].map(f64::from);
    let on = |t: &[u32]| {
        let c = [corner(t[0]), corner(t[1]), corner(t[2])];
        let n = cross(sub(c[1], c[0]), sub(c[2], c[0]));
        dot(sub(p, c[0]), unit(n)).abs() < 1e-5 && (0..3).all(|k| dot(cross(sub(c[(k + 1) % 3], c[k]), sub(p, c[k])), n) > -1e-9)
    };
    let g = m.groups.iter().find(|g| m.indices[g.start as usize..(g.start + g.count) as usize].chunks_exact(3).any(on));
    &m.parts[g.unwrap_or_else(|| panic!("nothing is at {p:?}")).part as usize]
}

/// The four sides of an upright hole 0.2 wide at `x`.
fn sides(m: &Mesh, x: f64) -> Vec<&str> {
    [[x - 0.1, 0.03, 0.02], [x + 0.1, 0.03, 0.02], [x + 0.03, 0.02, 0.1], [x + 0.03, 0.02, -0.1]].map(|p| part(m, p)).to_vec()
}

#[test]
fn a_cutter_takes_the_part_it_cuts_and_not_the_first() {
    let m = made("cut", r#""pins":{"op":"array","of":"pin","count":2,"step":[1,0,0],"position":[0.5,0,0]},"cut":{"op":"subtract","from":"both","cut":["pins"]}"#);
    assert_eq!(sides(&m, 0.5), ["wall"; 4]);
    assert_eq!(sides(&m, 1.5), ["roof"; 4]);
}

#[test]
fn a_cutter_takes_the_part_it_cuts_after_a_detail_step_as_well() {
    let more = r#""worn":{"op":"bevel","of":"both","width":0.02,"faces":{"bevel":"edge"}},
        "slot":{"op":"box","width":0.2,"height":0.2,"depth":4,"position":[1.5,0.5,0]},
        "low":{"op":"box","width":0.2,"height":0.2,"depth":4,"position":[0.5,0.5,0]},
        "cut":{"op":"subtract","from":"worn","cut":["slot"]},"left":{"op":"subtract","from":"worn","cut":["low"]}"#;
    // The floor of a slot across the top.
    let (right, left) = (made("cut", more), made("left", more));
    assert_eq!(part(&right, [1.53, 0.4, 0.02]), part(&left, [0.53, 0.4, 0.02]), "one body gives the whole hole one name");
    let own = |of: &str| made("cut", &format!(r#""worn":{{"op":"bevel","of":"{of}","width":0.02}},"cut":{{"op":"subtract","from":"worn","cut":["bar","pin"]}}"#));
    assert_eq!(part(&own("wall"), [0.5, 0.1, 0.03]), "wall");
    let two = made("cut", r#""w":{"op":"bevel","of":"wall","width":0.02},"r":{"op":"bevel","of":"roof","width":0.02},"near":{"op":"union","of":["w","r"]},"cut":{"op":"subtract","from":"near","cut":["bar"]}"#);
    assert_eq!((part(&two, [0.5, 0.1, 0.03]), part(&two, [1.5, 0.1, 0.03])), ("wall", "roof"));
}

#[test]
fn a_cutter_through_two_parts_is_split_where_they_meet() {
    let m = made("cut", r#""cut":{"op":"subtract","from":"both","cut":["bar"]}"#);
    for x in [0.02, 0.5, 0.98] {
        assert_eq!(part(&m, [x, 0.1, 0.03]), "wall");
        assert_eq!(part(&m, [x + 1.0, 0.03, -0.1]), "roof");
    }
}

#[test]
fn where_it_cuts_one_part_it_is_not_split() {
    let of = |second: &str| {
        let more = format!(r#""next":{{"op":"box","width":1,"height":1,"depth":1,"position":[1.5,0,0],"part":"{second}"}},"two":{{"op":"union","of":["wall","next"]}},"cut":{{"op":"subtract","from":"two","cut":["bar"]}}"#);
        made("cut", &more).indices.len() / 3
    };
    assert_eq!(of("roof") - of("wall"), 8);
}

#[test]
fn a_part_around_a_cut_names_only_what_has_none() {
    for (root, more) in [
        ("cut", r#""cut":{"op":"subtract","from":"wall","cut":["pin"],"part":"house","position":[0,0,0]}"#),
        ("house", r#""cut":{"op":"subtract","from":"wall","cut":["pin"]},"house":{"op":"group","of":["cut"],"part":"house"}"#),
        ("house", r#""cut":{"op":"subtract","from":"wall","cut":["pin"]},"house":{"op":"array","of":"cut","count":2,"step":[5,0,0],"part":"house"}"#),
    ] {
        let more = more.replace(r#""cut":["pin"]"#, r#""cut":["pinIn"]"#) + r#","pinIn":{"op":"copy","of":"pin","position":[0.5,0,0]}"#;
        assert_eq!(sides(&made(root, &more), 0.5), ["wall"; 4], "{more}");
        assert_eq!(sides(&made(root, &more.replace(r#""from":"wall""#, r#""from":"bare""#)), 0.5), ["house"; 4], "{more}");
    }
}

#[test]
fn a_named_cutter_keeps_its_name() {
    let m = made("cut", r#""hole":{"op":"group","of":["bar"],"part":"bore"},"cut":{"op":"subtract","from":"both","cut":["hole"]}"#);
    assert_eq!([part(&m, [0.5, 0.1, 0.03]), part(&m, [1.5, 0.1, 0.03])], ["bore"; 2]);
}

#[test]
fn a_hollow_inside_one_part_has_that_part() {
    let m = made("cut", r#""ball":{"op":"box","width":0.2,"height":0.2,"depth":0.2,"position":[1.5,0,0]},"cut":{"op":"subtract","from":"both","cut":["ball"]}"#);
    assert_eq!(part(&m, [1.6, 0.03, 0.02]), "roof");
}

#[test]
fn a_cut_into_what_was_joined_before_takes_the_part_it_touches() {
    // The two parts are one solid already by the time they are cut.
    let m = made("cut", r#""pair":{"op":"array","of":"both","count":2,"step":[2,0,0]},"pins":{"op":"array","of":"pin","count":4,"step":[1,0,0],"position":[0.5,0,0]},"cut":{"op":"subtract","from":"pair","cut":["pins"]}"#);
    assert_eq!([0.5, 1.5, 2.5, 3.5].map(|x| sides(&m, x)), [["wall"; 4], ["roof"; 4], ["wall"; 4], ["roof"; 4]]);
}

#[test]
fn a_cutter_that_was_cut_itself() {
    // Inside the tube's wall the core is what cut the cutter, so it has no name to give and "both" does.
    let m = made(
        "cut",
        r#""core":{"op":"box","width":4,"height":0.1,"depth":0.1,"position":[1,0,0]},"tube":{"op":"subtract","from":"bar","cut":["core"]},"cut":{"op":"subtract","from":"both","cut":["tube"]}"#,
    );
    for y in [0.1, 0.05] {
        assert_eq!([part(&m, [0.5, y, 0.03]), part(&m, [1.5, y, 0.03])], ["wall", "roof"], "{y}");
    }
}
