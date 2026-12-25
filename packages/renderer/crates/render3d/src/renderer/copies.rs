//! Scattered copies: sets of them that stay on the GPU while nothing about them changes, and which of them each view draws.
//!
//! The shader does the rest (`stood` in mesh/vertex.wgsl): it places each copy, lets some shrink away far off while those left
//! grow to cover as much, grows them, and bends them in the wind. What is left out here and there must agree.

use super::*;
use crate::scene::{CopySetDesc, CopiesDesc};

/// A copy is this many bytes: position and size, a quaternion, a linear colour and its rank.
pub(super) const COPY_SIZE: u64 = 48;
/// How many pixels a simpler mesh may be off.
const OFF: f32 = 0.6;
/// The least share of what tall and what round things keep far off (`LEAST_*` in mesh/vertex.wgsl).
const LEAST: [f32; 2] = [1.0 / 16.0, 1.0 / 64.0];
/// Over how much more than their share copies shrink away.
const BAND: f32 = 1.25;

pub(super) struct GpuSet {
    pub(super) buf: wgpu::Buffer,
    /// The box around its copies as they stand; the cells' are larger, and only for telling what a view sees.
    bounds: (Vec3, Vec3),
    cells: Cells,
}

struct Cells {
    all: Vec<Cell>,
    /// The copies' ranks, from 0 to 1, rising within each cell.
    ranks: Vec<f32>,
}

/// Copies that stand together, by rank.
#[derive(Clone, Copy, Debug)]
struct Cell {
    first: u32,
    count: u32,
    middle: Vec3,
    half: Vec3,
}

/// Copies one after another that a view draws.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Run {
    pub(super) first: u32,
    pub(super) count: u32,
}

/// Which view a pass draws copies for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum View {
    Picture,
    Wide,
    Mirror,
    /// A shadow map, by place.
    Shadow(usize),
}

impl View {
    fn index(self) -> usize {
        match self {
            View::Picture => 0,
            View::Wide => 1,
            View::Mirror => 2,
            View::Shadow(k) => 3 + k,
        }
    }
}

/// How many pixels a metre is: `pixels_at` in mesh/vertex.wgsl.
struct Pixels {
    view_proj: Mat4,
    /// How many it is at a distance of one.
    near: f32,
    /// Where the eye is, and how much farther than deep a corner of its picture is; nothing where no eye is anywhere.
    eye: Option<(Vec3, f32)>,
}

impl Pixels {
    fn new(view: Mat4, proj: Mat4, eye: Option<Vec3>, lines: f32) -> Pixels {
        let view_proj = proj * view;
        let near = view_proj.transpose().y_axis.truncate().length() * lines * 0.5;
        Pixels { view_proj, near, eye: eye.map(|at| (at, Vec3::new(proj.x_axis.x.recip(), proj.y_axis.y.recip(), 1.0).length())) }
    }

    fn of(f: &FrameU, lines: f32) -> Pixels {
        let [x, y, z, ortho] = f.camera;
        Pixels::new(Mat4::from_cols_array_2d(&f.view), Mat4::from_cols_array_2d(&f.proj), (ortho < 0.5).then_some(Vec3::new(x, y, z)), lines)
    }

    /// At most, and at least, over a cell of a set that `world` places.
    fn over(&self, world: &Mat4, c: &Cell) -> (f32, f32) {
        let w = (self.view_proj * *world).transpose().w_axis;
        let (at, by) = (w.dot(c.middle.extend(1.0)), w.truncate().abs().dot(c.half));
        let (mut from, mut to) = (at - by, at + by);
        if let Some((eye, corner)) = self.eye {
            let axes = Mat3::from_mat4(*world);
            let round = (axes.x_axis.abs() * c.half.x + axes.y_axis.abs() * c.half.y + axes.z_axis.abs() * c.half.z).length();
            let far = world.transform_point3(c.middle).distance(eye);
            (from, to) = (from.max((far - round) / corner), to.max((far + round) / corner));
        }
        (self.near / from.max(1e-4), self.near / to.max(1e-4))
    }
}

