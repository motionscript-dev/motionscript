//! Where a light's shadow maps lie: fitted to what the shot shows and what can cast into it, and held still while little
//! moves.

use super::*;

/// The most maps one sun takes over what the shot shows, the widest first drawn last.
const MAX_CASCADES: usize = 3;
/// How much of the width of the next wider map each cascade covers: less, down to the first, the farther the widest is
/// from fine enough.
const STEP: [f32; 2] = [0.2, 0.4];
/// A finer map comes in where the last one's texels are this many pixels wide, at 1080 lines, and is there whole at the second.
const COARSE: [f32; 2] = [3.0, 4.5];
/// The finest a sun's texels get, in the same pixels: past that a shadow's edge steps from pixel to pixel as things move.
const FINE: f32 = 1.0;
/// How many texels a filter as wide as a pixel, at most 8 to each side, needs at a map's edge.
const EDGE: f32 = 10.0;
/// What shades less than this of the way across the largest has no say in the fit of the finer maps: something small that flies
/// by would move everybody's shadow.
const SMALL: f32 = 0.05;
/// How many pairs of things `shaded` holds against each other, about as many as a third of a millisecond is enough for.
const MOST_ASKED: usize = 1 << 16;
/// How much of the picture, by what is nearest in it, says how near it begins: something small that comes close by the
/// camera hardly counts.
const FRONT: f32 = 0.05;
/// How far a lamp's blur may reach, of its map's width.
const LAMP_REACH: f32 = 0.06;
/// The widest cone one map holds, as half an angle; a wider one takes the maps of a lamp that shines all round.
const WIDEST_CONE: f32 = 60.0;
/// The same for a soft box, as how far to a side at a distance of one (`mesh/panel.wgsl`): in a preview, and in an export, whose maps
/// are seen from all over it and finer. Something farther to its side than that is looked for at the map's edge.
const WIDEST_PANEL: [f32; 2] = [3.5, 7.0];

/// The widest map of a soft box in a preview, in texels.
const WIDEST_MAP: u32 = 2048;

/// Something drawn, as shadows see it: the box it is inside.
#[derive(Clone, Copy, Debug)]
pub(super) struct Body {
    pub(super) lo: Vec3,
    pub(super) hi: Vec3,
    pub(super) casts: bool,
    pub(super) receives: bool,
    /// The lights it casts none for, as bits: lamps inside it that it lets through.
    pub(super) spares: u32,
    /// It fills that box, and nothing is seen through it: a wall, or a level floor.
    pub(super) solid: bool,
    /// Light gets into it, and its own map says where.
    pub(super) scatters: bool,
}

/// How the shader takes its samples.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Filter {
    /// Looks for what blocks the light, and blurs as wide as that makes it.
    Soft = 0,
    /// As sharp as the map: a sampled frame moves the light instead.
    Sharp = 1,
    /// Five samples of one width.
    Few = 2,
}

/// What every light's maps are fitted to.
#[derive(Clone, Copy)]
pub(super) struct Stage<'a> {
    pub(super) bodies: &'a [Body],
    /// The shot's camera, without a sample's lens or jitter.
    pub(super) shot: &'a Eye,
    /// Something shows what the shot's camera doesn't see: a mirror, or a host's own view.
    pub(super) all: bool,
    /// Nothing deeper in the shot shows a shadow: fog hides it.
    pub(super) deepest: f32,
    pub(super) size: u32,
    pub(super) filter: Filter,
}

pub(super) struct Layer {
    pub(super) view_proj: Mat4,
    pub(super) uniform: ShadowLayerU,
    /// Whose it is, by place among the scene's lights.
    pub(super) light: usize,
    /// A soft box's: rays step through it (`mesh/panel.wgsl`).
    pub(super) panel: bool,
    /// Drawn half as wide as the others are, into the second level of its texture.
    pub(super) halved: bool,
}

impl Layer {
    /// How many of its reductions the shader reads: up to where one holds as far as anything blurs, and none for the rays of a panel.
    pub(super) fn reductions(&self) -> usize {
        if self.panel {
            return 0;
        }
        (self.uniform.reach[2] + 2.0).log2().ceil().max(2.0) as usize
    }
}

pub(super) fn corners(lo: Vec3, hi: Vec3) -> [Vec3; 8] {
    std::array::from_fn(|c| Vec3::select(BVec3::new(c & 1 == 0, c & 2 == 0, c & 4 == 0), lo, hi))
}

fn around(points: impl IntoIterator<Item = Vec3>) -> Option<(Vec3, Vec3)> {
    points.into_iter().fold(None, |b, p| Some(b.map_or((p, p), |(lo, hi): (Vec3, Vec3)| (lo.min(p), hi.max(p)))))
}

