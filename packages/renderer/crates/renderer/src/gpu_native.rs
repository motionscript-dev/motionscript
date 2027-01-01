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
}

/// The adapter to draw with, of the backends the host enabled (`WGPU_BACKEND` names others).
pub(super) async fn adapter() -> Result<(wgpu::Instance, wgpu::Adapter), String> {
    let all = wgpu::Backends::from_env().unwrap_or(wgpu::Backends::PRIMARY);
    // Windows has Direct3D 12 too, and asking that takes as long again: only where Vulkan has nothing it would not have come after.
    let first = if cfg!(windows) && all.contains(wgpu::Backends::VULKAN) { wgpu::Backends::VULKAN } else { all };
    let found = pick(first).await;
    if first == all || found.as_ref().is_ok_and(|f| f.sure) {
        return found.map(|f| (f.instance, f.adapter));
    }
    let (found, other) = match (found, pick(all - first).await) {
        (Ok(found), Ok(other)) => (found, other),
        (found, other) => return found.or(other).map(|f| (f.instance, f.adapter)),
    };
    let best = if other.sure || other.rank() < found.rank() { other } else { found };
    Ok((best.instance, best.adapter))
}

struct Found {
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    /// No other would be taken in its place.
    sure: bool,
}

impl Found {
    /// As wgpu orders them for `HighPerformance`.
    fn rank(&self) -> u32 {
        match self.adapter.get_info().device_type {
            wgpu::DeviceType::DiscreteGpu => 0,
            wgpu::DeviceType::IntegratedGpu => 1,
            wgpu::DeviceType::Other => 2,
            wgpu::DeviceType::VirtualGpu => 3,
            wgpu::DeviceType::Cpu => 4,
        }
    }
}

async fn pick(backends: wgpu::Backends) -> Result<Found, String> {
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    desc.backends = backends;
    let instance = wgpu::Instance::new(desc);
    // For picking a GPU on a machine with several: a part of its name, in either case.
    let name = std::env::var("WGPU_ADAPTER_NAME").ok().map(|n| n.to_lowercase());
    if let Some(name) = &name
        && let Some(adapter) = instance.enumerate_adapters(backends).await.into_iter().find(|a| a.get_info().name.to_lowercase().contains(name))
    {
        return Ok(Found { instance, adapter, sure: true });
    }
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            // `WGPU_FORCE_FALLBACK_ADAPTER=1` asks for the software adapter (lavapipe, WARP).
            force_fallback_adapter: std::env::var("WGPU_FORCE_FALLBACK_ADAPTER").is_ok_and(|v| v == "1"),
            apply_limit_buckets: false,
        })
        .await
        .map_err(|e| format!("adapter: {e}"))?;
    let sure = name.is_none() && adapter.get_info().device_type == wgpu::DeviceType::DiscreteGpu;
    Ok(Found { instance, adapter, sure })
}
