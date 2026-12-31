//! Which passes a frame needs, worked out from its settings and what it draws. A pass nothing asks for isn't recorded.

use super::*;
use crate::scene::AirDesc;

#[derive(Default)]
pub(super) struct Plan<'a> {
    /// The opaque scene at half size, for indirect light and the soft boxes' pictures.
    pub(super) wide: Option<WideView>,
    pub(super) indirect: Option<Indirect>,
    /// The soft boxes' shadows have pictures of their own (`panels.rs`).
    pub(super) panels: bool,
    /// Screen-space reflections: reach, thickness, strength.
    pub(super) ssr: Option<[f32; 3]>,
    pub(super) mirror: Option<Mirror>,
    pub(super) air: Option<&'a AirDesc>,
    /// What is out of focus, blurred over the lit scene.
    pub(super) blur: Option<Blur>,
    pub(super) motion: Option<&'a Motion>,
    /// That goes by something that left no depth.
    pub(super) through: bool,
    /// Something runs over the lit scene as one picture.
    pub(super) effects: bool,
    /// An effect asks about each pixel: what is there, and how far it moved.
    pub(super) told: bool,
    pub(super) moves: bool,
    /// Something reads the depth the finished scene leaves.
    pub(super) late_depth: bool,
    /// The opaque scene's distances come first.
    pub(super) prepass: bool,
    pub(super) shadows: bool,
    /// A soft box is among the lights.
    pub(super) areas: bool,
    /// Some of the lamps are in the grid (`lamps.rs`).
    pub(super) many: bool,
    /// Some of the colour is a display colour already, and there is a tone curve to keep off it.
    pub(super) marks: bool,
    /// Where the layers array holds each picture. A pass draws into a later layer than any it reads.
    pub(super) mirrored: Option<u32>,
    pub(super) capture: Option<u32>,
    pub(super) layers: u32,
}

impl<'a> Plan<'a> {
    pub(super) fn new(settings: &'a Settings, draws: &Draws, motion: Option<&'a Motion>, mirror: Option<Mirror>, programs: &Programs3D, sampled: bool, (areas, panels, many): (bool, bool, bool), span: Option<f32>, eye: &Eye, looks: f32, (w, h): (u32, u32)) -> Plan<'a> {
        let indirect = settings.indirect.as_ref().and_then(|asked| Indirect::new(asked, eye, looks));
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
        let mut effects = air.is_some() || blur.is_some() || motion.is_some();
        let mut late_depth = effects;
        let (mut told, mut moves) = (false, false);
        for p in &settings.post {
            match p {
                PostDesc::Shader(s) => {
                    let program = programs.get(&s.program);
                    effects |= program.is_some();
                    late_depth |= program.is_some_and(|p| p.uses(user_programs::USES_DEPTH));
                    told |= program.is_some_and(|p| p.uses(user_programs::USES_TOLD));
                    moves |= program.is_some_and(|p| p.uses(user_programs::USES_MOTION));
                }
                PostDesc::Bloom { .. } => effects = true,
                PostDesc::Ssr { .. } | PostDesc::Outline { .. } => {}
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
        let (mirrored, capture) = (layer(mirror.is_some()), layer(captures));
        Plan {
            wide: (indirect.is_some() || panels).then(|| WideView::new(w, h)),
            indirect,
            panels,
            ssr,
            mirror,
            air,
            blur,
            motion,
            through: blur.is_some() && draws.items().any(|it| it.through),
            effects,
            told,
            moves,
            late_depth,
            prepass: ssr.is_some() || draws.uses & user_programs::USES_DEPTH != 0,
            shadows: settings.shadows,
            areas,
            many,
            marks: settings.tone as u32 != 0 && draws.marked(settings.fog > 0),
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
            (self.indirect.is_some(), does::INDIRECT),
            (self.indirect.is_some_and(|i| i.bounce > 0.0), does::BOUNCE),
            (self.ssr.is_some(), does::REFLECTIONS),
            (background, does::BACKGROUND),
            (self.shadows, does::SHADOWS),
            (!self.shadows, does::UNSHADOWED),
            (self.areas, does::AREAS),
            (!self.areas, does::NO_AREAS),
            (self.many, does::MANY),
            (!self.many, does::FEW),
            (self.blur.is_some(), does::LENS_BLUR),
            (self.motion.is_some(), does::MOTION_BLUR),
        ]
        .iter()
        .fold(0, |all, (on, bit)| if *on { all | bit } else { all })
    }

    /// `FrameU.places`.
    pub(super) fn places(&self, studio: usize) -> [f32; 4] {
        let at = |l: Option<u32>| l.map_or(-1.0, |l| l as f32);
        [if self.panels { panels::LAYER as f32 } else { -1.0 }, at(self.mirrored), at(self.capture), studio as f32]
    }
}

/// The frame's bind groups for drawing the scene: what a pass draws into isn't among what it reads.
pub(super) struct SceneGroups {
    pub(super) before_capture: wgpu::BindGroup,
    pub(super) all: wgpu::BindGroup,
}