/// The corners of what is in a box and in front of every plane, whose inside is where `n · p + d` is positive. `solid`
/// is the box's own corners, or a frustum's, in the order of [`corners`].
fn cut(solid: [Vec3; 8], planes: &[Vec4], out: &mut Vec<Vec3>) {
    const SIDES: [[usize; 4]; 6] = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
    // Thousands are cut a frame: these are made once for all six sides.
    let (mut face, mut from, mut far) = (Vec::with_capacity(16), Vec::with_capacity(16), Vec::with_capacity(16));
    for side in SIDES {
        face.clear();
        face.extend(side.map(|i| solid[i]));
        for plane in planes {
            far.clear();
            far.extend(face.iter().map(|p: &Vec3| plane.dot(p.extend(1.0))));
            if far.iter().all(|d| *d >= 0.0) {
                continue;
            }
            std::mem::swap(&mut face, &mut from);
            face.clear();
            for (i, (&a, &da)) in from.iter().zip(&far).enumerate() {
                let next = (i + 1) % from.len();
                let (b, db) = (from[next], far[next]);
                if da >= 0.0 {
                    face.push(a);
                }
                if (da >= 0.0) != (db >= 0.0) {
                    face.push(a.lerp(b, da / (da - db)));
                }
            }
            if face.is_empty() {
                break;
            }
        }
        out.extend_from_slice(&face);
    }
}

/// What a camera sees, as far as anything reaches.
struct Frustum<'a> {
    eye: &'a Eye,
    near: f32,
    far: f32,
}

impl Frustum<'_> {
    fn new(eye: &Eye, far: f32) -> Frustum<'_> {
        // Reversed depth: `near` is where it is 1.
        let near = if eye.ortho { (eye.proj.w_axis.z - 1.0) / eye.proj.z_axis.z } else { eye.proj.w_axis.z / (1.0 + eye.proj.z_axis.z) };
        Frustum { eye, near: if near.is_finite() { near.abs() } else { 0.0 }, far }
    }

    fn depth(&self, p: Vec3) -> f32 {
        -self.eye.view.transform_point3(p).z
    }

    /// How wide a pixel is at `depth`, of a picture 1080 lines high.
    fn pixel(&self, depth: f32) -> f32 {
        2.0 / (self.eye.proj.y_axis.y * 1080.0) * if self.eye.ortho { 1.0 } else { depth }
    }

    /// The corners of what it sees of a box, no farther than `to`.
    fn seen(&self, (lo, hi): (Vec3, Vec3), to: f32) -> Vec<Vec3> {
        let mut out = Vec::with_capacity(32);
        let deepest = corners(lo, hi).iter().map(|c| self.depth(*c)).fold(f32::NEG_INFINITY, f32::max);
        let to = to.min(deepest).min(self.far);
        if to <= self.near {
            return out;
        }
        let (sx, sy) = (1.0 / self.eye.proj.x_axis.x, 1.0 / self.eye.proj.y_axis.y);
        let mine = std::array::from_fn(|c| {
            let d = if c & 4 == 0 { self.near } else { to };
            let k = if self.eye.ortho { 1.0 } else { d };
            let side = |on: bool| if on { -1.0 } else { 1.0 };
            self.eye.world.transform_point3(Vec3::new(side(c & 1 == 0) * sx * k, side(c & 2 == 0) * sy * k, -d))
        });
        let at = |n: Vec3, p: Vec3| n.extend(-n.dot(p));
        let walls: [Vec4; 6] = [at(Vec3::X, lo), at(Vec3::Y, lo), at(Vec3::Z, lo), at(Vec3::NEG_X, hi), at(Vec3::NEG_Y, hi), at(Vec3::NEG_Z, hi)];
        cut(mine, &walls, &mut out);
        // Its own planes, from three corners of each side; the middle is inside.
        let middle = mine.iter().sum::<Vec3>() / 8.0;
        let planes = [[0, 1, 2], [4, 5, 6], [0, 1, 4], [2, 3, 6], [0, 2, 4], [1, 3, 5]].map(|[a, b, c]| {
            let n = (mine[b] - mine[a]).normalize_or_zero().cross((mine[c] - mine[a]).normalize_or_zero()).normalize_or_zero();
            let plane = at(n, mine[a]);
            if plane.dot(middle.extend(1.0)) < 0.0 { -plane } else { plane }
        });
        cut(corners(lo, hi), &planes, &mut out);
        out
    }

    /// How near what the picture shows begins, over its nearest [`FRONT`].
    fn front(&self, boxes: impl Iterator<Item = (Vec3, Vec3)>) -> f32 {
        let to_clip = self.eye.proj * self.eye.view;
        let mut fronts: Vec<(f32, f32)> = boxes
            .filter_map(|b| {
                let seen = self.seen(b, f32::INFINITY);
                let depth = seen.iter().map(|p| self.depth(*p)).fold(f32::INFINITY, f32::min).max(self.near);
                let (lo, hi) = around(seen.iter().map(|p| to_clip.project_point3(*p).clamp(Vec3::NEG_ONE, Vec3::ONE)))?;
                Some((depth, ((hi.x - lo.x) * (hi.y - lo.y) * 0.25).max(1e-6)))
            })
            .collect();
        fronts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let (mut left, mut sum) = (FRONT, 0.0);
        for (depth, share) in fronts {
            let share = share.min(left);
            sum += share * depth.max(1e-9).ln();
            left -= share;
        }
        if left < FRONT { (sum / (FRONT - left)).exp() } else { f32::INFINITY }
    }
}

