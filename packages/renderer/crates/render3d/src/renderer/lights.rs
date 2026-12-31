//! The scene's lights as the shaders read them, and which of them cast shadows.

use super::*;
use shadows::{Filter, Layer, Stage};

pub(super) struct Lighting {
    pub(super) lights: [LightU; MAX_LIGHTS],
    pub(super) count: usize,
    /// How many of a studio's panels follow them.
    pub(super) studio: usize,
    pub(super) shadows: [ShadowU; MAX_SHADOWS],
    /// The shadow maps, in the order of the texture's layers.
    pub(super) layers: Vec<Layer>,
    /// A soft box casts, and its light point stays where it is: its shadow is smoothed in a picture of its own.
    pub(super) panels: bool,
    pub(super) ambient: Vec3,
    /// The light a shader means by the main one: the strongest sun, else the strongest lamp, spot or soft box. One for some objects
    /// only comes after those for all.
    pub(super) main: Option<usize>,
    /// What some of the lights are for, each by its bit in a draw: the light's place, or where there are many of them that of the list.
    only: Vec<(u32, Arc<Vec<u32>>)>,
    /// What a light asked for and didn't get.
    pub(super) issues: Vec<String>,
}

fn luminance(c: Vec3) -> f32 {
    c.dot(Vec3::new(0.2126, 0.7152, 0.0722))
}

/// How bright a light is on what faces it, where its strength is measured.
pub(super) fn strength(l: &Light) -> f32 {
    luminance(l.color) / l.measured
}

pub(super) fn casts(l: &Light) -> bool {
    l.shadow != Casts::No && strength(l) > 0.0 && !matches!(l.kind, LightKind::Ambient | LightKind::Hemisphere)
}

/// How far to each side a panel is taken to reach, in degrees: wider, its shadow would hardly show, and in grain.
const WIDEST_PANEL: f32 = 8.0;

/// The panel that lights the ground most, of each studio around the scene, with as much of its light as casts a shadow. More
/// of them cost as much again each and make an upright thing gloomy. One each, so that a shadow fades as one studio becomes
/// another.
pub(super) fn studio(scene: &Scene) -> Vec<Light> {
    let mut out: Vec<Light> = Vec::new();
    for e in &scene.settings.environments {
        let EnvSource::Studio(s) = &e.source else { continue };
        if e.shadow <= 0.0 {
            continue;
        }
        let first = out.len();
        for p in &s.panels {
            let away = p.position.length();
            let to = (e.rotation * p.position).normalize_or_zero();
            // One from below lights no ground, and one level with it throws no shadow that ends.
            if away <= 0.0 || to.y < 0.2 {
                continue;
            }
            // A soft edge takes a third of what it fades over.
            let share = rectangle_share(p.width, p.height, away) * (1.0 - p.softness * 0.6);
            let half = (p.width * p.height * std::f32::consts::FRAC_1_PI).sqrt() / away;
            out.push(Light {
                kind: LightKind::Studio,
                color: p.color * share * e.intensity * e.weight * e.shadow,
                measured: 1.0,
                ground: Vec3::ZERO,
                position: to,
                target: Vec3::ZERO,
                distance: 0.0,
                angle: 0.0,
                penumbra: 0.0,
                shadow: Casts::Default,
                size: 2.0 * half.atan().to_degrees().min(WIDEST_PANEL),
                half_width: Vec3::ZERO,
                half_height: Vec3::ZERO,
                script: None,
                shade: None,
                share: 1.0,
                only: None,
            });
        }
        out[first..].sort_by(|a, b| (strength(b) * b.position.y).total_cmp(&(strength(a) * a.position.y)));
        out.truncate(first + 1);
    }
    out
}

/// The lights that would cast a shadow, by place among those that aren't ambient, with the studio's own after them.
pub(super) fn casting<'a>(scene: &'a Scene, studio: &'a [Light]) -> Vec<(usize, &'a Light)> {
    let lit = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).take(MAX_LIGHTS).chain(studio).take(MAX_LIGHTS);
    lit.enumerate().filter(|(_, l)| scene.settings.shadows && casts(l)).collect()
}

