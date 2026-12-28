//! The textures materials read, and their bind groups.

use super::*;

/// What a picture's texels are, which decides how they are read and how its smaller levels are made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TextureKind {
    /// Measurements, averaged as they are.
    Data,
    /// sRGB, averaged in linear light.
    Color,
    /// A tangent-space normal: averaged as directions, with how much those a texel stands for differ in alpha.
    Normal,
}

impl TextureKind {
    /// As the hosts number them (`web/src/r3d/textures.ts`).
    pub fn of(n: u32) -> TextureKind {
        match n {
            1 => TextureKind::Color,
            2 => TextureKind::Normal,
            _ => TextureKind::Data,
        }
    }
}

pub(crate) fn sampler_key(m: &MapDesc) -> u8 {
    m.wrap_s | (m.wrap_t << 2) | ((m.mag_nearest as u8) << 4) | ((m.min_nearest as u8) << 5) | (m.anisotropy << 6)
}

/// A material's textures by slot: (id, sampler key), `WHITE` where there is none.
pub(super) type MapKey = [(u32, u8); MAP_SLOTS];

pub(super) const NO_MAPS: MapKey = [WHITE, WHITE, WHITE, WHITE, WHITE, WHITE, WHITE, NO_ARRAY, NO_ARRAY];

/// As `mesh/frame.wgsl` numbers them.
pub(super) const S_COLOR: usize = 0;
/// A toon surface's ramp, or the atlas of a lit one's layers.
pub(super) const S_RAMP: usize = 1;
pub(super) const S_NORMAL: usize = 2;
pub(super) const S_ORM: usize = 3;
pub(super) const S_EMISSION: usize = 4;
pub(super) const S_FINISH: usize = 5;
/// Read by the vertex stage.
pub(super) const S_HEIGHT: usize = 6;
/// The pictures of a lit one's layers, as colours and as measurements (`covers.rs`): arrays.
pub(super) const S_COVER_COLOR: usize = 7;
pub(super) const S_COVER_DATA: usize = 8;
pub(super) const MAP_SLOTS: usize = 9;

pub(super) const WHITE: (u32, u8) = (u32::MAX, 0);
/// An array with nothing in it.
pub(super) const NO_ARRAY: (u32, u8) = (u32::MAX - 1, 0);

impl Renderer3D {
    /// Uploads straight-alpha RGBA8 rows (first row at v = 0) as texture `id`, with its smaller levels. The 2D graph's
    /// images and surfaces come by [`set_texture_view`](Self::set_texture_view).
    pub fn upload_texture(&mut self, id: u32, rgba: &[u8], width: u32, height: u32, kind: TextureKind) {
        let view = upload_rgba(&self.device, &self.queue, rgba, width, height, kind, true);
        self.set_texture_view(id, view);
        self.uploaded.insert(id);
    }

    /// Binds a caller-owned view (an image, or a 2D layer region for `Tex.surface`) as texture `id`: the zero-copy seam.
    /// Its format, levels and texels are what [`TextureKind`] says.
    pub fn set_texture_view(&mut self, id: u32, view: wgpu::TextureView) {
        self.let_go(id);
        self.textures.insert(id, view);
        self.packs.changed(id);
        self.covers.changed(id);
        let gone = self.stacks.retire(self.frame_no, Some(id), &mut self.textures);
        self.forget_textures(&gone);
        self.forget_textures(&[id]);
    }

    pub fn remove_texture(&mut self, id: u32) {
        if id >= NO_ARRAY.0 {
            return;
        }
        self.let_go(id);
        for gone in [self.stacks.retire(self.frame_no, Some(id), &mut self.textures), self.packs.drop_of(id, &mut self.textures), self.covers.retire(self.frame_no, Some(id), &mut self.textures)] {
            self.forget_textures(&gone);
        }
        self.forget_textures(&[id]);
    }

    fn let_go(&mut self, id: u32) {
        let old = self.textures.remove(&id);
        if self.uploaded.remove(&id) {
            old.iter().for_each(|v| v.texture().destroy());
        }
    }

    /// How many textures this renderer holds: the host's, and those it packed from them.
    pub fn texture_count(&self) -> usize {
        self.textures.len() - 2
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