/// A sun's maps, the finest first. `to_light` is the way to it and `spread` half the angle it is wide. None where
/// nothing that is seen can be in a shadow.
pub(super) fn sun(stage: &Stage, light: usize, to_light: Vec3, spread: f32) -> Vec<Layer> {
    let Some(ground) = around(stage.bodies.iter().filter(|b| b.receives).flat_map(|b| [b.lo, b.hi])) else { return Vec::new() };
    // The map's axes come from the light's way alone, so nothing else turns it.
    let x = glam::Quat::from_rotation_arc(Vec3::Y, to_light) * Vec3::X;
    let axes = Mat3::from_cols(x, to_light.cross(x), to_light).transpose();
    let flat = |points: &[Vec3]| around(points.iter().map(|p| axes * *p)).map(|(lo, hi)| (lo.truncate(), hi.truncate()));
    let frustum = Frustum::new(stage.shot, if stage.all { f32::INFINITY } else { stage.deepest });
    // Past where anything can shade something, all is lit, map or not: a floor that goes on takes none of it.
    let Some((shaded, large, small)) = shaded(stage.bodies, to_light, flat) else { return Vec::new() };
    let clipped = |(lo, hi): (Vec2, Vec2), to: (Vec2, Vec2)| Some((lo.max(to.0), hi.min(to.1))).filter(|(lo, hi)| lo.cmple(*hi).all());
    let seen = flat(&frustum.seen(ground, f32::INFINITY));
    let widest = seen.filter(|_| !stage.all).and_then(|r| clipped(r, shaded)).unwrap_or(shaded);

    let casters: Vec<(Vec3, Vec3)> = stage.bodies.iter().filter(|b| b.casts).map(|b| around(corners(b.lo, b.hi).map(|c| axes * c)).unwrap()).collect();
    // The farthest any shadow falls, which with the light's width is the widest it can blur.
    let falls = |least: f32| stage
        .bodies
        .iter()
        .zip_casters(&casters)
        .filter(|(_, (lo, hi))| overlap((lo.truncate(), hi.truncate()), widest) && (*hi - *lo).truncate().max_element() >= least)
        .flat_map(|(b, _)| corners(b.lo, b.hi))
        .map(|p| {
            let out = |p: f32, way: f32, lo: f32, hi: f32| if way.abs() < 1e-6 { f32::INFINITY } else { (if way > 0.0 { hi - p } else { lo - p }) / way };
            let d = -to_light;
            out(p.x, d.x, ground.0.x, ground.1.x).min(out(p.y, d.y, ground.0.y, ground.1.y)).min(out(p.z, d.z, ground.0.z, ground.1.z)).max(0.0)
        })
        .fold(0.0, f32::max);
    let [wide_blur, blur] = [0.0, small].map(|least| falls(least) * spread.tan());
    // The blurs go on past where it would end without them.
    let whole = (shaded.0 - wide_blur, shaded.1 + wide_blur);
    let large = (large.0 - blur, large.1 + blur);
    let shown = seen.and_then(|r| clipped(r, whole));
    let most = seen.and_then(|r| clipped(r, large));
    let (within, blur) = if most.is_some() { (large, blur) } else { (whole, wide_blur) };
    let side = |(lo, hi): Rect, blur: f32| (hi - lo).max_element() + 2.0 * blur;
    let front = |least: f32| {
        let large = |b: &&Body| b.receives && flat(&corners(b.lo, b.hi)).is_some_and(|(lo, hi)| (hi - lo).max_element() >= least);
        frustum.front(stage.bodies.iter().filter(large).map(|b| (b.lo, b.hi))).max(frustum.near)
    };
    let finest = |depth: f32| if depth.is_finite() { FINE * frustum.pixel(depth) * stage.size as f32 } else { 0.0 };
    let nearest = front(0.0);
    // Nor does something small before the camera have a say in how fine the maps for all are.
    let least = finest(front(small));
    let layer = |rect: Rect, blur: f32, share: f32, least: f32| sun_layer(stage, light, axes, ground, &casters, rect, least, blur, spread, share);

    let mut layers = Vec::new();
    if let Some(shown) = shown {
        let deepest = corners(ground.0, ground.1).iter().map(|c| frustum.depth(*c)).fold(0.0, f32::max).min(frustum.far);
        layers.push(layer(shown, wide_blur, 1.0, least));
        let mut width = side(shown, wide_blur);
        if let Some(rect) = most.filter(|r| side(*r, blur) < width * 0.99) {
            let mut most = layer(rect, blur, 1.0, least);
            // It gives way to the widest only past all that is on it, or what moves there would show in it.
            most.uniform.blend[0] = most.uniform.blend[1] - 0.5 * EDGE;
            layers.push(most);
            width = side(rect, blur);
        }
        let coarse = |width: f32| width / stage.size as f32 / frustum.pixel(nearest);
        let step = (COARSE[0] / coarse(width)).powf(1.0 / (MAX_CASCADES - 1) as f32).clamp(STEP[0], STEP[1]);
        while layers.len() < MAX_CASCADES && nearest.is_finite() {
            let share = ((coarse(width) - COARSE[0]) / (COARSE[1] - COARSE[0])).clamp(0.0, 1.0);
            let wanted = width * step;
            let upto = |to: f32| flat(&frustum.seen(ground, to)).and_then(|r| clipped(r, within));
            // As deep as leaves it that wide.
            let (mut lo, mut hi) = (nearest, deepest);
            if share <= 0.0 || upto(nearest * 1.05).is_some_and(|r| side(r, blur) > wanted) {
                break;
            }
            for _ in 0..18 {
                let mid = (lo.max(1e-9) * hi).sqrt();
                if upto(mid).is_none_or(|r| side(r, blur) <= wanted) { lo = mid } else { hi = mid }
            }
            let Some(rect) = upto(lo.max(nearest * 1.05)) else { break };
            layers.push(layer(rect, blur, share * share * (3.0 - 2.0 * share), finest(nearest)));
            width = wanted;
        }
        layers.reverse();
    }
    if stage.all && shown.is_none_or(|s| side(s, 0.0) < side(whole, 0.0)) {
        layers.push(layer(whole, wide_blur, 1.0, least));
    }
    // Past the widest one all is lit: no sample there would find the map.
    if let Some(last) = layers.last_mut() {
        last.uniform.blend[1] = stage.size as f32 * 0.5 - wide_blur / last.uniform.reach[3] - EDGE + 1.0;
    }
    layers
}

