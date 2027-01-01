//! Skinned and morphed models: a compute pass moves a geometry's vertices into a buffer of the draw's own, which the
//! scene and its shadows then draw as they draw any mesh.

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
}

impl Deformed {
    pub(super) fn destroy(&self) {
        self.vertices.destroy();
        self.laid.destroy();
    }
}

impl Renderer3D {
    /// Moves `geom`'s vertices as `pose` says, for draw `order`, with how their uvs lie; `None` where nothing moves them.
    pub(super) fn deform(&mut self, enc: &mut Recorder, geom: u64, laid: Option<&wgpu::Buffer>, order: u32, pose: &DeformDesc) -> Option<(wgpu::Buffer, Option<wgpu::Buffer>)> {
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
            let new = Deformed { vertices: made("r3d-deformed", size), laid: made("r3d-deformed-laid", laid_size), used: frame_no };
            if let Some(old) = self.deformed.insert(order, new) {
                old.destroy();
            }
        }
        let out = self.deformed.get_mut(&order).unwrap();
        out.used = frame_no;
        let mut floats: Vec<f32> = pose.joints[..joints as usize * 12].to_vec();
        floats.extend_from_slice(&pose.weights[..targets as usize]);
        let pose_buf = self.scratch.push(bytemuck::cast_slice(&floats));
        let u = self.scratch.push(bytemuck::cast_slice(&[source.vertices, joints, targets, source.deltas, laid.is_some() as u32, 0, 0, 0]));
        let blank = self.scratch.push(&[0; 16]);
        let (layout, pipeline) = self.shared.deform();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-deform"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.binding() },
                wgpu::BindGroupEntry { binding: 1, resource: g.vbuf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: source.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: pose_buf.binding() },
                wgpu::BindGroupEntry { binding: 4, resource: out.vertices.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: laid.map_or_else(|| blank.binding(), wgpu::Buffer::as_entire_binding) },
                wgpu::BindGroupEntry { binding: 6, resource: out.laid.as_entire_binding() },
            ],
        });
        let mut pass = enc.compute("r3d-deform");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(source.vertices.div_ceil(64), 1, 1);
        Some((out.vertices.clone(), laid.map(|_| out.laid.clone())))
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
                ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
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