/// Leaves out the lights whose script isn't there, and shadows as they are where theirs isn't.
pub(super) fn keep_written(lights: &mut Vec<Light>, programs: &Programs3D) {
    let there = |s: &ShaderUse| programs.contains_key(&s.program);
    lights.retain(|l| l.script.as_ref().is_none_or(there));
    lights.iter_mut().for_each(|l| l.shade = l.shade.take().filter(there));
}

/// How many different lists of objects a scene's many lights may be for: the bits a draw has left for them.
const MOST_LISTS: usize = 24;

fn lists<'a>(lights: impl Iterator<Item = &'a Light>) -> Vec<Arc<Vec<u32>>> {
    let mut out: Vec<Arc<Vec<u32>>> = Vec::new();
    for only in lights.filter_map(|l| l.only.as_ref()) {
        if !out.contains(only) {
            out.push(only.clone());
        }
    }
    out
}

/// Leaves out the lights that are for a list of objects too many.
pub(super) fn keep_listed(lights: &mut Vec<Light>, issues: &mut Vec<String>) {
    let only = lists(lights.iter());
    if only.len() > MOST_LISTS {
        issues.push(format!("the lights of a scene can have {MOST_LISTS} different lists in `only`, and these have {}: the lights with the last {} are left out", only.len(), only.len() - MOST_LISTS));
        lights.retain(|l| l.only.as_ref().is_none_or(|o| only[..MOST_LISTS].contains(o)));
    }
}

/// The scripts of the scene's lights, each with the values of all that have it.
#[derive(Default)]
pub(super) struct Written {
    pub(super) uses: Uses,
    /// Of each light that isn't an even one: which of them it is and which its shadow, from 1 on, and where their values are.
    of: Vec<[(usize, usize); 2]>,
}

impl Written {
    pub(super) fn new(lights: &[Light], programs: &Programs3D) -> Written {
        let mut out = Written::default();
        for l in lights.iter().filter(|l| l.kind != LightKind::Ambient).take(MAX_LIGHTS) {
            let mut add = |shader: Option<&ShaderUse>, does: u32| {
                let Some((shader, program)) = shader.and_then(|s| Some((s, programs.get(&s.program)?))) else { return (0, 0) };
                let (i, at) = out.uses.add(shader, program);
                if program.uses(does) { (i + 1, at) } else { (0, 0) }
            };
            let light = add(l.script.as_ref(), user_programs::SHINES);
            let shade = add(l.shade.as_ref().or(l.script.as_ref()), user_programs::SHADES);
            out.of.push([light, shade]);
        }
        out
    }
}

impl LightU {
    /// A lamp or a spot, without its shadow.
    pub(super) fn lamp(l: &Light) -> LightU {
        let mut u = LightU { color: v4(l.color, 0.0), ..Default::default() };
        u.info[0] = if l.kind == LightKind::Point { 3.0 } else { 4.0 };
        u.position = v4(l.position, 1.0);
        u.direction = v4((l.position - l.target).normalize_or_zero(), 0.0);
        // Nearer than its own size a lamp gets no brighter.
        u.params = [l.distance, (l.size * l.size * 0.25).max(l.measured * 1e-6), l.angle.cos(), (l.angle * (1.0 - l.penumbra)).cos()];
        if l.angle >= std::f32::consts::PI {
            // No cone at all.
            (u.params[2], u.params[3]) = (-3.0, -2.0);
        }
        u
    }
}

impl Lighting {
    /// Puts `lamps` and their grid behind the frame's material layers, and says where for `FrameU.env_turn`.
    pub(super) fn lay(&self, lamps: &[Light], stack: &mut Vec<[f32; 4]>, exposure: f32) -> f32 {
        if lamps.is_empty() {
            return 0.0;
        }
        let at = stack.len() + 1;
        stack.extend(lamps::grid(lamps, exposure, |l| Self::list(&self.only, l)));
        at as f32
    }