type Rect = (Vec2, Vec2);

/// Where on a sun's map anything shades something, by the box `flat` makes of points there, and where anything but what is `SMALL`
/// does, and how small that is. What fills its box shades nothing but what lies behind it.
fn shaded(bodies: &[Body], to_light: Vec3, flat: impl Fn(&[Vec3]) -> Option<Rect>) -> Option<(Rect, Rect, f32)> {
    let holds = |a: Rect, b: Rect| a.0.cmple(b.0).all() && a.1.cmpge(b.1).all();
    let join = |a: Option<Rect>, b: Rect| Some(a.map_or(b, |a| (a.0.min(b.0), a.1.max(b.1))));
    let side = |r: &Rect| (r.1 - r.0).max_element();
    let long = |b: &Body| (b.hi - b.lo).max_element();
    // The largest first: they hide most, and most is before them.
    let mut order: Vec<usize> = (0..bodies.len()).collect();
    order.sort_by(|a, b| long(&bodies[*b]).total_cmp(&long(&bodies[*a])));
    let mut asked = 0;
    let mut all: Option<Rect> = None;
    let mut each = Vec::new();
    for i in order.iter().copied().filter(|i| bodies[*i].casts) {
        let b = &bodies[i];
        let Some(own) = flat(&corners(b.lo, b.hi)) else { continue };
        let slack = long(b) * 1e-5;
        let mut shades = None;
        for j in order.iter().copied().filter(|j| bodies[*j].receives) {
            let o = &bodies[j];
            asked += 1;
            // It may shade itself, or there are too many to ask them all.
            if (i == j && (!b.solid || b.scatters) && (b.hi - b.lo).min_element() > 0.0) || asked > MOST_ASKED {
                shades = Some(own);
                break;
            }
            // It is before one of its faces: a ball on a floor.
            if i == j || (0..3).any(|k| (to_light[k] > 0.0 && o.lo[k] >= b.hi[k] - slack) || (to_light[k] < 0.0 && o.hi[k] <= b.lo[k] + slack)) {
                continue;
            }
            let lo = Vec3::select(to_light.cmplt(Vec3::ZERO), o.lo.max(b.lo), o.lo);
            let hi = Vec3::select(to_light.cmpgt(Vec3::ZERO), o.hi.min(b.hi), o.hi);
            if let Some(both) = flat(&corners(lo, hi)).map(|r| (r.0.max(own.0), r.1.min(own.1))).filter(|r| r.0.cmple(r.1).all()) {
                shades = join(shades, both);
                if shades.is_some_and(|s| holds(s, own)) {
                    break;
                }
            }
        }
        if let Some(shades) = shades {
            all = join(all, shades);
            each.push(shades);
        }
    }
    let largest = each.iter().map(side).fold(0.0, f32::max);
    let large = each.into_iter().filter(|r| side(r) >= SMALL * largest).fold(None, join)?;
    Some((all?, large, SMALL * largest))
}

