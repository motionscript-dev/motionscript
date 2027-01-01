//! Clip masks, packed into the layers of one texture.

use super::*;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct ClipGpu {
    region: [f32; 4],
    /// atlas texel x, y, layer
    atlas: [f32; 4],
    /// clip prim, parent (index + 1)
    link: [u32; 4],
}

/// R8 coverage masks of the frame's clips, one array layer per atlas page.
pub(super) struct ClipAtlas {
    dim: u32,
    layers: u32,
    pub(super) array_view: wgpu::TextureView,
    layer_views: Vec<wgpu::TextureView>,
    pub(super) _tex: wgpu::Texture,
}

impl ClipAtlas {
    pub(super) fn new(device: &wgpu::Device, dim: u32, layers: u32) -> ClipAtlas {
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("clip-atlas"),
            size: wgpu::Extent3d { width: dim, height: dim, depth_or_array_layers: layers.max(1) },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: CLIP_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let array_view = tex.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        });
        let layer_views = (0..layers.max(1))
            .map(|l| {
                tex.create_view(&wgpu::TextureViewDescriptor {
                    dimension: Some(wgpu::TextureViewDimension::D2),
                    base_array_layer: l,
                    array_layer_count: Some(1),
                    ..Default::default()
                })
            })
            .collect();
        ClipAtlas { dim, layers: layers.max(1), array_view, layer_views, _tex: tex }
    }
}

impl Gpu {
    /// Packs the frame's clip regions into the clip atlas, uploads the clip
    /// table and returns, per atlas layer, the clips drawn into it.
    pub(super) fn upload_clips(&mut self, frame: &Frame) -> Vec<Vec<u32>> {
        let sizes: Vec<[u32; 2]> = frame
            .clips
            .iter()
            .map(|c| [(c.rect[2] - c.rect[0]).max(1) as u32, (c.rect[3] - c.rect[1]).max(1) as u32])
            .collect();
        let max_dim = self.device.limits().max_texture_dimension_2d;
        let (place, pages) = pack(&sizes, max_dim);
        let dim = pages.iter().map(|p| p[0].max(p[1])).max().unwrap_or(1).max(PAGE).min(max_dim);
        let layers = pages.len().max(1) as u32;
        let mut rebuild = false;
        if self.clip_atlas.dim < dim || self.clip_atlas.layers < layers {
            let d = dim.max(self.clip_atlas.dim);
            let l = layers.max(self.clip_atlas.layers);
            std::mem::replace(&mut self.clip_atlas, ClipAtlas::new(&self.device, d, l))._tex.destroy();
            rebuild = true;
        }
        let table: Vec<ClipGpu> = frame
            .clips
            .iter()
            .enumerate()
            .map(|(i, c)| ClipGpu {
                region: [c.rect[0] as f32, c.rect[1] as f32, c.rect[2] as f32, c.rect[3] as f32],
                atlas: [place[i].1 as f32, place[i].2 as f32, place[i].0 as f32, 0.0],
                link: [c.prim, c.parent, 0, 0],
            })
            .collect();
        rebuild |= self.grow(6, (table.len().max(1) * std::mem::size_of::<ClipGpu>()) as u64);
        if !table.is_empty() {
            self.queue.write_buffer(&self.clip_buf, 0, bytemuck::cast_slice(&table));
        }
        if rebuild {
            self.rebuild_globals();
        }
        let mut per_page = vec![Vec::new(); pages.len()];
        for (i, p) in place.iter().enumerate() {
            per_page[p.0].push(i as u32);
        }
        per_page
    }
}

impl Exec<'_> {
    /// Renders every clip region's mask (its shape times its ancestors') into
    /// the clip atlas, one pass per layer, before anything samples it.
    pub(super) fn clip_masks(&mut self, frame: &Frame, pages: &[Vec<u32>]) {
        if frame.clips.is_empty() {
            return;
        }
        let dim = self.gpu.clip_atlas.dim as f32;
        let vp = self.uniforms.push(&ViewportU {
            size: [dim, dim],
            origin: [0.0, 0.0],
            offset: [0.0, 0.0],
            _pad: [0.0; 2],
            flags: self.flags,
        });
        for (layer, clips) in pages.iter().enumerate() {
            let mut pass = self
                .enc
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("clip-mask"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &self.gpu.clip_atlas.layer_views[layer],
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                })
                .forget_lifetime();
            self.passes += 1;
            pass.set_pipeline(&self.gpu.pipes.clip_mask);
            pass.set_bind_group(0, &self.gpu.globals_noclip, &[vp]);
            pass.set_bind_group(1, &self.gpu.no_image, &[]);
            // Instances are clip indices; draw runs of consecutive ones.
            let mut k = 0;
            while k < clips.len() {
                let start = clips[k];
                let mut end = start + 1;
                k += 1;
                while k < clips.len() && clips[k] == end {
                    end += 1;
                    k += 1;
                }
                pass.draw(0..6, start..end);
                self.draws += 1;
            }
        }
    }
}
