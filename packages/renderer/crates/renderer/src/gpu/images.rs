//! Uploaded images and video frames, and their smaller levels.

use super::*;

/// Box-filters one mip level into the next (bilinear sample at the centre of
/// each 2×2 block).
pub(super) const MIP_WGSL: &str = r#"
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
    let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
    var o: V;
    o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
    o.uv = vec2f(p.x, 1.0 - p.y);
    return o;
}
@fragment fn fs(in: V) -> @location(0) vec4f {
    return textureSampleLevel(src, samp, in.uv, 0.0);
}
// Premultiplied → straight alpha, texel for texel (3D maps are straight, as
// three's textures are).
@fragment fn fs_unpremul(in: V) -> @location(0) vec4f {
    let c = textureLoad(src, vec2i(in.pos.xy), 0);
    return select(vec4f(0.0), vec4f(c.rgb / c.a, c.a), c.a > 0.0);
}
// A normal map: directions of length one, with the root of how much those a texel stands for differ in alpha
// (`mean_normal` in ms-render3d's shared.rs, for a data texture).
fn direction(rgb: vec3f) -> vec3f {
    let n = rgb * 2.0 - 1.0;
    let l = length(n);
    return select(vec3f(0.0, 0.0, 1.0), n / l, l > 1e-4);
}
@fragment fn fs_normal(in: V) -> @location(0) vec4f {
    let c = textureLoad(src, vec2i(in.pos.xy), 0);
    return vec4f(direction(c.rgb / max(c.a, 1e-4)) * 0.5 + 0.5, 0.0);
}
@fragment fn fs_normal_mip(in: V) -> @location(0) vec4f {
    // The four texels under this one, each at its centre.
    let q = 0.25 * fwidth(in.uv);
    var mean = vec3f(0.0);
    var spread = 0.0;
    for (var i = 0u; i < 4u; i++) {
        let side = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
        let t = textureSampleLevel(src, samp, in.uv + q * side, 0.0);
        mean += direction(t.rgb) * 0.25;
        spread += t.a * t.a * 0.25;
    }
    spread += max(1.0 - dot(mean, mean), 0.0);
    return vec4f(direction(mean * 0.5 + 0.5) * 0.5 + 0.5, sqrt(spread));
}
"#;

/// An uploaded image or video frame.
pub(super) struct GpuImage {
    pub(super) tex: wgpu::Texture,
    pub(super) w: u32,
    pub(super) h: u32,
    pub(super) mips: u32,
    pub(super) group: wgpu::BindGroup,
    /// A new number from `Gpu::changes` whenever the pixels change (an upload, a surface render);
    /// never reused, so a binding that saw it bound this content's map.
    pub(super) generation: u64,
    /// Its pixels are gone from the GPU: only 3D reads them, from its maps.
    pub(super) spent: bool,
}

impl Gpu {
    /// Uploads (or replaces) image `id` from a browser image source with a
    /// GPU copy (no readback). Video frames reuse their texture when the size
    /// is unchanged; `mipmaps` builds a mip chain for minified sampling.
    #[cfg(target_arch = "wasm32")]
    pub fn upload_image(&mut self, id: u32, source: wgpu::ExternalImageSource, w: u32, h: u32, mipmaps: bool) {
        let mips = if mipmaps { 32 - w.max(h).max(1).leading_zeros() } else { 1 };
        self.ensure_image(id, w, h, mips);
        self.upload_external(id, source, w, h);
    }

    /// Takes the still pictures that are maps now off the GPU, where nothing else reads them: their maps are all that is drawn.
    pub(super) fn spend(&mut self) {
        let ids: std::collections::BTreeSet<u32> = self.maps3d.keys().map(|k| k.0).filter(|id| !self.held.contains(id)).collect();
        for id in ids {
            // A surface and a video's frame, which have no smaller levels, come anew.
            let Some(Some(img)) = self.images.get(id as usize) else { continue };
            if img.spent || img.mips <= 1 {
                continue;
            }
            let (w, h, mips, generation) = (img.w, img.h, img.mips, img.generation);
            img.tex.destroy();
            let tex = self.no_texture.texture().clone();
            self.images[id as usize] = Some(GpuImage { tex, w, h, mips, group: self.no_image.clone(), generation, spent: true });
        }
    }

    /// Image `id` is read other than as a map it has: it stays from now on. False while its pixels aren't there.
    pub(super) fn hold(&mut self, id: u32) -> bool {
        let Some(Some(img)) = self.images.get(id as usize) else { return true };
        if img.mips <= 1 {
            return true;
        }
        let spent = img.spent;
        self.held.insert(id);
        if spent && !self.restore(id) {
            self.wanted.insert(id);
            return false;
        }
        #[cfg(feature = "native")]
        self.pixels.remove(&id);
        true
    }

    #[cfg(not(feature = "native"))]
    fn restore(&mut self, _id: u32) -> bool {
        false
    }