trait ZipCasters<'a>: Iterator<Item = &'a Body> + Sized {
    /// Each body that casts, with its box as the light sees it.
    fn zip_casters(self, boxes: &'a [(Vec3, Vec3)]) -> impl Iterator<Item = (&'a Body, &'a (Vec3, Vec3))> {
        self.filter(|b| b.casts).zip(boxes)
    }
}
impl<'a, I: Iterator<Item = &'a Body>> ZipCasters<'a> for I {}

fn overlap(a: (Vec2, Vec2), b: (Vec2, Vec2)) -> bool {
    a.0.cmple(b.1).all() && b.0.cmple(a.1).all()
}

#[allow(clippy::too_many_arguments)]
fn sun_layer(stage: &Stage, light: usize, axes: Mat3, ground: (Vec3, Vec3), casters: &[(Vec3, Vec3)], rect: (Vec2, Vec2), least: f32, blur: f32, spread: f32, share: f32) -> Layer {
    let size = stage.size as f32;
    // Room for the blur, and for the filter at its edge.
    let raw = ((rect.1 - rect.0).max_element() + 2.0 * blur).max(least).max(1e-6) * (1.0 + 2.0 * EDGE / (size - 2.0 * EDGE));
    // A width out of a fixed list and a place on a fixed grid: the same texels lie on the same places while the fit
    // moves a little. The blur keeps to the width before rounding.
    let width = 2f32.powf((raw.log2() * 4.0).ceil() / 4.0);
    let texel = width / size;
    let center = ((rect.0 + rect.1) * 0.5 / texel).round() * texel;
    let half = Vec2::splat(width * 0.5);
    let deep = corners(ground.0, ground.1).iter().map(|c| axes.row(2).dot(*c)).fold(f32::INFINITY, f32::min);
    let near = casters.iter().filter(|(lo, hi)| overlap((lo.truncate(), hi.truncate()), (center - half, center + half))).map(|(_, hi)| hi.z).fold(deep, f32::max);
    let slack = (near - deep).max(width * 1e-3) * 1e-3;
    let (near, range) = (near + slack, (near - deep).max(width * 1e-3) + 2.0 * slack);
    let row = |axis: Vec3, scale: f32, offset: f32| (axis * scale).extend(offset);
    let view_proj = Mat4::from_cols(
        row(axes.row(0), 2.0 / width, -center.x * 2.0 / width),
        row(axes.row(1), 2.0 / width, -center.y * 2.0 / width),
        row(axes.row(2), -1.0 / range, near / range),
        Vec4::W,
    )
    .transpose();
    let reach = blur / texel;
    let inner = size * 0.5 - reach - 3.0;
    Layer {
        view_proj,
        uniform: ShadowLayerU {
            matrix: mat(to_texels(size) * view_proj),
            reach: [range * spread.tan() / texel, 2.0 * raw / width, reach.max(2.0), texel],
            blend: [inner * 0.85, inner, share, texel / range],
        },
        light,
        panel: false,
        halved: false,
    }
}

/// From where a projection leaves a point to its texel, down from the top.
fn to_texels(size: f32) -> Mat4 {
    let h = size * 0.5;
    Mat4::from_cols(Vec4::new(h, 0.0, 0.0, 0.0), Vec4::new(0.0, -h, 0.0, 0.0), Vec4::Z, Vec4::new(h, h, 0.0, 1.0))
}

/// Whether a spot with this half angle is wider than one map holds.
pub(super) fn all_round(angle: f32) -> bool {
    angle.to_degrees() > WIDEST_CONE
}

fn holds(b: &Body, p: Vec3) -> bool {
    p.cmpge(b.lo).all() && p.cmple(b.hi).all()
}

