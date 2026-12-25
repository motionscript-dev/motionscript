//! What casts a shadow, and which lamps it lets through.

use super::*;
use ms_model::shapes::Shape;
use draws::Placed;
use shadows::Body;

/// What a material stops of the light where its mesh doesn't say whether it casts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Stops {
    Nothing,
    /// All but the light of a lamp inside it, or as near to it as light gets into it.
    Outside,
    All,
}

/// Whether what `m` shows is its own colour, whatever the light.
fn own_colour(m: &MaterialDesc, programs: &Programs3D) -> bool {
    match (&m.surface, m.kind) {
        (Some(s), _) => programs.get(&s.shader.program).is_some_and(|p| p.source.uses & user_programs::IS_LIT == 0),
        (_, kind) => matches!(kind, MaterialKind::Unlit | MaterialKind::Normal | MaterialKind::Depth),
    }
}

/// How far a lamp at `p` is from the box as it stands, 0 inside.
fn off(b: (Vec3, Vec3), world: &Mat4, p: Vec3) -> f32 {
    let near = world.inverse().transform_point3(p).clamp(b.0, b.1);
    world.transform_point3(near).distance(p)
}

fn holds(b: (Vec3, Vec3), world: &Mat4, p: Vec3) -> bool {
    let p = world.inverse().transform_point3(p);
    p.cmpge(b.0).all() && p.cmple(b.1).all()
}

/// Whether what is inside the box lies on a soft box's front: the panel itself, drawn.
fn shows(b: (Vec3, Vec3), world: &Mat4, l: &Light) -> bool {
    let (lo, hi) = boxed(b, world);
    l.kind == LightKind::Area && l.position.distance(l.position.clamp(lo, hi)) < l.size * 0.1 && {
        let back = (l.position - l.target).normalize_or_zero();
        shadows::corners(b.0, b.1).iter().all(|c| (world.transform_point3(*c) - l.position).dot(back).abs() < l.size * 0.1)
    }
}

/// Whether nothing gets out of `shape` from the point `q` in it, -1 to 1 along each side of its box. False where that takes
/// more to tell.
fn closes(shape: &ShapeDesc, q: Vec3) -> bool {
    shape.place.is_none()
        && match &shape.shape {
            Shape::Box { .. } => true,
            Shape::Sphere { turn, latitude, .. } => turn.is_full() && latitude.start <= 0.0 && latitude.sweep >= 180.0 && q.length() < 1.0,
            Shape::Capsule { .. } => q.length() < 1.0,
            Shape::Cylinder { top, bottom, turn, capped, .. } => turn.is_full() && *capped && q.x.hypot(q.z) < (top.min(*bottom) / top.max(*bottom)) as f32,
            _ => false,
        }
}

