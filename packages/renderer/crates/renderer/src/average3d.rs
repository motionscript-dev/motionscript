//! The average a 3D picture gets where the frame is drawn larger than what is written and averaged down (an export): as light,
//! as the picture averages its own samples, where the frame's average is of stored values and would thin a bright line on
//! black. 2D is left to the frame's average, which it matches as it is.

use crate::frame::{Frame, Op, PROJECTIVE};
use crate::gpu::IMAGE_FORMAT;
use crate::scene::GpuPaint;

/// How far off a pixel's place a picture may lie and still be on it.
const NEAR: f64 = 0.02;

/// `n` by `n` pixels of the frame are averaged into one, and a picture's first pixel is `first` into such a block.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Grid {
    pub n: u32,
    pub first: [u32; 2],
}

impl Grid {
    /// Where image `id` (`size` px) lies in `frame`; none where its pixels aren't the frame's own, or it lies in several ways.
    pub fn of(n: u32, id: u32, size: [u32; 2], paints: &[GpuPaint], frame: &Frame) -> Option<Grid> {
        let mut found = None;
        for op in frame.targets.iter().flat_map(|t| &t.ops) {
            let Op::Prims { start, count, image, .. } = *op else { continue };
            if image != id {
                continue;
            }
            for p in &frame.prims[start as usize..(start + count) as usize] {
                if p.info[0] & PROJECTIVE != 0 {
                    return None;
                }
                let at = first_pixel(p.m, p.t, paints.get(p.info[1] as usize)?, size)?;
                let grid = Grid { n, first: at.map(|v| v.rem_euclid(n as i64) as u32) };
                if found.is_some_and(|f| f != grid) {
                    return None;
                }
                found = Some(grid);
            }
        }
        found
    }
}

/// The frame's pixel a picture's first one is drawn on, where each of its pixels is drawn on one.
fn first_pixel(m: [f32; 4], t: [f32; 4], paint: &GpuPaint, size: [u32; 2]) -> Option<[i64; 2]> {
    let [a, b, c, d] = m.map(f64::from);
    let g = paint.geom.map(f64::from);
    let det = a * d - b * c;
    if det == 0.0 {
        return None;
    }
    // Device to local, then local to the picture's pixels.
    let inv = [d / det, -b / det, -c / det, a / det];
    let mut out = [0; 2];
    for axis in 0..2 {
        let s = size[axis] as f64;
        let across = [g[axis] * inv[0] + g[2 + axis] * inv[1], g[axis] * inv[2] + g[2 + axis] * inv[3]].map(|v| v * s);
        let own = [(axis == 0) as u32 as f64, (axis == 1) as u32 as f64];
        if (0..2).any(|k| (across[k] - own[k]).abs() * size[k] as f64 > NEAR) {
            return None;
        }
        let first = across[0] * t[0] as f64 + across[1] * t[1] as f64 - paint.color[axis] as f64 * s;
        if (first - first.round()).abs() > NEAR {
            return None;
        }
        out[axis] = first.round() as i64;
    }
    Some(out)
}

#[derive(Default)]
pub(crate) struct Averager {
    made: Option<(wgpu::BindGroupLayout, wgpu::RenderPipeline, wgpu::RenderPipeline)>,
    /// The averages alone, one to a block; as large as the largest picture's.
    small: Option<wgpu::Texture>,
    /// Outgrown, and still to be read by what is recorded.
    outgrown: Vec<wgpu::Texture>,
}

impl Averager {
    /// Averages `picture` (`size` px) in place. `under`: the plain colour painted under it, where that is known.
    pub fn record(&mut self, device: &wgpu::Device, enc: &mut wgpu::CommandEncoder, picture: &wgpu::TextureView, size: [u32; 2], grid: Grid, under: [f32; 4]) {
        let (layout, average, spread) = self.made.get_or_insert_with(|| make(device));
        let blocks = [0, 1].map(|k| (size[k] + grid.first[k]).div_ceil(grid.n));
        let have = self.small.as_ref().map_or([0; 2], |t| [t.width(), t.height()]);
        if have[0] < blocks[0] || have[1] < blocks[1] {
            self.outgrown.extend(self.small.take());
            self.small = Some(device.create_texture(&wgpu::TextureDescriptor {
                label: Some("average3d"),
                size: wgpu::Extent3d { width: have[0].max(blocks[0]), height: have[1].max(blocks[1]), depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: IMAGE_FORMAT,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            }));
        }
        let small = self.small.as_ref().unwrap().create_view(&Default::default());
        let mut words = [grid.n, 0, grid.first[0], grid.first[1], size[0], size[1], 0, 0, 0, 0, 0, 0];
        words[8..].copy_from_slice(&under.map(f32::to_bits));
        let uniform = wgpu::util::DeviceExt::create_buffer_init(device, &wgpu::util::BufferInitDescriptor { label: Some("average3d"), contents: bytemuck::cast_slice(&words), usage: wgpu::BufferUsages::UNIFORM });
        for (from, to, pipeline, [w, h]) in [(picture, &small, &*average, blocks), (&small, picture, &*spread, size)] {
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("average3d"),
                layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(from) },
                    wgpu::BindGroupEntry { binding: 1, resource: uniform.as_entire_binding() },
                ],
            });
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("average3d"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: to,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_viewport(0.0, 0.0, w as f32, h as f32, 0.0, 1.0);
            pass.set_scissor_rect(0, 0, w, h);
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    /// What was recorded is submitted.
    pub fn submitted(&mut self) {
        self.outgrown.drain(..).for_each(|t| t.destroy());
    }

    /// Gives its memory back.
    pub fn free(&mut self) {
        self.submitted();
        self.small.take().iter().for_each(wgpu::Texture::destroy);
    }
}

fn make(device: &wgpu::Device) -> (wgpu::BindGroupLayout, wgpu::RenderPipeline, wgpu::RenderPipeline) {
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("average3d"), source: wgpu::ShaderSource::Wgsl(include_str!("shaders/average3d.wgsl").into()) });
    let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("average3d"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            },
        ],
    });
    let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("average3d"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
    let pipeline = |entry: &str| {
        ms_render3d::kept::draws(device, (), wgpu::RenderPipelineDescriptor {
            label: Some("average3d"),
            layout: Some(&pl),
            vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: IMAGE_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
            }),
            multiview_mask: None,
            cache: None,
        })
    };
    let (average, spread) = (pipeline("fs_average"), pipeline("fs_spread"));
    (layout, average, spread)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paint(w: f32, h: f32) -> GpuPaint {
        GpuPaint { geom: [1.0 / w, 0.0, 0.0, 1.0 / h], ..Default::default() }
    }

    #[test]
    fn finds_the_pixel_a_picture_starts_on() {
        // 100 by 50 drawn twice as large, 31 and -7 px in.
        assert_eq!(first_pixel([2.0, 0.0, 0.0, 2.0], [31.0, -7.0, 1.0, 0.0], &paint(100.0, 50.0), [200, 100]), Some([31, -7]));
    }

    #[test]
    fn a_picture_between_pixels_or_turned_has_none() {
        let of = |m, t| first_pixel(m, t, &paint(100.0, 50.0), [200, 100]);
        assert_eq!(of([2.0, 0.0, 0.0, 2.0], [31.5, 0.0, 1.0, 0.0]), None);
        assert_eq!(of([1.9, 0.0, 0.0, 2.0], [0.0; 4]), None);
        assert_eq!(of([0.0, 2.0, -2.0, 0.0], [0.0; 4]), None);
        assert_eq!(of([-2.0, 0.0, 0.0, 2.0], [0.0; 4]), None);
    }
}