/// A lamp's six maps, or a spot's one down its `cone` (the way back to it, and half its angle). `radius` is the lamp's
/// own, `cutoff` where its light ends (0: nowhere).
pub(super) fn lamp(stage: &Stage, light: usize, position: Vec3, radius: f32, cutoff: f32, cone: Option<(Vec3, f32)>) -> Vec<Layer> {
    let far_of = |b: &Body| corners(b.lo, b.hi).iter().map(|c| c.distance(position)).fold(0.0, f32::max);
    let far = stage.bodies.iter().filter(|b| b.receives).map(far_of).fold(0.0, f32::max) * 1.01;
    let far = if cutoff > 0.0 { far.min(cutoff) } else { far };
    // Where its light ends before anything a shadow could fall on or come from, there is none.
    let nearest = |of: &dyn Fn(&Body) -> bool| stage.bodies.iter().filter(|b| of(b)).map(|b| position.distance(position.clamp(b.lo, b.hi))).fold(f32::INFINITY, f32::min);
    if !(far > 0.0) || (cutoff > 0.0 && nearest(&|b| b.receives).max(nearest(&|b| b.casts)) >= cutoff) {
        return Vec::new();
    }
    // Wide enough that a blur at the edge of what it lights stays on it.
    let (to, tan) = match cone {
        Some((back, angle)) if !all_round(angle) => (Some((-back, if back.y.abs() > 0.99 { Vec3::Z } else { Vec3::Y })), angle.max(0.01).tan() / (1.0 - 2.0 * LAMP_REACH)),
        _ => (None, 1.0 / (1.0 - 2.0 * 1.74 * LAMP_REACH)),
    };
    maps(stage, light, position, radius, far, Way { to, tan, reach: LAMP_REACH, panel: false })
}

/// The faces of the walls and floors a soft box goes through that its middle is before: planes, positive on its side.
pub(super) fn walls(stage: &Stage, position: Vec3, half_width: Vec3, half_height: Vec3) -> Vec<Vec4> {
    let half = half_width.abs() + half_height.abs();
    let (lo, hi) = (position - half, position + half);
    let through = |b: &&Body| b.casts && b.solid && b.lo.cmplt(hi).all() && b.hi.cmpgt(lo).all();
    let before = |b: &Body| {
        let sides = (0..3).flat_map(|i| [(i, 1.0, position[i] - b.hi[i], b.hi[i]), (i, -1.0, b.lo[i] - position[i], b.lo[i])]);
        let (i, way, off, at) = sides.max_by(|a, b| a.2.total_cmp(&b.2)).unwrap();
        (off > 0.0).then(|| (Vec3::AXES[i] * way).extend(-way * at))
    };
    stage.bodies.iter().filter(through).filter_map(before).collect()
}

/// What of a body a soft box's rays to all that receives may meet. A flat thing, a floor, hides nothing from what is before it: of that
/// it is only where the rays to what lies behind go through, from `lights`, the panel's middle and corners.
fn screens(bodies: &[Body], b: &Body, lights: &[Vec3; 5]) -> Vec<Vec3> {
    let size = b.hi - b.lo;
    let Some(i) = (0..3).find(|i| size[*i] <= size.max_element() * 1e-3) else { return corners(b.lo, b.hi).to_vec() };
    let side = (lights[0][i] - b.lo[i]).signum();
    let face = if side > 0.0 { b.hi[i] } else { b.lo[i] };
    let mut out = Vec::new();
    for o in bodies.iter().filter(|o| o.receives) {
        let (mut lo, mut hi) = (o.lo, o.hi);
        if side > 0.0 { hi[i] = hi[i].min(face) } else { lo[i] = lo[i].max(face) }
        let behind = side * (face - if side > 0.0 { lo[i] } else { hi[i] });
        if behind <= size.max_element() * 1e-3 {
            continue;
        }
        for q in corners(lo, hi) {
            for l in lights.iter().filter(|l| side * (l[i] - face) > 0.0) {
                out.push((q + (*l - q) * ((face - q[i]) / (l[i] - q[i]))).clamp(b.lo, b.hi));
            }
        }
    }
    out
}

