//! How a 3D frame records its passes: every one of them begins at a [`Recorder`], which writes GPU timestamps around
//! it when the device was asked for `TIMESTAMP_QUERY` and is only the encoder otherwise.

use crate::pace::Tile;

/// Passes one frame can time; the rest are drawn untimed.
const MAX_PASSES: u32 = 512;
const BYTES: u64 = MAX_PASSES as u64 * 2 * 8;

/// One pass of the last frame, in milliseconds from the frame's first. A tile-based GPU runs one pass's vertex work
/// beside another's fragment work, so passes overlap and their lengths do not add up to the frame.
#[derive(Clone, Debug, PartialEq)]
pub struct PassTime {
    pub label: String,
    pub start: f64,
    pub end: f64,
}

pub struct Timers {
    queries: wgpu::QuerySet,
    resolved: wgpu::Buffer,
    readback: wgpu::Buffer,
    labels: Vec<String>,
}

impl Timers {
    /// `None` on a device without timestamp queries: nothing is then allocated or recorded.
    pub fn new(device: &wgpu::Device) -> Option<Timers> {
        if !device.features().contains(wgpu::Features::TIMESTAMP_QUERY) {
            return None;
        }
        let buffer = |label, usage| device.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size: BYTES, usage: usage | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        Some(Timers {
            queries: device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("r3d-timers"), ty: wgpu::QueryType::Timestamp, count: MAX_PASSES * 2 }),
            resolved: buffer("r3d-timers", wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC),
            readback: buffer("r3d-timers-read", wgpu::BufferUsages::MAP_READ),
            labels: Vec::new(),
        })
    }

    /// The last submitted frame's passes, waiting for the GPU to finish them.
    pub fn read(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> Result<Vec<PassTime>, String> {
        if self.labels.is_empty() {
            return Ok(Vec::new());
        }
        // Resolved in a submission of its own: Metal writes a pass's end only when the frame's command buffer completes.
        let mut enc = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("r3d-timers") });
        enc.resolve_query_set(&self.queries, 0..self.labels.len() as u32 * 2, &self.resolved, 0);
        enc.copy_buffer_to_buffer(&self.resolved, 0, &self.readback, 0, Some(self.labels.len() as u64 * 16));
        queue.submit([enc.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        self.readback.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        device.poll(wgpu::PollType::wait_indefinitely()).map_err(|e| format!("poll: {e}"))?;
        rx.recv().map_err(|e| e.to_string())?.map_err(|e| format!("map: {e}"))?;
        let ticks: Vec<u64> = {
            let data = self.readback.slice(..).get_mapped_range().map_err(|e| format!("map range: {e:?}"))?;
            data.chunks_exact(8).take(self.labels.len() * 2).map(|c| u64::from_le_bytes(c.try_into().unwrap())).collect()
        };
        self.readback.unmap();
        Ok(times(&self.labels, &ticks, queue.get_timestamp_period() as f64 / 1e6))
    }

    pub fn destroy(&self) {
        self.resolved.destroy();
        self.readback.destroy();
        self.queries.destroy();
    }
}

fn times(labels: &[String], ticks: &[u64], ms: f64) -> Vec<PassTime> {
    let first = ticks.chunks_exact(2).map(|t| t[0]).min().unwrap_or(0);
    let at = |t: u64| t.saturating_sub(first) as f64 * ms;
    labels.iter().zip(ticks.chunks_exact(2)).map(|(label, t)| PassTime { label: label.clone(), start: at(t[0]), end: at(t[1].max(t[0])) }).collect()
}

/// How a frame in parts is sent: see [`crate::pace`].
struct Apart {
    device: wgpu::Device,
    queue: wgpu::Queue,
    tiles: Vec<Tile>,
}

/// The most offsets that are remembered of a bind group.
const OFFSETS: usize = 4;
type Bound = (wgpu::BindGroup, [u32; OFFSETS], usize);

/// A render pass that leaves out what it is told and has already: of a thousand meshes drawn one after another most have
/// their buffers in common, and in a browser each call costs.
pub struct Pass<'a> {
    pass: wgpu::RenderPass<'a>,
    pipeline: Option<wgpu::RenderPipeline>,
    groups: [Option<Bound>; 4],
    vertices: [Option<(wgpu::Buffer, u64, u64)>; 8],
    indices: Option<(wgpu::Buffer, u64, u64, wgpu::IndexFormat)>,
}

