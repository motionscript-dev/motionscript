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
/// How much of the picture, by what is nearest in it, says how near it begins: something small that comes close by the
/// camera hardly counts.
const FRONT: f32 = 0.05;
/// How far a lamp's blur may reach, of its map's width.
const LAMP_REACH: f32 = 0.06;
/// The widest cone one map holds, as half an angle; a wider one takes the maps of a lamp that shines all round.
const WIDEST_CONE: f32 = 60.0;

/// Something drawn, as shadows see it: the box it is inside.
#[derive(Clone, Copy, Debug)]
pub(super) struct Body {
    pub(super) lo: Vec3,
    pub(super) hi: Vec3,
    pub(super) casts: bool,
    pub(super) receives: bool,
    /// The lights it casts none for, as bits: lamps inside it that it lets through.
    pub(super) spares: u32,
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
pub(super) struct Stage<'a> {
    pub(super) bodies: &'a [Body],
    /// The shot's camera, without a sample's lens or jitter.
    pub(super) shot: &'a Eye,
    /// Something shows what the shot's camera doesn't see: a mirror, or a host's own view.
    pub(super) all: bool,
    pub(super) size: u32,
    pub(super) filter: Filter,
}

pub(super) struct Layer {
    pub(super) view_proj: Mat4,
    pub(super) uniform: ShadowLayerU,
    /// Whose it is, by place among the scene's lights.
    pub(super) light: usize,
}

impl Layer {
    /// How many of its reductions the shader reads: up to where one holds as far as anything blurs.
    pub(super) fn reductions(&self) -> usize {
        (self.uniform.reach[2] + 2.0).log2().ceil().max(2.0) as usize
    }

    /// Whether nothing between `lo` and `hi` can be in the map. Nearer to the light than the map begins still casts.
    pub(super) fn misses(&self, (lo, hi): (Vec3, Vec3)) -> bool {
        let clip = corners(lo, hi).map(|c| self.view_proj * c.extend(1.0));
        let all = |out: &dyn Fn(Vec4) -> bool| clip.iter().all(|c| out(*c));
        all(&|c| c.x > c.w) || all(&|c| c.x < -c.w) || all(&|c| c.y > c.w) || all(&|c| c.y < -c.w) || all(&|c| c.z > c.w)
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
    for side in SIDES {
        let mut face = side.map(|i| solid[i]).to_vec();
        for plane in planes {
            let from = std::mem::take(&mut face);
            for (i, &a) in from.iter().enumerate() {
                let b = from[(i + 1) % from.len()];
                let (da, db) = (plane.dot(a.extend(1.0)), plane.dot(b.extend(1.0)));
                if da >= 0.0 {
                    face.push(a);
                }
                if (da >= 0.0) != (db >= 0.0) {
                    face.push(a.lerp(b, da / (da - db)));
                }
            }
        }
        out.extend(face);
    }
}

/// What a camera sees, as far as anything reaches.
struct Frustum<'a> {
    eye: &'a Eye,
    near: f32,
}