    /// A bit for each of `only` that doesn't have the op at `op`, where `for_others` in `mesh/frame.wgsl` looks for them.
    pub(super) fn for_others(&self, op: u32) -> u32 {
        self.only.iter().filter(|(_, only)| only.binary_search(&op).is_err()).fold(0, |all, (i, _)| all | 1 << (8 + i))
    }

    /// Which list a light is for, from 1 on; 0 where that is everything.
    fn list(only: &[(u32, Arc<Vec<u32>>)], light: &Light) -> u32 {
        light.only.as_ref().and_then(|l| only.iter().position(|(_, o)| o == l)).map_or(0, |i| i as u32 + 1)
    }

    /// `lamps`: those taken out of the scene's lights ([`lamps::split`]).
    pub(super) fn new(scene: &Scene, lamps: &[Light], written: &Written, studio: &[Light], sample: &crate::sample::Sample3D, stage: &Stage) -> Lighting {
        let mut lights = [LightU::default(); MAX_LIGHTS];
        let ambient = scene.lights.iter().filter(|l| l.kind == LightKind::Ambient).map(|l| l.color).sum();
        let lit: Vec<&Light> = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).collect();
        let mut issues = Vec::new();
        if lit.len() > MAX_LIGHTS {
            let over = lit.len() - MAX_LIGHTS;
            let last = if over == 1 { "the last is".into() } else { format!("the last {over} are") };
            issues.push(format!("a scene takes {MAX_LIGHTS} suns, skies, soft boxes and lights with a script, and this one has {}: {last} left out", lit.len()));
        }
        let count = lit.len().min(MAX_LIGHTS);
        let lit: Vec<&Light> = lit.into_iter().take(count).chain(studio).take(MAX_LIGHTS).collect();
        let strongest = |mut of: Vec<usize>| {
            of.sort_by(|a, b| strength(lit[*b]).total_cmp(&strength(lit[*a])));
            of
        };
        let all = |kinds: &[LightKind]| (0..lit.len()).filter(|i| kinds.contains(&lit[*i].kind)).collect::<Vec<_>>();
        let first = |kinds: &[LightKind], whole: bool| strongest(all(kinds)).into_iter().find(|i| lit[*i].only.is_none() == whole);
        let main = [true, false].into_iter().find_map(|whole| first(&[LightKind::Directional], whole).or_else(|| first(&[LightKind::Point, LightKind::Spot, LightKind::Area], whole)));

        // Who asked for a shadow comes before who has one by default, and the stronger before the weaker.
        let mut casting = strongest(casting(scene, studio).iter().map(|(i, _)| *i).collect());
        casting.sort_by_key(|i| lit[*i].shadow != Casts::Asked);