/// A light's map, and what of the shadows in it can be seen.
struct Map<'a> {
    /// How many texels it is across.
    size: u32,
    /// All that the frame is seen through.
    views: &'a [Mat4],
    /// Nothing is lower, for a shadow to fall on.
    lowest: f32,
    shines: Shines,
}

/// Which way a light's shadows fall.
#[derive(Clone, Copy)]
enum Shines {
    /// Alike everywhere, a sun's.
    Along(Vec3),
    /// Away from a lamp there. Its shadows blur by at most this much of how far off they fall.
    From(Vec3, f32),
    /// From all over a panel: what its map holds says too little of where they fall.
    Around,
}

impl Shines {
    fn of(map: &shadows::Layer) -> Shines {
        let rows = map.view_proj.transpose();
        if map.panel {
            return Shines::Around;
        }
        if rows.w_axis.truncate() == Vec3::ZERO {
            return Shines::Along(rows.z_axis.truncate().normalize_or_zero());
        }
        // Where all lines through its map meet.
        let at = map.view_proj.inverse().z_axis;
        Shines::From(at.truncate() / at.w, (map.uniform.reach[2] + 32.0) * map.uniform.reach[3])
    }
}

impl Map<'_> {
    /// Whether no view sees a shadow of any copy in `c`, each up to `more` wider than its cell knows: a lawn is mostly beside
    /// and behind the eye.
    fn shades_nothing(&self, light: Mat4, world: &Mat4, c: &Cell, more: f32) -> bool {
        let rows = light.transpose();
        let at = world.transform_point3(c.middle);
        let axes = Mat3::from_mat4(*world);
        let half = axes.x_axis.abs() * c.half.x + axes.y_axis.abs() * c.half.y + axes.z_axis.abs() * c.half.z + more;
        // Which way its shadows fall, in a cone about `way`.
        let (way, off, cone) = match self.shines {
            Shines::Along(way) => (way, 0.0, (1.0, 0.0)),
            Shines::From(lamp, _) => {
                let (way, off) = ((at - lamp).normalize_or_zero(), at.distance(lamp));
                let wide = half.length() / off;
                // The lamp is among them.
                if !(wide < 0.9) {
                    return false;
                }
                (way, off, ((1.0 - wide * wide).sqrt(), wide))
            }
            Shines::Around => return false,
        };
        // The most of the way along `n` that any of them goes.
        let along = |n: Vec3| {
            let (long, cos) = (n.length(), n.dot(way));
            if cos >= long * cone.0 { long } else { cos * cone.0 + (long * long - cos * cos).max(0.0).sqrt() * cone.1 }
        };
        // As far as its map goes, or as the lowest thing it can fall on.
        let end = rows.w_axis - rows.z_axis;
        let leaves = -along(end.truncate());
        let to_end = if leaves > 0.0 { (end.dot(at.extend(1.0)) + end.truncate().abs().dot(half)) / leaves } else { f32::INFINITY };
        let down = -along(Vec3::Y);
        let to_ground = if down > 1e-3 { (at.y + half.y - self.lowest) / down } else { f32::INFINITY };
        let falls = to_end.min(to_ground).max(0.0);
        let blur = match self.shines {
            Shines::From(_, share) => (off + half.length() + falls) * share,
            // It blurs by no more than it falls, and a filter's few texels.
            _ => falls + 32.0 / (rows.y_axis.truncate().length() * self.size as f32).max(1e-9),
        };
        if !falls.is_finite() {
            return false;
        }
        self.views.iter().all(|v| {
            let r = v.transpose();
            [r.w_axis, r.w_axis + r.x_axis, r.w_axis - r.x_axis, r.w_axis + r.y_axis, r.w_axis - r.y_axis].iter().any(|p| {
                let n = p.truncate();
                p.dot(at.extend(1.0)) + n.abs().dot(half) + along(n).max(0.0) * falls + n.length() * blur < 0.0
            })
        })
    }
}

