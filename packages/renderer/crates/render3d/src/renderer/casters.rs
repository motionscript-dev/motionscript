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
    // Most are nowhere near, which takes no inverse to tell.
    let (lo, hi) = boxed(b, world);
    let off = (hi - lo) * 1e-4;
    if p.cmplt(lo - off).any() || p.cmpgt(hi + off).any() {
        return false;
    }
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

/// How much of the light of a lamp `away` from a body light goes `radius` far into comes out of it on the other side as if the
/// body weren't there: a flame lights the wax under it from as good as within.
fn let_through(away: f32, radius: f32) -> f32 {
    let x = (away / radius - 1.0).clamp(0.0, 1.0);
    1.0 - x * x * (3.0 - 2.0 * x)
}

/// A mesh light gets into, as it stands once.
struct Piece {
    of: usize,
    copy: u32,
    own: (Vec3, Vec3),
    around: (Vec3, Vec3),
    radius: f32,
    amount: f32,
}

/// What of `left` is one lump with `start`, which touches it or what touches it and is of the same stuff, taken out of `left`: a
/// candle lets a flame's light out with its drips.
fn lump_of(pieces: &[Piece], left: &mut [bool], start: usize) -> Vec<usize> {
    let mut lump = vec![start];
    left[start] = false;
    let mut next = 0;
    while next < lump.len() {
        let a = &pieces[lump[next]];
        for (k, b) in pieces.iter().enumerate().filter(|(_, b)| b.radius == a.radius && b.amount == a.amount) {
            if left[k] && a.around.0.cmple(b.around.1).all() && b.around.0.cmple(a.around.1).all() {
                left[k] = false;
                lump.push(k);
            }
        }
        next += 1;
    }
    lump
}

impl Renderer3D {
    /// How far a lamp at `p` is from the mesh itself, 0 inside. Kept while neither moves.
    fn lamp_off(&mut self, geometry: &GeometryDesc, geom: u64, world: &Mat4, p: Vec3) -> f32 {
        let key = (geom, world.to_cols_array().map(f32::to_bits), p.to_array().map(f32::to_bits));
        let away = self.lamps_off.get(&key).map(|a| a.0).unwrap_or_else(|| {
            let desc = match geometry {
                GeometryDesc::Ref(id) => self.defs.get(id).unwrap_or(geometry),
                g => g,
            };
            crate::within::away(&Self::build_mesh(desc, true), world, p)
        });
        self.lamps_off.insert(key, (away, self.frame_no));
        away
    }

    /// Says so where light goes farther than the body it gets into is long: most likely a radius in other units.
    pub(super) fn too_deep(&mut self, scene: &Scene, placed: &[Placed]) {
        for r in placed {
            let d = &scene.draws[r.draw];
            let radius = d.materials.iter().filter(|m| m.visible && m.scatters(m.wireframe)).map(|m| m.inside().radius).fold(0.0, f32::max);
            let Some((lo, hi)) = r.own.filter(|_| radius > 0.0 && d.copies.is_none() && d.kind == DrawKind::Mesh) else { continue };
            let long = r.instances.iter().map(|w| [w.x_axis, w.y_axis, w.z_axis].iter().zip((hi - lo).to_array()).map(|(a, side)| a.truncate().length() * side).fold(0.0, f32::max)).fold(0.0, f32::max);
            if long > 0.0 && radius > long {
                let short = |v: f32| format!("{}", (v * 1000.0).round() / 1000.0);
                self.issues.push(format!("`subsurface.radius` is {} m on a mesh that is {} m long, so light goes all through it: it is how far light gets into the material, in metres, 0.008 in skin at life size", short(radius), short(long)));
            }
        }
    }

