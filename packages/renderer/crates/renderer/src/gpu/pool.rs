//! Offscreen textures, kept between frames and handed out by size.

use super::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum TexClass {
    /// Working colour: the canvas target, atlas pages, blur temps.
    Single,
}

pub(super) struct PoolTex {
    /// Never reused, so caches can key on it across frames.
    pub(super) id: u64,
    pub(super) tex: wgpu::Texture,
    pub(super) view: wgpu::TextureView,
    pub(super) w: u32,
    pub(super) h: u32,
    class: TexClass,
    in_use: bool,
    last_used: u64,
}

#[derive(Default)]
pub struct Pool {
    pub(super) items: Vec<PoolTex>,
    frame: u64,
    pub created: u32,
    next_id: u64,
    /// Bumped whenever a texture is destroyed; bind groups made before are stale.
    pub generation: u64,
}

pub(super) fn bucket(v: u32) -> u32 {
    // Coarse size classes so targets of slightly different sizes share textures.
    if v <= 256 { v.div_ceil(64) * 64 } else { v.div_ceil(256) * 256 }
}

impl Pool {
    pub(super) fn acquire(&mut self, device: &wgpu::Device, w: u32, h: u32, class: TexClass) -> usize {
        self.acquire_fit(device, w, h, class, false)
    }

    fn acquire_fit(&mut self, device: &wgpu::Device, w: u32, h: u32, class: TexClass, exact: bool) -> usize {
        let (bw, bh) = if exact { (w, h) } else { (bucket(w.max(1)), bucket(h.max(1))) };
        let need = bw as u64 * bh as u64;
        // Best fit among free textures that are large enough, with bounded waste.
        let best = self
            .items
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.in_use && t.class == class)
            .filter(|(_, t)| if exact { t.w == bw && t.h == bh } else { t.w >= bw && t.h >= bh })
            .map(|(i, t)| (i, t.w as u64 * t.h as u64))
            .filter(|&(_, area)| area <= need * 4)
            .min_by_key(|&(_, area)| area)
            .map(|(i, _)| i);
        if let Some(i) = best {
            self.items[i].in_use = true;
            self.items[i].last_used = self.frame;
            return i;
        }
        let (format, samples, usage) = match class {
            TexClass::Single => (
                WORK_FORMAT,
                1,
                wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_SRC
                    | wgpu::TextureUsages::COPY_DST,
            ),
        };
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("pooled"),
            size: wgpu::Extent3d { width: bw, height: bh, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: samples,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage,
            view_formats: &[],
        });
        let view = tex.create_view(&Default::default());
        self.created += 1;
        self.next_id += 1;
        self.items.push(PoolTex { id: self.next_id, tex, view, w: bw, h: bh, class, in_use: true, last_used: self.frame });
        self.items.len() - 1
    }

    pub(super) fn end_frame(&mut self) {
        self.frame += 1;
        let frame = self.frame;
        let before = self.items.len();
        self.items.retain(|t| {
            let keep = t.in_use || frame - t.last_used < 30;
            if !keep {
                t.tex.destroy();
            }
            keep
        });
        if self.items.len() != before {
            self.generation += 1;
        }
        for t in &mut self.items {
            t.in_use = false;
        }
    }

    pub fn bytes(&self) -> u64 {
        self.items
            .iter()
            .map(|t| {
                let per = match t.class {
                    TexClass::Single => 8,
                };
                t.w as u64 * t.h as u64 * per
            })
            .sum()
    }

    pub fn count(&self) -> usize {
        self.items.len()
    }
}