/// One draw's copies.
pub(super) struct Field {
    set: u32,
    world: Mat4,
    desc: CopiesDesc,
    /// The copies' sizes in the world are this much of what they are in their set.
    scale: f32,
    runs: Vec<Vec<Run>>,
}

impl Field {
    pub(super) fn new(desc: &CopiesDesc, world: Mat4) -> Field {
        Field { set: desc.set, world, desc: desc.clone(), scale: Mat3::from_mat4(world).determinant().abs().cbrt(), runs: Vec::new() }
    }

    pub(super) fn runs(&self, view: View) -> &[Run] {
        self.runs.get(view.index()).map_or(&[], |r| r)
    }

    /// What the shader has to know of them (`DrawU::copies`).
    pub(super) fn uniform(&self) -> [[f32; 4]; 6] {
        let d = &self.desc;
        let rows = self.world.transpose();
        let turns = |x: f64| (x.rem_euclid(1.0)) as f32;
        let w = &d.wind;
        [
            rows.x_axis.to_array(),
            rows.y_axis.to_array(),
            rows.z_axis.to_array(),
            [d.base, d.height, d.grow, if d.tall { 1.0 + d.blades } else { 0.0 }],
            [d.fine * self.scale, d.high * self.scale, w.time, 0.0],
            // Folded, or a long clip's last gusts would come in steps.
            [w.way.to_radians(), w.strength, turns(w.time as f64 * w.speed as f64 / w.gust.max(1e-3) as f64), w.gust.max(1e-3)],
        ]
    }

    /// How much of them is left where a metre is `lines` pixels high: `kept` in mesh/vertex.wgsl.
    fn kept(&self, metre: f32) -> f32 {
        let fine = (self.desc.fine * self.scale * metre).min(1.0);
        let share = if self.desc.tall { fine.max(LEAST[0]) } else { (fine * fine).max(LEAST[1]) };
        share * (self.desc.high * self.scale * metre * 16.0 - 1.0).clamp(0.0, 1.0)
    }

    /// Which of `set` can be seen through `view_proj`, of those this draw's mesh is the right one for: as many as are left by
    /// `pixels`, which say how fine a mesh is needed too, but for a light's map.
    fn seen(&self, set: &Cells, view_proj: Mat4, pixels: &Pixels, map: Option<&Map>) -> Vec<Run> {
        let mut out: Vec<Run> = Vec::new();
        let r = (view_proj * self.world).transpose();
        // What of a view's sides a cell must be inside, as planes in the set's own space.
        let sides = [r.w_axis + r.x_axis, r.w_axis - r.x_axis, r.w_axis + r.y_axis, r.w_axis - r.y_axis];
        let texel = map.map(|m| view_proj.transpose().y_axis.truncate().length() * m.size as f32 * 0.5);
        for c in &set.all {
            let reach = |p: &Vec4| (p.dot(c.middle.extend(1.0)), p.truncate().abs().dot(c.half));
            let (w, by) = reach(&r.w_axis);
            // Behind it, or farther from a light than anything its map is for.
            if w + by <= 0.0 || map.is_some() && { let (z, dz) = reach(&(r.w_axis - r.z_axis)); z + dz < 0.0 } {
                continue;
            }
            let (metre, least_metre) = pixels.over(&self.world, c);
            // Those left far off are wider than their cell knows.
            let least = LEAST[if self.desc.tall { 0 } else { 1 }];
            let wider = self.desc.high * ((self.desc.fine * self.scale * least_metre).clamp(if self.desc.tall { least } else { least.sqrt() }, 1.0).recip() - 1.0);
            if sides.iter().any(|p| { let (at, by) = reach(p); at + by + p.truncate().length() * wider < 0.0 }) {
                continue;
            }
            let finest = texel.map_or(metre, |t| t / (w - by).max(1e-4));
            if map.is_some_and(|m| m.shades_nothing(view_proj, &self.world, c, wider * self.scale)) {
                continue;
            }
            let off = |error: f32| error * self.scale * finest;
            if self.desc.error > 0.0 && off(self.desc.error) >= OFF || self.desc.simpler > 0.0 && off(self.desc.simpler) < OFF {
                continue;
            }
            let kept = self.kept(metre);
            let count = if kept >= 1.0 { c.count } else {
                set.ranks[c.first as usize..(c.first + c.count) as usize].partition_point(|r| *r < kept * BAND) as u32
            };
            if count == 0 {
                continue;
            }
            match out.last_mut() {
                Some(run) if run.first + run.count == c.first => run.count += count,
                _ => out.push(Run { first: c.first, count }),
            }
        }
        out
    }
}

