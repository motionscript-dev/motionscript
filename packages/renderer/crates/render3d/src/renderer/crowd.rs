//! Which of many copies of a mesh a view draws by clusters, picked on the card (`shaders/stands.wgsl`): a processor only says how
//! many of them there may be at most, for the buffers they go into. Scattered copies always come this way, as only the card has
//! where they stand.

use super::*;
use clusters::{ACROSS, Bounds, GpuClusters, Through, bound, storage, uniform};
use copies::{Field, GpuSet, Pixels, Stood};
use ms_clusters::pack::{Bend, Most, SLACK};

/// Of as many copies a processor picks the clusters by itself: another pass takes longer than that.
pub(super) const FEW: u32 = 256;
/// Copies are looked at in groups of so many.
pub(super) const GROUP: u32 = 64;

/// The copies a view may see, 64 at most in each entry, of an item's own or of a set's.
pub(super) struct Crowd {
    pub(super) blocks: Vec<[u32; 2]>,
    pub(super) field: Option<usize>,
}

pub(super) struct Stands {
    frame: wgpu::BindGroupLayout,
    draw: wgpu::BindGroupLayout,
    own: wgpu::BindGroupLayout,
    /// In the order they run.
    steps: [wgpu::ComputePipeline; 3],
}

/// What wind over a mesh does to it at most (`stood_in` in mesh/vertex.wgsl): how far it moves a vertex, and what that adds to an error.
#[derive(Clone, Copy)]
pub(super) struct Sway {
    pub(super) reach: f32,
    pub(super) bend: Bend,
}

impl Sway {
    pub(super) const NONE: Sway = Sway { reach: 0.0, bend: Bend::NONE };

    pub(super) fn of(f: &Field) -> Sway {
        let (force, height) = f.wind();
        if force <= 0.0 || height <= 0.0 {
            return Sway::NONE;
        }
        // A flat triangle is off a curve by half its bend times the square of how far a corner is from the middle, a third of its
        // longest edge's at most.
        let square = 1.5 * force * force;
        Sway { reach: force * height * (1.0 + 0.5 * force), bend: Bend { stretch: 1.0 + 2.0 * force + square, bent: (force + square) / height / 3.0 } }
    }
}

/// Copies one after another, in entries of 64 at most.
pub(super) fn blocks(runs: &[Run], first: u32) -> Vec<[u32; 2]> {
    runs.iter().flat_map(|r| (0..r.count).step_by(GROUP as usize).map(move |k| [first + r.first + k, (r.count - k).min(GROUP)])).collect()
}

/// At most how many 64s of clusters a view looks at, and triangles and clusters it draws, of scattered copies, by where they stand and how large they are.
pub(super) fn most_of(f: &Field, set: &GpuSet, runs: &[Run], t: &Through, pixels: &Pixels, b: &Bounds, most: &Most) -> [u64; 3] {
    let mut all = [0; 3];
    let mut add = |s: Stood, count: u32| {
        let far = if t.ortho { 1.0 } else { (s.box_far(t.from) - b.reach * s.size).max(0.0) };
        // The smallest of them may be drawn with any error.
        let most = most.of(t.pixels / (t.scale * s.size).max(f32::MIN_POSITIVE) * far / SLACK - b.moved, f32::INFINITY);
        all = std::array::from_fn(|k| all[k] + most[k] as u64 * count as u64);
    };
    for (cell, run) in f.cells_of(set, runs) {
        let whole = f.stood(set, cell, pixels);
        // Near by, one alone says how fine the nearest is, and not all of them.
        if !t.ortho && whole.half.length() * 2.0 > whole.box_far(t.from) {
            (run.first..run.first + run.count).for_each(|k| add(f.stood_alone(set, k, pixels), 1));
        } else {
            f.sizes(set, cell, run.count).for_each(|(size, count)| add(Stood { size: whole.size * size, ..whole }, count));
        }
    }
    all
}

impl Shared3D {
    pub(super) fn stands(&self, copies: bool) -> &Stands {
        self.stands[copies as usize].get_or_init(|| {
            use wgpu::ShaderStages as S;
            let device = &self.device;
            let layout_of = |entries: &[wgpu::BindGroupLayoutEntry]| device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("r3d-stands"), entries });
            let (frame, draw) = (layout_of(&[uniform(0, S::COMPUTE, false)]), layout_of(&[uniform(0, S::COMPUTE, true)]));
            let own = layout_of(&std::iter::once(uniform(0, S::COMPUTE, false)).chain((1..8).map(|i| storage(i, S::COMPUTE, i < 4))).collect::<Vec<_>>());
            let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-stands"), bind_group_layouts: &[Some(&frame), Some(&draw), Some(&own)], immediate_size: 0 });
            let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-stands"), source: wgpu::ShaderSource::Wgsl(crate::hooks::stands().into()) });
            let constants = [("COPIES", copies as u32 as f64)];
            let steps = ["stand", "gather", "spread"].map(|entry| {
                device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                    label: Some("r3d-stands"),
                    layout: Some(&layout),
                    module: &module,
                    entry_point: Some(entry),
                    compilation_options: wgpu::PipelineCompilationOptions { constants: if entry == "gather" { &[] } else { &constants }, ..Default::default() },
                    cache: None,
                })
            });
            Stands { frame, draw, own, steps }
        })
    }
}

/// What the picks go into: places, counts, items, and how many groups are sent out for them.
pub(super) type Into<'a> = [&'a wgpu::Buffer; 4];

impl Renderer3D {
    /// Records the picking, for what `u` says; `draw`: the uniform its item is drawn with.
    pub(super) fn pick_copies(&self, encoder: &mut Recorder, view: View, crowd: &Crowd, u: wgpu::BindingResource, copies: &wgpu::Buffer, m: &GpuClusters, draw: u32, into: Into) {
        let s = self.shared.stands(crowd.field.is_some());
        let frame = match view {
            View::Wide => &self.wide_frame_buf,
            View::Mirror => &self.mirror_frame_buf,
            View::Picture | View::Shadow(_) => &self.frame_buf,
        };
        let group = |layout, entries: &[wgpu::BindGroupEntry]| self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-stands"), layout, entries });
        let uniform = wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.draw_buf, offset: 0, size: wgpu::BufferSize::new(std::mem::size_of::<DrawU>() as u64) });
        let blocks = self.scratch.push(bytemuck::cast_slice(&crowd.blocks));
        let mut own = vec![u, blocks.binding(), copies.as_entire_binding(), m.spans.as_entire_binding()];
        own.extend(into.map(wgpu::Buffer::as_entire_binding));
        let groups = [group(&s.frame, &bound([frame.as_entire_binding()])), group(&s.draw, &bound([uniform])), group(&s.own, &bound(own))];
        let count = crowd.blocks.len() as u32;
        let each = (count.min(ACROSS), count.div_ceil(ACROSS));
        let mut pass = encoder.compute("r3d-stands");
        for (step, (x, y)) in s.steps.iter().zip([each, (1, 1), each]) {
            pass.set_pipeline(step);
            pass.set_bind_group(0, &groups[0], &[]);
            pass.set_bind_group(1, &groups[1], &[(draw as u64 * DRAW_STRIDE) as u32]);
            pass.set_bind_group(2, &groups[2], &[]);
            pass.dispatch_workgroups(x, y, 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_go_in_groups() {
        assert_eq!(blocks(&[Run { first: 2, count: 130 }, Run { first: 200, count: 1 }], 10), [[12, 64], [76, 64], [140, 2], [210, 1]]);
    }
}
