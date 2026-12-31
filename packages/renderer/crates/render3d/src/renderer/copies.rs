//! Scattered copies: sets of them that stay on the GPU while nothing about them changes, and which of them each view draws.
//!
//! The shader does the rest (`stood` in mesh/vertex.wgsl): it places each copy, lets some shrink away far off while those left
//! grow to cover as much, grows them, and bends them in the wind. What is left out here and there must agree.

use super::*;
use crate::scene::{CopySetDesc, CopiesDesc};
use sight::{Sides, Sight};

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
    /// Where each stands and how large it is, and the largest of each quarter of a cell, by size; nothing where nothing is drawn by clusters.
    stands: Vec<Vec4>,
    large: Vec<[f32; 4]>,
}

/// Copies as they stand in the world: the box their feet are in, and the largest one's longest axis at most.
#[derive(Clone, Copy)]
pub(super) struct Stood {
    pub(super) middle: Vec3,
    pub(super) half: Vec3,
    pub(super) size: f32,
}

impl Stood {
    /// How far the box is from `at`.
    pub(super) fn box_far(&self, at: Vec3) -> f32 {
        ((at - self.middle).abs() - self.half).max(Vec3::ZERO).length()
    }
}

fn quarter(count: u32) -> u32 {
    count.div_ceil(4).max(1)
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

/// How many pixels a metre is: `pixels_at` in mesh/vertex.wgsl.
#[derive(Clone, Copy)]
pub(super) struct Pixels {
    view_proj: Mat4,
    /// How many it is at a distance of one.
    near: f32,
    /// Where the eye is, and how much farther than deep a corner of its picture is; nothing where no eye is anywhere.
    eye: Option<(Vec3, f32)>,
}

impl Pixels {
    pub(super) fn new(view: Mat4, proj: Mat4, eye: Option<Vec3>, lines: f32) -> Pixels {
        let view_proj = proj * view;
        let near = view_proj.transpose().y_axis.truncate().length() * lines * 0.5;
        Pixels { view_proj, near, eye: eye.map(|at| (at, Vec3::new(proj.x_axis.x.recip(), proj.y_axis.y.recip(), 1.0).length())) }
    }

    pub(super) fn of(f: &FrameU, lines: f32) -> Pixels {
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

    pub(super) fn wind(&self) -> (f32, f32) {
        (self.desc.wind.strength, self.desc.height)
    }

    pub(super) fn base(&self) -> f32 {
        self.desc.base
    }

    /// Whether its mesh is the only one its copies are drawn with, so that clusters may stand for it at any distance.
    pub(super) fn alone(&self) -> bool {
        self.desc.error <= 0.0 && self.desc.simpler <= 0.0 && self.desc.blades <= 0.0
    }

    /// What of `runs`, which rise, is in each cell.
    pub(super) fn cells_of<'a>(&self, set: &'a GpuSet, runs: &'a [Run]) -> impl Iterator<Item = (usize, Run)> + 'a {
        runs.iter().flat_map(|r| {
            let from = set.cells.all.partition_point(|c| c.first + c.count <= r.first);
            set.cells.all[from..].iter().enumerate().map_while(move |(k, c)| {
                let (first, end) = (r.first.max(c.first), (r.first + r.count).min(c.first + c.count));
                (c.first < r.first + r.count).then_some((from + k, Run { first, count: end.saturating_sub(first) }))
            })
        })
    }

    pub(super) fn stood(&self, set: &GpuSet, cell: usize, pixels: &Pixels) -> Stood {
        self.stood_in(&set.cells.all[cell], 1.0, pixels)
    }

    /// How large `count` copies of a cell are at most, and how many are no larger, where the cell has them at a size of one.
    pub(super) fn sizes<'a>(&self, set: &'a GpuSet, cell: usize, count: u32) -> impl Iterator<Item = (f32, u32)> + 'a {
        let each = quarter(set.cells.all[cell].count);
        set.large[cell].iter().enumerate().map(move |(k, size)| (*size, count.saturating_sub(k as u32 * each).min(each)))
    }

    pub(super) fn stood_alone(&self, set: &GpuSet, copy: u32, pixels: &Pixels) -> Stood {
        let at = set.stands[copy as usize];
        self.stood_in(&Cell { first: copy, count: 1, middle: at.truncate(), half: Vec3::ZERO }, at.w, pixels)
    }

    fn stood_in(&self, c: &Cell, large: f32, pixels: &Pixels) -> Stood {
        let axes = Mat3::from_mat4(self.world);
        let long = [axes.x_axis, axes.y_axis, axes.z_axis].map(Vec3::length_squared);
        let square = axes.x_axis.dot(axes.y_axis).abs() + axes.y_axis.dot(axes.z_axis).abs() + axes.z_axis.dot(axes.x_axis).abs() <= 1e-4 * long[0].max(long[1]).max(long[2]);
        let longest = if square { long[0].max(long[1]).max(long[2]) } else { long.iter().sum() }.sqrt();
        // Larger or wider where they stand for others.
        let least = if self.desc.tall { LEAST[0] } else { LEAST[1].sqrt() };
        let fine = (self.desc.fine * self.scale * pixels.over(&self.world, c).1).clamp(least, 1.0);
        let half = axes.x_axis.abs() * c.half.x + axes.y_axis.abs() * c.half.y + axes.z_axis.abs() * c.half.z;
        Stood { middle: self.world.transform_point3(c.middle), half, size: large * longest / fine }
    }

    /// The copies `runs` are of, cell by cell: the box around them in the world, how many are drawn, and how large a square metre of
    /// their mesh is there.
    pub(super) fn covers<'a>(&'a self, set: &'a GpuSet, runs: &'a [Run]) -> impl Iterator<Item = ((Vec3, Vec3), u32, f32)> + 'a {
        let mean = self.desc.high / self.desc.height.max(1e-9) * self.scale * self.desc.grow;
        let drawn = |c: &Cell| runs.iter().map(|r| (r.first + r.count).min(c.first + c.count).saturating_sub(r.first.max(c.first))).sum();
        set.cells.all.iter().map(move |c| (boxed((c.middle - c.half, c.middle + c.half), &self.world), drawn(c), mean * mean))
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

    /// Which of `set` a view sees, of those this draw's mesh is the right one for: as many as are left by its pixels, which say how
    /// fine a mesh is needed too, but for a light's map.
    fn seen(&self, set: &Cells, sight: &Sight) -> Vec<Run> {
        let mut out: Vec<Run> = Vec::new();
        // In the set's own space.
        let sides = Sides::of(sight.view_proj * self.world, sight.map.is_some());
        let axes = Mat3::from_mat4(self.world);
        for c in &set.all {
            let (metre, least_metre) = sight.pixels.over(&self.world, c);
            // Those left far off are wider than their cell knows.
            let least = LEAST[if self.desc.tall { 0 } else { 1 }];
            let wider = self.desc.high * ((self.desc.fine * self.scale * least_metre).clamp(if self.desc.tall { least } else { least.sqrt() }, 1.0).recip() - 1.0);
            if sides.miss(c.middle, c.half + wider) {
                continue;
            }
            let half = axes.x_axis.abs() * c.half.x + axes.y_axis.abs() * c.half.y + axes.z_axis.abs() * c.half.z + wider * self.scale;
            if sight.shades_nothing(self.world.transform_point3(c.middle), half) {
                continue;
            }
            let finest = sight.map.as_ref().map_or(metre, |m| m.texels / sides.nearest(c.middle, c.half).max(1e-4));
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
            let picked = self.shared.cluster_pixels.is_some() && self.shared.clusters_for_all;
            let usage = if picked { wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::STORAGE } else { wgpu::BufferUsages::VERTEX };
            let buf = init_buffer(&self.device, &self.queue, "r3d-copies", bytemuck::cast_slice(&data), usage);
            let stands: Vec<Vec4> = data.chunks_exact(12).filter(|_| picked).map(|c| Vec4::new(c[0], c[1], c[2], c[3])).collect();
            let large = cells.iter().map(|c| {
                let mut sizes: Vec<f32> = stands.iter().skip(c.first as usize).take(c.count as usize).map(|s| s.w).collect();
                sizes.sort_by(|a, b| b.total_cmp(a));
                [0, 1, 2, 3].map(|k| sizes.get(k * quarter(c.count) as usize).copied().unwrap_or(0.0))
            }).collect();
            let cells: Vec<Cell> = cells.iter().map(|c| Cell { first: c.first, count: c.count, middle: (c.lo + c.hi) * 0.5, half: (c.hi - c.lo) * 0.5 }).collect();
            let ranks = data.chunks_exact(12).map(|c| c[11]).collect();
            if let Some(old) = self.sets.insert(id, GpuSet { buf, bounds, cells: Cells { all: cells, ranks }, stands, large }) {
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

    /// How many copies there are to draw: a set's, where it is of one.
    pub(super) fn copies_in(&self, draws: &Draws, field: Option<usize>, instances: u32) -> u32 {
        field.map_or(instances, |f| self.set_of(&draws.fields[f]).map_or(0, |s| s.cells.ranks.len() as u32))
    }

    pub(super) fn set_of(&self, field: &Field) -> Option<&GpuSet> {
        self.sets.get(&field.set)
    }

    /// Which of its copies each view draws, of `views` a frame has.
    pub(super) fn cull_field(&self, f: &mut Field, sights: &[Sight], views: usize) {
        let Some(GpuSet { cells, .. }) = self.sets.get(&f.set) else { return };
        f.runs = vec![Vec::new(); views];
        for s in sights {
            f.runs[s.of.index()] = f.seen(cells, s);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::WindDesc;
    use sight::{Map, Shines};

    fn field(error: f32, simpler: f32) -> Field {
        let desc = CopiesDesc { set: 1, error, simpler, base: 0.0, height: 0.1, high: 0.1, fine: 0.01, tall: true, blades: 0.0, grow: 1.0, wind: WindDesc { way: 0.0, strength: 0.0, speed: 1.0, gust: 1.0, time: 0.0 } };
        Field::new(&desc, Mat4::IDENTITY)
    }

    fn seen(f: &Field, set: &Cells, view_proj: Mat4, pixels: &Pixels, map: Option<Map>) -> Vec<Run> {
        f.seen(set, &Sight::new(View::Picture, view_proj, *pixels, map))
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
        let drawn = |f: &Field| seen(f, &set, view, &pixels(Mat4::IDENTITY), None);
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
        assert!(seen(&field(0.0, 0.0), &set, turned, &pixels(Mat4::from_rotation_y(std::f32::consts::PI)), None).is_empty());
        let aside = Mat4::from_translation(Vec3::X * 500.0);
        assert!(seen(&field(0.0, 0.0), &set, view * aside, &pixels(aside), None).is_empty());
    }

    /// However fine a shadow map is, what is left in it is what the picture shows.
    #[test]
    fn a_light_sees_the_copies_the_picture_shows() {
        let set = row();
        let proj = perspective_reversed(0.6, 1.0, 0.01, f32::INFINITY);
        let picture = Pixels::new(Mat4::IDENTITY, proj, Some(Vec3::ZERO), 1080.0);
        let sun = Mat4::orthographic_rh(-100.0, 100.0, -100.0, 100.0, 0.0, 200.0) * Mat4::look_at_rh(Vec3::new(0.0, 100.0, -50.0), Vec3::new(0.0, 0.0, -50.0), Vec3::Z);
        let views = [Sides::of(proj, false)];
        let shines = |light: Mat4| Shines::Along(light.transpose().z_axis.truncate().normalize());
        let map = |size: u32| Map::new(sun, size, &views, -1.0, shines(sun));
        let whole = field(0.0, 0.0);
        assert_eq!(seen(&whole, &set, sun, &picture, Some(map(4096))), seen(&whole, &set, proj, &picture, None));
        // As many of them whichever mesh its texels ask for.
        let left = |f: Field, texels: u32| seen(&f, &set, sun, &picture, Some(map(texels))).iter().map(|r| r.count).sum::<u32>();
        for texels in [256, 65536] {
            assert_eq!(left(field(0.0, 0.01), texels) + left(field(0.01, 0.0), texels), left(field(0.0, 0.0), texels));
        }
        assert!(left(field(0.01, 0.0), 256) > 0 && left(field(0.01, 0.0), 65536) == 0);
        // Behind the eye none can be seen to have one, unless the sun is lower behind them.
        let back = Mat4::from_rotation_y(std::f32::consts::PI);
        let behind = Pixels::new(back, proj, Some(Vec3::ZERO), 1080.0);
        let views = [Sides::of(proj * back, false)];
        let left = |sun: Mat4, lowest: f32| seen(&whole, &set, sun, &behind, Some(Map::new(sun, 4096, &views, lowest, shines(sun)))).iter().map(|r| r.count).sum::<u32>();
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
            let views = [Sides::of(proj * eye, false)];
            let map = Mat4::perspective_rh(3.0, 1.0, 0.1, 400.0) * Mat4::look_at_rh(lamp, lamp - Vec3::Y, Vec3::Z);
            let shines = if panel { Shines::Around } else { Shines::From(lamp, 0.01) };
            seen(&field(0.0, 0.0), &set, map, &picture, Some(Map::new(map, 1024, &views, -1.0, shines))).iter().map(|r| r.count).sum::<u32>()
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
}