/// A soft box's map from the point `position` of it, over all that stands in its light. `back` is the way from what it lights to it;
/// `part` how much of its width and height the map stands for, and `dense` how many times its even share of a frame's samples is seen
/// from about there.
pub(super) fn panel(stage: &Stage, light: usize, l: &Light, position: Vec3, back: Vec3, part: f32, dense: f32) -> Vec<Layer> {
    let deep = |p: Vec3| (position - p).dot(back);
    let (x, y) = (l.half_width, l.half_height);
    let from = [Vec3::ZERO, x + y, x - y, y - x, -x - y].map(|o| l.position + o);
    let casters: Vec<Vec3> = stage
        .bodies
        .iter()
        .filter(|b| b.casts && b.spares & (1 << light) == 0)
        .map(|b| screens(stage.bodies, b, &from))
        .filter(|points| points.iter().any(|p| deep(*p) > 0.0))
        .flatten()
        .collect();
    let far = stage.bodies.iter().filter(|b| b.receives).flat_map(|b| corners(b.lo, b.hi)).map(deep).fold(0.0, f32::max);
    if casters.iter().all(|p| deep(*p) >= far) {
        return Vec::new();
    }
    let tan = casters.iter().map(|c| (position - *c - back * deep(*c)).length() / deep(*c).max(1e-6 * far)).fold(0.0, f32::max);
    // Only what casts has to be on it: a ray that leaves the map there meets nothing.
    let wide = tan.max(0.01) * 1.02;
    // A width out of a fixed list, so that the same texels lie on the same places while things move a little.
    let wide = 2f32.powf((wide.log2() * 4.0).ceil() / 4.0);
    let widest = WIDEST_PANEL[(stage.filter == Filter::Sharp) as usize];
    // It stands as the panel does, and says how wide things blur along its shorter side.
    let radius = x.length().min(y.length()) * part;
    let mut layers = maps(stage, light, position, radius, far * 1.01, Way { to: Some((-back, y)), tan: wide.min(widest), reach: 0.0, panel: true });
    layers.iter_mut().for_each(|l| (l.uniform.blend[0], l.uniform.blend[2]) = (dense, (wide > widest) as u32 as f32));
    layers
}

/// Where a light's maps look.
struct Way {
    /// Which way one map does, and what is up in it; none for the six of a lamp that shines all round.
    to: Option<(Vec3, Vec3)>,
    /// How far to each side, at a distance of one.
    tan: f32,
    /// How much of its width a blur has room for.
    reach: f32,
    /// A soft box's, that faces along the map.
    panel: bool,
}