impl Renderer3D {
    /// Everything that casts shadows or has them fall on it, as `shot` sees it. Notes in `placed` what casts, and what is a sky.
    pub(super) fn bodies(&mut self, scene: &Scene, programs: &Programs3D, placed: &mut [Placed], shot: &Eye) -> Vec<Body> {
        if !scene.settings.shadows {
            return Vec::new();
        }
        // Only what is lit can be in a shadow.
        let receives = |d: &Draw| d.receive_shadow && d.materials.iter().any(|m| m.visible && matches!(m.kind, MaterialKind::Lit | MaterialKind::Toon | MaterialKind::Shadow | MaterialKind::User));
        let grounds: Vec<(usize, (Vec3, Vec3))> = placed.iter().enumerate().filter(|(_, r)| receives(&scene.draws[r.draw])).filter_map(|(i, r)| Some((i, r.within?))).collect();
        let lamps: Vec<(u32, &Light)> = lights::casting(scene, &[]).into_iter().filter(|(_, l)| l.kind != LightKind::Directional).map(|(i, l)| (1 << i, l)).collect();
        let eye = shot.position();

        let mut out = Vec::new();
        // Bodies nothing says the place of: they may be anywhere among the rest.
        let mut lost = Vec::new();
        for (i, r) in placed.iter_mut().enumerate() {
            let d = &scene.draws[r.draw];
            // Nothing is inside a lawn for being inside the box around it.
            let own = r.own.filter(|_| !r.lost && d.copies.is_none());
            // A picture painted around the scene: the light comes from it, not through it.
            let around = |m: &MaterialDesc| {
                own_colour(m, programs)
                    && own.is_some_and(|b| r.instances.iter().any(|w| holds(b, w, eye) && {
                        let others = grounds.iter().filter(|g| g.0 != i).fold(None, |all: Option<(Vec3, Vec3)>, (_, b)| Some(all.map_or(*b, |a| (a.0.min(b.0), a.1.max(b.1)))));
                        others.is_none_or(|(lo, hi)| holds(b, w, (lo + hi) * 0.5))
                    }))
            };
            let glows = |m: &MaterialDesc| own_colour(m, programs) || m.emission.max_element() > 0.0;
            let sky = |m: &MaterialDesc| (glows(m) && m.side == Side::Back) || around(m);
            r.sky = d.materials.iter().any(|m| m.visible && sky(m));
            r.stops = d
                .materials
                .iter()
                .map(|m| {
                    if !matches!(d.kind, DrawKind::Mesh | DrawKind::Particles) || !m.visible || m.wireframe || d.cast_shadow == Casts::No {
                        return Stops::Nothing;
                    }
                    if d.cast_shadow == Casts::Asked {
                        return Stops::All;
                    }
                    if sky(m) {
                        return Stops::Nothing;
                    }
                    if glows(m) || m.transparent || m.glass.amount > 0.0 || m.scatters(false) { Stops::Outside } else { Stops::All }
                })
                .collect();
            let casts = r.stops.iter().any(|s| *s != Stops::Nothing);
            // Outside every map is light, which is what a sky is in.
            let receives = receives(d) && (casts || !r.sky || d.cast_shadow != Casts::Default);
            if !casts && !receives {
                continue;
            }
            if r.lost {
                lost.push((casts, receives));
            }
            let Some((lo, hi)) = r.within.filter(|_| !r.lost) else { continue };
            let Some(own) = own else {
                if d.copies.is_some() {
                    out.push(Body { lo, hi, casts, receives, spares: 0, solid: false });
                }
                continue;
            };

            r.spares.clear();
            if d.indirect.is_none() && d.particles.is_none() {
                // A flame lights the wax under it from as good as within.
                let deep = d.materials.iter().filter(|m| m.scatters(false)).map(|m| m.subsurface.radius).fold(0.0, f32::max);
                let within = |w: &Mat4| lamps.iter().filter(|(_, l)| holds(own, w, l.position) || shows(own, w, l) || (l.kind != LightKind::Area && deep > 0.0 && off(own, w, l.position) < deep)).fold(0, |all, (bit, _)| all | bit);
                if r.stops.contains(&Stops::Outside) {
                    r.spares = r.instances.iter().enumerate().map(|(k, w)| (k as u32, within(w))).filter(|s| s.1 != 0).collect();
                }
                let shape = match &d.geometry {
                    GeometryDesc::Ref(id) => self.defs.get(id),
                    g => Some(g),
                };
                if let Some(GeometryDesc::Shape(shape)) = shape
                    && d.cast_shadow == Casts::Default
                    && d.materials.iter().zip(&r.stops).all(|(m, s)| *s == Stops::All && !m.cut_out() && m.surface.is_none())
                {
                    let (middle, half) = ((own.0 + own.1) * 0.5, ((own.1 - own.0) * 0.5).max(Vec3::splat(1e-12)));
                    let hides = |w: &Mat4| {
                        !holds(own, w, eye)
                            && lamps.iter().any(|(_, l)| holds(own, w, l.position) && closes(shape, (w.inverse().transform_point3(l.position) - middle) / half))
                            && !grounds.iter().any(|(k, (lo, hi))| *k != i && holds(own, w, (*lo + *hi) * 0.5))
                    };
                    if r.instances.iter().any(hides) {
                        self.issues.push("a light that casts shadows is inside a closed mesh, whose shadow falls on everything around: make the mesh unlit or give it `emission`, or set `shadow: 'receive'` on it".into());
                    }
                }
            }
            if !r.spares.is_empty() && d.materials.iter().any(|m| m.scatters(false)) {
                r.lamp_off = r.instances.iter().enumerate().filter_map(|(k, w)| {
                    let let_out = r.spares.iter().find(|s| s.0 == k as u32)?.1;
                    Some(lamps.iter().filter(|(bit, _)| let_out & bit != 0).map(|(_, l)| off(own, w, l.position)).fold(f32::INFINITY, f32::min))
                }).fold(f32::INFINITY, f32::min);
            }
            if r.spares.is_empty() || r.stops.contains(&Stops::All) {
                let solid = r.instances.len() == 1 && r.stops.iter().zip(&d.materials).all(|(s, m)| match s {
                    Stops::All => true,
                    // Light comes through it, but nothing is seen there.
                    Stops::Outside => m.scatters(false) && !glows(m) && !m.transparent && m.glass.amount == 0.0,
                    Stops::Nothing => false,
                }) && self.fills(d, r.geom, &r.instances[0]);
                out.push(Body { lo, hi, casts, receives, spares: 0, solid });
                continue;
            }
            for (k, w) in r.instances.iter().enumerate() {
                if let Some((lo, hi)) = Some(boxed(own, w)).filter(|(lo, hi)| lo.is_finite() && hi.is_finite()) {
                    out.push(Body { lo, hi, casts, receives, spares: r.spares.iter().find(|s| s.0 == k as u32).map_or(0, |s| s.1), solid: false });
                }
            }
        }
        if !lost.is_empty() {
            let (lo, hi) = out.iter().fold(None, |all: Option<(Vec3, Vec3)>, b| Some(all.map_or((b.lo, b.hi), |(lo, hi)| (lo.min(b.lo), hi.max(b.hi))))).unwrap_or_else(|| {
                let reach = scene.camera.as_ref().map(|c| c.distance).filter(|d| *d > 0.0).unwrap_or(10.0);
                (Vec3::splat(-reach), Vec3::splat(reach))
            });
            let room = Vec3::splat((hi - lo).max_element() * 0.25);
            out.extend(lost.into_iter().map(|(casts, receives)| Body { lo: lo - room, hi: hi + room, casts, receives, spares: 0, solid: false }));
        }
        out
    }

