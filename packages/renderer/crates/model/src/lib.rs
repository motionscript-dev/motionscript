//! Prototype of the modeler: closed triangle solids on an integer grid, and
//! booleans over them that decide everything in exact arithmetic.

pub mod boolean;
mod bvh;
pub mod cases;
pub mod exact;
mod fast;
pub mod int;
pub mod shapes;
pub mod solid;
mod triangulate;

pub use boolean::{Expr, Mode, Stats, evaluate, evaluate_in};
pub use solid::Solid;
