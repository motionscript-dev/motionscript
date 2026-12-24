//! The modeler: from a recipe, which is plain data, to a mesh. `docs/recipe.md` describes the recipe and
//! `docs/design.md` how a model is made.

#[cfg(feature = "boolean")]
pub mod boolean;
#[cfg(feature = "boolean")]
mod bvh;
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
    build_kept(
        recipe,
        #[cfg(feature = "boolean")]
        &mut Default::default(),
    )
}

/// The same with what the last build left, which only makes it faster.
pub fn build_kept(recipe: &str, #[cfg(feature = "boolean")] kept: &mut sculpt::Kept) -> Result<Built, Vec<Issue>> {
    let recipe = Recipe::read(recipe)?;
    #[cfg(not(feature = "boolean"))]
    if recipe.wear.is_some() || !recipe.levels.is_empty() {
        return Err(vec![Issue { step: None, message: "this build only has plain shapes, without `wear` and `levels`".into() }]);
    }
    let model = model::make_kept(
        &recipe,
        #[cfg(feature = "boolean")]
        kept,
    ).map_err(|e| vec![e])?;
    #[allow(unused_mut)]
    let (mut mesh, mut notes) = (mesh::mesh(&model), model.notes);
    #[cfg(feature = "boolean")]
    notes.extend(mesh::finish(&mut mesh, &recipe, &mut { model.limits }).map_err(|e| vec![e])?);
    Ok(Built { mesh, hash: recipe.hash, report: model.report, notes })
}
