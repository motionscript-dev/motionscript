//! Skinned and morphed models: a compute pass moves the vertices of every one in the frame, each into a buffer of its draw's own,
//! which the scene and its shadows then draw as they draw any mesh.

use super::*;
use crate::scene::{BufferDesc, DeformDesc};

/// What moves a geometry's vertices, on the GPU beside them.
pub(super) struct DeformSource {
    buffer: wgpu::Buffer,
    vertices: u32,
    skinned: bool,
    targets: u32,
    deltas: u32,
}

impl DeformSource {
    pub(super) fn new(device: &wgpu::Device, queue: &wgpu::Queue, b: &BufferDesc) -> Option<DeformSource> {
        if b.joints.is_empty() && b.morphs.is_empty() {
            return None;
        }
        let vertices = b.positions.len() / 3;
        let mut words: Vec<u32> = Vec::with_capacity(vertices * 6 * (1 + b.morphs.len()));
        for v in 0..if b.joints.is_empty() { 0 } else { vertices } {
            words.extend_from_slice(&b.joints[v * 2..v * 2 + 2]);
            words.extend(b.weights[v * 4..v * 4 + 4].iter().map(|w| w.to_bits()));
        }
        let deltas = words.len() as u32;
        for m in &b.morphs {
            for v in 0..vertices {
                let part = |list: &[f32]| [0, 1, 2].map(|c| list.get(v * 3 + c).copied().unwrap_or(0.0).to_bits());
                words.extend(part(&m.positions));
                words.extend(part(&m.normals));
            }
        }
        let bytes: &[u8] = bytemuck::cast_slice(&words);
        if bytes.len() as u64 > device.limits().max_storage_buffer_binding_size {
            return None;
        }
        Some(DeformSource {
            buffer: init_buffer(device, queue, "r3d-deform", bytes, wgpu::BufferUsages::STORAGE),
            vertices: vertices as u32,
            skinned: !b.joints.is_empty(),
            targets: b.morphs.len() as u32,
            deltas,
        })
    }

    pub(super) fn destroy(&self) {
        self.buffer.destroy();
    }
}

/// A draw's moved vertices, kept from frame to frame.
pub(super) struct Deformed {
    pub vertices: wgpu::Buffer,
    /// How their uvs lie, with the tangents turned as the vertices are; a word or two for the shader to name where no
    /// one reads that. The scratch won't do: what is written may be nothing else in the same pass.
    laid: wgpu::Buffer,
    used: u64,
    /// What the pass reads and writes for it, and the buffers that names: the same from frame to frame.
    group: Option<([wgpu::Buffer; 4], u64, wgpu::BindGroup)>,
}

/// What a frame's one pass moves: for each draw, where in `bytes` its numbers and its pose are.
#[derive(Default)]
pub(super) struct Moving {
    bytes: Vec<u8>,
    draws: Vec<Moved>,
}

struct Moved {
    order: u32,
    geom: u64,
    laid: Option<wgpu::Buffer>,
    told: u32,
    pose: u32,
    pose_size: u64,
}

impl Moving {
    fn push(&mut self, bytes: &[u8]) -> u32 {
        let at = self.bytes.len();
        self.bytes.extend_from_slice(bytes);
        self.bytes.resize(self.bytes.len().next_multiple_of(crate::scratch::ALIGN as usize), 0);
        at as u32
    }
}

impl Deformed {
    pub(super) fn destroy(&self) {
        self.vertices.destroy();
        self.laid.destroy();
    }
}

