//! What each vertex of a mesh has of its folds (`shaders/felt.wgsl`), for a pixel of a small triangle to take from its corners. Kept
//! until the mesh or how wide its layers are changes.

use super::*;

/// The folds, and how far around edges and around creases a material looks for them, as bits.
pub(super) type FeltKey = (FoldsKey, [u32; 2]);

pub(super) struct GpuFelt {
    /// None where all triangles are too large for it.
    buf: Option<wgpu::Buffer>,
    /// The draw group that has it and the folds.
    pub(super) group: Option<wgpu::BindGroup>,
    used: u64,
}

impl GpuFelt {
    pub(super) fn destroy(&self) {
        self.buf.iter().for_each(wgpu::Buffer::destroy);
    }
}

/// `reaches` of a frame, less what is noise in them.
pub(super) fn felt_key(folds: FoldsKey, reaches: [f32; 2]) -> FeltKey {
    (folds, reaches.map(|r| (r.to_bits() + 32) & !63))
}

/// As in `shaders/felt.wgsl`.
const SMALL: f32 = 1.0;

impl Renderer3D {
    /// Works out what the vertices of `key`'s mesh have of its folds, unless that is known.
    pub(super) fn feel(&mut self, enc: &mut Recorder, key: FeltKey) {
        let frame_no = self.frame_no;
        if let Some(f) = self.felt.get_mut(&key) {
            f.used = frame_no;
            return;
        }
        let ((geom, asked), reaches) = key;
        let (folds, g) = (&self.folded[&key.0], &self.geoms[&geom]);
        let reaches = reaches.map(f32::from_bits);
        let vertices = (g.vbuf.size() / 32) as u32;
        let size = (vertices as u64 + 1) * 16;
        let any = [0, 1].iter().any(|c| folds.has[*c] && folds.finest <= SMALL * reaches[*c]);
        if !any || size > self.device.limits().max_storage_buffer_binding_size {
            self.felt.insert(key, GpuFelt { buf: None, group: None, used: frame_no });
            return;
        }
        // A width that grows takes over what it was before.
        let before = self.felt.iter().find(|(k, f)| k.0 == key.0 && f.used != frame_no && f.buf.is_some()).map(|(k, _)| *k);
        let mut felt = before.and_then(|k| self.felt.remove(&k)).unwrap_or(GpuFelt { buf: None, group: None, used: 0 });
        felt.used = frame_no;
        let out = felt.buf.get_or_insert_with(|| buffer(&self.device, "r3d-felt", size, wgpu::BufferUsages::STORAGE));
        let axes = asked.axes();
        let u = self.scratch.push(bytemuck::cast_slice(&[vertices, folds.sides, reaches[0].to_bits(), reaches[1].to_bits(), axes.x.to_bits(), axes.y.to_bits(), axes.z.to_bits(), 0]));
        let (layout, pipeline) = self.shared.felt();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-felt"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.binding() },
                wgpu::BindGroupEntry { binding: 1, resource: folds.buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: g.vbuf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out.as_entire_binding() },
            ],
        });
        let mut pass = enc.compute("r3d-felt");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(vertices.div_ceil(64), 1, 1);
        drop(pass);
        self.felt.insert(key, felt);
    }

    /// The draw groups of what this frame has felt.
    pub(super) fn felt_groups(&mut self) {
        for (key, f) in self.felt.iter_mut().filter(|(_, f)| f.used == self.frame_no && f.group.is_none()) {
            let folds = &self.folded[&key.0].buf;
            f.group = Some(stack::draw_group(&self.device, &self.shared.draw_layout, &self.draw_buf, &self.stacks.buf, folds, f.buf.as_ref().unwrap_or(&self.shared.no_folds)));
        }
    }

    /// Drops what no draw of this frame read.
    pub(super) fn sweep_felt(&mut self) {
        let frame_no = self.frame_no;
        self.felt.retain(|_, f| {
            if f.used != frame_no {
                f.destroy();
            }
            f.used == frame_no
        });
    }
}

impl Shared3D {
    fn felt(&self) -> &(wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        self.felt.get_or_init(|| {
            let source = concat!(include_str!("../shaders/mesh/folds.wgsl"), include_str!("../shaders/felt.wgsl"));
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-felt"), source: wgpu::ShaderSource::Wgsl(source.into()) });
            let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            };
            let storage = |read_only| wgpu::BufferBindingType::Storage { read_only };
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-felt"),
                entries: &[entry(0, wgpu::BufferBindingType::Uniform), entry(1, storage(true)), entry(2, storage(true)), entry(3, storage(false))],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-felt"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some("r3d-felt"),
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
