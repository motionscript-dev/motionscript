//! What the modeler (`ms-model`) spends its time in, as a crate of its own so that this is built for speed and the rest
//! for size: how fine to build is told per crate. `docs/design.md` over there says how it all works.

pub mod boolean;
pub mod bvh;
pub mod exact;
pub mod fast;
pub mod int;
pub mod math;
pub mod noise;
pub mod sculpt;
pub mod solid;
pub mod triangulate;
