//! Large colour pictures of 3D surfaces compressed on the GPU, to a quarter of the bytes (BC7, `shaders/bc7.wgsl`).

/// The fewest texels worth compressing: below it there is little to save.
const LEAST: u64 = 1 << 20;

pub struct Bc7 {
    layout: wgpu::BindGroupLayout,
    pipeline: wgpu::ComputePipeline,
}

/// Whether a picture of this size is compressed on `device`. A software adapter has no memory of its own to save.
pub fn compresses(device: &wgpu::Device, adapter: Option<wgpu::AdapterInfo>, w: u32, h: u32) -> bool {
    device.features().contains(wgpu::Features::TEXTURE_COMPRESSION_BC)
        && w as u64 * h as u64 >= LEAST
        && w % 4 == 0
        && h % 4 == 0
        && row(w) as u64 * (h / 4) as u64 * 16 <= device.limits().max_storage_buffer_binding_size
        && adapter.is_none_or(|a| a.device_type != wgpu::DeviceType::Cpu)
}

/// Blocks from one line of them to the next in the buffer they are copied from.
fn row(w: u32) -> u32 {
    w.div_ceil(4).next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT / 16)
}

impl Bc7 {
    pub fn new(device: &wgpu::Device) -> Bc7 {
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry { binding, visibility: wgpu::ShaderStages::COMPUTE, ty, count: None };
        let buffer = |ty| wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("bc7"),
            entries: &[
                entry(
                    0,
                    wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                ),
                entry(1, buffer(wgpu::BufferBindingType::Storage { read_only: false })),
                entry(2, buffer(wgpu::BufferBindingType::Uniform)),
            ],
        });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("bc7"),
            source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("shaders/bc7.wgsl")).into()),
        });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("bc7"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let pipeline = ms_render3d::kept::works(device, (), wgpu::ComputePipelineDescriptor {
            label: Some("bc7"),
            layout: Some(&pl),
            module: &module,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        Bc7 { layout, pipeline }
    }

    /// `map`, an `Rgba8Unorm` texture, compressed with all its levels. `map` must live until `enc` is submitted.
    pub fn encode(&self, device: &wgpu::Device, enc: &mut wgpu::CommandEncoder, map: &wgpu::Texture) -> wgpu::Texture {
        use wgpu::util::DeviceExt;
        let (w, h, mips) = (map.width(), map.height(), map.mip_level_count());
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("map3d-bc7"),
            size: map.size(),
            mip_level_count: mips,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Bc7RgbaUnormSrgb,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        // The first level's blocks take the most; each level is copied out before the next is written.
        let blocks = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("bc7"),
            size: row(w) as u64 * h.div_ceil(4) as u64 * 16,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        for l in 0..mips {
            let (lw, lh) = ((w >> l).max(1), (h >> l).max(1));
            let (bw, bh) = (lw.div_ceil(4), lh.div_ceil(4));
            let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("bc7"),
                contents: bytemuck::cast_slice(&[row(lw), 0, 0, 0]),
                usage: wgpu::BufferUsages::UNIFORM,
            });
            let view = map.create_view(&wgpu::TextureViewDescriptor {
                format: Some(wgpu::TextureFormat::Rgba8Unorm),
                base_mip_level: l,
                mip_level_count: Some(1),
                ..Default::default()
            });
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("bc7"),
                layout: &self.layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) },
                    wgpu::BindGroupEntry { binding: 1, resource: blocks.as_entire_binding() },
                    wgpu::BindGroupEntry { binding: 2, resource: uniform.as_entire_binding() },
                ],
            });
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("bc7"), timestamp_writes: None });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(bw.div_ceil(8), bh.div_ceil(8), 1);
            drop(pass);
            enc.copy_buffer_to_texture(
                wgpu::TexelCopyBufferInfo {
                    buffer: &blocks,
                    layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row(lw) * 16), rows_per_image: Some(bh) },
                },
                wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: l, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
                wgpu::Extent3d { width: bw * 4, height: bh * 4, depth_or_array_layers: 1 },
            );
        }
        tex
    }
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use wgpu::util::DeviceExt;

    use super::*;

    const READ: &str = "@group(0) @binding(0) var t: texture_2d<f32>;
        @group(0) @binding(1) var<storage, read_write> o: array<vec4f>;
        @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
            let s = textureDimensions(t);
            if (all(id.xy < s)) { o[id.y * s.x + id.x] = textureLoad(t, id.xy, 0); }
        }";

    /// Compresses a picture of one level and reads it back, as bytes.
    fn round_trip(device: &wgpu::Device, queue: &wgpu::Queue, rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
        let map = device.create_texture_with_data(
            queue,
            &wgpu::TextureDescriptor {
                label: None,
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            },
            Default::default(),
            rgba,
        );
        let mut enc = device.create_command_encoder(&Default::default());
        let packed = Bc7::new(device).encode(device, &mut enc, &map);
        let size = w as u64 * h as u64 * 16;
        let buffer = |usage| device.create_buffer(&wgpu::BufferDescriptor { label: None, size, usage, mapped_at_creation: false });
        let texels = buffer(wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC);
        let read = buffer(wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST);
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: None, source: wgpu::ShaderSource::Wgsl(READ.into()) });
        let pipeline = ms_render3d::kept::works(device, (), wgpu::ComputePipelineDescriptor {
            label: None,
            layout: None,
            module: &module,
            entry_point: None,
            compilation_options: Default::default(),
            cache: None,
        });
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&packed.create_view(&Default::default())) },
                wgpu::BindGroupEntry { binding: 1, resource: texels.as_entire_binding() },
            ],
        });
        let mut pass = enc.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(w.div_ceil(8), h.div_ceil(8), 1);
        drop(pass);
        enc.copy_buffer_to_buffer(&texels, 0, &read, 0, size);
        queue.submit([enc.finish()]);
        read.slice(..).map_async(wgpu::MapMode::Read, |m| m.unwrap());
        device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
        let mapped = read.slice(..).get_mapped_range().unwrap();
        let srgb = |v: f32| if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        let floats: &[f32] = bytemuck::cast_slice(&mapped);
        floats.iter().enumerate().map(|(i, &v)| (if i % 4 == 3 { v } else { srgb(v) } * 255.0).round() as u8).collect()
    }

    /// Decibels between two pictures, over the channels in `of`.
    fn likeness(a: &[u8], b: &[u8], of: std::ops::Range<usize>) -> f64 {
        let (mut sum, mut n) = (0f64, 0f64);
        for (i, (a, b)) in a.iter().zip(b).enumerate() {
            if of.contains(&(i % 4)) {
                sum += (*a as f64 - *b as f64).powi(2);
                n += 1.0;
            }
        }
        10.0 * (255f64.powi(2) / (sum / n).max(1e-9)).log10()
    }

    #[test]
    fn a_compressed_picture_looks_as_it_did() {
        let r = match pollster::block_on(crate::native::NativeRenderer::new(16, 16)) {
            Ok(r) => r,
            Err(e) => return eprintln!("skipped, no adapter: {e}"),
        };
        let (device, queue) = (r.device(), r.queue());
        if !device.features().contains(wgpu::Features::TEXTURE_COMPRESSION_BC) {
            return eprintln!("skipped, no BC textures here");
        }
        let (w, h) = (64u32, 60u32);
        let paint = |f: &dyn Fn(f32, f32) -> [f32; 4]| -> Vec<u8> {
            (0..w * h).flat_map(|i| f((i % w) as f32, (i / w) as f32).map(|v| v.round().clamp(0.0, 255.0) as u8)).collect()
        };
        let grain = |x: f32, y: f32| ((x * 12.9898 + y * 78.233).sin() * 43758.547).fract().abs() * 24.0 - 12.0;
        let wood = paint(&|x, y| {
            let v = 0.6 + 0.2 * (x * 0.3 + (y * 0.1).sin() * 3.0).sin();
            [190.0 * v + grain(x, y), 130.0 * v + grain(x, y), 80.0 * v + grain(x, y), 255.0]
        });
        let leaf = paint(&|x, y| {
            let inside = (x - 32.0).hypot(y - 30.0) < 20.0;
            if inside { [60.0 + x, 140.0 - y, 40.0, 255.0] } else { [0.0; 4] }
        });
        let flat = paint(&|_, _| [201.0, 77.0, 13.0, 255.0]);

        let back = round_trip(device, queue, &wood, w, h);
        assert!(back.chunks(4).all(|p| p[3] == 255), "an opaque picture stays opaque");
        let near = likeness(&wood, &back, 0..3);
        assert!(near > 41.0, "wood: {near:.1} dB");
        let back = round_trip(device, queue, &leaf, w, h);
        let (color, alpha) = (likeness(&leaf, &back, 0..3), likeness(&leaf, &back, 3..4));
        assert!(color > 30.0 && alpha > 50.0, "leaf: {color:.1} dB, alpha {alpha:.1} dB");
        let back = round_trip(device, queue, &flat, w, h);
        assert!(flat.iter().zip(&back).all(|(a, b)| a.abs_diff(*b) <= 1), "flat: {:?}", &back[..4]);
        drop(r);
        crate::native::release_device();
    }
}