/// The maps of a light at `position`, as far as `far`. `radius` is half of how wide the light is, the short way.
fn maps(stage: &Stage, light: usize, position: Vec3, radius: f32, far: f32, Way { to, tan, reach, panel }: Way) -> Vec<Layer> {
    // A soft box has no shadow sharp enough for more, and its rays read all over the map.
    let halved = panel && stage.filter == Filter::Soft && stage.size > WIDEST_MAP;
    let size = (stage.size >> halved as u32) as f32;
    // Seen from the lamp, depth is along its axis: up to √3 less than the distance, and more in the corners of a soft box's map.
    // What has the lamp in its box may begin anywhere in there.
    let least = if panel { (0.95 / (1.0 + 2.0 * tan * tan).sqrt()).min(0.55) } else { 0.55 };
    let near_of = |b: &Body| (position.clamp(b.lo, b.hi).distance(position) * least).max(if holds(b, position) { (b.hi - b.lo).max_element() * 1e-3 } else { 0.0 });
    // However far the light goes: depth is as fine near by, and only what is far off is told apart less well.
    let near = stage.bodies.iter().filter(|b| b.casts && b.spares & (1 << light) == 0).map(near_of).fold(far, f32::min).clamp(far * 1e-6, far * 0.5);
    let proj = Mat4::perspective_rh(2.0 * tan.atan(), 1.0, near, far);
    let per_way = far * near / (far - near);
    to.map_or(CUBE_FACES.to_vec(), |one| vec![one])
        .into_iter()
        .map(|(way, up)| {
            let view_proj = proj * Mat4::look_to_rh(position, way, up);
            let texel = 2.0 * tan / size;
            Layer {
                view_proj,
                uniform: ShadowLayerU {
                    matrix: mat(to_texels(size) * view_proj),
                    reach: [radius / (per_way * texel), 2.0, size * reach, texel],
                    blend: [0.0, halved as u32 as f32, 0.0, texel * per_way],
                },
                light,
                panel,
                halved,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(lo: [f32; 3], hi: [f32; 3]) -> Body {
        Body { lo: lo.into(), hi: hi.into(), casts: true, receives: true, spares: 0, solid: true, scatters: false }
    }

    #[test]
    fn what_is_cut_is_inside_every_plane() {
        let box_ = corners(Vec3::splat(-1.0), Vec3::ONE);
        let points = |planes: &[Vec4]| {
            let mut out = Vec::new();
            cut(box_, planes, &mut out);
            out
        };
        let half = Vec4::new(1.0, 0.0, 0.0, 0.0);
        assert_eq!(points(&[Vec4::new(1.0, 0.0, 0.0, 2.0)]).len(), 24);
        assert_eq!(around(points(&[half])), Some((Vec3::new(0.0, -1.0, -1.0), Vec3::ONE)));
        assert!(points(&[half, Vec4::new(1.0, 0.0, 0.0, -2.0), half]).is_empty());
    }

    #[test]
    fn a_sun_s_map_is_where_something_shades_something() {
        let sun = Vec3::new(1.0, 2.0, 0.5).normalize();
        let flat = |points: &[Vec3]| around(points.iter().copied()).map(|(lo, hi)| (Vec2::new(lo.x, lo.z), Vec2::new(hi.x, hi.z)));
        let floor = body([-40.0, -0.1, -40.0], [40.0, 0.0, 40.0]);
        let sheet = body([-40.0, 0.0, -40.0], [40.0, 0.0, 40.0]);
        let ball = Body { solid: false, ..body([-1.0, 0.0, -1.0], [1.0, 2.0, 1.0]) };
        let cube = body([2.0, 0.0, -1.0], [4.0, 2.0, 1.0]);
        let all = |bodies: &[Body]| shaded(bodies, sun, flat).map(|r| r.0);
        let small = |r: Option<(Vec2, Vec2)>| r.is_some_and(|(lo, hi)| lo.min_element() >= -1.0 && hi.max_element() <= 4.0);
        for ground in [floor, sheet] {
            assert_eq!(all(&[ground]), None);
            assert_eq!(all(&[ground, ball]), Some((Vec2::NEG_ONE, Vec2::ONE)));
            assert!(small(all(&[cube, ground, ball])));
            // One that sinks a little into it is shaded by it there.
            assert!(small(all(&[ground, Body { lo: Vec3::new(-1.0, -0.05, -1.0), ..ball }])));
        }
        // A block of wax asks its map how light gets through it.
        assert_eq!(all(&[cube]), None);
        assert_eq!(all(&[Body { scatters: true, ..cube }]), Some((Vec2::new(2.0, -1.0), Vec2::new(4.0, 1.0))));
        // The same floor over a cellar shades all of that, and one that may have hills itself.
        let cellar = body([-30.0, -5.0, -30.0], [30.0, -4.0, 30.0]);
        assert!(all(&[floor, ball, cellar]).is_some_and(|(lo, hi)| (hi - lo).min_element() >= 60.0));
        assert!(all(&[Body { solid: false, ..floor }, ball]).is_some_and(|(lo, hi)| (hi - lo).min_element() >= 80.0));
        // A bird is on the widest map alone.
        let bird = Body { solid: false, ..body([50.0, 5.0, 0.0], [50.05, 5.05, 0.05]) };
        let (everything, large, _) = shaded(&[floor, ball, bird], sun, flat).unwrap();
        assert_eq!((everything.1.x, large), (50.05, (Vec2::NEG_ONE, Vec2::ONE)));
    }

    #[test]
    fn a_sun_s_maps_end_where_fog_hides_all() {
        let floor = body([-400.0, -0.1, -400.0], [400.0, 0.0, 400.0]);
        let mut bodies = vec![floor];
        bodies.extend((0..40).map(|k| Body { solid: false, ..body([k as f32 * 8.0 - 160.0, 0.0, -390.0], [k as f32 * 8.0 - 159.0, 3.0, 10.0]) }));
        let world = Mat4::from_translation(Vec3::new(0.0, 5.0, 0.0));
        let shot = Eye { world, view: world.inverse(), proj: perspective_reversed(0.7, 1.6, 0.1, f32::INFINITY), ortho: false, blur: None };
        let widest = |deepest: f32, all: bool| {
            let maps = sun(&Stage { bodies: &bodies, shot: &shot, all, deepest, size: 2048, filter: Filter::Soft }, 0, Vec3::new(0.3, 1.0, 0.2).normalize(), 0.0);
            maps.iter().map(|m| m.uniform.reach[3] * 2048.0).fold(0.0, f32::max)
        };
        let whole = widest(f32::INFINITY, false);
        assert!(widest(100.0, false) < 0.5 * whole);
        assert_eq!(widest(1e4, false), whole);
        // Something else may look there.
        assert_eq!(widest(100.0, true), widest(f32::INFINITY, true));
    }

    #[test]
    fn a_floor_hides_only_what_is_under_it() {
        let lights = [Vec3::new(0.0, 2.0, 0.0); 5];
        let floor = body([-4.0, 0.0, -4.0], [4.0, 0.0, 4.0]);
        assert!(screens(&[floor, body([-1.0, 0.0, -1.0], [1.0, 1.0, 1.0])], &floor, &lights).is_empty());
        // A ball that sinks a little through it: only where the rays to that go through.
        let points = screens(&[floor, body([-1.0, -0.1, -1.0], [1.0, 1.0, 1.0])], &floor, &lights);
        assert!(!points.is_empty() && points.iter().all(|p| p.y == 0.0 && p.x.abs() <= 1.0 && p.z.abs() <= 1.0));
        // What isn't flat counts whole.
        let ball = body([-1.0, 0.0, -1.0], [1.0, 1.0, 1.0]);
        assert_eq!(screens(&[floor, ball], &ball, &lights).len(), 8);
    }
}
