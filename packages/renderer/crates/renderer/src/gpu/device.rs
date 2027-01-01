//! The one device all surfaces share, and what is kept on it.

use super::*;

/// The adapter and device every surface on the page draws with. Getting them
/// costs a surface about 100 ms (and its pipelines more, cold), which every
/// session, still and export paid again; `prewarm` starts it before the first
/// surface asks.
#[derive(Clone)]
pub(super) struct SharedDevice {
    pub(super) id: u32,
    pub(super) instance: wgpu::Instance,
    pub(super) adapter: wgpu::Adapter,
    pub(super) device: wgpu::Device,
    pub(super) queue: wgpu::Queue,
    pub(super) fault: Fault,
    pub(super) kept: std::rc::Rc<Kept>,
}

/// What surfaces on one device share, kept with that device: one made after it was lost or released gets its own, also
/// while surfaces still hold the old one.
#[derive(Default)]
pub(super) struct Kept {
    /// By the format a surface draws in.
    cores: std::cell::RefCell<Vec<(wgpu::TextureFormat, Core)>>,
    three: std::cell::RefCell<std::sync::Weak<ms_render3d::Shared3D>>,
    /// Authors' shaders by kind and source, while a surface has one.
    shaders: std::cell::RefCell<std::collections::HashMap<(u32, String), std::rc::Weak<Shader>>>,
}

impl Kept {
    pub(super) fn shader(&self, kind: u32, source: &str, known: &[u8]) -> Result<std::rc::Rc<Shader>, Vec<Diagnostic>> {
        let mut shaders = self.shaders.borrow_mut();
        let key = (kind, source.to_string());
        if let Some(known) = shaders.get(&key).and_then(|s| s.upgrade()) {
            return Ok(known);
        }
        shaders.retain(|_, s| s.strong_count() > 0);
        let compiled = checked::read(known, source).map_or_else(|| user_shader::compile(kind, source), Ok)?;
        let shader = std::rc::Rc::new(Shader { compiled, three: Default::default() });
        shaders.insert(key, std::rc::Rc::downgrade(&shader));
        Ok(shader)
    }

    pub(super) fn core(&self, device: &wgpu::Device, format: wgpu::TextureFormat) -> Core {
        let known = self.cores.borrow().iter().find(|e| e.0 == format).map(|e| e.1.clone());
        known.unwrap_or_else(|| {
            let core = build_core(device, format);
            self.cores.borrow_mut().push((format, core.clone()));
            core
        })
    }

    #[allow(clippy::arc_with_non_send_sync)]
    pub(super) fn three(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> std::sync::Arc<ms_render3d::Shared3D> {
        let live = self.three.borrow().upgrade();
        live.unwrap_or_else(|| {
            let mut three = ms_render3d::Shared3D::new(device, queue, IMAGE_FORMAT);
            (three.cluster_pixels, three.clusters_for_all) = clusters();
            let three = std::sync::Arc::new(three);
            *self.three.borrow_mut() = std::sync::Arc::downgrade(&three);
            three
        })
    }
}

/// The format a surface draws in; `prewarm` must pick the one `Gpu::new` will.
pub(super) fn surface_format(caps: &wgpu::SurfaceCapabilities) -> wgpu::TextureFormat {
    caps.formats
        .iter()
        .copied()
        .find(|f| matches!(f, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Rgba8Unorm))
        .unwrap_or(caps.formats[0])
}

/// WebGPU's default limits, with room for large GPU programs where the adapter has it. What the renderer's own
/// pipelines need never exceeds the defaults.
pub(super) fn raised_limits(adapter: &wgpu::Adapter) -> wgpu::Limits {
    let has = adapter.limits();
    let mut l = wgpu::Limits::default().using_resolution(has.clone());
    l.max_buffer_size = has.max_buffer_size.max(l.max_buffer_size);
    l.max_storage_buffer_binding_size = has.max_storage_buffer_binding_size.max(l.max_storage_buffer_binding_size);
    l
}

/// What the device is asked for, where the adapter has it: what a user shader may turn on, compressed pictures, and natively what
/// `kept.rs` keeps, and with `MS_GPU_TIMERS=1` the timestamps 3D passes are timed with.
pub(super) fn wanted_features() -> wgpu::Features {
    let wanted = wgpu::Features::SHADER_F16 | wgpu::Features::SUBGROUP | wgpu::Features::TEXTURE_COMPRESSION_BC;
    let wanted = if cfg!(target_arch = "wasm32") { wanted } else { wanted | wgpu::Features::PIPELINE_CACHE };
    if !cfg!(target_arch = "wasm32") && std::env::var("MS_GPU_TIMERS").is_ok_and(|v| v == "1") {
        return wanted | wgpu::Features::TIMESTAMP_QUERY;
    }
    wanted
}

/// How large an error of a mesh's clusters may be in pixels.
pub(super) const CLUSTER_PIXELS: f32 = 0.25;

/// How large, and whether every large mesh is drawn by them, or only one of a model file that has them. `MS_CLUSTERS`, natively in the
/// environment and in a page of its globals, says another error, for every mesh, or 0 to draw them all whole.
pub(super) fn clusters() -> (Option<f32>, bool) {
    #[cfg(target_arch = "wasm32")]
    let said = js_sys::Reflect::get(&js_sys::global(), &"MS_CLUSTERS".into()).ok().and_then(|v| v.as_f64()).map(|v| v as f32);
    #[cfg(not(target_arch = "wasm32"))]
    let said = std::env::var("MS_CLUSTERS").ok().and_then(|v| v.parse::<f32>().ok());
    (Some(said.unwrap_or(CLUSTER_PIXELS)).filter(|p| *p > 0.0), said.is_some())
}

/// Runs `make` with its GPU errors as an `Err`, where they can be waited for: natively. In a browser the page
/// compiled the same descriptors first (`createRenderPipelineAsync`).
pub(crate) fn scoped<T>(device: &wgpu::Device, make: impl FnOnce() -> T) -> Result<T, String> {
    #[cfg(feature = "native")]
    {
        let internal = device.push_error_scope(wgpu::ErrorFilter::Internal);
        let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let made = make();
        let invalid = pollster::block_on(validation.pop());
        match invalid.or(pollster::block_on(internal.pop())) {
            Some(e) => Err(e.to_string()),
            None => Ok(made),
        }
    }
    #[cfg(not(feature = "native"))]
    {
        let _ = device;
        Ok(make())
    }
}
