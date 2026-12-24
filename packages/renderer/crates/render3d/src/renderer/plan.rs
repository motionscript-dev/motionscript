//! Which passes a frame needs, worked out from its settings and what it draws. A pass nothing asks for isn't recorded.

use super::*;
use crate::scene::AirDesc;

pub(super) struct Plan<'a> {
    /// What the opaque scene's occlusion darkens.
    pub(super) occlusion: Option<Occlusion>,
    /// Screen-space reflections: reach, thickness, strength.
    pub(super) ssr: Option<[f32; 3]>,
    pub(super) mirror: Option<Mirror>,
    pub(super) air: Option<&'a AirDesc>,
    /// What is out of focus, blurred over the lit scene.
    pub(super) blur: Option<Blur>,
    /// That goes by something that left no depth.
    pub(super) through: bool,
    /// Something runs over the lit scene as one picture.
    pub(super) effects: bool,
    /// Something reads the depth the finished scene leaves.
    pub(super) late_depth: bool,
    /// The opaque scene's depth and normals come first.
    pub(super) prepass: bool,
    pub(super) shadows: bool,
    /// A soft box is among the lights.
    pub(super) areas: bool,
    /// Some of the colour is a display colour already, and there is a tone curve to keep off it.
    pub(super) marks: bool,
    /// Where the layers array holds each picture. A pass draws into a later layer than any it reads.
    pub(super) indirect: Option<u32>,
    pub(super) mirrored: Option<u32>,
    pub(super) capture: Option<u32>,
    pub(super) layers: u32,
}

impl<'a> Plan<'a> {
    pub(super) fn new(settings: &'a Settings, draws: &Draws, mirror: Option<Mirror>, programs: &Programs3D, sampled: bool, areas: bool, span: Option<f32>, eye: &Eye, looks: f32, (w, h): (u32, u32)) -> Plan<'a> {
        let occlusion = settings.post.iter().find_map(|p| match p {
            PostDesc::Ssao { radius, intensity } if !(*radius <= 0.0) && *intensity > 0.0 && mip_levels(w, h) > 1 => {
                // A twentieth of what the picture is high where the camera looks.
                let high = 2.0 / eye.proj.y_axis.y.abs() * if eye.ortho { 1.0 } else { looks };
                Some(Occlusion { radius: if radius.is_nan() { high * 0.05 } else { *radius }, intensity: *intensity })
            }
            _ => None,
        });
        let ssr = settings.post.iter().find_map(|p| match p {
            PostDesc::Ssr { strength, reach, thickness } if *strength > 0.0 => {
                let reach = if reach.is_nan() { span.unwrap_or(looks) } else { *reach };
                let thickness = if thickness.is_nan() { reach * 0.02 } else { *thickness };
                Some([reach.max(0.0), thickness.max(reach * 1e-5), strength.min(1.0)])
            }
            _ => None,
        });
        let air = settings.air.as_ref().filter(|a| programs.contains_key(&a.shader.program));
        // A sampled frame is drawn through the lens (`sample.rs`).
        let blur = eye.blur.filter(|_| !sampled);
        let mut effects = air.is_some() || blur.is_some();
        let mut late_depth = effects;
        for p in &settings.post {
            match p {
                PostDesc::Shader(s) => {
                    let program = programs.get(&s.program);
                    effects |= program.is_some();
                    late_depth |= program.is_some_and(|p| p.uses(user_programs::USES_DEPTH));
                }
                PostDesc::Bloom { .. } => effects = true,
                PostDesc::Ssao { .. } | PostDesc::Ssr { .. } | PostDesc::Outline { .. } => {}
            }
        }
        let captures = ssr.is_some() || draws.uses & user_programs::USES_COLOR != 0 || draws.refracts();
        let mut layers = 0;
        let mut layer = |on: bool| {
            on.then(|| {
                layers += 1;
                layers - 1
            })
        };
        let (indirect, mirrored, capture) = (layer(occlusion.is_some()), layer(mirror.is_some()), layer(captures));
        Plan {
            occlusion,
            ssr,
            mirror,
            air,
            blur,
            through: blur.is_some() && draws.items().any(|it| it.through),
            effects,
            late_depth,
            prepass: occlusion.is_some() || ssr.is_some() || draws.uses & user_programs::USES_DEPTH != 0,
            shadows: settings.shadows,
            areas,
            marks: settings.tone as u32 != 0 && draws.marked(settings.fog > 0),
            indirect,
            mirrored,
            capture,
            layers,
        }
    }

    /// What it shows the next frames may do too (`Shared3D::learn`).
    pub(super) fn does(&self, background: bool) -> u32 {
        [
            (self.marks, does::MARKS),
            (!self.marks, does::PLAIN),
            (self.occlusion.is_some() || self.prepass && self.ssr.is_none(), does::OCCLUSION),
            (self.ssr.is_some(), does::REFLECTIONS),
            (background, does::BACKGROUND),
            (self.shadows, does::SHADOWS),
            (!self.shadows, does::UNSHADOWED),
            (self.areas, does::AREAS),
            (!self.areas, does::NO_AREAS),
            (self.blur.is_some(), does::LENS_BLUR),
        ]
        .iter()
        .fold(0, |all, (on, bit)| if *on { all | bit } else { all })
    }

    /// `FrameU.places`.
    pub(super) fn places(&self, studio: usize) -> [f32; 4] {
        let at = |l: Option<u32>| l.map_or(-1.0, |l| l as f32);
        [at(self.indirect), at(self.mirrored), at(self.capture), studio as f32]
    }
}

/// The frame's bind groups for drawing the scene: what a pass draws into isn't among what it reads.
pub(super) struct SceneGroups {
    pub(super) before_capture: wgpu::BindGroup,
    pub(super) all: wgpu::BindGroup,
}