    /// What stands on a ground where there are no shadows, and so nothing was asked what casts.
    pub(super) fn standing(&self, scene: &Scene, placed: &[Placed]) -> Vec<Body> {
        let stands = |m: &MaterialDesc| m.visible && m.side != Side::Back && !m.transparent;
        placed
            .iter()
            .filter(|p| scene.draws[p.draw].materials.iter().any(stands))
            .filter_map(|p| {
                let d = &scene.draws[p.draw];
                let solid = p.instances.len() == 1 && d.copies.is_none() && d.materials.iter().all(|m| stands(m) && !m.wireframe && m.glass.amount == 0.0) && self.fills(d, p.geom, &p.instances[0]);
                p.within.map(|(lo, hi)| Body { lo, hi, casts: true, receives: true, spares: 0, solid })
            })
            .collect()
    }

    /// Whether it is a box that stands straight, or a level or upright sheet: all of the box around it.
    fn fills(&self, d: &Draw, geom: u64, world: &Mat4) -> bool {
        let shape = match &d.geometry {
            GeometryDesc::Ref(id) => self.defs.get(id),
            g => Some(g),
        };
        let straight = |v: Vec4| v.truncate().abs().max_element() >= v.truncate().length() * 0.99999;
        (self.geoms.get(&geom).is_some_and(|g| g.is_box) || matches!(shape, Some(GeometryDesc::Shape(s)) if s.place.is_none() && matches!(s.shape, Shape::Box { .. } | Shape::Plane { .. })))
            && d.deform.is_none()
            && !d.materials.iter().any(MaterialDesc::cut_out)
            && [world.x_axis, world.y_axis, world.z_axis].into_iter().all(straight)
    }
}

/// The box a box is inside once `world` has moved it.
pub(super) fn boxed((lo, hi): (Vec3, Vec3), world: &Mat4) -> (Vec3, Vec3) {
    shadows::corners(lo, hi).map(|c| world.transform_point3(c)).iter().fold((Vec3::INFINITY, Vec3::NEG_INFINITY), |(a, b), p| (a.min(*p), b.max(*p)))
}
