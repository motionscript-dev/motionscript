//! The build without cutting, which the renderer links: `cargo test -p ms-model --no-default-features --test plain`.
#![cfg(not(feature = "boolean"))]

use ms_model::{Recipe, build};

const NODES: &str = r#""box":{"op":"box","width":1,"height":2,"depth":3},"ball":{"op":"sphere","radius":1,"position":[1.2,0,0]}"#;

fn recipe(body: &str) -> String {
    format!(r#"{{"v":1,"root":"a","nodes":{{"a":{{{body}}},{NODES}}}}}"#)
}

#[test]
fn shapes_side_by_side_are_built() {
    for body in [r#""op":"group","of":["box","ball"]"#, r#""op":"array","of":"box","count":3,"step":[5,0,0],"join":false"#] {
        assert!(!Recipe::read(&recipe(body)).unwrap().needs_modeler());
        assert!(build(&recipe(body)).unwrap().mesh.indices.len() >= 108);
    }
}

#[test]
fn cutting_and_joining_are_refused() {
    for body in [r#""op":"union","of":["box","ball"]"#, r#""op":"subtract","from":"box","cut":["ball"]"#, r#""op":"mirror","of":"ball","axis":"x","offset":1"#, r#""op":"bevel","of":"box","width":0.1"#] {
        assert!(Recipe::read(&recipe(body)).unwrap().needs_modeler());
        let told = build(&recipe(body)).err().unwrap();
        assert!(told[0].message.contains("only has plain shapes"), "{told:?}");
    }
}

#[test]
fn wear_and_levels_are_refused() {
    for field in [r#""wear":0.1"#, r#""levels":[0.5]"#] {
        let text = recipe(r#""op":"group","of":["box"]"#).replace("\"root\"", &format!("{field},\"root\""));
        assert!(Recipe::read(&text).unwrap().needs_modeler());
        assert!(build(&text).err().unwrap()[0].message.contains("without `wear` and `levels`"));
    }
}

#[test]
fn sweeps_are_refused() {
    let text = recipe(r#""op":"sweep","path":[{"circle":1}],"points":[[0,0,0],[0,1,0]]"#);
    assert!(Recipe::read(&text).unwrap().needs_modeler());
    assert!(build(&text).is_err());
}