impl Renderer3D {
    /// What the sets of copies take.
    pub fn copy_bytes(&self) -> u64 {
        self.sets.values().map(|s| s.buf.size()).sum()
    }

    /// Takes in what copies `scene` brings, and lets go of those it no longer draws.
    pub(super) fn take_sets(&mut self, scene: &mut Scene) {
        for (id, set) in scene.copy_sets.drain(..) {
            let CopySetDesc { data, cells, bounds } = set;
            let buf = init_buffer(&self.device, &self.queue, "r3d-copies", bytemuck::cast_slice(&data), wgpu::BufferUsages::VERTEX);
            let cells: Vec<Cell> = cells.iter().map(|c| Cell { first: c.first, count: c.count, middle: (c.lo + c.hi) * 0.5, half: (c.hi - c.lo) * 0.5 }).collect();
            let ranks = data.chunks_exact(12).map(|c| c[11]).collect();
            if let Some(old) = self.sets.insert(id, GpuSet { buf, bounds, cells: Cells { all: cells, ranks } }) {
                old.buf.destroy();
            }
        }
        let live = &scene.copy_refs;
        self.sets.retain(|id, set| {
            let kept = live.contains(id);
            if !kept {
                set.buf.destroy();
            }
            kept
        });
    }

    /// The box around the copies `d` draws, in their own space: as far aside as the wind bends them, and no lower.
    pub(super) fn copies_box(&self, d: &CopiesDesc, world: &Mat4) -> Option<(Vec3, Vec3)> {
        let (lo, hi) = self.sets.get(&d.set)?.bounds;
        let up = Mat3::from_mat4(*world).transpose().y_axis.normalize_or_zero();
        let aside = (Vec3::ONE - up * up).max(Vec3::ZERO).map(f32::sqrt) * (d.wind.strength * d.high);
        (lo.cmple(hi).all()).then_some((lo - aside, hi + aside))
    }

    pub(super) fn set_of(&self, field: &Field) -> Option<&GpuSet> {
        self.sets.get(&field.set)
    }

    /// Which copies each of the frame's views draws.
    pub(super) fn cull(&self, draws: &mut Draws, eye: &Eye, wide: Option<&FrameU>, mirror: Option<&FrameU>, maps: &[shadows::Layer], size: u32, lowest: f32, height: u32) {
        let mut fields = std::mem::take(&mut draws.fields);
        let of = |f: &FrameU| Mat4::from_cols_array_2d(&f.proj) * Mat4::from_cols_array_2d(&f.view);
        let lines = height as f32;
        let picture = Pixels::new(eye.view, eye.proj, (!eye.ortho).then(|| eye.position()), lines);
        // As the picture counts pixels, not as the wide view does: it draws the same copies.
        let wide = wide.map(|w| (of(w), Pixels::of(w, lines / w.wide[3])));
        let mirror = mirror.map(|m| (of(m), Pixels::of(m, lines)));
        let views: Vec<Mat4> = [Some(picture.view_proj), wide.as_ref().map(|w| w.0), mirror.as_ref().map(|m| m.0)].into_iter().flatten().collect();
        for f in &mut fields {
            let Some(GpuSet { cells: set, .. }) = self.sets.get(&f.set) else { continue };
            f.runs = vec![Vec::new(); 3 + maps.len()];
            f.runs[0] = f.seen(set, picture.view_proj, &picture, None);
            if let Some((view, pixels)) = &wide {
                f.runs[1] = f.seen(set, *view, pixels, None);
            }
            if let Some((view, pixels)) = &mirror {
                f.runs[2] = f.seen(set, *view, pixels, None);
            }
            for (k, map) in maps.iter().enumerate() {
                // What the picture shows casts its shadow, and nothing else does.
                f.runs[3 + k] = f.seen(set, map.view_proj, &picture, Some(&Map { size: size >> map.halved as u32, views: &views, lowest, shines: Shines::of(map) }));
            }
        }
        draws.fields = fields;
    }