    /// Notes in `placed` which lamps are in what light gets into, or as good as in it. The nearer, the more of their light it lets
    /// out: such a lamp becomes two in the same place, one the body stands in the way of and one it doesn't. `studio`: how many
    /// lights a studio adds.
    pub(super) fn let_out(&mut self, scene: &mut Scene, programs: &Programs3D, placed: &mut [Placed], studio: usize) {
        if !scene.settings.shadows {
            return;
        }
        let mut found: Vec<(usize, u32, usize, f32)> = Vec::new();
        let mut casting = lights::casting(scene, &[]).len() + studio;
        let lamps: Vec<(usize, Light)> = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).take(MAX_LIGHTS).enumerate().filter(|(_, l)| lights::casts(l) && l.kind != LightKind::Directional).map(|(i, l)| (i, l.clone())).collect();
        let mut pieces: Vec<Piece> = Vec::new();
        for (i, r) in placed.iter_mut().enumerate() {
            let d = &scene.draws[r.draw];
            let body = |m: &MaterialDesc| m.scatters(m.wireframe) && !own_colour(m, programs) && m.emission.max_element() <= 0.0 && !m.transparent && !m.glassy();
            let own = r.own.filter(|_| !r.lost && d.copies.is_none() && d.kind == DrawKind::Mesh && d.indirect.is_none());
            // With glass or a flame beside it, those say.
            let whole = d.materials.iter().filter(|m| m.visible && !own_colour(m, programs) && m.emission.max_element() <= 0.0).all(|m| !m.transparent && !m.glassy());
            let (radius, amount) = d.materials.iter().filter(|m| m.visible && body(m)).fold((0.0f32, 0.0f32), |(r, a), m| (r.max(m.inside().radius), a.max(m.inside().amount)));
            let Some(own) = own.filter(|_| radius > 0.0 && whole) else { continue };
            r.inside = true;
            pieces.extend(r.instances.iter().enumerate().map(|(k, world)| Piece { of: i, copy: k as u32, own, around: boxed(own, world), radius, amount: amount.min(1.0) }));
        }
        let mut nearest = vec![f32::INFINITY; placed.len()];
        for (at, l) in &lamps {
            let mut left = vec![true; pieces.len()];
            let near = |p: &Piece| off(p.own, &placed[p.of].instances[p.copy as usize], l.position) < 2.0 * p.radius;
            for start in 0..pieces.len() {
                let p = &pieces[start];
                if shows(p.own, &placed[p.of].instances[p.copy as usize], l) {
                    found.push((p.of, p.copy, *at, p.amount));
                    left[start] = false;
                    continue;
                }
                if !left[start] || !near(p) {
                    continue;
                }
                let lump = lump_of(&pieces, &mut left, start);
                let mut away = f32::INFINITY;
                for k in &lump {
                    let p = &pieces[*k];
                    let r = &placed[p.of];
                    let d = self.lamp_off(&scene.draws[r.draw].geometry, r.geom, &r.instances[p.copy as usize], l.position);
                    nearest[p.of] = nearest[p.of].min(d);
                    away = away.min(d);
                }
                // A panel lights from all over itself: it is inside or it isn't.
                let share = if l.kind == LightKind::Area && away > 0.0 { 0.0 } else { let_through(away, p.radius) * p.amount };
                if share > 0.0 {
                    found.extend(lump.iter().map(|k| (pieces[*k].of, pieces[*k].copy, *at, share)));
                }
            }
        }
        for (r, off) in placed.iter_mut().zip(nearest) {
            r.lamp_off = if off.is_finite() { off } else { 0.0 };
        }
        let mut count = scene.lights.iter().filter(|l| l.kind != LightKind::Ambient).count();
        for (at, _) in &lamps {
            let mut levels: Vec<f32> = found.iter().filter(|f| f.2 == *at).map(|f| f.3).filter(|s| *s < 1.0).collect();
            levels.sort_by(f32::total_cmp);
            levels.dedup();
            // From the first level up to the next a light of its own, which all that let out as much are out of the way of.
            let room = MAX_SHADOWS.saturating_sub(casting).min(MAX_LIGHTS.saturating_sub(count + studio));
            let kept: Vec<f32> = if levels.len() > room { levels.split_off(levels.len() - room) } else { levels };
            let bits: Vec<(u32, f32)> = kept.iter().enumerate().map(|(n, level)| (1u32 << (count + n), *level)).chain([(1u32 << at, 1.0)]).collect();
            for (i, k, _, share) in found.iter().filter(|f| f.2 == *at) {
                // Without room for that it is whichever is nearer.
                let mask = bits.iter().filter(|(_, level)| share >= level || (kept.is_empty() && *share > 0.5)).fold(0, |all, b| all | b.0);
                if mask != 0 {
                    let spares = &mut placed[*i].spares;
                    match spares.iter_mut().find(|s| s.0 == *k) {
                        Some(s) => s.1 |= mask,
                        None => spares.push((*k, mask)),
                    }
                }
            }
            let Some(last) = kept.last().copied() else { continue };
            let whole = scene.lights.iter().enumerate().filter(|(_, l)| l.kind != LightKind::Ambient).nth(*at).unwrap().0;
            let light = scene.lights[whole].clone();
            let mut before = 0.0;
            for level in &kept {
                scene.lights.push(Light { color: light.color * (level - before), share: level - before, ..light.clone() });
                before = *level;
            }
            scene.lights[whole].color *= 1.0 - last;
            scene.lights[whole].share = 1.0 - last;
            count += kept.len();
            casting += kept.len();
        }
        placed.iter_mut().for_each(|r| r.spares.sort_unstable());
    }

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
                    if glows(m) || m.transparent || m.glassy() || m.scatters(false) { Stops::Outside } else { Stops::All }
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
                    out.push(Body { lo, hi, casts, receives, spares: 0, solid: false, scatters: false });
                }
                continue;
            };

            if d.indirect.is_none() && d.particles.is_none() {
                if r.stops.contains(&Stops::Outside) && !r.inside {
                    let within = |w: &Mat4| lamps.iter().filter(|(_, l)| holds(own, w, l.position) || shows(own, w, l)).fold(0, |all, (bit, _)| all | bit);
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
                        lamps.iter().any(|(_, l)| holds(own, w, l.position) && closes(shape, (w.inverse().transform_point3(l.position) - middle) / half))
                            && !holds(own, w, eye)
                            && !grounds.iter().any(|(k, (lo, hi))| *k != i && holds(own, w, (*lo + *hi) * 0.5))
                    };
                    if r.instances.iter().any(hides) {
                        self.issues.push("a light that casts shadows is inside a closed mesh, whose shadow falls on everything around: make the mesh unlit or give it `emission`, or set `shadow: 'receive'` on it".into());
                    }
                }
            }
            if d.gathered() {
                out.extend(self.each_body(d, r, r.stops[0] == Stops::All).map(|(lo, hi, solid)| Body { lo, hi, casts, receives, spares: 0, solid, scatters: false }));
                continue;
            }
            if r.spares.is_empty() || r.stops.contains(&Stops::All) {
                let solid = r.instances.len() == 1 && r.stops.iter().zip(&d.materials).all(|(s, m)| match s {
                    Stops::All => true,
                    // Light comes through it, but nothing is seen there.
                    Stops::Outside => m.scatters(false) && !glows(m) && !m.transparent && !m.glassy(),
                    Stops::Nothing => false,
                }) && self.fills(d, r.geom, &r.instances[0]);
                out.push(Body { lo, hi, casts, receives, spares: 0, solid, scatters: d.materials.iter().any(|m| m.scatters(m.wireframe)) });
                continue;
            }
            for (k, w) in r.instances.iter().enumerate() {
                if let Some((lo, hi)) = Some(boxed(own, w)).filter(|(lo, hi)| lo.is_finite() && hi.is_finite()) {
                    out.push(Body { lo, hi, casts, receives, spares: r.spares.iter().find(|s| s.0 == k as u32).map_or(0, |s| s.1), solid: false, scatters: false });
                }
            }
        }
        if !lost.is_empty() {
            let (lo, hi) = out.iter().fold(None, |all: Option<(Vec3, Vec3)>, b| Some(all.map_or((b.lo, b.hi), |(lo, hi)| (lo.min(b.lo), hi.max(b.hi))))).unwrap_or_else(|| {
                let reach = scene.camera.as_ref().map(|c| c.distance).filter(|d| *d > 0.0).unwrap_or(10.0);
                (Vec3::splat(-reach), Vec3::splat(reach))
            });
            let room = Vec3::splat((hi - lo).max_element() * 0.25);
            out.extend(lost.into_iter().map(|(casts, receives)| Body { lo: lo - room, hi: hi + room, casts, receives, spares: 0, solid: false, scatters: false }));
        }
        out
    }

    /// What stands on a ground where there are no shadows, and so nothing was asked what casts.
    pub(super) fn standing(&self, scene: &Scene, placed: &[Placed]) -> Vec<Body> {
        let stands = |m: &MaterialDesc| m.visible && m.side != Side::Back && !m.transparent;
        placed
            .iter()
            .filter(|p| scene.draws[p.draw].materials.iter().any(|m| stands(m)))
            .flat_map(|p| {
                let d = &scene.draws[p.draw];
                let body = |(lo, hi, solid)| Body { lo, hi, casts: true, receives: true, spares: 0, solid, scatters: false };
                if d.gathered() {
                    return self.each_body(d, p, true).map(body).collect::<Vec<_>>();
                }
                let solid = p.instances.len() == 1 && d.copies.is_none() && d.materials.iter().all(|m| stands(m) && !m.wireframe && !m.glassy()) && self.fills(d, p.geom, &p.instances[0]);
                p.within.map(|(lo, hi)| body((lo, hi, solid))).into_iter().collect()
            })
            .collect()
    }

    /// The box around each of what was gathered into `d`, and whether it fills it.
    fn each_body<'a>(&'a self, d: &'a Draw, r: &'a Placed, stops: bool) -> impl Iterator<Item = (Vec3, Vec3, bool)> + 'a {
        let own = r.own;
        r.instances.iter().filter_map(move |w| {
            let (lo, hi) = boxed(own?, w);
            (lo.is_finite() && hi.is_finite()).then(|| (lo, hi, stops && self.fills(d, r.geom, w)))
        })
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
            && !d.materials.iter().any(|m| m.cut_out())
            && [world.x_axis, world.y_axis, world.z_axis].into_iter().all(straight)
    }
}