impl Renderer3D {
    /// Where `geom`'s vertices will be once `moving` is [`moved`](Self::moved) as `pose` says, for draw `order`, with how their uvs
    /// lie; `None` where nothing moves them.
    pub(super) fn deform(&mut self, moving: &mut Moving, geom: u64, laid: Option<&wgpu::Buffer>, order: u32, pose: &DeformDesc) -> Option<(wgpu::Buffer, Option<wgpu::Buffer>)> {
        let g = &self.geoms[&geom];
        let source = g.deform.as_ref()?;
        let joints = if source.skinned { (pose.joints.len() / 12) as u32 } else { 0 };
        let targets = source.targets.min(pose.weights.len() as u32);
        if joints == 0 && targets == 0 {
            return None;
        }
        let size = source.vertices as u64 * 32;
        let frame_no = self.frame_no;
        let laid_size = laid.map_or(16, wgpu::Buffer::size);
        if !matches!(self.deformed.get(&order), Some(d) if d.vertices.size() == size && d.laid.size() == laid_size) {
            let made = |label, size| buffer(&self.device, label, size, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_SRC);
            let new = Deformed { vertices: made("r3d-deformed", size), laid: made("r3d-deformed-laid", laid_size), used: frame_no, group: None };
            if let Some(old) = self.deformed.insert(order, new) {
                old.destroy();
            }
        }
        let out = self.deformed.get_mut(&order).unwrap();
        out.used = frame_no;
        let told = moving.push(bytemuck::cast_slice(&[source.vertices, joints, targets, source.deltas, laid.is_some() as u32, 0, 0, 0]));
        let mut floats: Vec<f32> = pose.joints[..joints as usize * 12].to_vec();
        floats.extend_from_slice(&pose.weights[..targets as usize]);
        let at = moving.push(bytemuck::cast_slice(&floats));
        moving.draws.push(Moved { order, geom, laid: laid.cloned(), told, pose: at, pose_size: (floats.len() as u64 * 4).max(16) });
        Some((out.vertices.clone(), laid.map(|_| out.laid.clone())))
    }

    /// Moves them all, before anything draws them.
    pub(super) fn moved(&mut self, enc: &mut Recorder, moving: &Moving) {
        if moving.draws.is_empty() {
            return;
        }
        let all = self.scratch.push(&moving.bytes);
        let blank = &self.shared.no_lay;
        let (layout, pipeline) = self.shared.deform();
        let mut pass = enc.compute("r3d-deform");
        pass.set_pipeline(pipeline);
        for m in &moving.draws {
            let g = &self.geoms[&m.geom];
            let Some(source) = &g.deform else { continue };
            let Some(out) = self.deformed.get_mut(&m.order) else { continue };
            let lay = m.laid.as_ref().unwrap_or(blank);
            if !out.group.as_ref().is_some_and(|(of, size, _)| *size == m.pose_size && of.iter().eq([&all.buffer, &g.vbuf, &source.buffer, lay])) {
                let part = |size| wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &all.buffer, offset: 0, size: wgpu::BufferSize::new(size) });
                let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("r3d-deform"),
                    layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: part(32) },
                        wgpu::BindGroupEntry { binding: 1, resource: g.vbuf.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 2, resource: source.buffer.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 3, resource: part(m.pose_size) },
                        wgpu::BindGroupEntry { binding: 4, resource: out.vertices.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 5, resource: lay.as_entire_binding() },
                        wgpu::BindGroupEntry { binding: 6, resource: out.laid.as_entire_binding() },
                    ],
                });
                out.group = Some(([all.buffer.clone(), g.vbuf.clone(), source.buffer.clone(), lay.clone()], m.pose_size, group));
            }
            pass.set_bind_group(0, &out.group.as_ref().unwrap().2, &[all.offset + m.told, all.offset + m.pose]);
            pass.dispatch_workgroups(source.vertices.div_ceil(64), 1, 1);
        }
    }

    /// Drops the moved vertices no draw of this frame read.
    pub(super) fn sweep_deformed(&mut self) {
        let frame_no = self.frame_no;
        self.deformed.retain(|_, d| {
            if d.used != frame_no {
                d.destroy();
            }
            d.used == frame_no
        });
    }
}

impl Shared3D {
    fn deform(&self) -> &(wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        self.deform.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-deform"), source: wgpu::ShaderSource::Wgsl(bare!(include_str!("../shaders/deform.wgsl")).into()) });
            let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: matches!(binding, 0 | 3), min_binding_size: None },
                count: None,
            };
            let storage = |read_only| wgpu::BufferBindingType::Storage { read_only };
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-deform"),
                entries: &[entry(0, wgpu::BufferBindingType::Uniform), entry(1, storage(true)), entry(2, storage(true)), entry(3, storage(true)), entry(4, storage(false)), entry(5, storage(true)), entry(6, storage(false))],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-deform"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let pipeline = crate::kept::works(&self.device, (), wgpu::ComputePipelineDescriptor {
                label: Some("r3d-deform"),
                layout: Some(&pl),
                module: &module,
                entry_point: Some("main"),
                compilation_options: Default::default(),
                cache: None,
            });
            (layout, pipeline)
        })
    }
}
