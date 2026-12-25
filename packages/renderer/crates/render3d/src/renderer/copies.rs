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

    /// What the shader has to know of them (`DrawU::copies`). `lines`: how many a shadow map has.
    pub(super) fn uniform(&self, lines: u32) -> [[f32; 4]; 6] {
        let d = &self.desc;
        let rows = self.world.transpose();
        let turns = |x: f64| (x.rem_euclid(1.0)) as f32;
        let w = &d.wind;
        [
            rows.x_axis.to_array(),
            rows.y_axis.to_array(),
            rows.z_axis.to_array(),
            [d.base, d.height, d.grow, if d.tall { 1.0 + d.blades } else { 0.0 }],
            [d.fine * self.scale, d.high * self.scale, w.time, lines as f32],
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

    /// Which of `set` can be seen through `view_proj` onto `lines` lines, of those this draw's mesh is the right one for.
    fn seen(&self, set: &Cells, view_proj: Mat4, lines: f32, sun: bool) -> Vec<Run> {
        let mut out: Vec<Run> = Vec::new();
        let r = (view_proj * self.world).transpose();
        // What of a view's sides a cell must be inside, as planes in the set's own space.
        let sides = [r.w_axis + r.x_axis, r.w_axis - r.x_axis, r.w_axis + r.y_axis, r.w_axis - r.y_axis];
        let up = view_proj.transpose().y_axis.truncate().length() * lines * 0.5;
        for c in &set.all {
            let reach = |p: &Vec4| (p.dot(c.middle.extend(1.0)), p.truncate().abs().dot(c.half));
            let (w, by) = reach(&r.w_axis);
            // Behind it, or farther from a light than anything its map is for.
            if w + by <= 0.0 || sun && { let (z, dz) = reach(&(r.w_axis - r.z_axis)); z + dz < 0.0 } {
                continue;
            }
            let metre = up / (w - by).max(1e-4);
            // Those left far off are wider than their cell knows.
            let least = LEAST[if self.desc.tall { 0 } else { 1 }];
            let wider = self.desc.high * ((self.desc.fine * self.scale * up / (w + by).max(1e-4)).clamp(if self.desc.tall { least } else { least.sqrt() }, 1.0).recip() - 1.0);
            if sides.iter().any(|p| { let (at, by) = reach(p); at + by + p.truncate().length() * wider < 0.0 }) {
                continue;
            }
            let off = |error: f32| error * self.scale * metre;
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
    pub(super) fn cull(&self, draws: &mut Draws, eye: &Eye, wide: Option<&FrameU>, mirror: Option<&FrameU>, maps: &[shadows::Layer], size: u32, height: u32) {
        let mut fields = std::mem::take(&mut draws.fields);
        let of = |f: &FrameU| Mat4::from_cols_array_2d(&f.proj) * Mat4::from_cols_array_2d(&f.view);
        for f in &mut fields {
            let Some(GpuSet { cells: set, .. }) = self.sets.get(&f.set) else { continue };
            let lines = height as f32;
            f.runs = vec![Vec::new(); 3 + maps.len()];
            f.runs[0] = f.seen(set, eye.proj * eye.view, lines, false);
            if let Some(w) = wide {
                // As the picture counts pixels, not as the wide view does: it draws the same copies.
                f.runs[1] = f.seen(set, of(w), lines / w.wide[3], false);
            }
            if let Some(m) = mirror {
                f.runs[2] = f.seen(set, of(m), lines, false);
            }
            for (k, map) in maps.iter().enumerate() {
                f.runs[3 + k] = f.seen(set, map.view_proj, size as f32, true);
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
        let drawn = |f: &Field| f.seen(&set, view, 1080.0, false);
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
        assert!(field(0.0, 0.0).seen(&set, turned, 1080.0, false).is_empty());
        assert!(field(0.0, 0.0).seen(&set, view * Mat4::from_translation(Vec3::X * 500.0), 1080.0, false).is_empty());
    }
}