impl<'a> Pass<'a> {
    fn new(pass: wgpu::RenderPass<'a>) -> Pass<'a> {
        Pass { pass, pipeline: None, groups: Default::default(), vertices: Default::default(), indices: None }
    }

    pub fn set_pipeline(&mut self, pipeline: &wgpu::RenderPipeline) {
        if self.pipeline.as_ref() != Some(pipeline) {
            self.pass.set_pipeline(pipeline);
            self.pipeline = Some(pipeline.clone());
        }
    }

    pub fn set_bind_group(&mut self, index: u32, group: &wgpu::BindGroup, offsets: &[u32]) {
        let slot = &mut self.groups[index as usize];
        if slot.as_ref().is_some_and(|(g, at, n)| g == group && at[..*n] == *offsets) {
            return;
        }
        self.pass.set_bind_group(index, group, offsets);
        *slot = (offsets.len() <= OFFSETS).then(|| {
            let mut at = [0; OFFSETS];
            at[..offsets.len()].copy_from_slice(offsets);
            (group.clone(), at, offsets.len())
        });
    }

    pub fn set_vertex_buffer(&mut self, index: u32, slice: wgpu::BufferSlice) {
        let slot = &mut self.vertices[index as usize];
        if !slot.as_ref().is_some_and(|(b, at, size)| b == slice.buffer() && (*at, *size) == (slice.offset(), slice.size())) {
            self.pass.set_vertex_buffer(index, slice);
            *slot = Some((slice.buffer().clone(), slice.offset(), slice.size()));
        }
    }

    pub fn set_index_buffer(&mut self, slice: wgpu::BufferSlice, format: wgpu::IndexFormat) {
        if !self.indices.as_ref().is_some_and(|(b, at, size, f)| b == slice.buffer() && (*at, *size, *f) == (slice.offset(), slice.size(), format)) {
            self.pass.set_index_buffer(slice, format);
            self.indices = Some((slice.buffer().clone(), slice.offset(), slice.size(), format));
        }
    }
}

/// For all else a pass does.
impl<'a> std::ops::Deref for Pass<'a> {
    type Target = wgpu::RenderPass<'a>;

    fn deref(&self) -> &wgpu::RenderPass<'a> {
        &self.pass
    }
}

impl<'a> std::ops::DerefMut for Pass<'a> {
    fn deref_mut(&mut self) -> &mut wgpu::RenderPass<'a> {
        &mut self.pass
    }
}

pub struct Recorder<'a> {
    pub encoder: &'a mut wgpu::CommandEncoder,
    timers: Option<&'a mut Timers>,
    apart: Option<Apart>,
}

impl<'a> Recorder<'a> {
    pub fn new(encoder: &'a mut wgpu::CommandEncoder, timers: Option<&'a mut Timers>) -> Recorder<'a> {
        let mut timers = timers;
        if let Some(t) = &mut timers {
            t.labels.clear();
        }
        Recorder { encoder, timers, apart: None }
    }

    /// From here on, passes over the picture are drawn in `tiles`.
    pub fn part(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, tiles: Vec<Tile>) {
        self.apart = (tiles.len() > 1).then(|| Apart { device: device.clone(), queue: queue.clone(), tiles });
    }

    /// What a pass over the picture is drawn in: nothing where it is drawn whole. [`next`](Self::next) goes before each.
    pub fn tiles(&self) -> Vec<Option<Tile>> {
        self.apart.as_ref().map_or_else(|| vec![None], |a| a.tiles.iter().copied().map(Some).collect())
    }

    /// Sends what is recorded, in a frame in parts.
    pub fn next(&mut self) {
        let Some(a) = &self.apart else { return };
        let next = a.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("r3d-part") });
        a.queue.submit([std::mem::replace(self.encoder, next).finish()]);
    }

    fn slot(&mut self, label: &str) -> Option<(&wgpu::QuerySet, u32)> {
        let t = self.timers.as_deref_mut().filter(|t| t.labels.len() < MAX_PASSES as usize)?;
        let at = t.labels.len() as u32 * 2;
        t.labels.push(label.to_string());
        Some((&t.queries, at))
    }

    pub fn render(&mut self, label: &str, color: &[Option<wgpu::RenderPassColorAttachment>], depth: Option<wgpu::RenderPassDepthStencilAttachment>) -> Pass<'_> {
        let queries = self.slot(label).map(|(q, at)| (q.clone(), at));
        Pass::new(self.encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some(label),
            color_attachments: color,
            depth_stencil_attachment: depth,
            timestamp_writes: queries.as_ref().map(|(q, at)| wgpu::RenderPassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(*at), end_of_pass_write_index: Some(at + 1) }),
            occlusion_query_set: None,
            multiview_mask: None,
        }))
    }

    pub fn compute(&mut self, label: &str) -> wgpu::ComputePass<'_> {
        let queries = self.slot(label).map(|(q, at)| (q.clone(), at));
        self.encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some(label),
            timestamp_writes: queries.as_ref().map(|(q, at)| wgpu::ComputePassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(*at), end_of_pass_write_index: Some(at + 1) }),
        })
    }

    /// A pass over the whole of `target`, on what is there already or on nothing.
    pub fn over(&mut self, label: &str, target: &wgpu::TextureView, keep: bool) -> Pass<'_> {
        self.over_all(label, &[target], keep)
    }

    pub fn over_all(&mut self, label: &str, targets: &[&wgpu::TextureView], keep: bool) -> Pass<'_> {
        let load = if keep { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT) };
        let to: Vec<_> = targets.iter().map(|view| Some(wgpu::RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: wgpu::Operations { load, store: wgpu::StoreOp::Store } })).collect();
        self.render(label, &to, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_run_from_the_first_pass_and_never_backwards() {
        let labels = ["a".to_string(), "b".to_string()];
        let t = times(&labels, &[2_000_000, 5_000_000, 1_000_000, 500_000], 1e-6);
        assert_eq!(t[0], PassTime { label: "a".into(), start: 1.0, end: 4.0 });
        assert_eq!((t[1].start, t[1].end), (0.0, 0.0));
    }
}
