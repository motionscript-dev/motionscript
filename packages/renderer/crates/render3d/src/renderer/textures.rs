//! The textures materials read, and their bind groups.

use super::*;

pub(crate) fn sampler_key(m: &MapDesc) -> u8 {
    m.wrap_s | (m.wrap_t << 2) | ((m.mag_nearest as u8) << 4) | ((m.min_nearest as u8) << 5) | (m.anisotropy << 6)
}

/// A material's textures: (id, sampler key) of the `map` and of the toon
/// `gradientMap`, then of the other maps; `WHITE` stands in for any.
pub(super) type MapKey = [(u32, u8); MAP_SLOTS];

pub(super) const NO_MAPS: MapKey = [WHITE; MAP_SLOTS];

/// `map`, `gradientMap`, the six other maps, then the anisotropy, iridescence thickness and displacement maps.
pub(super) const MAP_SLOTS: usize = 11;

pub(super) const WHITE: (u32, u8) = (u32::MAX, 0);

impl Renderer3D {
    /// Uploads straight-alpha RGBA8 rows (first row at v = 0) as texture `id`,
    /// with a full mip chain filtered as WebGL's `generateMipmap` does (in
    /// linear light for sRGB). `srgb` decodes on sampling, as three's
    /// `SRGBColorSpace` textures do. The test entry's path; the 2D graph uses
    /// [`set_texture_view`](Self::set_texture_view).
    pub fn upload_texture(&mut self, id: u32, rgba: &[u8], width: u32, height: u32, srgb: bool) {
        let view = upload_rgba(&self.device, &self.queue, rgba, width, height, srgb, true);
        self.set_texture_view(id, view);
    }

    /// Binds a caller-owned view (an image, or a 2D layer region for
    /// `Tex.surface`) as texture `id`: the zero-copy seam. An sRGB map wants
    /// an `*Srgb` view so sampling decodes, and a mip chain if its sampler
    /// minifies with mipmaps.
    pub fn set_texture_view(&mut self, id: u32, view: wgpu::TextureView) {
        self.textures.insert(id, view);
        let gone = self.stacks.retire(self.frame_no, Some(id), &mut self.textures);
        self.forget_textures(&gone);
        self.forget_textures(&[id]);
    }

    pub fn remove_texture(&mut self, id: u32) {
        if id == WHITE.0 {
            return;
        }
        self.textures.remove(&id);
        let gone = self.stacks.retire(self.frame_no, Some(id), &mut self.textures);
        self.forget_textures(&gone);
        self.forget_textures(&[id]);
    }

    /// Drops the bind groups that bind any of `ids`.
    pub(super) fn forget_textures(&mut self, ids: &[u32]) {
        if ids.is_empty() {
            return;
        }
        self.map_groups.retain(|k, _| k.iter().all(|m| !ids.contains(&m.0)));
        self.user_map_groups.retain(|k, _| k.iter().all(|m| !ids.contains(&m.0)));
    }

    pub(super) fn map_group(&mut self, key: MapKey, user: bool) {
        let groups = if user { &self.user_map_groups } else { &self.map_groups };
        if groups.contains_key(&key) {
            return;
        }
        let used = if user { &key[..2] } else { &key[..] };
        let views: Vec<&wgpu::TextureView> = used.iter().filter_map(|m| self.textures.get(&m.0)).collect();
        if views.len() != used.len() {
            return;
        }
        let samplers: Vec<wgpu::Sampler> = used.iter().map(|m| self.shared.sampler(m.1)).collect();
        let entries: Vec<wgpu::BindGroupEntry> = views
            .iter()
            .zip(&samplers)
            .enumerate()
            .flat_map(|(i, (view, sampler))| {
                [
                    wgpu::BindGroupEntry { binding: i as u32 * 2, resource: wgpu::BindingResource::TextureView(view) },
                    wgpu::BindGroupEntry { binding: i as u32 * 2 + 1, resource: wgpu::BindingResource::Sampler(sampler) },
                ]
            })
            .collect();
        let layout = if user { &self.shared.map_layout } else { &self.shared.maps_layout };
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-map"), layout, entries: &entries });
        if user { &mut self.user_map_groups } else { &mut self.map_groups }.insert(key, group);
    }
}
