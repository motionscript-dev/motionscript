//! Prototype of the modeler: closed triangle solids on an integer grid, and
//! booleans over them that decide everything in exact arithmetic.

#[cfg(feature = "boolean")]
pub mod boolean;
#[cfg(feature = "boolean")]
mod bvh;
#[cfg(feature = "cases")]
pub mod cases;
pub mod exact;
mod fast;
pub mod int;
pub mod mesh;
#[cfg(feature = "cases")]
pub mod recipes;
pub mod shapes;
pub mod solid;
pub mod stream;
#[cfg(feature = "boolean")]
mod triangulate;
#[cfg(feature = "wasm")]
pub mod wasm;

#[cfg(feature = "boolean")]
pub use boolean::{Expr, Mode, Stats, evaluate, evaluate_in};
pub use solid::Solid;
