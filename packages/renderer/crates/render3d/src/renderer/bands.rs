//! Lines whose width is in pixels: a compute pass makes each a band that faces the eye, which is then drawn as any mesh.

use super::*;
use crate::lines::{Band, LineDesc};

/// What a band is made from, beside its geometry.
pub(super) struct BandSource {
    points: wgpu::Buffer,
    pieces: wgpu::Buffer,
    vertices: wgpu::Buffer,
    count: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct LinesU {
    to_view: [[f32; 4]; 4],
    from_view: [[f32; 4]; 4],
    pixel: [f32; 2],
    half: f32,
    miter_limit: f32,
    ortho: f32,
    near: f32,
    vertices: u32,
    pad: f32,
}

impl BandSource {
    /// `None` where it is too much for the device.
    pub(super) fn new(device: &wgpu::Device, queue: &wgpu::Queue, band: &Band) -> Option<BandSource> {
        let largest = band.vertices.len() * 32;
        if band.vertices.is_empty() || largest as u64 > device.limits().max_storage_buffer_binding_size {
            return None;
        }
        let made = |label, bytes: &[u8]| init_buffer(device, queue, label, bytes, wgpu::BufferUsages::STORAGE);
        Some(BandSource {
            points: made("r3d-line-points", bytemuck::cast_slice(&band.points)),
            pieces: made("r3d-line-pieces", bytemuck::cast_slice(&band.pieces)),
            vertices: made("r3d-line-vertices", bytemuck::cast_slice(&band.vertices)),
            count: band.vertices.len() as u32,
        })
    }

    pub(super) fn destroy(&self) {
        [&self.points, &self.pieces, &self.vertices].into_iter().for_each(wgpu::Buffer::destroy);
    }
}

/// `world` with a little of whatever way it leaves out, for the band has to face any way; `None` where nothing is left.
pub(super) fn whole(world: Mat4) -> Option<Mat4> {
    let mut m = Mat3::from_mat4(world);
    let most = m.to_cols_array_2d().iter().map(|c| Vec3::from(*c).length()).fold(0.0, f32::max);
    if !(most > 0.0 && most.is_finite()) {
        return None;
    }
    if m.determinant().abs() < most.powi(3) * 1e-9 {
        for c in 0..3 {
            let others = m.col((c + 1) % 3).cross(m.col((c + 2) % 3));
            let own = m.col(c);
            if own.dot(others).abs() < others.length() * most * 1e-6 || own.length() < most * 1e-6 {
                *m.col_mut(c) = others.normalize_or(own.any_orthonormal_vector()) * most * 1e-3;
            }
        }
    }
    let [x, y, z] = m.to_cols_array_2d().map(Vec3::from);
    let out = Mat4::from_cols(x.extend(0.0), y.extend(0.0), z.extend(0.0), world.w_axis);
    (out.is_finite() && out.determinant() != 0.0).then_some(out)
}

impl Renderer3D {
    /// `geom` as the band `line` is over a `size` picture seen by `eye`, for draw `order`.
    pub(super) fn band(&mut self, enc: &mut Recorder, geom: u64, line: &LineDesc, world: Mat4, eye: &Eye, size: Vec2, order: u32) -> Option<wgpu::Buffer> {
        let source = self.geoms[&geom].band.as_ref()?;
        let bytes = source.count as u64 * 32;
        let frame_no = self.frame_no;
        if !matches!(self.bands.get(&order), Some((b, _)) if b.size() == bytes) {
            let new = buffer(&self.device, "r3d-band", bytes, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::VERTEX);
            if let Some((old, _)) = self.bands.insert(order, (new, frame_no)) {
                old.destroy();
            }
        }
        let out = self.bands.get_mut(&order).unwrap();
        out.1 = frame_no;
        let to_view = eye.view * world;
        let (a, b) = (eye.proj.z_axis.z, eye.proj.w_axis.z);
        let u = LinesU {
            to_view: to_view.to_cols_array_2d(),
            from_view: to_view.inverse().to_cols_array_2d(),
            pixel: (2.0 / (size * Vec2::new(eye.proj.x_axis.x, eye.proj.y_axis.y))).to_array(),
            half: line.width.max(1.0) * 0.5,
            miter_limit: line.miter_limit,
            ortho: eye.ortho as u32 as f32,
            // A little past it, where rounding can't cut it off.
            near: b / (a + 1.0) * 1.001,
            vertices: source.count,
            pad: 0.0,
        };
        let u = self.scratch.push(bytemuck::bytes_of(&u));
        let (layout, pipeline) = self.shared.bands();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-bands"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.binding() },
                wgpu::BindGroupEntry { binding: 1, resource: source.points.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: source.pieces.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: source.vertices.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: out.0.as_entire_binding() },
            ],
        });
        let most = self.device.limits().max_compute_workgroups_per_dimension;
        let groups = source.count.div_ceil(64);
        let mut pass = enc.compute("r3d-bands");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(groups.min(most), groups.div_ceil(most), 1);
        Some(out.0.clone())
    }

    /// Drops the bands no draw of this frame had.
    pub(super) fn sweep_bands(&mut self) {
        let frame_no = self.frame_no;
        self.bands.retain(|_, (b, used)| {
            if *used != frame_no {
                b.destroy();
            }
            *used == frame_no
        });
    }
}

impl Shared3D {
    pub(super) fn bands(&self) -> &(wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        self.bands.get_or_init(|| {
            let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r3d-bands"), source: wgpu::ShaderSource::Wgsl(include_str!("../shaders/lines.wgsl").into()) });
            let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
                binding,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            };
            let storage = |read_only| wgpu::BufferBindingType::Storage { read_only };
            let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("r3d-bands"),
                entries: &[entry(0, wgpu::BufferBindingType::Uniform), entry(1, storage(true)), entry(2, storage(true)), entry(3, storage(true)), entry(4, storage(false))],
            });
            let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("r3d-bands"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
            let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some("r3d-bands"),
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

#[test]
fn a_flattened_line_still_has_a_way_to_face() {
    for scale in [Vec3::ONE, Vec3::new(2.0, 1.0, 0.0), Vec3::new(1.0, 0.0, 0.0)] {
        let m = whole(Mat4::from_rotation_y(0.4) * Mat4::from_scale(scale)).unwrap();
        assert!(m.inverse().is_finite() && m.determinant() != 0.0, "{scale}");
    }
    assert_eq!(whole(Mat4::from_scale(Vec3::ZERO)), None);
}
