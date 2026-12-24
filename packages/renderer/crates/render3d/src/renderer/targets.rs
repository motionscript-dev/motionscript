//! The images a frame is drawn into, kept while its size holds.

use super::*;

/// The opaque scene three renders for transmissive materials: an MSAA
/// half-float target, resolved into a mipmapped texture (three's
/// `transmissionRenderTarget`, sampled with roughness-based lods).
pub(super) struct TransmissionTarget {
    pub(super) w: u32,
    pub(super) h: u32,
    pub(super) msaa: wgpu::TextureView,
    pub(super) view: wgpu::TextureView,
    pub(super) mips: Vec<wgpu::TextureView>,
    /// Bind groups sampling level `i` (to draw level `i + 1`).
    pub(super) blits: Vec<wgpu::BindGroup>,
    /// The MSAA and resolved textures, destroyed with the target.
    pub(super) textures: [wgpu::Texture; 2],
}

/// HDR images a frame passes through: an optional MSAA target and single-sample textures.
pub(super) struct HdrTarget {
    pub w: u32,
    pub h: u32,
    pub msaa: wgpu::TextureView,
    pub views: Vec<wgpu::TextureView>,
    pub textures: Vec<wgpu::Texture>,
}

impl Renderer3D {
    /// `read_depth`: a pass reads the depth buffer after it is drawn (`scene_depth`).
    pub(super) fn ensure_targets(&mut self, w: u32, h: u32, read_depth: bool) {
        if matches!(&self.targets, Some((tw, th, .., readable)) if *tw == w && *th == h && (*readable || !read_depth)) {
            return;
        }
        if let Some((.., old, _)) = self.targets.take() {
            old.iter().for_each(wgpu::Texture::destroy);
        }
        let make = |format, label, usage| {
            self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: SAMPLE_COUNT,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage,
                view_formats: &[],
            })
        };
        let none = wgpu::TextureUsages::empty();
        let color = make(self.format, "r3d-msaa", none);
        let depth = make(DEPTH_FORMAT, "r3d-depth", if read_depth { wgpu::TextureUsages::TEXTURE_BINDING } else { none });
        self.targets = Some((w, h, color.create_view(&Default::default()), depth.create_view(&Default::default()), [color, depth], read_depth));
    }

    pub(super) fn ensure_shadow_maps(&mut self, layers: u32, size: u32) {
        let layers = layers.max(1);
        let size = size.max(1);
        if matches!(&self.shadow_tex, Some((_, _, l, s, _)) if *l == layers && *s == size) {
            return;
        }
        if let Some((t, ..)) = self.shadow_tex.take() {
            t.destroy();
        }
        let tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-shadow-maps"),
            size: wgpu::Extent3d { width: size, height: size, depth_or_array_layers: layers },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = tex.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        });
        let layer_views = (0..layers)
            .map(|k| {
                tex.create_view(&wgpu::TextureViewDescriptor {
                    dimension: Some(wgpu::TextureViewDimension::D2),
                    base_array_layer: k,
                    array_layer_count: Some(1),
                    ..Default::default()
                })
            })
            .collect();
        self.shadow_tex = Some((tex, view, layers, size, layer_views));
    }

    /// three's transmission render target at the viewport size: 4x MSAA,
    /// half float, resolved into a full mip chain.
    pub(super) fn ensure_transmission(&mut self, w: u32, h: u32) {
        if matches!(&self.transmission, Some(t) if t.w == w && t.h == h) {
            return;
        }
        if let Some(old) = self.transmission.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.transmission = Some(self.mip_target("r3d-transmission", w, h));
    }

    /// The mirror's picture: the same kind of target as the transmission's.
    pub(super) fn ensure_mirror(&mut self, w: u32, h: u32) {
        if matches!(&self.mirror, Some(t) if t.w == w && t.h == h) {
            return;
        }
        if let Some(old) = self.mirror.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        self.mirror = Some(self.mip_target("r3d-mirror", w, h));
    }

    pub(super) fn mip_target(&self, label: &str, w: u32, h: u32) -> TransmissionTarget {
        let levels = 32 - w.max(h).leading_zeros();
        let tex = |samples, levels, usage| {
            self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: levels,
                sample_count: samples,
                dimension: wgpu::TextureDimension::D2,
                format: HDR_FORMAT,
                usage,
                view_formats: &[],
            })
        };
        let msaa_tex = tex(SAMPLE_COUNT, 1, wgpu::TextureUsages::RENDER_ATTACHMENT);
        let msaa = msaa_tex.create_view(&Default::default());
        let resolved = tex(1, levels, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING);
        let mips: Vec<wgpu::TextureView> = (0..levels)
            .map(|l| {
                resolved.create_view(&wgpu::TextureViewDescriptor {
                    base_mip_level: l,
                    mip_level_count: Some(1),
                    ..Default::default()
                })
            })
            .collect();
        let sh = &self.shared;
        let blits = mips[..mips.len() - 1]
            .iter()
            .map(|src| {
                self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("r3d-mip"),
                    layout: &sh.mip_layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&sh.sampler) },
                    ],
                })
            })
            .collect();
        let view = resolved.create_view(&Default::default());
        TransmissionTarget { w, h, msaa, view, mips, blits, textures: [msaa_tex, resolved] }
    }

    /// Fills a resolved target's mips, each level from the one above.
    pub(super) fn draw_mips(&self, encoder: &mut Recorder, t: &TransmissionTarget) {
        for (level, src) in t.blits.iter().enumerate() {
            let mut pass = encoder.over("r3d-mip", &t.mips[level + 1], false);
            pass.set_pipeline(&self.shared.mip_pipeline);
            pass.set_bind_group(0, src, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    pub(super) fn ensure_hdr(target: &mut Option<HdrTarget>, device: &wgpu::Device, w: u32, h: u32, count: usize) {
        if matches!(target, Some(t) if t.w == w && t.h == h && t.views.len() == count) {
            return;
        }
        if let Some(old) = target.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        let tex = |samples, usage| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some("r3d-hdr"),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: samples,
                dimension: wgpu::TextureDimension::D2,
                format: HDR_FORMAT,
                usage,
                view_formats: &[],
            })
        };
        let msaa = tex(SAMPLE_COUNT, wgpu::TextureUsages::RENDER_ATTACHMENT);
        let mut textures: Vec<wgpu::Texture> = (0..count).map(|_| tex(1, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING)).collect();
        let views = textures.iter().map(|t| t.create_view(&Default::default())).collect();
        let msaa_view = msaa.create_view(&Default::default());
        textures.push(msaa);
        *target = Some(HdrTarget { w, h, msaa: msaa_view, views, textures });
    }

    pub(super) fn ensure_depth_copy(&mut self, w: u32, h: u32) {
        if matches!(&self.depth_copy, Some((dw, dh, ..)) if *dw == w && *dh == h) {
            return;
        }
        if let Some((.., t)) = self.depth_copy.take() {
            t.destroy();
        }
        let t = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-depth-copy"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::R32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        self.depth_copy = Some((w, h, t.create_view(&Default::default()), t));
    }
}