impl Frustum<'_> {
    fn new(eye: &Eye) -> Frustum<'_> {
        // Reversed depth: `near` is where it is 1.
        let near = if eye.ortho { (eye.proj.w_axis.z - 1.0) / eye.proj.z_axis.z } else { eye.proj.w_axis.z / (1.0 + eye.proj.z_axis.z) };
        Frustum { eye, near: if near.is_finite() { near.abs() } else { 0.0 } }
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
        let mut out = Vec::new();
        let deepest = corners(lo, hi).iter().map(|c| self.depth(*c)).fold(f32::NEG_INFINITY, f32::max);
        let to = to.min(deepest);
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
    let frustum = Frustum::new(stage.shot);
    let whole = flat(&corners(ground.0, ground.1)).unwrap();
    let shown = flat(&frustum.seen(ground, f32::INFINITY));
    let Some(widest) = (if stage.all { Some(whole) } else { shown }) else { return Vec::new() };

    let casters: Vec<(Vec3, Vec3)> = stage.bodies.iter().filter(|b| b.casts).map(|b| around(corners(b.lo, b.hi).map(|c| axes * c)).unwrap()).collect();
    // The farthest any shadow falls, which with the light's width is the widest it can blur.
    let falls = stage
        .bodies
        .iter()
        .zip_casters(&casters)
        .filter(|(_, (lo, hi))| overlap((lo.truncate(), hi.truncate()), widest))
        .flat_map(|(b, _)| corners(b.lo, b.hi))
        .map(|p| {
            let out = |p: f32, way: f32, lo: f32, hi: f32| if way.abs() < 1e-6 { f32::INFINITY } else { (if way > 0.0 { hi - p } else { lo - p }) / way };
            let d = -to_light;
            out(p.x, d.x, ground.0.x, ground.1.x).min(out(p.y, d.y, ground.0.y, ground.1.y)).min(out(p.z, d.z, ground.0.z, ground.1.z)).max(0.0)
        })
        .fold(0.0, f32::max);
    let blur = falls * spread.tan();
    let side = |(lo, hi): (Vec2, Vec2)| (hi - lo).max_element() + 2.0 * blur;
    let layer = |rect: (Vec2, Vec2), share: f32| sun_layer(stage, light, axes, ground, &casters, rect, blur, spread, share);

    let mut layers = Vec::new();
    if let Some(shown) = shown {
        let nearest = frustum.front(stage.bodies.iter().filter(|b| b.receives).map(|b| (b.lo, b.hi))).max(frustum.near);
        let deepest = corners(ground.0, ground.1).iter().map(|c| frustum.depth(*c)).fold(0.0, f32::max);
        layers.push(layer(shown, 1.0));
        let mut width = side(shown);
        let coarse = |width: f32| width / stage.size as f32 / frustum.pixel(nearest);
        let step = (COARSE[0] / coarse(width)).powf(1.0 / (MAX_CASCADES - 1) as f32).clamp(STEP[0], STEP[1]);
        while layers.len() < MAX_CASCADES && nearest.is_finite() {
            let share = ((coarse(width) - COARSE[0]) / (COARSE[1] - COARSE[0])).clamp(0.0, 1.0);
            let wanted = width * step;
            let upto = |to: f32| flat(&frustum.seen(ground, to));
            // As deep as leaves it that wide.
            let (mut lo, mut hi) = (nearest, deepest);
            if share <= 0.0 || upto(nearest * 1.05).is_none_or(|r| side(r) > wanted) {
                break;
            }
            for _ in 0..18 {
                let mid = (lo.max(1e-9) * hi).sqrt();
                if upto(mid).is_none_or(|r| side(r) <= wanted) { lo = mid } else { hi = mid }
            }
            let Some(rect) = upto(lo.max(nearest * 1.05)) else { break };
            layers.push(layer(rect, share * share * (3.0 - 2.0 * share)));
            width = wanted;
        }
        layers.reverse();
    }
    if stage.all && shown.is_none_or(|s| side(s) < side(whole)) {
        layers.push(layer(whole, 1.0));
    }
    layers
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
fn sun_layer(stage: &Stage, light: usize, axes: Mat3, ground: (Vec3, Vec3), casters: &[(Vec3, Vec3)], rect: (Vec2, Vec2), blur: f32, spread: f32, share: f32) -> Layer {
    let size = stage.size as f32;
    // Room for the blur, and for the sharpest filter at its edge.
    let raw = ((rect.1 - rect.0).max_element() + 2.0 * blur).max(1e-6) * (1.0 + 8.0 / size);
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
    let size = stage.size as f32;
    let far_of = |b: &Body| corners(b.lo, b.hi).iter().map(|c| c.distance(position)).fold(0.0, f32::max);
    let far = stage.bodies.iter().filter(|b| b.receives).map(far_of).fold(0.0, f32::max) * 1.01;
    let far = if cutoff > 0.0 { far.min(cutoff) } else { far };
    if !(far > 0.0) {
        return Vec::new();
    }
    // Seen from the lamp, depth is along its axis: up to √3 less than the distance. What has the lamp in its box may begin
    // anywhere in there.
    let near_of = |b: &Body| (position.clamp(b.lo, b.hi).distance(position) * 0.55).max(if holds(b, position) { (b.hi - b.lo).max_element() * 1e-3 } else { 0.0 });
    // However far the light goes: depth is as fine near by, and only what is far off is told apart less well.
    let near = stage.bodies.iter().filter(|b| b.casts && b.spares & (1 << light) == 0).map(near_of).fold(far, f32::min).clamp(far * 1e-6, far * 0.5);
    // Wide enough that a blur at the edge of what it lights stays on it.
    let (tan, ways) = match cone {
        Some((back, angle)) if !all_round(angle) => {
            let up = if back.y.abs() > 0.99 { Vec3::Z } else { Vec3::Y };
            (angle.max(0.01).tan() / (1.0 - 2.0 * LAMP_REACH), vec![(-back, up)])
        }
        _ => (1.0 / (1.0 - 2.0 * 1.74 * LAMP_REACH), CUBE_FACES.to_vec()),
    };
    let proj = Mat4::perspective_rh(2.0 * tan.atan(), 1.0, near, far);
    let per_way = far * near / (far - near);
    ways.into_iter()
        .map(|(way, up)| {
            let view_proj = proj * Mat4::look_to_rh(position, way, up);
            let texel = 2.0 * tan / size;
            Layer {
                view_proj,
                uniform: ShadowLayerU {
                    matrix: mat(to_texels(size) * view_proj),
                    reach: [radius / (per_way * texel), 2.0, size * LAMP_REACH, texel],
                    blend: [size, size, 1.0, texel * per_way],
                },
                light,
            }
        })
        .collect()
}
