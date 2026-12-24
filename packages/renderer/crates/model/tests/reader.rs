//! What a recipe that can't be read says. An AI reads it, so it names the step and says what to change.

use ms_model::build;
use ms_model::math::{PI, cross, dot};

fn told(recipe: &str) -> String {
    let issues = build(recipe).err().unwrap_or_else(|| panic!("it was built: {recipe}"));
    issues.iter().map(|i| i.to_string()).collect::<Vec<_>>().join("\n")
}

/// With a unit box as step `b` beside it.
fn step(body: &str) -> String {
    told(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}},"b":{{"op":"box","width":1,"height":1,"depth":1}}}}}}"#))
}

#[test]
fn a_recipe_as_a_whole() {
    let of = |rest: &str| told(&format!("{{{rest}}}"));
    let nodes = r#""nodes":{"wall":{"op":"box","width":1,"height":1,"depth":1}}"#;
    assert_eq!(of(&format!(r#""v":2,"root":"wall",{nodes}"#)), r#"a recipe needs `"v": 1`, the version of its format"#);
    assert_eq!(of(&format!(r#""v":1,"root":"wal",{nodes}"#)), r#"`root` is "wal", but there is no such step; did you mean `wall`?"#);
    assert!(of(r#""v":1,"root":"a","steps":{}"#).contains("has no `steps`; it takes `v`, `root`, `nodes`, `wear` and `levels`"));
    assert!(told("[1]").contains("a recipe is an object with"));
    assert!(told("{\n\"v\":1,\n}").contains("(line 3, near"));
    assert!(told(r#"{"v":1,"v":1}"#).contains("\"v\" is given twice"));
}

#[test]
fn a_field() {
    assert_eq!(step(r#""op":"bx""#), r#"`a`: there is no op "bx"; did you mean "box"?"#);
    assert_eq!(step(r#""op":"box","width":1,"heigth":1,"depth":1"#), "`a`: a box needs `height`, a number from 0 to 1000000\n`a`: a box has no `heigth`; did you mean `height`?");
    assert_eq!(
        step(r#""op":"box","width":1,"height":1,"depth":1,"material":[0,0,1]"#),
        "`a`: a box has no `material`; it takes `op`, `width`, `height`, `depth`, `cornerRadius`, `segments`, `position`, `rotation`, `scale`, `mirror`, `part`, `faces`, `uv` and `crease`"
    );
    assert_eq!(step(r#""op":"box","width":1,"height":-1,"depth":1"#), "`a`: `height` must be a number from 0 to 1000000, but it is -1");
    assert_eq!(step(r#""op":"sphere","radius":[1,-2,1]"#), "`a`: `radius` must hold numbers from 0 to 1000000, but it has -2");
    assert_eq!(step(r#""op":"cone","radius":1,"height":"2""#), r#"`a`: `height` must be a number from 0 to 1000000, but it is "2""#);
    assert_eq!(step(r#""op":"cone","radius":1,"height":2,"segments":2"#), "`a`: `segments` must be a whole number from 3 to 1024");
    assert_eq!(step(r#""op":"box","width":1,"height":1,"depth":1,"faces":{"roof":"x"}"#), r#"`a`: this shape has no face "roof"; it has `right`, `left`, `top`, `bottom`, `front` and `back`"#);
    assert_eq!(step(r#""op":"box","width":1,"height":1,"depth":1,"uv":"cube""#), r#"`a`: `uv`: `map` must be "shape", "box", "plane" or "cylinder", but it is "cube""#);
}

#[test]
fn a_word_from_elsewhere_is_told_the_right_one() {
    let of = |body: &str, told: &str| assert_eq!(step(body).lines().last().unwrap(), format!("`a`: {told}"));
    of(r#""op":"box","size":[1,1,1]"#, "a box has no `size`; use `width`, `height` and `depth`");
    of(r#""op":"plane","size":[1,1]"#, "a plane has no `size`; use `width` and `height`");
    of(r#""op":"cone","radius":1,"height":1,"at":[1,1,1]"#, "a cone has no `at`; use `position`");
    of(r#""op":"cone","radius":1,"height":1,"turn":[1,1,1]"#, "a cone has no `turn`; use `rotation`");
    of(r#""op":"extrude","depth":1,"outline":{"circle":1}"#, "an extrude has no `outline`; use `path`");
    of(r#""op":"polyhedron","shape":"octahedron","radius":1,"detail":2"#, "a polyhedron has no `detail`; use `segments`");
    of(r#""op":"along","of":"b","count":2,"path":[[0,0,0],[1,0,0]]"#, "an along has no `path`; use `points`");
}

#[test]
fn zero_makes_nothing() {
    let nothing = [
        r#""op":"box","width":1,"height":0,"depth":1"#,
        r#""op":"box","width":1,"height":1e-9,"depth":1,"faces":{"top":"x"}"#,
        r#""op":"sphere","radius":1,"latitudeSweep":0"#,
        r#""op":"cylinder","radius":0,"height":1"#,
        r#""op":"cylinder","radius":1,"height":1,"sweep":0"#,
        r#""op":"cone","radius":1,"height":0"#,
        r#""op":"torus","radius":1,"thickness":0"#,
        r#""op":"torus","radius":0,"thickness":0.2"#,
        r#""op":"torusKnot","radius":1,"thickness":0"#,
        r#""op":"capsule","radius":0,"height":1"#,
        r#""op":"polyhedron","shape":"octahedron","radius":0"#,
        r#""op":"plane","width":0,"height":1"#,
        r#""op":"circle","radius":0"#,
        r#""op":"ring","radius":1,"innerRadius":1"#,
        r#""op":"lathe","points":[[0,0],[1,0],[0,1]],"sweep":0"#,
        r#""op":"tube","points":[[0,0,0],[1,0,0]],"radius":0"#,
        r#""op":"extrude","path":{"circle":1},"depth":0"#,
        r#""op":"extrude","path":{"rect":[0,1]},"depth":1"#,
        r#""op":"sweep","path":{"circle":0},"points":[[0,0,0],[1,0,0]]"#,
        r#""op":"loft","sections":[{"path":{"circle":0}},{"path":{"rect":[1,0]},"position":[0,0,1]}]"#,
        r#""op":"array","of":"b","count":0,"step":[1,0,0]"#,
        r#""op":"radial","of":"b","count":0"#,
        r#""op":"along","of":"b","points":[[0,0,0],[1,0,0]],"count":0"#,
        r#""op":"shell","of":"b","thickness":0,"faces":{"inside":"x"}"#,
        r#""op":"solidify","of":"b","thickness":0"#,
        r#""op":"bevel","of":"none","width":0.1"#,
        r#""op":"copy","of":"b","scale":[1,0,1]"#,
        r#""op":"intersect","of":["b","none"]"#,
        r#""op":"subtract","from":"none","cut":["b"]"#,
    ];
    let of = |body: &str| build(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}},"b":{{"op":"box","width":1,"height":1,"depth":1}},"none":{{"op":"group","of":["b"],"scale":0}}}}}}"#)).unwrap();
    for body in nothing {
        let b = of(body);
        assert!(b.mesh.indices.is_empty(), "{body}");
        assert!(b.notes.iter().any(|n| n.message.contains("nothing is left of the model")), "{body}: {:?}", b.notes);
    }
    // What a 0 doesn't end.
    let something = [
        (r#""op":"capsule","radius":1,"height":0"#, 4.0),
        (r#""op":"cylinder","radius":[0,1],"height":3,"segments":64"#, PI),
        (r#""op":"extrude","path":[{"rect":[2,2]},{"circle":0}],"depth":1"#, 4.0),
        (r#""op":"sweep","path":{"rect":[1,1]},"points":[[0,0,0],[0,0,3]],"endScale":0"#, 1.0),
        (r#""op":"loft","sections":[{"path":{"rect":[1,1]}},{"path":{"circle":0},"position":[0,0,3]}]"#, 1.0),
        (r#""op":"radial","of":"b","count":3,"sweep":0"#, 1.0),
        (r#""op":"subtract","from":"b","cut":["none"]"#, 1.0),
        (r#""op":"bevel","of":"b","width":0,"faces":{"bevel":"x"}"#, 1.0),
        (r#""op":"bevel","of":"b","width":1e-6"#, 1.0),
        (r#""op":"inset","of":"b","width":0.1,"depth":0"#, 1.0),
        (r#""op":"inset","of":"b","width":0,"depth":0.1,"facing":[0,1,0]"#, 0.9),
        (r#""op":"subdivide","of":"b","levels":0"#, 1.0),
        (r#""op":"bend","of":"b","angle":0"#, 1.0),
        (r#""op":"twist","of":"b","angle":0"#, 1.0),
        (r#""op":"taper","of":"b","factor":0"#, 1.0 / 3.0),
        (r#""op":"taper","of":"b","factor":[1,0]"#, 0.5),
        (r#""op":"displace","of":"b","size":0.5,"amount":0"#, 1.0),
        (r#""op":"union","of":["none","b"]"#, 1.0),
    ];
    for (body, volume) in something {
        let m = of(body).mesh;
        let v: f64 = m.indices.chunks_exact(3).map(|t| [0, 1, 2].map(|k| m.positions[t[k] as usize].map(f64::from))).map(|[a, b, c]| dot(a, cross(b, c)) / 6.0).sum();
        assert!((v - volume).abs() < volume * 0.05, "{body}: {v}");
    }
}

#[test]
fn copies_around_are_evenly_apart() {
    let last = |sweep: f64, ends: bool| {
        let m = build(&format!(
            r#"{{"v":1,"root":"a","nodes":{{"a":{{"op":"radial","of":"b","count":4,"sweep":{sweep},"ends":{ends},"join":false}},"b":{{"op":"sphere","radius":0.01,"position":[0,0,1]}}}}}}"#
        ))
        .unwrap()
        .mesh;
        let p = m.positions[m.positions.len() - 1];
        (p[0] as f64).atan2(p[2] as f64).to_degrees()
    };
    let near = |a: f64, b: f64| assert!((a - b).abs() < 1.0, "{a} {b}");
    near(last(359.9, false), last(360.0, false));
    near(last(120.0, false), 90.0);
    near(last(120.0, true), 120.0);
}

#[test]
fn another_point_makes_nothing_coarser() {
    let count = |body: &str| build(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}}}}}}"#)).unwrap().mesh.indices.len();
    for smooth in [true, false] {
        for body in [
            format!(r#""op":"sweep","path":{{"circle":1}},"smooth":{smooth},"segments":4"#),
            r#""op":"tube","radius":0.1,"segments":[4,8]"#.into(),
        ] {
            let [two, three] = ["[0,0,0],[4,0,0]", "[0,0,0],[2,0,0],[4,0,0]"].map(|p| count(&format!(r#"{body},"points":[{p}],"capped":false"#)));
            assert_eq!(three, two * 2, "{body}");
        }
        let [two, three] = ["[1,0],[1.2,1],[1,4]", "[1,0],[1.2,1],[1.3,2],[1.2,3],[1,4]"].map(|p| count(&format!(r#""op":"lathe","smooth":{smooth},"segments":[8,4],"points":[{p}],"capped":false"#)));
        assert_eq!(three, two * 2);
        let section = |z: u32| format!(r#"{{"path":{{"circle":1}},"position":[0,0,{z}]}}"#);
        let [two, three] =
            [vec![0, 4], vec![0, 2, 4]].map(|z| count(&format!(r#""op":"loft","smooth":{smooth},"segments":4,"capped":false,"sections":[{}]"#, z.into_iter().map(section).collect::<Vec<_>>().join(","))));
        assert_eq!(three, two * 2);
    }
}

#[test]
fn a_step_that_uses_others() {
    assert!(step(r#""op":"union","of":[{"op":"box","width":1,"height":1,"depth":1}]"#).contains("give that step a name in `nodes` and write the name here"));
    assert_eq!(step(r#""op":"group","of":["a"]"#), "`a`: it uses itself: a uses a");
    assert_eq!(step(r#""op":"array","of":"b","count":-1,"step":[1,0,0]"#), "`a`: `count` must be a whole number from 0 to 100000, but it is -1");
    let flat = r#"{"v":1,"root":"a","nodes":{"a":{"op":"subtract","from":"b","cut":["c"]},"b":{"op":"box","width":1,"height":1,"depth":1},"c":{"op":"plane","width":1,"height":1}}}"#;
    assert_eq!(told(flat), "`c`: this can't be cut or joined: it is flat, so it has no inside; use a thin box or cylinder, or `solidify` it first");
}

#[test]
fn a_detail() {
    let of = |rest: &str| step(&format!(r#""of":"b",{rest}"#));
    assert_eq!(of(r#""op":"bevel","width":0.1,"on":["lid"]"#), "`a`: `on` names the part \"lid\", but nothing inside has it; no step inside names a `part`");
    let face = "`a`: `open` names the part \"top\", but nothing inside has it; a face has a name here only if the shape gives it one, such as `\"faces\": {\"top\": \"top\"}`";
    assert_eq!(of(r#""op":"shell","thickness":0.1,"open":["top"]"#), face);
    assert!(of(r#""op":"bevel","radius":0.1"#).contains("a bevel needs `width`"));
    assert_eq!(of(r#""op":"bevel","width":0.1,"between":["x"]"#), "`a`: `between` takes the names of two parts, and doesn't go with `on`");
    assert_eq!(of(r#""op":"bend","angle":90,"axis":"x","towards":"x""#), "`a`: `towards` must be another axis than `axis`, the one it runs along");
    assert_eq!(of(r#""op":"twist","angle":90,"from":1,"to":0"#), "`a`: `to` must be above `from`, but they are 0 and 1");
    assert_eq!(of(r#""op":"simplify""#), "`a`: it needs `triangles`, how many to keep at most, or `error`, how far the surface may move, or both");
    assert_eq!(of(r#""op":"solidify","thickness":0.1"#), "`a`: it is solid already; `shell` makes one hollow");
    assert_eq!(of(r#""op":"displace","size":0.1,"amount":0.1,"slope":[40,10]"#), "`a`: `slope` is from and to in degrees, where 0 faces up and 90 is a wall; the second must be larger");
    let flat = r#"{"v":1,"root":"a","nodes":{"a":{"op":"shell","of":"b","thickness":0.1},"b":{"op":"plane","width":1,"height":1}}}"#;
    assert_eq!(told(flat), "`a`: it needs a solid, and `b` is none: it is flat, so it has no inside; use a thin box or cylinder, or `solidify` it first");
    let whole = |rest: &str| told(&format!(r#"{{"v":1,"root":"b",{rest},"nodes":{{"b":{{"op":"box","width":1,"height":1,"depth":1}}}}}}"#));
    assert_eq!(whole(r#""levels":[0.2,0.5]"#), "`levels` must be a list of 1 to 4 shares of the triangles between 0 and 1, each smaller than the one before, such as [0.5, 0.2, 0.05]");
    assert_eq!(whole(r#""wear":0"#), "`wear` must be a number between 0.000001 and 1000000, but it is 0");
}

#[test]
fn an_outline() {
    let of = |outline: &str| step(&format!(r#""op":"extrude","depth":1,"path":{outline}"#));
    assert!(of("[[0,0],[2,2],[1,1],[4,4]]").starts_with("`a`: `path`: it encloses nothing"));
    // One path of a loft is a single line, which can't be filled as an extrusion's is.
    let loft = |path: &str| step(&format!(r#""op":"loft","sections":[{{"path":{path}}},{{"path":{path},"position":[0,0,1]}}]"#));
    assert!(loft("[[0,0],[4,0],[4,4],[1,-1],[0,4]]").contains("crosses or touches itself near ["));
    let many = format!(r#"{{"points":[{}],"smooth":true,"segments":1024}}"#, (0..200).map(|i| format!("[{i},{}]", i % 7)).collect::<Vec<_>>().join(","));
    assert!(of(&many).contains("use fewer points or `segments`"));
}

#[test]
fn too_much() {
    let spheres = r#"{"v":1,"root":"a","nodes":{"a":{"op":"array","of":"b","count":100000,"step":[1,0,0]},"b":{"op":"sphere","radius":1,"segments":200}}}"#;
    assert_eq!(told(spheres), "`a`: this makes 8160000000 triangles, and the most is 8000000; use fewer `segments` or copies");
    let wrong: Vec<String> = (0..50).map(|i| format!(r#""s{i}":{{"op":"box"}}"#)).collect();
    assert_eq!(told(&format!(r#"{{"v":1,"root":"s0","nodes":{{{}}}}}"#, wrong.join(","))).lines().count(), 20);
}

#[test]
fn what_has_no_inside_is_never_joined() {
    let with = |body: &str| told(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}},"b":{{"op":"box","width":1,"height":1,"depth":1}},"c":{{"op":"plane","width":1,"height":1,"position":[3,0,0]}},"g":{{"op":"group","of":["b","c"]}}}}}}"#));
    for body in [r#""op":"union","of":["b","c"]"#, r#""op":"union","of":["g"]"#, r#""op":"subtract","from":"b","cut":["c"]"#, r#""op":"intersect","of":["b","g"]"#] {
        assert!(with(body).starts_with("`c`: this can't be cut or joined: it is flat"), "{body}");
    }
}

#[test]
fn copies_that_touch_and_cannot_be_joined_have_a_note() {
    let note = |of: &str, step: u32, more: &str| {
        let recipe = format!(
            r#"{{"v":1,"root":"r","nodes":{{"r":{{"op":"array","of":"{of}","count":3,"step":[{step},0,0]{more}}},"g":{{"op":"group","of":["a","c"]}},"u":{{"op":"union","of":["a","c"]}},
            "a":{{"op":"box","width":1,"height":1,"depth":1}},"c":{{"op":"box","width":0.5,"height":2,"depth":0.5}},"t":{{"op":"tube","points":[[0,0,0],[1.5,0,0]],"radius":0.2,"capped":false}}}}}}"#
        );
        build(&recipe).unwrap().notes.iter().filter(|n| n.step.as_deref() == Some("r")).map(|n| n.message.clone()).collect::<String>()
    };
    assert_eq!(note("g", 1, ""), "its copies touch but aren't joined, as `g` is things side by side and not one solid; make that a `union`, or say `\"join\": false` here");
    assert!(note("t", 1, "").contains("as `t` has no inside"));
    for (of, step, more) in [("u", 1, ""), ("a", 1, ""), ("g", 1, r#","join":false"#), ("g", 2, "")] {
        assert_eq!(note(of, step, more), "");
    }
}

#[test]
fn scales_within_scales_stay_within_reach() {
    let nested = |scale: f64| {
        let steps: Vec<String> = (1..20).map(|i| format!(r#""s{i}":{{"op":"group","of":["s{}"],"scale":{scale}}}"#, i - 1)).collect();
        format!(r#"{{"v":1,"root":"s19","nodes":{{"s0":{{"op":"box","width":1,"height":1,"depth":1}},{}}}}}"#, steps.join(","))
    };
    assert_eq!(told(&nested(1000.0)), "`s16`: its `scale` and those of the steps it is in come to 1000000000000; together they must stay between 0.000000001 and 1000000000");
    assert_eq!(told(&nested(0.001)), "`s16`: its `scale` and those of the steps it is in come to 0.000000000001; together they must stay between 0.000000001 and 1000000000");
    let far = r#"{"v":1,"root":"r","nodes":{"r":{"op":"array","of":"b","count":3000,"step":[1000000,0,0]},"b":{"op":"box","width":1,"height":1,"depth":1}}}"#;
    assert_eq!(told(far), "`r`: it reaches 2999000000 from the origin, and the most is 1000000000");
}

#[test]
fn an_empty_model_is_built_with_a_note() {
    let apart = r#"{"v":1,"root":"a","nodes":{"a":{"op":"intersect","of":["b","c"]},"b":{"op":"box","width":1,"height":1,"depth":1},"c":{"op":"box","width":1,"height":1,"depth":1,"position":[5,0,0]}}}"#;
    let b = build(apart).unwrap();
    assert!(b.mesh.indices.is_empty());
    assert_eq!(b.notes[0].to_string(), "`a`: nothing is left of the model; check where its parts are, and for a size, scale or count of 0");
}

#[test]
fn the_recipes_in_the_docs_are_built() {
    let docs = include_str!("../docs/recipe.md");
    let recipes: Vec<&str> = docs.split("```json").skip(1).map(|s| s.split("```").next().unwrap()).collect();
    assert_eq!(recipes.len(), 3);
    for r in recipes {
        let b = build(r).unwrap_or_else(|e| panic!("{e:?}"));
        assert!(b.notes.is_empty() && !b.mesh.indices.is_empty());
    }
}