        let mut shadows = [ShadowU::default(); MAX_SHADOWS];
        let mut layers = Vec::new();
        let mut slots = [None; MAX_LIGHTS];
        let mut taken = 0;
        let mut without = lamps.iter().filter(|l| scene.settings.shadows && l.shadow == Casts::Asked).count();
        let mut bare = Vec::new();
        for i in casting {
            let l = lit[i];
            if taken == MAX_SHADOWS && l.shadow != Casts::Asked {
                break;
            }
            let to_light = (l.position - l.target).normalize_or_zero();
            let stage = &Stage { filter: if l.kind == LightKind::Area && sample.active { Filter::Sharp } else { stage.filter }, ..*stage };
            // A sampled frame moves the light across itself instead of blurring one sharp shadow.
            let soft = stage.filter == Filter::Soft;
            let mut part = 0.0;
            let (kind, from, maps) = if matches!(l.kind, LightKind::Directional | LightKind::Studio) {
                let spread = (l.size * 0.5).to_radians().clamp(0.0, 0.7);
                let to_light = sample.sun(to_light, spread);
                (0.0, to_light, if to_light == Vec3::ZERO { Vec::new() } else { shadows::sun(stage, i, to_light, if soft { spread } else { 0.0 }) })
            } else if l.kind == LightKind::Area {
                let walls = shadows::walls(stage, l.position, l.half_width, l.half_height);
                let hidden = |p: Vec3| walls.iter().any(|w| w.dot(p.extend(1.0)) < 0.0);
                let grid = (0..64).map(|k| l.position + l.half_width * ((k % 8) as f32 / 3.5 - 1.0) + l.half_height * ((k / 8) as f32 / 3.5 - 1.0));
                if grid.filter(|p| hidden(*p)).count() > 24 {
                    issues.push("much of a soft box is inside a wall or under the floor, which takes its light: move it out, or make it smaller".into());
                }
                let (at, dense) = sample.panel(l.position, l.half_width, l.half_height, hidden);
                part = if stage.filter == Filter::Sharp { sample.part } else { 1.0 };
                let maps = shadows::panel(stage, i, l, at, to_light, part, dense);
                (1.0, at, maps)
            } else {
                let cone = (l.kind == LightKind::Spot).then_some((to_light, l.angle));
                let radius = (l.size * 0.5).max(0.0);
                let at = sample.lamp(l.position, radius, cone.map(|c| c.0));
                let round = cone.is_none_or(|(_, angle)| shadows::all_round(angle));
                (if round { 2.0 } else { 1.0 }, at, shadows::lamp(stage, i, at, if soft { radius } else { 0.0 }, l.distance, cone))
            };
            // One with nothing to show takes no place from another.
            if maps.is_empty() {
                bare.push(i);
                continue;
            }
            if taken == MAX_SHADOWS {
                without += 1;
                continue;
            }
            shadows[taken] = ShadowU { info: [kind, layers.len() as f32, maps.len() as f32, stage.filter as u32 as f32], from: v4(from, part) };
            slots[i] = Some(taken);
            taken += 1;
            layers.extend(maps);
        }
        if without > 0 {
            issues.push(format!("{MAX_SHADOWS} lights of a scene can cast shadows, and {} ask to: the {without} weakest cast none: turn `shadow` off on the ones that matter least", MAX_SHADOWS + without));
        }

        let only = if lamps.is_empty() {
            lit.iter().enumerate().filter_map(|(i, l)| Some((i as u32, l.only.clone()?))).collect::<Vec<_>>()
        } else {
            (0..).zip(lists(lit.iter().copied().chain(lamps))).collect()
        };
        for (i, l) in lit.iter().enumerate() {
            let to_light = (l.position - l.target).normalize_or_zero();
            let mut u = LightU { color: v4(l.color, 0.0), ..Default::default() };
            match l.kind {
                LightKind::Point | LightKind::Spot => u = LightU::lamp(l),
                LightKind::Hemisphere => {
                    u.info[0] = 1.0;
                    u.position = v4(l.position.normalize_or_zero(), 0.0);
                    u.ground = v4(l.ground, 0.0);
                }
                LightKind::Directional | LightKind::Studio => {
                    u.info[0] = if l.kind == LightKind::Studio { 6.0 } else { 2.0 };
                    u.position = v4(to_light, 0.0);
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
            // Without a map it may still have a slot, for relief by pixels: `slot_of` in `mesh/light.wgsl`.
            let own = || bare.iter().position(|b| *b == i).map(|k| taken + k).filter(|s| *s < MAX_SHADOWS);
            u.info[1] = slots[i].map_or_else(|| own().map_or(-1.0, |s| -2.0 - s as f32), |s| s as f32);
            if let Some([(light, at), (shade, shade_at)]) = written.of.get(i).filter(|_| i < count) {
                (u.info[2], u.color[3], u.info[3], u.ground[3]) = (*light as f32, *at as f32, *shade as f32, *shade_at as f32);
                if !matches!(l.kind, LightKind::Area | LightKind::Hemisphere) {
                    let up = crate::scene::look_rotation(l.position, l.target, Vec3::Y) * Vec3::Y;
                    u.ground[..3].copy_from_slice(&up.to_array());
                    u.direction = v4(to_light, l.share);
                }
            }
            u.position[3] = Self::list(&only, l) as f32;
            lights[i] = u;
        }
        let panels = !sample.active && lit.iter().zip(&slots).any(|(l, slot)| l.kind == LightKind::Area && slot.is_some());
        Lighting { lights, count, studio: lit.len() - count, shadows, layers, panels, ambient, main, only, issues }
    }
}
