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

/// Whether the scene has a floor of its own over `level` and under all that casts: a ground would show only outside its walls.
fn floored(bodies: &[shadows::Body], level: f32) -> bool {
    let all = bodies.iter().filter(|b| b.casts).fold(None, |all: Option<(Vec3, Vec3)>, b| Some(all.map_or((b.lo, b.hi), |(lo, hi)| (lo.min(b.lo), hi.max(b.hi)))));
    let Some((lo, hi)) = all else { return false };
    let wide = (hi - lo).with_y(0.0).max_element();
    // Low and flat: not a table, or what something is shown on.
    let floors: Vec<&shadows::Body> = bodies.iter().filter(|b| b.solid && b.receives && b.hi.y >= level && b.hi.y - lo.y <= wide * 0.03).collect();
    let under = |p: Vec3| floors.iter().any(|b| (b.lo - wide * 0.01).cmple(p).x && (b.lo - wide * 0.01).cmple(p).z && (b.hi + wide * 0.01).cmpge(p).x && (b.hi + wide * 0.01).cmpge(p).z);
    // Boards make one too. Walls may stand around it.
    (0..121).all(|k| under(lo + (hi - lo) * (0.04 + 0.92 * Vec3::new((k % 11) as f32, 0.0, (k / 11) as f32) / 10.0)))
}

/// Whether nothing says a thing stands on anything, as ink and labels do not: flat colour, and no shadow (`r3d/ground.ts`).
fn hangs(d: &Draw) -> bool {
    d.cast_shadow == Casts::No && !d.receive_shadow && d.materials.iter().all(|m| m.kind == MaterialKind::Unlit)
}

/// The ground as something to draw, or nothing where it would show nothing. `near`: how far off a thing dims the indirect light.
pub(super) fn draw(scene: &Scene, span: Option<f32>, placed: &[Placed], bodies: &[shadows::Body], casting: &[(usize, &Light)], near: Option<f32>, order: u32) -> Option<Draw> {
    let asked = scene.settings.ground?;
    if casting.is_empty() && near.is_none() {
        return None;
    }
    let span = span?;
    let lowest = placed.iter().filter(|p| !p.sky && !hangs(&scene.draws[p.draw])).filter_map(|p| Some(p.within?.0.y)).reduce(f32::min);
    let level = level(asked, lowest, span);
    if floored(bodies, level) {
        return None;
    }
    let (lo, hi) = reach(bodies, casting, level, near.unwrap_or(0.0))?;
    let mut material = MaterialDesc { kind: MaterialKind::Shadow, color: Vec3::ZERO, transparent: true, depth_write: false, ..Default::default() };
    // Its shadows are as dark as the light they are missing (`shade.wgsl`), where a shadow material's own are black.
    material.metalness = 1.0;
    let (middle, size) = ((lo + hi) * 0.5, (hi - lo) / (1.0 - 2.0 * FADE));
    Some(Draw {
        kind: DrawKind::Mesh,
        motion: 0,
        geometry: GeometryDesc::SpriteQuad,
        materials: vec![material.into()],
        parts: Vec::new(),
        world: Mat4::from_translation(middle) * Mat4::from_rotation_x(-std::f32::consts::FRAC_PI_2) * Mat4::from_scale(Vec3::new(size.x, size.z, 1.0)),
        unit: Vec3::ONE,
        instances: Vec::new(),
        instance_colors: Vec::new(),
        list: None,
        members: Vec::new(),
        cast_shadow: Casts::No,
        receive_shadow: true,
        // Under all else that is seen through.
        render_order: f32::MIN,
        order,
        made: (u32::MAX, 0),
        particles: None,
        size: Vec3::ONE,
        indirect: None,
        deform: None,
        model: None,
        copies: None,
        unseen: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_floor_under_all_that_casts_is_ground_enough() {
        let body = |lo: [f32; 3], hi: [f32; 3], solid| shadows::Body { lo: lo.into(), hi: hi.into(), casts: true, receives: true, spares: 0, solid, scatters: false };
        let ball = body([-1.0, 0.0, -1.0], [1.0, 2.0, 1.0], false);
        let floor = body([-3.0, -0.1, -3.0], [3.0, 0.0, 3.0], true);
        assert!(floored(&[floor, ball], -0.1));
        // Boards, and walls around them.
        let boards = [-3.0, -1.0, 1.0].map(|x| body([x, -0.1, -3.0], [x + 1.99, 0.0, 3.0], true));
        assert!(floored(&[boards[0], boards[1], boards[2], ball, body([-3.1, -0.1, -3.0], [-3.0, 2.5, 3.0], true)], -0.1));
        // Not something that stands beside it, a floor with a hole, one that isn't solid, or a table.
        assert!(!floored(&[floor, body([5.0, -0.1, 0.0], [6.0, 1.0, 1.0], false)], -0.1));
        assert!(!floored(&[boards[0], boards[2], ball], -0.1));
        assert!(!floored(&[shadows::Body { solid: false, ..floor }, ball], -0.1));
        assert!(!floored(&[body([-3.0, 0.7, -3.0], [3.0, 0.8, 3.0], true), body([-2.9, 0.0, -2.9], [-2.8, 0.7, -2.8], true)], 0.0));
    }
}
