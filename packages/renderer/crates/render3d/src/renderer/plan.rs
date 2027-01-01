//! Which passes a frame needs, worked out from its settings and what it draws. A pass nothing asks for isn't recorded.

use super::*;
use crate::scene::AirDesc;

#[derive(Default)]
pub(super) struct Plan<'a> {
    /// The opaque scene at half size, for indirect light and the soft boxes' pictures.
    pub(super) wide: Option<WideView>,
    pub(super) indirect: Option<Indirect>,
    /// It is found by rays (`bounced.rs`).
    pub(super) traced: bool,
    /// The soft boxes' shadows have pictures of their own (`panels.rs`).
    pub(super) panels: bool,
    /// Screen-space reflections: reach, thickness, strength.
    pub(super) ssr: Option<[f32; 3]>,
    /// Reflections are found by rays, and what is behind glass: which, and in which layers (`reflected.rs`).
    pub(super) reflected: Option<reflected::Told>,
    /// They would be, were there any.
    by_rays: bool,
    pub(super) mirror: Option<Mirror>,
    pub(super) air: Option<&'a AirDesc>,
    /// What is out of focus, blurred over the lit scene.
    pub(super) blur: Option<Blur>,
    pub(super) motion: Option<&'a Motion>,
    /// The motion blur, where reflections show what moves by itself.
    pub(super) slid: Option<&'a Motion>,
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
    /// All of it is, so there is no tone curve.
    pub(super) own: bool,
    /// A script passes values on and an effect reads them.
    pub(super) data: bool,
    /// Where the layers array holds each picture. A pass draws into a later layer than any it reads.
    pub(super) mirrored: Option<u32>,
    pub(super) capture: Option<u32>,
    pub(super) layers: u32,
}

impl<'a> Plan<'a> {
    /// What the picture's pass draws into.
    pub(super) fn into(&self) -> Into {
        match (self.data, self.marks) {
            (true, _) => Into::Data,
            (_, true) => Into::Marked,
            _ => Into::Scene,
        }
    }

    /// Whether `it` shows what rays sent off it met.
    pub(super) fn told_by_rays(&self, it: &Item) -> bool {
        self.reflected.is_some() && it.glossy && (it.prepass || it.bent) && !self.mirror.is_some_and(|m| m.shows_in(it))
    }

    pub(super) fn new(settings: &'a Settings, draws: &Draws, motion: Option<&'a Motion>, mirror: Option<Mirror>, traced: bool, programs: &Programs3D, sampled: bool, (areas, panels, many): (bool, bool, bool), span: Option<f32>, eye: &Eye, looks: f32, (w, h): (u32, u32)) -> Plan<'a> {
        let indirect = settings.indirect.as_ref().and_then(|asked| Indirect::new(asked, eye, looks));
        let ssr = settings.post.iter().find_map(|p| match p {
            PostDesc::Ssr { strength, reach, thickness, .. } if *strength > 0.0 => {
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
        let (mut told, mut moves, mut read) = (false, false, false);
        for p in &settings.post {
            match p {
                PostDesc::Shader(s) => {
                    let program = programs.get(&s.program);
                    effects |= program.is_some();
                    late_depth |= program.is_some_and(|p| p.uses(user_programs::USES_DEPTH));
                    told |= program.is_some_and(|p| p.uses(user_programs::USES_TOLD));
                    moves |= program.is_some_and(|p| p.uses(user_programs::USES_MOTION));
                    read |= program.is_some_and(|p| p.uses(user_programs::READS_DATA));
                }
                PostDesc::Bloom { .. } => effects = true,
                PostDesc::Ssr { .. } | PostDesc::Outline(_) => {}
            }
        }
        let own = !effects && settings.toned.is_none() && settings.fog == 0 && draws.items().all(|it| it.marked);
        let data = read && draws.uses & user_programs::SENDS_DATA != 0;
        let rays = traced && settings.mirrored_by_rays().is_some();
        // What light goes through has only what the picture shows.
        let marches = ssr.is_some() && (!rays || draws.readers.iter().chain(&draws.transparent).any(|it| it.glossy && !it.bent));
        let captures = marches || draws.uses & user_programs::USES_COLOR != 0 || draws.refracts();
        let mut layers = 0;
        let mut layer = |on: bool| {
            on.then(|| {
                layers += 1;
                layers - 1
            })
        };
        let mirrored = layer(mirror.is_some());
        let glass = || draws.transparent.iter().filter(|it| it.bent);
        let seen = [glass().any(|it| it.glossy), glass().next().is_some(), draws.opaque.iter().any(|it| it.glossy && it.prepass)];
        let reflected = (rays && seen.contains(&true)).then(|| {
            let first = layers_from(&mut layer, reflected::Told::layers(seen));
            reflected::Told { first, has: seen }
        });
        let capture = layer(captures);
        Plan {
            wide: (indirect.is_some() || panels).then(|| WideView::new(w, h)),
            traced: traced && indirect.is_some() && settings.lit_by_rays(),
            reflected,
            by_rays: rays,
            indirect,
            panels,
            ssr,
            mirror,
            air,
            blur,
            motion,
            slid: motion.filter(|m| reflected.is_some_and(|r| r.has(reflected::Sight::Mirrored)) && m.slides()),
            through: blur.is_some() && draws.items().any(|it| it.through),
            effects,
            told,
            moves,
            late_depth,
            prepass: marches || draws.uses & user_programs::USES_DEPTH != 0,
            shadows: settings.shadows,
            areas,
            many,
            marks: data || !own && settings.tone as u32 != 0 && draws.marked(settings.fog > 0),
            own,
            data,
            mirrored,
            capture,
            layers,
        }
    }

    /// What it shows the next frames may do too (`Shared3D::learn`).
    pub(super) fn does(&self, background: bool) -> u32 {
        [
            (self.marks && !self.data, does::MARKS),
            (self.data, does::DATA),
            (!self.marks, does::PLAIN),
            (self.indirect.is_some() && !self.traced, does::INDIRECT),
            (self.indirect.is_some_and(|i| i.bounce > 0.0) && !self.traced, does::BOUNCE),
            (self.ssr.is_some(), does::REFLECTIONS),
            (self.traced, does::LIT_BY_RAYS),
            (self.by_rays, does::MIRRORED_BY_RAYS),
            (background, does::BACKGROUND),
            (self.shadows, does::SHADOWS),
            (!self.shadows, does::UNSHADOWED),
            (self.areas, does::AREAS),
            (!self.areas, does::NO_AREAS),
            (self.many, does::MANY),
            (!self.many, does::FEW),
            (self.blur.is_some(), does::LENS_BLUR),
            (self.motion.is_some(), does::MOTION_BLUR),
            (self.air.is_some(), does::AIR),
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

/// So many layers in a row, by what hands out the next.
fn layers_from(next: &mut impl FnMut(bool) -> Option<u32>, count: u32) -> u32 {
    (0..count).filter_map(|_| next(true)).min().unwrap_or(0)
}

/// The frame's bind groups for drawing the scene: what a pass draws into isn't among what it reads.
pub(super) struct SceneGroups {
    pub(super) before_capture: wgpu::BindGroup,
    pub(super) all: wgpu::BindGroup,
}
