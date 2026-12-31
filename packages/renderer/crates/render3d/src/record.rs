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

    pub fn render(&mut self, label: &str, color: &[Option<wgpu::RenderPassColorAttachment>], depth: Option<wgpu::RenderPassDepthStencilAttachment>) -> wgpu::RenderPass<'_> {
        let queries = self.slot(label).map(|(q, at)| (q.clone(), at));
        self.encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some(label),
            color_attachments: color,
            depth_stencil_attachment: depth,
            timestamp_writes: queries.as_ref().map(|(q, at)| wgpu::RenderPassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(*at), end_of_pass_write_index: Some(at + 1) }),
            occlusion_query_set: None,
            multiview_mask: None,
        })
    }

    pub fn compute(&mut self, label: &str) -> wgpu::ComputePass<'_> {
        let queries = self.slot(label).map(|(q, at)| (q.clone(), at));
        self.encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some(label),
            timestamp_writes: queries.as_ref().map(|(q, at)| wgpu::ComputePassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(*at), end_of_pass_write_index: Some(at + 1) }),
        })
    }

    /// A pass over the whole of `target`, on what is there already or on nothing.
    pub fn over(&mut self, label: &str, target: &wgpu::TextureView, keep: bool) -> wgpu::RenderPass<'_> {
        self.over_all(label, &[target], keep)
    }

    pub fn over_all(&mut self, label: &str, targets: &[&wgpu::TextureView], keep: bool) -> wgpu::RenderPass<'_> {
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
