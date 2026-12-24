//! What a recipe that can't be read says. An AI reads it, so it names the step and says what to change.

use ms_model::build;

fn told(recipe: &str) -> String {
    let issues = build(recipe).err().unwrap_or_else(|| panic!("it was built: {recipe}"));
    issues.iter().map(|i| i.to_string()).collect::<Vec<_>>().join("\n")
}

/// With a unit box as step `b` beside it.
fn step(body: &str) -> String {
    told(&format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}},"b":{{"op":"box","size":[1,1,1]}}}}}}"#))
}

#[test]
fn a_recipe_as_a_whole() {
    let of = |rest: &str| told(&format!("{{{rest}}}"));
    let nodes = r#""nodes":{"wall":{"op":"box","size":[1,1,1]}}"#;
    assert_eq!(of(&format!(r#""v":2,"root":"wall",{nodes}"#)), r#"a recipe needs `"v": 1`, the version of its format"#);
    assert_eq!(of(&format!(r#""v":1,"root":"wal",{nodes}"#)), r#"`root` is "wal", but there is no such step; did you mean `wall`?"#);
    assert!(of(r#""v":1,"root":"a","steps":{}"#).contains("has no `steps`; it takes `v`, `root`, `nodes`, `wear` and `levels`"));
    assert!(told("[1]").contains("a recipe is an object with"));
    assert!(told("{\n\"v\":1,\n}").ends_with("(line 3)"));
    assert!(told(r#"{"v":1,"v":1}"#).contains("\"v\" is given twice"));
}

#[test]
fn a_field() {
    assert_eq!(step(r#""op":"bx""#), r#"`a`: there is no op "bx"; did you mean "box"?"#);
    assert_eq!(step(r#""op":"box","sise":[1,1,1]"#), "`a`: a box needs `size`, a list of 3 numbers\n`a`: a box has no `sise`; did you mean `size`?");
    assert_eq!(
        step(r#""op":"box","size":[1,1,1],"rotation":[0,0,1]"#),
        "`a`: a box has no `rotation`; it takes `op`, `size`, `cornerRadius`, `segments`, `at`, `turn`, `scale`, `mirror`, `part`, `faces`, `uv` and `crease`"
    );
    assert_eq!(step(r#""op":"box","size":[1,0,1]"#), "`a`: `size` must hold numbers between 0.000001 and 1000000, but it has 0");
    assert_eq!(step(r#""op":"cone","radius":1,"height":"2""#), r#"`a`: `height` must be a number between 0.000001 and 1000000, but it is "2""#);
    assert_eq!(step(r#""op":"cone","radius":1,"height":2,"segments":2"#), "`a`: `segments` must be a whole number from 3 to 1024");
    assert_eq!(step(r#""op":"box","size":[1,1,1],"faces":{"roof":"x"}"#), r#"`a`: this shape has no face "roof"; it has `right`, `left`, `top`, `bottom`, `front` and `back`"#);
    assert_eq!(step(r#""op":"box","size":[1,1,1],"uv":"cube""#), r#"`a`: `uv`: `map` must be "shape", "box", "plane" or "cylinder", but it is "cube""#);
}

#[test]
fn a_step_that_uses_others() {
    assert!(step(r#""op":"union","of":[{"op":"box","size":[1,1,1]}]"#).contains("give that step a name in `nodes` and write the name here"));
    assert_eq!(step(r#""op":"group","of":["a"]"#), "`a`: it uses itself: a uses a");
    assert_eq!(step(r#""op":"array","of":"b","count":0,"step":[1,0,0]"#), "`a`: `count` must be a whole number from 1 to 100000, but it is 0");
    let flat = r#"{"v":1,"root":"a","nodes":{"a":{"op":"subtract","from":"b","cut":["c"]},"b":{"op":"box","size":[1,1,1]},"c":{"op":"plane","size":[1,1]}}}"#;
    assert_eq!(told(flat), "`c`: this can't be cut or joined: it is flat, so it has no inside; use a thin box or cylinder, or `solidify` it first");
}

#[test]
fn a_detail() {
    let of = |rest: &str| step(&format!(r#""of":"b",{rest}"#));
    assert_eq!(of(r#""op":"bevel","width":0.1,"on":["lid"]"#), "`a`: `on` names the part \"lid\", but nothing inside has it; no step inside names a `part`");
    assert!(of(r#""op":"bevel","radius":0.1"#).contains("a bevel needs `width`"));
    assert_eq!(of(r#""op":"bevel","width":0.1,"between":["x"]"#), "`a`: `between` takes the names of two parts, and doesn't go with `on`");
    assert_eq!(of(r#""op":"inset","width":0.1,"depth":0"#), "`a`: `depth` can't be 0: above it goes in, below it stands out");
    assert_eq!(of(r#""op":"bend","angle":90,"axis":"x","towards":"x""#), "`a`: `towards` must be another axis than `axis`, the one it runs along");
    assert_eq!(of(r#""op":"twist","angle":90,"from":1,"to":0"#), "`a`: `to` must be above `from`, but they are 0 and 1");
    assert_eq!(of(r#""op":"simplify""#), "`a`: it needs `triangles`, how many to keep at most, or `error`, how far the surface may move, or both");
    assert_eq!(of(r#""op":"solidify","thickness":0.1"#), "`a`: it is solid already; `shell` makes one hollow");
    assert_eq!(of(r#""op":"displace","size":0.1,"amount":0.1,"slope":[40,10]"#), "`a`: `slope` is from and to in degrees, where 0 faces up and 90 is a wall; the second must be larger");
    let flat = r#"{"v":1,"root":"a","nodes":{"a":{"op":"shell","of":"b","thickness":0.1},"b":{"op":"plane","size":[1,1]}}}"#;
    assert_eq!(told(flat), "`a`: it needs a solid, and `b` is none: it is flat, so it has no inside; use a thin box or cylinder, or `solidify` it first");
    let whole = |rest: &str| told(&format!(r#"{{"v":1,"root":"b",{rest},"nodes":{{"b":{{"op":"box","size":[1,1,1]}}}}}}"#));
    assert_eq!(whole(r#""levels":[0.2,0.5]"#), "`levels` must be a list of 1 to 4 shares of the triangles between 0 and 1, each smaller than the one before, such as [0.5, 0.2, 0.05]");
    assert_eq!(whole(r#""wear":0"#), "`wear` must be a number between 0.000001 and 1000000, but it is 0");
}

#[test]
fn an_outline() {
    let of = |outline: &str| step(&format!(r#""op":"extrude","depth":1,"outline":{outline}"#));
    assert!(of("[[0,0],[2,2],[2,0],[0,2]]").starts_with("`a`: `outline`: it encloses nothing"));
    assert!(of("[[0,0],[4,0],[4,4],[1,-1],[0,4]]").contains("crosses or touches itself near ["), "{}", of("[[0,0],[4,0],[4,4],[1,-1],[0,4]]"));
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
fn an_empty_model_is_built_with_a_note() {
    let apart = r#"{"v":1,"root":"a","nodes":{"a":{"op":"intersect","of":["b","c"]},"b":{"op":"box","size":[1,1,1]},"c":{"op":"box","size":[1,1,1],"at":[5,0,0]}}}"#;
    let b = build(apart).unwrap();
    assert!(b.mesh.indices.is_empty());
    assert_eq!(b.notes[0].to_string(), "`a`: nothing is left of the model; check where its parts are");
}

#[test]
fn the_recipes_in_the_docs_are_built() {
    let docs = include_str!("../docs/recipe.md");
    let recipes: Vec<&str> = docs.split("```json").skip(1).map(|s| s.split("```").next().unwrap()).collect();
    assert_eq!(recipes.len(), 2);
    for r in recipes {
        let b = build(r).unwrap_or_else(|e| panic!("{e:?}"));
        assert!(b.notes.is_empty() && !b.mesh.indices.is_empty());
    }
}