/// The box a box is inside once `world` has moved it.
pub(super) fn boxed((lo, hi): (Vec3, Vec3), world: &Mat4) -> (Vec3, Vec3) {
    // As of its corners one by one: which way each axis goes says which of them are least and most.
    let ends = |axis: Vec4, lo: f32, hi: f32| {
        let (a, b) = (axis.truncate() * lo, axis.truncate() * hi);
        (a.min(b), a.max(b))
    };
    let (x, y, z) = (ends(world.x_axis, lo.x, hi.x), ends(world.y_axis, lo.y, hi.y), ends(world.z_axis, lo.z, hi.z));
    let at = world.w_axis.truncate();
    (x.0 + y.0 + z.0 + at, x.1 + y.1 + z.1 + at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_touches_and_is_of_the_same_stuff_is_one_lump() {
        let piece = |x: f32, radius: f32| {
            let around = (Vec3::new(x, 0.0, 0.0), Vec3::new(x + 1.0, 1.0, 1.0));
            Piece { of: 0, copy: 0, own: around, around, radius, amount: 1.0 }
        };
        // The first and third touch through the last; another wax and one apart don't belong.
        let pieces = [piece(0.0, 0.1), piece(0.5, 0.2), piece(1.6, 0.1), piece(9.0, 0.1), piece(0.8, 0.1)];
        let mut left = [true; 5];
        assert_eq!(lump_of(&pieces, &mut left, 0), [0, 4, 2]);
        assert_eq!(left, [false, true, false, true, false]);
    }
}
