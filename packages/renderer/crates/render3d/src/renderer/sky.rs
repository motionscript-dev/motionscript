//! The environment: a sky shader or a panorama, and its blurred levels.

use super::*;

/// An equirectangular sky and its blurred levels.
pub(super) struct SkyTarget {
    pub view: wgpu::TextureView,
    pub levels: Vec<wgpu::TextureView>,
    pub texture: wgpu::Texture,
}

/// A panorama the host uploaded.
pub(super) enum EnvMap {
    /// As it came, with mips still to fill.
    Source(wgpu::Texture),
    Filtered(SkyTarget),
}

impl EnvMap {
    pub(super) fn destroy(&self) {
        match self {
            EnvMap::Source(t) => t.destroy(),
            EnvMap::Filtered(s) => s.texture.destroy(),
        }
    }
}

pub(super) const SKY_SIZE: (u32, u32) = (512, 256);

pub(super) const SKY_LEVELS: u32 = 6;

impl Renderer3D {
    pub(super) fn sky_target(&self, w: u32, h: u32) -> SkyTarget {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-sky"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: SKY_LEVELS,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let levels = (0..SKY_LEVELS)
            .map(|l| texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: l, mip_level_count: Some(1), ..Default::default() }))
            .collect();
        SkyTarget { view: texture.create_view(&Default::default()), levels, texture }
    }

    /// A panorama from the host: rows of linear RGBA half floats, top first.
    pub fn upload_environment(&mut self, id: u32, half: &[u8], w: u32, h: u32) {
        let (w, h) = (w.max(1), h.max(1));
        if half.len() < (w * h * 8) as usize || w.max(h) > self.device.limits().max_texture_dimension_2d {
            return;
        }
        let size = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-panorama"),
            size,
            mip_level_count: w.max(h).ilog2() + 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        self.queue.write_texture(
            texture.as_image_copy(),
            &half[..(w * h * 8) as usize],
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 8), rows_per_image: None },
            size,
        );
        // A scene shows one at a time.
        self.env_maps.drain().for_each(|(_, old)| old.destroy());
        self.env_maps.insert(id, EnvMap::Source(texture));
    }

    /// Panorama `id` as a sky's map, filtered the first time a frame asks for it.
    pub(super) fn env_map(&mut self, enc: &mut Recorder, id: u32) -> Option<wgpu::TextureView> {
        if let Some(EnvMap::Source(source)) = self.env_maps.get(&id) {
            let source = source.clone();
            Self::fill_mips(&self.shared, &source, enc);
            let view = source.create_view(&Default::default());
            let w = source.width().clamp(512, 4096);
            let target = self.sky_target(w, w / 2);
            let sh = &self.shared;
            sh.passes.draw(&self.queue, enc, "fs_copy", &target.levels[0], &view, &sh.white, &sh.sky_sampler, [0.0; 4], [0.0; 4]);
            let texels = (source.width() * source.height()) as f32;
            for l in 1..SKY_LEVELS as usize {
                // A sharper level is larger and its lobe narrower: fewer samples do.
                let samples = [16.0, 32.0, 64.0, 128.0, 256.0][(l - 1).min(4)];
                sh.passes.draw(&self.queue, enc, "fs_prefilter", &target.levels[l], &view, &sh.white, &sh.sky_sampler, [Self::level_roughness(l), samples, texels, 0.0], [0.0; 4]);
            }
            self.env_maps.insert(id, EnvMap::Filtered(target));
        }
        match self.env_maps.get(&id) {
            Some(EnvMap::Filtered(s)) => Some(s.view.clone()),
            _ => None,
        }
    }

    pub(super) fn level_roughness(l: usize) -> f32 {
        l as f32 / (SKY_LEVELS - 1) as f32
    }

    /// Draws the sky shader into its map and filters its levels. `None` while it can't be drawn.
    pub(super) fn draw_sky(&mut self, enc: &mut Recorder, shader: &ShaderUse, programs: &Programs3D) -> Option<wgpu::TextureView> {
        let program = programs.get(&shader.program).cloned()?;
        if self.sky.is_none() {
            self.sky = Some(self.sky_target(SKY_SIZE.0, SKY_SIZE.1));
        }
        let engine: [f32; 8] = [shader.time, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let params: &[u8] = bytemuck::cast_slice(&shader.params);
        let (buf, at) = self.small_uniforms(&[(params, program.source.params_size.max(16) as u64), (bytemuck::cast_slice(&engine), 32)]);
        let group = self.user_group(&program, shader, &buf, 32, &self.no_order)?;
        let pipeline = self.full_pipeline(&program, "ms_fs_sky", true);
        let sky = self.sky.as_ref().unwrap();
        {
            let mut pass = enc.over("r3d-sky", &sky.levels[0], false);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[at[0], at[1]]);
            pass.draw(0..3, 0..1);
        }
        for l in 1..SKY_LEVELS as usize {
            self.shared.passes.draw(&self.queue, enc, "fs_prefilter", &sky.levels[l], &sky.levels[0], &self.shared.white, &self.shared.sky_sampler, [Self::level_roughness(l), 96.0, 0.0, 0.0], [0.0; 4]);
        }
        Some(sky.view.clone())
    }

    pub(super) fn sky_levels() -> f32 {
        SKY_LEVELS as f32
    }
}