    /// Draws `range` of `g` once for every copy `view` sees.
    pub(super) fn draw_copies(&self, pass: &mut wgpu::RenderPass, field: &Field, g: &GpuGeom, range: (u32, u32), view: View) {
        pass.set_index_buffer(g.ibuf.slice(..), wgpu::IndexFormat::Uint32);
        for run in field.runs(view) {
            pass.draw_indexed(range.0..range.0 + range.1, 0, run.first..run.first + run.count);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::WindDesc;

    fn field(error: f32, simpler: f32) -> Field {
        let desc = CopiesDesc { set: 1, error, simpler, base: 0.0, height: 0.1, high: 0.1, fine: 0.01, tall: true, blades: 0.0, grow: 1.0, wind: WindDesc { way: 0.0, strength: 0.0, speed: 1.0, gust: 1.0, time: 0.0 } };
        Field::new(&desc, Mat4::IDENTITY)
    }

    /// Ten cells of ten along -z, from one metre off to ninety-one.
    fn row() -> Cells {
        let all = (0..10).map(|k| Cell { first: k * 10, count: 10, middle: Vec3::new(0.0, 0.0, -1.0 - 10.0 * k as f32), half: Vec3::splat(0.1) }).collect();
        let ranks = (0..100).map(|i| (i % 10) as f32 / 10.0).collect();
        Cells { all, ranks }
    }

    #[test]
    fn far_copies_are_fewer_and_each_cell_has_one_mesh() {
        let set = row();
        let view = perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY);
        let pixels = |view: Mat4| Pixels::new(view, perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY), Some(view.inverse().w_axis.truncate()), 1080.0);
        let drawn = |f: &Field| f.seen(&set, view, &pixels(Mat4::IDENTITY), None);
        let all: Vec<Run> = drawn(&field(0.0, 0.0));
        // Whole near by, thinner on, and never more than there are.
        assert!(all[0].count >= 10, "{all:?}");
        let counts: Vec<u32> = all.iter().map(|r| r.count).collect();
        assert!(counts.last().unwrap() < &10 && counts.iter().sum::<u32>() < 100, "{counts:?}");
        let (near, far) = (drawn(&field(0.0, 0.01)), drawn(&field(0.01, 0.0)));
        let cells = |runs: &[Run]| (0..100u32).step_by(10).filter(|c| runs.iter().any(|r| r.first <= *c && *c < r.first + r.count)).collect::<Vec<_>>();
        let (near, far) = (cells(&near), cells(&far));
        assert_eq!(near.len() + far.len(), 10);
        assert!(near.iter().all(|c| !far.contains(c)));
        // Nothing behind, and nothing beside.
        let turned = view * Mat4::from_rotation_y(std::f32::consts::PI);
        assert!(field(0.0, 0.0).seen(&set, turned, &pixels(Mat4::from_rotation_y(std::f32::consts::PI)), None).is_empty());
        let aside = Mat4::from_translation(Vec3::X * 500.0);
        assert!(field(0.0, 0.0).seen(&set, view * aside, &pixels(aside), None).is_empty());
    }

