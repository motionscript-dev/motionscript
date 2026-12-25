//! What a scene stands on where it asks for it: something level and invisible that shows the shadows falling on it.

use super::*;
use draws::Placed;

/// How many times as long as what casts it is high a shadow is followed.
const LONGEST: f32 = 6.0;

/// The part of it to each side over which it fades out, beyond all the shadows (`shade.wgsl`'s `GROUND_FADE`).
const FADE: f32 = 0.1;

/// The level it lies at: where the scene says, or at 0, or under what reaches lower.
fn level(asked: f32, lowest: Option<f32>, span: f32) -> f32 {
    let at = if asked.is_nan() { lowest.unwrap_or(0.0).min(0.0) } else { asked };
    // Under a floor of the scene's own at that height.
    at - span * 2e-4
}

/// All the shadows of `bodies` at `level`, from these lights, and what they keep of the indirect light over as much as `near`.
fn reach(bodies: &[shadows::Body], lights: &[(usize, &Light)], level: f32, near: f32) -> Option<(Vec3, Vec3)> {
    let mut all: Option<(Vec3, Vec3)> = None;
    for b in bodies.iter().filter(|b| b.casts && b.hi.y > level) {
        let high = (b.hi.y - level).max(1e-6);
        let mut add = |p: Vec3, blur: f32| {
            let (lo, hi) = (p - Vec3::splat(blur), p + Vec3::splat(blur));
            all = Some(all.map_or((lo, hi), |(a, z): (Vec3, Vec3)| (a.min(lo), z.max(hi))));
        };
        for corner in shadows::corners(b.lo, b.hi) {
            let up = (corner.y - level).max(0.0);
            add(corner, near.min(high * 2.0));
            for (_, l) in lights {
                let sun = matches!(l.kind, LightKind::Directional | LightKind::Studio);
                let way = if sun { l.position - l.target } else { l.position - corner };
                // Lit from the side or from under, it throws its shadow past any ground.
                let flat = Vec3::new(way.x, 0.0, way.z);
                let long = if way.y > 1e-6 { up / way.y } else { f32::INFINITY };
                let off = (flat * long).length().min(high * LONGEST);
                let wide = if sun { (l.size * 0.5).to_radians().min(0.7).tan() * up } else { l.size };
                add(corner - flat.normalize_or_zero() * off, wide.min(high * LONGEST));
            }
        }
    }
    all.map(|(lo, hi)| (lo.with_y(level), hi.with_y(level)))
}

/// The ground as something to draw, or nothing where it would show nothing.
pub(super) fn draw(scene: &Scene, span: Option<f32>, placed: &[Placed], bodies: &[shadows::Body], casting: &[(usize, &Light)], order: u32) -> Option<Draw> {
    let asked = scene.settings.ground?;
    // How far off a thing dims the indirect light, where that is asked for (not a number: as far as is looked).
    let near = scene.settings.indirect.as_ref().filter(|i| i.strength > 0.0).map(|i| if i.reach.is_nan() { f32::INFINITY } else { i.reach });
    if casting.is_empty() && near.is_none() {
        return None;
    }
    let span = span?;
    // Without shadows nothing was asked what casts.
    let plain: Vec<_> = placed.iter().filter(|p| !scene.settings.shadows && scene.draws[p.draw].materials.iter().any(|m| m.visible && m.side != Side::Back && !m.transparent)).filter_map(|p| p.within).collect();
    let plain: Vec<_> = plain.into_iter().map(|(lo, hi)| shadows::Body { lo, hi, casts: true, receives: false, spares: 0 }).collect();
    let bodies = if scene.settings.shadows { bodies } else { &plain };
    let lowest = placed.iter().filter(|p| !p.sky).filter_map(|p| Some(p.within?.0.y)).reduce(f32::min);
    let (lo, hi) = reach(bodies, casting, level(asked, lowest, span), near.unwrap_or(0.0))?;
    let mut material = MaterialDesc { kind: MaterialKind::Shadow, color: Vec3::ZERO, transparent: true, depth_write: false, ..Default::default() };
    // Its shadows are as dark as the light they are missing (`shade.wgsl`), where a shadow material's own are black.
    material.metalness = 1.0;
    let (middle, size) = ((lo + hi) * 0.5, (hi - lo) / (1.0 - 2.0 * FADE));
    Some(Draw {
        kind: DrawKind::Mesh,
        geometry: GeometryDesc::SpriteQuad,
        materials: vec![material],
        parts: Vec::new(),
        world: Mat4::from_translation(middle) * Mat4::from_rotation_x(-std::f32::consts::FRAC_PI_2) * Mat4::from_scale(Vec3::new(size.x, size.z, 1.0)),
        unit: Vec3::ONE,
        instances: Vec::new(),
        instance_colors: Vec::new(),
        cast_shadow: Casts::No,
        receive_shadow: true,
        // Under all else that is seen through.
        render_order: f32::MIN,
        order,
        particles: None,
        size: Vec3::ONE,
        indirect: None,
        deform: None,
        model: None,
        copies: None,
    })
}
