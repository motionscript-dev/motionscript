//! Lines whose width is in pixels: a compute pass makes each a band that faces the eye, which is then drawn as any mesh.
//! And those whose width is a length, which one widens where they are thinner than a pixel.

use super::*;
use crate::lines::{Band, LineDesc};

/// What a line's pixels are counted in.
#[derive(Clone, Copy)]
pub(super) struct Canvas {
    /// The picture's, in pixels, whatever is drawn into.
    pub(super) size: Vec2,
    /// How many of them a pixel of what is drawn into takes, or one: no line is thinner.
    pub(super) grain: f32,
}

impl Canvas {
    /// Of a picture of `of` pixels drawn into `into` of them.
    pub(super) fn new(of: (u32, u32), into: (u32, u32)) -> Canvas {
        let size = Vec2::new(of.0 as f32, of.1 as f32);
        Canvas { size, grain: (size / Vec2::new(into.0 as f32, into.1 as f32)).max_element().max(1.0) }
    }
}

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

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct BarsU {
    to_view: [[f32; 4]; 4],
    pixel: f32,
    radius: f32,
    ortho: f32,
    vertices: u32,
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
    /// `geom` as the band `line` is on `canvas` seen by `eye`, for draw `order`.
    pub(super) fn band(&mut self, enc: &mut Recorder, geom: u64, line: &LineDesc, world: Mat4, eye: &Eye, canvas: Canvas, order: u32) -> Option<wgpu::Buffer> {
        let source = self.geoms[&geom].band.as_ref()?;
        let out = made_for(&mut self.bands, &self.device, order, source.count as u64 * 32, self.frame_no);
        let to_view = eye.view * world;
        let (a, b) = (eye.proj.z_axis.z, eye.proj.w_axis.z);
        let u = LinesU {
            to_view: to_view.to_cols_array_2d(),
            from_view: to_view.inverse().to_cols_array_2d(),
            pixel: (2.0 / (canvas.size * Vec2::new(eye.proj.x_axis.x, eye.proj.y_axis.y))).to_array(),
            half: line.width.max(canvas.grain) * 0.5,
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
                wgpu::BindGroupEntry { binding: 4, resource: out.as_entire_binding() },
            ],
        });
        let most = self.device.limits().max_compute_workgroups_per_dimension;
        let groups = source.count.div_ceil(64);
        let mut pass = enc.compute("r3d-bands");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(groups.min(most), groups.div_ceil(most), 1);
        Some(out)
    }

    /// The vertices of `geom`, a tube around `line`, a pixel wide wherever they would be less; `None` where they nowhere are.
    pub(super) fn no_thinner(&mut self, enc: &mut Recorder, geom: u64, line: &LineDesc, world: Mat4, eye: &Eye, canvas: Canvas, order: u32) -> Option<wgpu::Buffer> {
        let g = &self.geoms[&geom];
        let (middles, (lo, hi)) = (g.middles.as_ref()?, g.bounds?);
        let to_view = eye.view * world;
        let pixel = (canvas.grain / (canvas.size * Vec2::new(eye.proj.x_axis.x, eye.proj.y_axis.y)).abs()).max_element();
        let thin = to_view.to_cols_array_2d()[..3].iter().map(|c| Vec4::from(*c).length()).fold(f32::INFINITY, f32::min) * line.width * 0.5;
        let far = if eye.ortho { 1.0 } else { shadows::corners(lo, hi).map(|c| -to_view.transform_point3(c).z).into_iter().fold(0.0, f32::max) };
        let bytes = g.vbuf.size();
        if thin >= pixel * far || !(thin * far).is_finite() || bytes > self.device.limits().max_storage_buffer_binding_size {
            return None;
        }
        let vertices = (bytes / 32) as u32;
        let out = made_for(&mut self.bands, &self.device, order, bytes, self.frame_no);
        let u = BarsU { to_view: to_view.to_cols_array_2d(), pixel, radius: line.width * 0.5, ortho: eye.ortho as u32 as f32, vertices };
        let u = self.scratch.push(bytemuck::bytes_of(&u));
        let (layout, pipeline) = self.shared.bars();
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-bars"),
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: u.binding() },
                wgpu::BindGroupEntry { binding: 1, resource: middles.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: g.vbuf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out.as_entire_binding() },
            ],
        });
        let most = self.device.limits().max_compute_workgroups_per_dimension;
        let groups = vertices.div_ceil(64);
        let mut pass = enc.compute("r3d-bars");
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(groups.min(most), groups.div_ceil(most), 1);
        Some(out)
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

/// What the line of draw `order` is written into, `bytes` large.
fn made_for(bands: &mut HashMap<u32, (wgpu::Buffer, u64)>, device: &wgpu::Device, order: u32, bytes: u64, frame_no: u64) -> wgpu::Buffer {
    if !matches!(bands.get(&order), Some((b, _)) if b.size() == bytes) {
        let new = buffer(device, "r3d-band", bytes, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::VERTEX);
        if let Some((old, _)) = bands.insert(order, (new, frame_no)) {
            old.destroy();
        }
    }
    let out = bands.get_mut(&order).unwrap();
    out.1 = frame_no;
    out.0.clone()
}

impl Shared3D {
    pub(super) fn bars(&self) -> &(wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        self.bars.get_or_init(|| self.line_pass("r3d-bars", bare!(include_str!("../shaders/bars.wgsl")), 2))
    }

    pub(super) fn bands(&self) -> &(wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        self.bands.get_or_init(|| self.line_pass("r3d-bands", bare!(include_str!("../shaders/lines.wgsl")), 3))
    }

    /// A compute pass that reads a uniform block and `read` buffers, and writes one.
    fn line_pass(&self, label: &'static str, code: &'static str, read: u32) -> (wgpu::BindGroupLayout, wgpu::ComputePipeline) {
        let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(code.into()) });
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
            count: None,
        };
        let storage = |read_only| wgpu::BufferBindingType::Storage { read_only };
        let entries: Vec<_> = (0..read + 2).map(|k| entry(k, if k == 0 { wgpu::BufferBindingType::Uniform } else { storage(k <= read) })).collect();
        let layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some(label), entries: &entries });
        let pl = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(label), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some(label),
            layout: Some(&pl),
            module: &module,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        (layout, pipeline)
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
