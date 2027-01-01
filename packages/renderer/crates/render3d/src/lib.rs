//! `ms-render3d`: a wgpu forward renderer for Motion Script's 3D scene data
//! (core's `Scene3D`): one HDR path from the shadow maps to the tone curve
//! (docs-3d-renderer.md).
//!
//! - [`scene`]: the decoded scene and the decoder for the word stream that
//!   `web/src/r3d/encode.ts` writes from a `Scene3D`.
//! - [`renderer::Renderer3D`]: takes a `wgpu::Device`/`Queue` and draws into a
//!   caller's texture view. It owns no surface, so the 2D render graph can
//!   call it on its own device (the integration seam, docs-3d-renderer.md).
//! - [`geometry`]: three.js r185's primitive generators, ported.
//! - `wasm` (feature): a standalone wasm-bindgen entry for the crate on its own.

#[macro_use]
pub mod bare;
pub mod charts;
mod dfg;
mod gather;
pub mod geometry;
pub mod hooks;
pub mod kept;
pub mod lines;
mod material;
mod pace;
pub mod parts;
mod passes;
pub mod programs;
mod recipe;
mod record;
pub mod renderer;
pub mod sample;
pub mod scene;
mod scratch;
pub mod tree;
pub mod trimmed;
pub mod folds;
pub mod within;
#[cfg(feature = "wasm")]
mod wasm;

pub use programs::{Program3D, ProgramSource, Programs3D};
pub use record::PassTime;
pub use renderer::{KeptClusters, WantedClusters, Drawn, Lacking, Mark3D, Outline3D, Picked, Renderer3D, Shared3D, Stats, TextureKind};
pub use sample::Sample3D;
pub use scene::{Scene, decode};
