//! The passes rays take that draw no mesh, by their entry points: made with all else a scene is drawn with (`compiled.rs`).

use super::*;
use crate::recipe::{Making, Pipeline};

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct RayPass {
    pub entry: &'static str,
    /// Which spots it is for, and whether its round is odd (`KIND` and `ODD` in shaders/bounced.wgsl).
    pub kind: u32,
    pub odd: u32,
}

/// Whose passes a frame takes.
#[derive(Clone, Copy)]
pub(super) struct Takes {
    pub lit: bool,
    pub mirrored: bool,
    /// What moves is smeared.
    pub smeared: bool,
    /// There is something in the air.
    pub hazed: bool,
    /// There is something light goes through.
    pub through: bool,
    /// Some of that is glass.
    pub glass: bool,
    /// Something is moved, or cut out, where only the GPU knows.
    pub moved: bool,
    pub cut: bool,
}

pub(super) fn passes(takes: Takes) -> Vec<RayPass> {
    let Takes { lit, mirrored, smeared, hazed, through, glass, moved, cut } = takes;
    let mut all: Vec<(&'static str, u32, u32)> = Vec::new();
    let mut with = |on: bool, some: &[(&'static str, u32, u32)]| all.extend(some.iter().filter(|_| on));
    with(lit, &bounced::PASSES);
    with(lit && mirrored, &[("look_far", 0, 0), ("show_far", 0, 0)]);
    with(lit && through, &[("look_through", 0, 0), ("show_through", 0, 0)]);
    with(lit, &[("sort_spots", 0, 0)]);
    with(mirrored, &[("sort_pixels", 0, 0), ("mark", 0, 0), ("aim", 0, 0), ("fs_missed", 0, 0), ("fs_width", 0, 0), ("fs_soften", 0, 0), ("fs_soften_again", 0, 0), ("fs_soften_last", 0, 0)]);
    with(mirrored && through, &[("past_first", 0, 0), ("past_next", 0, 0), ("fs_over", 0, 0)]);
    with(mirrored && glass, &[("bend", 0, 0), ("fs_over_bent", 0, 0), ("fs_width_bent", 0, 0)]);
    with(mirrored && smeared, &[("fs_slid", 0, 0)]);
    with(mirrored && hazed, &[("fs_ways", 0, 0), ("fs_haze", 0, 0), ("fs_through_haze", 0, 0)]);
    with(lit || mirrored, &[("sum", 0, 0), ("lay", 0, 0)]);
    with(moved, &[("stand_triangles", 0, 0), ("stand_nodes", 0, 0), ("stand_things", 0, 0)]);
    with(cut, &[("pack_cells", 0, 0)]);
    all.into_iter().map(|(entry, kind, odd)| RayPass { entry, kind, odd }).collect()
}

/// Every one there is, for words to name one by its place.
pub(super) fn all() -> Vec<RayPass> {
    passes(Takes { lit: true, mirrored: true, smeared: true, hazed: true, through: true, glass: true, moved: true, cut: true })
}

impl Shared3D {
    pub(super) fn make_ray_pass(&self, pass: RayPass) -> Making {
        match pass.entry {
            "mark" | "aim" | "bend" | "fs_over_bent" | "fs_width_bent" | "past_first" | "past_next" | "fs_missed" | "fs_over" | "fs_width" | "fs_soften" | "fs_soften_again" | "fs_soften_last" | "fs_slid" | "fs_ways" | "fs_haze" | "fs_through_haze" => self.reflected().make(&self.device, pass.entry),
            "stand_triangles" | "stand_nodes" | "stand_things" | "pack_cells" => self.stood().make(&self.device, pass.entry),
            _ => self.bounced().make(&self.device, pass),
        }
    }
}

impl Renderer3D {
    /// None as [`pipe`](Self::pipe) has it.
    pub(super) fn ray_pass(&self, entry: &'static str, kind: u32, odd: u32) -> Option<wgpu::ComputePipeline> {
        let Pipeline::Works(p) = self.made(Program::Ray(RayPass { entry, kind, odd }))? else { return None };
        Some(p)
    }

    pub(super) fn ray_picture(&self, entry: &'static str) -> Option<wgpu::RenderPipeline> {
        self.pipe(Program::Ray(RayPass { entry, kind: 0, odd: 0 }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_is_named_once_and_there_is_a_pass_by_that_name() {
        let wgsl = [bounced::BOUNCED_WGSL, bounced::TILES_WGSL, reflected::REFLECTED_WGSL, stood::STOOD_WGSL].concat();
        let all = all();
        for pass in &all {
            assert!(wgsl.contains(&format!("fn {}(", pass.entry)), "{}", pass.entry);
            assert_eq!(all.iter().filter(|p| *p == pass).count(), 1, "{}", pass.entry);
        }
    }
}
