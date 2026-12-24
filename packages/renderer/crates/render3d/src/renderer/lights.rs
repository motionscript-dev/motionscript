//! The scene's lights as the shaders read them, and which of them cast shadows.

use super::*;
use shadows::{Filter, Layer, Stage};

pub(super) struct Lighting {
    pub(super) lights: [LightU; MAX_LIGHTS],
    pub(super) count: usize,
    pub(super) shadows: [ShadowU; MAX_SHADOWS],
    /// The shadow maps, in the order of the texture's layers.
    pub(super) layers: Vec<Layer>,
    pub(super) ambient: Vec3,
    /// The light a shader means by the main one: the strongest sun, else the strongest lamp or spot.
    pub(super) main: Option<usize>,
    /// What a light asked for and didn't get.
    pub(super) issues: Vec<String>,
}

/// How bright a light is on what faces it, from one unit away.
fn strength(l: &Light) -> f32 {
    let lamp = matches!(l.kind, LightKind::Point | LightKind::Spot);
    l.color.dot(Vec3::new(0.2126, 0.7152, 0.0722)) * if lamp { std::f32::consts::FRAC_1_PI / 4.0 } else { 1.0 }
}

/// The lights that would cast a shadow, by place among those that aren't ambient.
pub(super) fn casting(scene: &Scene) -> impl Iterator<Item = (usize, &Light)> {
    let lit = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).take(MAX_LIGHTS).enumerate();
    lit.filter(|(_, l)| scene.settings.shadows && strength(l) > 0.0 && l.shadow != Casts::No && matches!(l.kind, LightKind::Directional | LightKind::Spot | LightKind::Point))
}

impl Lighting {
    pub(super) fn new(scene: &Scene, sample: &crate::sample::Sample3D, stage: &Stage) -> Lighting {
        let mut lights = [LightU::default(); MAX_LIGHTS];
        let ambient = scene.lights.iter().filter(|l| l.kind == LightKind::Ambient).map(|l| l.color).sum();
        let lit: Vec<&Light> = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).collect();
        let mut issues = Vec::new();
        if lit.len() > MAX_LIGHTS {
            issues.push(format!("A scene takes {MAX_LIGHTS} lights beside its ambient ones, and this one has {}: the last {} are left out.", lit.len(), lit.len() - MAX_LIGHTS));
        }
        let lit = &lit[..lit.len().min(MAX_LIGHTS)];
        let strongest = |mut of: Vec<usize>| {
            of.sort_by(|a, b| strength(lit[*b]).total_cmp(&strength(lit[*a])));
            of
        };
        let all = |kinds: &[LightKind]| (0..lit.len()).filter(|i| kinds.contains(&lit[*i].kind)).collect::<Vec<_>>();
        let main = strongest(all(&[LightKind::Directional])).first().or(strongest(all(&[LightKind::Point, LightKind::Spot])).first()).copied();

        // Who asked for a shadow comes before who has one by default, and the stronger before the weaker.
        let mut casting = strongest(casting(scene).map(|(i, _)| i).collect());
        casting.sort_by_key(|i| lit[*i].shadow != Casts::Asked);

        let mut shadows = [ShadowU::default(); MAX_SHADOWS];
        let mut layers = Vec::new();
        let mut slots = [None; MAX_LIGHTS];
        let mut taken = 0;
        let mut without = 0;
        for i in casting {
            let l = lit[i];
            if taken == MAX_SHADOWS && l.shadow != Casts::Asked {
                break;
            }
            let to_light = (l.position - l.target).normalize_or_zero();
            // A sampled frame moves the light across itself instead of blurring one sharp shadow.
            let soft = stage.filter == Filter::Soft;
            let (kind, from, maps) = if l.kind == LightKind::Directional {
                let spread = (l.size * 0.5).to_radians().clamp(0.0, 0.7);
                let to_light = sample.sun(to_light, spread);
                (0.0, to_light, if to_light == Vec3::ZERO { Vec::new() } else { shadows::sun(stage, i, to_light, if soft { spread } else { 0.0 }) })
            } else {
                let cone = (l.kind == LightKind::Spot).then_some((to_light, l.angle));
                let radius = (l.size * 0.5).max(0.0);
                let at = sample.lamp(l.position, radius, cone.map(|c| c.0));
                let round = cone.is_none_or(|(_, angle)| shadows::all_round(angle));
                (if round { 2.0 } else { 1.0 }, at, shadows::lamp(stage, i, at, if soft { radius } else { 0.0 }, l.distance, cone))
            };
            // One with nothing to show takes no place from another.
            if maps.is_empty() {
                continue;
            }
            if taken == MAX_SHADOWS {
                without += 1;
                continue;
            }
            shadows[taken] = ShadowU { info: [kind, layers.len() as f32, maps.len() as f32, stage.filter as u32 as f32], from: v4(from, 0.0) };
            slots[i] = Some(taken);
            taken += 1;
            layers.extend(maps);
        }
        if without > 0 {
            issues.push(format!("{MAX_SHADOWS} lights of a scene can cast shadows, and {} ask to: the {without} weakest cast none. Turn `shadow` off on the ones that matter least.", MAX_SHADOWS + without));
        }

        for (i, l) in lit.iter().enumerate() {
            let to_light = (l.position - l.target).normalize_or_zero();
            let mut u = LightU { color: v4(l.color, 0.0), ..Default::default() };
            match l.kind {
                LightKind::Hemisphere => {
                    u.info[0] = 1.0;
                    u.position = v4(l.position.normalize_or_zero(), 0.0);
                    u.ground = v4(l.ground, 0.0);
                }
                LightKind::Directional => {
                    u.info[0] = 2.0;
                    u.position = v4(to_light, 0.0);
                }
                LightKind::Point | LightKind::Spot => {
                    u.info[0] = if l.kind == LightKind::Point { 3.0 } else { 4.0 };
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(to_light, 0.0);
                    u.params = [l.distance, l.decay, l.angle.cos(), (l.angle * (1.0 - l.penumbra)).cos()];
                }
                LightKind::Area => {
                    // RectAreaLight: centre and half extents (world space).
                    u.info[0] = 5.0;
                    u.position = v4(l.position, 1.0);
                    u.direction = v4(l.half_width, 0.0);
                    u.ground = v4(l.half_height, 0.0);
                }
                LightKind::Ambient => {}
            }
            u.info[1] = slots[i].map_or(-1.0, |s| s as f32);
            lights[i] = u;
        }
        Lighting { lights, count: lit.len(), shadows, layers, ambient, main, issues }
    }
}