    /// However fine a shadow map is, what is left in it is what the picture shows.
    #[test]
    fn a_light_sees_the_copies_the_picture_shows() {
        let set = row();
        let proj = perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY);
        let picture = Pixels::new(Mat4::IDENTITY, proj, Some(Vec3::ZERO), 1080.0);
        let sun = Mat4::orthographic_rh(-100.0, 100.0, -100.0, 100.0, 0.0, 200.0) * Mat4::look_at_rh(Vec3::new(0.0, 100.0, -50.0), Vec3::new(0.0, 0.0, -50.0), Vec3::Z);
        let views = [proj];
        let shines = |light: Mat4| Shines::Along(light.transpose().z_axis.truncate().normalize());
        let map = |size: u32| Map { size, views: &views, lowest: -1.0, shines: shines(sun) };
        let whole = field(0.0, 0.0);
        assert_eq!(whole.seen(&set, sun, &picture, Some(&map(4096))), whole.seen(&set, proj, &picture, None));
        // As many of them whichever mesh its texels ask for.
        let left = |f: Field, texels: u32| f.seen(&set, sun, &picture, Some(&map(texels))).iter().map(|r| r.count).sum::<u32>();
        for texels in [256, 65536] {
            assert_eq!(left(field(0.0, 0.01), texels) + left(field(0.01, 0.0), texels), left(field(0.0, 0.0), texels));
        }
        assert!(left(field(0.01, 0.0), 256) > 0 && left(field(0.01, 0.0), 65536) == 0);
        // Behind the eye none can be seen to have one, unless the sun is lower behind them.
        let back = Mat4::from_rotation_y(std::f32::consts::PI);
        let behind = Pixels::new(back, proj, Some(Vec3::ZERO), 1080.0);
        let views = [proj * back];
        let left = |sun: Mat4, lowest: f32| whole.seen(&set, sun, &behind, Some(&Map { size: 4096, views: &views, lowest, shines: shines(sun) })).iter().map(|r| r.count).sum::<u32>();
        assert!(left(sun, -1.0) <= 10);
        let low = Mat4::orthographic_rh(-100.0, 100.0, -100.0, 100.0, 0.0, 400.0) * Mat4::look_at_rh(Vec3::new(0.0, 20.0, -200.0), Vec3::ZERO, Vec3::Y);
        assert!(left(low, -1.0) > 10 && left(low, -1.0) < left(low, -10.0));
    }

    /// Of a row before the eye and the same behind it.
    #[test]
    fn a_lamp_leaves_out_copies_whose_shadow_nobody_sees() {
        let set = row();
        let proj = perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY);
        let left = |lamp: Vec3, turned: bool, panel: bool| {
            let eye = Mat4::from_rotation_y(if turned { std::f32::consts::PI } else { 0.0 });
            let picture = Pixels::new(eye, proj, Some(Vec3::ZERO), 1080.0);
            let views = [proj * eye];
            let map = Mat4::perspective_rh(3.0, 1.0, 0.1, 400.0) * Mat4::look_at_rh(lamp, lamp - Vec3::Y, Vec3::Z);
            let shines = if panel { Shines::Around } else { Shines::From(lamp, 0.01) };
            field(0.0, 0.0).seen(&set, map, &picture, Some(&Map { size: 1024, views: &views, lowest: -1.0, shines })).iter().map(|r| r.count).sum::<u32>()
        };
        let over = Vec3::new(0.0, 10.0, -50.0);
        assert_eq!(left(over, false, false), left(over, false, true));
        // Only the nearest, a metre behind the eye, has a shadow long enough to come before it.
        let seen = (left(over, true, false), left(over, true, true));
        assert!(seen.0 <= 10 && seen.1 > 10, "{seen:?}");
        // Low behind them, it throws their shadows past the eye.
        let low = Vec3::new(0.0, 0.3, -100.0);
        assert!(left(low, true, false) > 0);
    }

    #[test]
    fn a_lamp_is_where_the_lines_through_its_map_meet() {
        let lamp = Vec3::new(3.0, 4.0, -5.0);
        let view_proj = Mat4::perspective_rh(1.0, 1.0, 0.1, 40.0) * Mat4::look_at_rh(lamp, Vec3::ZERO, Vec3::Y);
        let uniform = ShadowLayerU { reach: [0.0, 0.0, 28.0, 0.001], ..Zeroable::zeroed() };
        let Shines::From(at, share) = Shines::of(&shadows::Layer { view_proj, uniform, light: 0, panel: false, halved: false }) else { panic!() };
        assert!(at.distance(lamp) < 1e-3 && (share - 0.06).abs() < 1e-6);
    }
}
