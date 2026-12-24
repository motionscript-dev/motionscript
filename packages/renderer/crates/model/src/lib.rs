//! The modeler: from a recipe, which is plain data, to a mesh. `docs/recipe.md` describes the recipe and
//! `docs/design.md` how a model is made.

#[cfg(feature = "boolean")]
pub mod boolean;
#[cfg(feature = "boolean")]
mod bvh;
#[cfg(feature = "boolean")]
pub mod cache;
#[cfg(feature = "cases")]
pub mod cases;
pub mod detail;
pub mod exact;
mod fast;
mod fields;
pub mod int;
mod json;
pub mod math;
pub mod mesh;
pub mod model;
pub mod recipe;
pub mod sculpt;
pub mod shapes;
pub mod solid;
mod triangulate;
#[cfg(feature = "wasm")]
pub mod wasm;

pub use fields::Issue;
pub use mesh::Mesh;
pub use model::{Model, Report};
pub use recipe::{Recipe, VERSION};

/// A finished model and what there is to say about it.
pub struct Built {
    pub mesh: Mesh,
    /// Of the recipe: the same hash is the same mesh, on every machine.
    pub hash: u128,
    pub report: Report,
    pub notes: Vec<Issue>,
}

pub fn build(recipe: &str) -> Result<Built, Vec<Issue>> {
    finished(&Recipe::read(recipe)?, #[cfg(feature = "boolean")] None)
}

/// The same with what earlier ones left there, and leaving what it makes.
#[cfg(feature = "boolean")]
pub fn build_with(recipe: &str, cache: &mut cache::Cache) -> Result<Built, Vec<Issue>> {
    finished(&Recipe::read(recipe)?, Some(cache))
}

/// Bytes this thread keeps of earlier models.
#[cfg(feature = "boolean")]
const KEPT: usize = 128 << 20;

#[cfg(feature = "boolean")]
thread_local! {
    static CACHE: std::cell::RefCell<cache::Cache> = std::cell::RefCell::new(cache::Cache::new(KEPT));
}

/// `build_with` this thread's cache.
#[cfg(feature = "boolean")]
pub fn build_kept(recipe: &str) -> Result<Built, Vec<Issue>> {
    CACHE.with_borrow_mut(|c| build_with(recipe, c))
}

/// All but the buffers, as JSON: `{"parts": [...], "notes": [{"step", "message"}], "issues": [...], "hash": "..."}`.
#[cfg(feature = "boolean")]
pub fn told(built: &Result<Built, Vec<Issue>>) -> String {
    let (parts, notes, issues, hash) = match built {
        Ok(b) => (&b.mesh.parts[..], &b.notes[..], &[][..], b.hash),
        Err(e) => (&[][..], &[][..], &e[..], 0),
    };
    let list = |i: &[Issue]| {
        i.iter()
            .map(|i| format!(r#"{{"step":{},"message":{}}}"#, i.step.as_deref().map_or("null".into(), quoted), quoted(&i.message)))
            .collect::<Vec<_>>()
            .join(",")
    };
    let parts = parts.iter().map(|p| quoted(p)).collect::<Vec<_>>().join(",");
    format!(r#"{{"parts":[{parts}],"notes":[{}],"issues":[{}],"hash":"{hash:032x}"}}"#, list(notes), list(issues))
}

#[cfg(feature = "boolean")]
fn quoted(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn finished(recipe: &Recipe, #[cfg(feature = "boolean")] cache: Option<&mut cache::Cache>) -> Result<Built, Vec<Issue>> {
    #[cfg(not(feature = "boolean"))]
    if recipe.wear.is_some() || !recipe.levels.is_empty() {
        return Err(vec![Issue { step: None, message: "this build only has plain shapes, without `wear` and `levels`".into() }]);
    }
    let model = model::make_with(recipe, #[cfg(feature = "boolean")] cache).map_err(|e| vec![e])?;
    #[allow(unused_mut)]
    let (mut mesh, mut notes) = (mesh::mesh(&model), model.notes);
    #[cfg(feature = "boolean")]
    notes.extend(mesh::finish(&mut mesh, recipe, &mut { model.limits }).map_err(|e| vec![e])?);
    Ok(Built { mesh, hash: recipe.hash, report: model.report, notes })
}