    /// Holds what `frame` draws from.
    pub fn hold_images(&mut self, frame: &Frame) {
        // Natively a held image's pixels needn't be kept beside it.
        if !cfg!(feature = "native") && self.bindings3d.is_empty() && !self.images.iter().flatten().any(|i| i.spent) {
            return;
        }
        for id in frame.images() {
            if matches!(self.images.get(id as usize), Some(Some(i)) if i.mips > 1 && (i.spent || !self.held.contains(&id))) {
                self.hold(id);
            }
        }
    }

    /// Whether an image must be uploaded again before the frame is whole.
    pub fn wants_images(&self) -> bool {
        !self.wanted.is_empty()
    }

    /// Hands out the images to upload again.
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn wanted_images(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.wanted).into_iter().collect()
    }

    /// How many times image `id`'s content has changed (0 when it has none).
    pub fn image_generation(&self, id: u32) -> u64 {
        self.images.get(id as usize).and_then(|i| i.as_ref()).map_or(0, |i| i.generation)
    }

    /// Image `id`'s pixels changed.
    pub(super) fn touch_image(&mut self, id: u32) {
        self.changes += 1;
        if let Some(Some(img)) = self.images.get_mut(id as usize) {
            img.generation = self.changes;
        }
    }

    /// Image `id`'s texture and bind group, (re)made when its size or mip
    /// count changes.
    pub(super) fn ensure_image(&mut self, id: u32, w: u32, h: u32, mips: u32) {
        let i = id as usize;
        if self.images.len() <= i {
            self.images.resize_with(i + 1, || None);
        }
        let reuse = matches!(&self.images[i], Some(img) if img.w == w && img.h == h && img.mips == mips && !img.spent);
        if !reuse {
            if let Some(old) = self.images[i].take().filter(|old| !old.spent) {
                old.tex.destroy();
            }
            let tex = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("image"),
                size: wgpu::Extent3d { width: w.max(1), height: h.max(1), depth_or_array_layers: 1 },
                mip_level_count: mips,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: IMAGE_FORMAT,
                usage: wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_DST
                    | wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            });
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("image"),
                layout: &self.image_layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(&tex.create_view(&Default::default())),
                    },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.image_sampler) },
                ],
            });
            self.images[i] = Some(GpuImage { tex, w, h, mips, group, generation: 0, spent: false });
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn upload_external(&mut self, id: u32, source: wgpu::ExternalImageSource, w: u32, h: u32) {
        self.touch_image(id);
        let img = self.images[id as usize].as_ref().unwrap();
        self.queue.copy_external_image_to_texture(
            &wgpu::CopyExternalImageSourceInfo { source, origin: wgpu::Origin2d::ZERO, flip_y: false },
            wgpu::CopyExternalImageDestInfo {
                texture: &img.tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
                color_space: wgpu::PredefinedColorSpace::Srgb,
                premultiplied_alpha: true,
            },
            wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        );
        self.build_mips(id);
    }

    /// Fills image `id`'s mip levels below 0 from level 0.
    pub(super) fn build_mips(&mut self, id: u32) {
        let img = self.images[id as usize].as_ref().unwrap();
        if img.mips > 1 {
            let mut enc = self.device.create_command_encoder(&Default::default());
            for level in 1..img.mips {
                let src = img.tex.create_view(&wgpu::TextureViewDescriptor {
                    base_mip_level: level - 1,
                    mip_level_count: Some(1),
                    ..Default::default()
                });
                let dst = img.tex.create_view(&wgpu::TextureViewDescriptor {
                    base_mip_level: level,
                    mip_level_count: Some(1),
                    ..Default::default()
                });
                let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("mip"),
                    layout: &self.mip_layout,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&src) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    ],
                });
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("mip"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &dst,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.pipes.mip);
                pass.set_bind_group(0, &group, &[]);
                pass.draw(0..3, 0..1);
            }
            self.queue.submit([enc.finish()]);
        }
    }

    pub fn free_image(&mut self, id: u32) {
        self.drop_scene3d(id);
        self.maps3d.retain(|(i, _), m| {
            if *i == id {
                m.tex.destroy();
            }
            *i != id
        });
        // Scenes sampling its (destroyed) maps let go of them, and bind afresh if the image returns.
        for (scene, list) in &mut self.bindings3d {
            for b in list.iter_mut().filter(|b| b.image == id) {
                if let Some(r) = self.scenes3d.get_mut(scene) {
                    r.remove_texture(b.tex);
                }
                b.seen = 0;
            }
        }
        self.held.remove(&id);
        self.wanted.remove(&id);
        #[cfg(feature = "native")]
        self.pixels.remove(&id);
        if let Some(slot) = self.images.get_mut(id as usize)
            && let Some(img) = slot.take()
            && !img.spent
        {
            img.tex.destroy();
        }
    }
}
