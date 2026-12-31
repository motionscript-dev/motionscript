//! The native half of `Gpu` (feature `native`): images
//! arrive as pixels, since there is no browser image source to copy from.

use super::Gpu;

impl Gpu {
    /// Uploads (or replaces) image `id` from premultiplied, sRGB-encoded RGBA8
    /// rows, `w * 4` bytes each: what `copy_external_image_to_texture` writes
    /// on the web.
    pub fn upload_rgba(&mut self, id: u32, w: u32, h: u32, rgba: &[u8], mipmaps: bool) {
        let mips = if mipmaps { 32 - w.max(h).max(1).leading_zeros() } else { 1 };
        self.ensure_image(id, w, h, mips);
        self.touch_image(id);
        if mips > 1 && !self.held.contains(&id) {
            self.pixels.insert(id, rgba[..(w * h * 4) as usize].to_vec());
        }
        self.write_rgba(id, rgba);
    }

    fn write_rgba(&mut self, id: u32, rgba: &[u8]) {
        let img = self.images[id as usize].as_ref().unwrap();
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo { texture: &img.tex, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
            rgba,
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(img.w * 4), rows_per_image: Some(img.h) },
            wgpu::Extent3d { width: img.w, height: img.h, depth_or_array_layers: 1 },
        );
        self.build_mips(id);
    }

    /// Uploads spent image `id` again, as the content it was.
    pub(super) fn restore(&mut self, id: u32) -> bool {
        let Some(rgba) = self.pixels.remove(&id) else { return false };
        let Some(Some(img)) = self.images.get(id as usize) else { return false };
        let (w, h, mips, generation) = (img.w, img.h, img.mips, img.generation);
        self.ensure_image(id, w, h, mips);
        self.write_rgba(id, &rgba);
        if let Some(Some(img)) = self.images.get_mut(id as usize) {
            img.generation = generation;
        }
        true
    }
}

impl Gpu {
    pub fn scene3d_times(&self, id: u32) -> Result<Vec<ms_render3d::PassTime>, String> {
        self.scenes3d.get(&id).map_or(Ok(Vec::new()), |r| r.pass_times())
    }

    /// The shared device's adapter (its PCI vendor picks the export's encoder).
    pub fn adapter(&self) -> Option<wgpu::AdapterInfo> {
        super::SHARED.with(|s| s.borrow().as_ref().map(|d| d.adapter.get_info()))
    }
}

/// The adapter `WGPU_ADAPTER_NAME` names (a case-insensitive part of its
/// name), for picking a GPU on a machine with several; None when unset.
pub(super) async fn adapter_named(instance: &wgpu::Instance, backends: wgpu::Backends) -> Option<wgpu::Adapter> {
    let want = std::env::var("WGPU_ADAPTER_NAME").ok()?.to_lowercase();
    instance.enumerate_adapters(backends).await.into_iter().find(|a| a.get_info().name.to_lowercase().contains(&want))
}
