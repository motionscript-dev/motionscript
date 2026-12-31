//! Device, pipelines, the pooled offscreen allocator and the frame executor
//! (the render graph: clip masks, layer levels, atlas pages, backdrops,
//! filters). Everything is single-sample: shapes, paths and clips all carry
//! analytic coverage, so there is no MSAA and no stencil.

use ms_render3d::TextureKind;
use wgpu::util::DeviceExt;

#[cfg(feature = "native")]
#[path = "gpu_native.rs"]
mod native;

use crate::average3d::{Averager, Grid};
use crate::checked;
use crate::effect_programs::{EffectProgram, EffectPrograms};
use crate::frame::{hardware_blend, DevEffect, DevFilter, Frame, Op};
use crate::paths::GeomCache;
use crate::keep::{Canvas, Cut, Keep, Plan, Sources};
use crate::scene::{GpuPaint, GpuStop, BRUSH_UNION, NONE, USER_FILL};
use crate::user_shader::{self, Compiled, Diagnostic, KIND_BRUSH, KIND_EFFECT, KIND_FILL};

/// An effect index at or above this is user program `index - USER_EFFECT`.
pub const USER_EFFECT: u32 = 0x4000_0000;

pub const WORK_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const CLIP_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R8Unorm;
/// Uniform slot size (dynamic offsets must be 256-aligned; effects need
/// room for 64 parameters).
const SLOT: u64 = 512;
/// Images and video frames: 8-bit, premultiplied, sRGB-encoded values.
pub(crate) const IMAGE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

/// How a 3D map of `kind` is sampled, and its levels drawn.
fn map_format(kind: TextureKind) -> wgpu::TextureFormat {
    if kind == TextureKind::Color { wgpu::TextureFormat::Rgba8UnormSrgb } else { IMAGE_FORMAT }
}

/// Box-filters one mip level into the next (bilinear sample at the centre of
/// each 2×2 block).
const MIP_WGSL: &str = r#"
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
struct GpuImage {
    tex: wgpu::Texture,
    w: u32,
    h: u32,
    mips: u32,
    group: wgpu::BindGroup,
    /// A new number from `Gpu::changes` whenever the pixels change (an upload, a surface render);
    /// never reused, so a binding that saw it bound this content's map.
    generation: u64,
    /// Its pixels are gone from the GPU: only 3D reads them, from its maps.
    spent: bool,
}

/// An image as a 3D map: straight alpha, with smaller levels averaged as its
/// kind is (as `ms-render3d`'s own uploads), built on the GPU from the image
/// store and rebuilt when the image changes.
struct Map3d {
    tex: wgpu::Texture,
    generation: u64,
}

/// A 3D scene's texture `tex` taken from image `image`; `seen` is the map
/// generation last bound.
struct Binding3d {
    tex: u32,
    image: u32,
    kind: TextureKind,
    seen: u64,
}

// ── pooled textures ──────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TexClass {
    /// Working colour: the canvas target, atlas pages, blur temps.
    Single,
}

struct PoolTex {
    /// Never reused, so caches can key on it across frames.
    id: u64,
    tex: wgpu::Texture,
    view: wgpu::TextureView,
    w: u32,
    h: u32,
    class: TexClass,
    in_use: bool,
    last_used: u64,
}

#[derive(Default)]
pub struct Pool {
    items: Vec<PoolTex>,
    frame: u64,
    pub created: u32,
    next_id: u64,
    /// Bumped whenever a texture is destroyed; bind groups made before are stale.
    pub generation: u64,
}

fn bucket(v: u32) -> u32 {
    // Coarse size classes so targets of slightly different sizes share textures.
    if v <= 256 { v.div_ceil(64) * 64 } else { v.div_ceil(256) * 256 }
}

impl Pool {
    fn acquire(&mut self, device: &wgpu::Device, w: u32, h: u32, class: TexClass) -> usize {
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

    fn end_frame(&mut self) {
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

// ── uniforms ─────────────────────────────────────────────────────────────────

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct ViewportU {
    size: [f32; 2],
    origin: [f32; 2],
    /// Where this region starts inside its (atlas) texture.
    offset: [f32; 2],
    _pad: [f32; 2],
    flags: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Default)]
struct CompU {
    dst: [f32; 4],
    uv: [f32; 4],
    tint: [f32; 4],
    params: [f32; 4],
    back: [f32; 4],
    mask: [f32; 4],
}

/// Uniforms of one effect pass (`EffectU` in effects/_header.wgsl).
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Default)]
struct EffectU {
    src_rect: [f32; 4],
    src_origin: [f32; 2],
    src_page: [f32; 2],
    dst_off: [f32; 2],
    dst_origin: [f32; 2],
    blur_rect: [f32; 4],
    blur_page: [f32; 2],
    blur_scale: f32,
    clip: f32,
    box_: [f32; 4],
    scale: f32,
    time: f32,
    aux_size: [f32; 2],
    /// The distance field: device origin of texel (0,0), device px per texel,
    /// max distance (0 = none); its size in texels.
    field: [f32; 4],
    field_size: [f32; 2],
    _pad: [f32; 2],
    p: [[f32; 4]; 16],
    node: [[f32; 4]; 2],
}

/// Per-frame uniform arena bound with dynamic offsets. Each value takes as
/// many 256-byte steps as it needs (most take one), but every binding is
/// `SLOT` bytes wide, so the arena keeps `SLOT` bytes past the last offset.
#[derive(Default)]
struct Uniforms {
    bytes: Vec<u8>,
    next: usize,
}

impl Uniforms {
    fn push<T: bytemuck::Pod>(&mut self, v: &T) -> u32 {
        self.push_bytes(bytemuck::bytes_of(v))
    }

    fn push_bytes(&mut self, b: &[u8]) -> u32 {
        let off = self.next;
        if self.bytes.len() < off + SLOT as usize {
            self.bytes.resize(off + SLOT as usize, 0);
        }
        self.bytes[off..off + b.len()].copy_from_slice(b);
        self.next = off + b.len().div_ceil(256) * 256;
        off as u32
    }
}

// ── pipelines ────────────────────────────────────────────────────────────────

/// A pipeline made when something is first drawn with it: few documents take them all, and a page stands still while a browser makes one.
#[derive(Clone)]
struct Pipe(std::rc::Rc<PipeOf>);

struct PipeOf {
    device: wgpu::Device,
    label: &'static str,
    layout: wgpu::PipelineLayout,
    module: wgpu::ShaderModule,
    vs: &'static str,
    fs: &'static str,
    target: wgpu::ColorTargetState,
    made: std::cell::OnceCell<wgpu::RenderPipeline>,
}

impl std::ops::Deref for Pipe {
    type Target = wgpu::RenderPipeline;

    fn deref(&self) -> &wgpu::RenderPipeline {
        let PipeOf { device, label, layout, module, vs, fs, target, made } = &*self.0;
        made.get_or_init(|| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(layout),
                vertex: wgpu::VertexState { module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                fragment: Some(wgpu::FragmentState { module, entry_point: Some(fs), compilation_options: Default::default(), targets: &[Some(target.clone())] }),
                multiview_mask: None,
                cache: None,
            })
        })
    }
}

#[derive(Clone)]
struct Pipelines {
    prim: [Pipe; 4],
    clip_mask: Pipe,
    mip: Pipe,
    mip_srgb: Pipe,
    unpremul: Pipe,
    normal: Pipe,
    normal_mip: Pipe,
    comp: [Pipe; 4],
    comp_advanced: Pipe,
    blur: Pipe,
    blit_surface: Pipe,
    blit_rgba8: Pipe,
    /// A kept picture's texels as they are, by target format.
    copy: Vec<(wgpu::TextureFormat, Pipe)>,
    /// The canvas pass drawn straight into an 8-bit output (surface or
    /// readback), by output format: prim ×4, comp ×4, comp-advanced.
    direct: Vec<(wgpu::TextureFormat, [Pipe; 9])>,
    effects: std::rc::Rc<EffectPrograms>,
}

fn blend_state(i: usize) -> wgpu::BlendState {
    use wgpu::{BlendComponent as C, BlendFactor as F, BlendOperation as O};
    let over = C { src_factor: F::One, dst_factor: F::OneMinusSrcAlpha, operation: O::Add };
    match i {
        1 => wgpu::BlendState {
            color: C { src_factor: F::One, dst_factor: F::One, operation: O::Add },
            alpha: C { src_factor: F::One, dst_factor: F::One, operation: O::Add },
        },
        4 => {
            let max = C { src_factor: F::One, dst_factor: F::One, operation: O::Max };
            wgpu::BlendState { color: max, alpha: max }
        }
        2 => wgpu::BlendState {
            color: C { src_factor: F::One, dst_factor: F::OneMinusSrc, operation: O::Add },
            alpha: over,
        },
        // Multiply over an opaque target: s·d + d·(1 − sa).
        3 => wgpu::BlendState { color: C { src_factor: F::Dst, dst_factor: F::OneMinusSrcAlpha, operation: O::Add }, alpha: over },
        _ => wgpu::BlendState { color: over, alpha: over },
    }
}

// ── the GPU ──────────────────────────────────────────────────────────────────

/// The adapter and device every surface on the page draws with. Getting them
/// costs a surface about 100 ms (and its pipelines more, cold), which every
/// session, still and export paid again; `prewarm` starts it before the first
/// surface asks.
#[derive(Clone)]
struct SharedDevice {
    id: u32,
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    device: wgpu::Device,
    queue: wgpu::Queue,
    fault: Fault,
    kept: std::rc::Rc<Kept>,
}

/// What surfaces on one device share, kept with that device: one made after it was lost or released gets its own, also
/// while surfaces still hold the old one.
#[derive(Default)]
struct Kept {
    /// By the format a surface draws in.
    cores: std::cell::RefCell<Vec<(wgpu::TextureFormat, Core)>>,
    three: std::cell::RefCell<std::sync::Weak<ms_render3d::Shared3D>>,
    /// Authors' shaders by kind and source, while a surface has one.
    shaders: std::cell::RefCell<std::collections::HashMap<(u32, String), std::rc::Weak<Shader>>>,
}

/// An author's shader. What takes long, looking at it and compiling what 3D draws with it, every surface on its device has from the first.
pub struct Shader {
    pub compiled: Compiled,
    three: std::cell::OnceCell<std::rc::Rc<ms_render3d::Program3D>>,
}

impl Kept {
    fn shader(&self, kind: u32, source: &str, known: &[u8]) -> Result<std::rc::Rc<Shader>, Vec<Diagnostic>> {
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

    fn core(&self, device: &wgpu::Device, format: wgpu::TextureFormat) -> Core {
        let known = self.cores.borrow().iter().find(|e| e.0 == format).map(|e| e.1.clone());
        known.unwrap_or_else(|| {
            let core = build_core(device, format);
            self.cores.borrow_mut().push((format, core.clone()));
            core
        })
    }

    #[allow(clippy::arc_with_non_send_sync)]
    fn three(&self, device: &wgpu::Device, queue: &wgpu::Queue) -> std::sync::Arc<ms_render3d::Shared3D> {
        let live = self.three.borrow().upgrade();
        live.unwrap_or_else(|| {
            let mut three = ms_render3d::Shared3D::new(device, queue, IMAGE_FORMAT);
            three.cluster_pixels = cluster_pixels();
            let three = std::sync::Arc::new(three);
            *self.three.borrow_mut() = std::sync::Arc::downgrade(&three);
            three
        })
    }
}

/// The first GPU error no scope caught, until a frame's caller takes it (native: in a browser the page's
/// `uncapturederror` listener reports it). wgpu's own handler would end the host process.
pub(crate) type Fault = std::sync::Arc<std::sync::Mutex<Option<String>>>;

/// What surfaces of one output format share on the shared device.
#[derive(Clone)]
struct Core {
    globals_layout: wgpu::BindGroupLayout,
    comp_layout: wgpu::BindGroupLayout,
    image_layout: wgpu::BindGroupLayout,
    effect_layout: wgpu::BindGroupLayout,
    mip_layout: wgpu::BindGroupLayout,
    user_layout: wgpu::BindGroupLayout,
    more_layout: wgpu::BindGroupLayout,
    user_fill_pl: wgpu::PipelineLayout,
    user_effect_pl: wgpu::PipelineLayout,
    sampler: wgpu::Sampler,
    sampler_nearest: wgpu::Sampler,
    image_sampler: wgpu::Sampler,
    pipes: Pipelines,
    direct_formats: Vec<wgpu::TextureFormat>,
}

thread_local! {
    static SHARED: std::cell::RefCell<Option<SharedDevice>> = const { std::cell::RefCell::new(None) };
    /// Numbers each device made, so a lost callback forgets only its own.
    static DEVICE_IDS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// Gets the shared device ready, and the pipelines for the format a canvas
/// surface picks, so the first surface that mounts finds both: compiling the
/// pipelines is most of a first frame's GPU time (about a second, cold).
#[cfg(target_arch = "wasm32")]
pub async fn prewarm() -> Result<(), String> {
    let d = shared_device().await?;
    // Best effort: a surface that finds no core builds its own.
    if let Ok(canvas) = web_sys::OffscreenCanvas::new(1, 1) {
        if let Ok(surface) = d.instance.create_surface(wgpu::SurfaceTarget::OffscreenCanvas(canvas)) {
            d.kept.core(&d.device, surface_format(&surface.get_capabilities(&d.adapter)));
        }
    }
    Ok(())
}

/// The format a surface draws in; `prewarm` must pick the one `Gpu::new` will.
fn surface_format(caps: &wgpu::SurfaceCapabilities) -> wgpu::TextureFormat {
    caps.formats
        .iter()
        .copied()
        .find(|f| matches!(f, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Rgba8Unorm))
        .unwrap_or(caps.formats[0])
}

/// WebGPU's default limits, with room for large GPU programs where the adapter has it. What the renderer's own
/// pipelines need never exceeds the defaults.
fn raised_limits(adapter: &wgpu::Adapter) -> wgpu::Limits {
    let has = adapter.limits();
    let mut l = wgpu::Limits::default().using_resolution(has.clone());
    l.max_buffer_size = has.max_buffer_size.max(l.max_buffer_size);
    l.max_storage_buffer_binding_size = has.max_storage_buffer_binding_size.max(l.max_storage_buffer_binding_size);
    l
}

/// What the device is asked for, where the adapter has it: what a user shader may turn on, compressed pictures, and natively with
/// `MS_GPU_TIMERS=1` the timestamps 3D passes are timed with.
fn wanted_features() -> wgpu::Features {
    let wanted = wgpu::Features::SHADER_F16 | wgpu::Features::SUBGROUP | wgpu::Features::TEXTURE_COMPRESSION_BC;
    if !cfg!(target_arch = "wasm32") && std::env::var("MS_GPU_TIMERS").is_ok_and(|v| v == "1") {
        return wanted | wgpu::Features::TIMESTAMP_QUERY;
    }
    wanted
}

/// How large an error of a mesh's clusters may be in pixels, once they are drawn by themselves (0.25). Until then every mesh is drawn whole.
const CLUSTER_PIXELS: f32 = 0.0;

/// For tests `MS_CLUSTERS` says another, or 0 to draw every mesh whole: natively in the environment, in a page of its globals.
fn cluster_pixels() -> Option<f32> {
    #[cfg(target_arch = "wasm32")]
    let said = js_sys::Reflect::get(&js_sys::global(), &"MS_CLUSTERS".into()).ok().and_then(|v| v.as_f64()).map(|v| v as f32);
    #[cfg(not(target_arch = "wasm32"))]
    let said = std::env::var("MS_CLUSTERS").ok().and_then(|v| v.parse::<f32>().ok());
    Some(said.unwrap_or(CLUSTER_PIXELS)).filter(|p| *p > 0.0)
}

async fn shared_device() -> Result<SharedDevice, String> {
    if let Some(d) = SHARED.with(|s| s.borrow().clone()) {
        return Ok(d);
    }
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    // Native (feature `native`): whichever backends the host enabled.
    desc.backends = if cfg!(target_arch = "wasm32") { wgpu::Backends::BROWSER_WEBGPU } else { wgpu::Backends::from_env().unwrap_or(wgpu::Backends::PRIMARY) };
    let backends = desc.backends;
    let instance = wgpu::Instance::new(desc);
    #[cfg(feature = "native")]
    let named = native::adapter_named(&instance, backends).await;
    #[cfg(not(feature = "native"))]
    let named: Option<wgpu::Adapter> = {
        let _ = backends;
        None
    };
    let adapter = match named {
        Some(a) => a,
        None => instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: None,
                // Native: `WGPU_FORCE_FALLBACK_ADAPTER=1` asks for the software adapter (lavapipe, WARP).
                force_fallback_adapter: !cfg!(target_arch = "wasm32") && std::env::var("WGPU_FORCE_FALLBACK_ADAPTER").is_ok_and(|v| v == "1"),
                apply_limit_buckets: false,
            })
            .await
            .map_err(|e| format!("adapter: {e}"))?,
    };
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("ms-renderer"),
            required_features: adapter.features() & wanted_features(),
            required_limits: raised_limits(&adapter),
            ..Default::default()
        })
        .await
        .map_err(|e| format!("device: {e}"))?;
    // A lost device (a driver reset, the GPU process restarting) is dropped,
    // so the next surface to mount asks for a new one.
    let id = DEVICE_IDS.with(|n| {
        n.set(n.get() + 1);
        n.get()
    });
    // Only the shared device's own loss forgets it: two surfaces that mounted together
    // may both have asked, and the one that lost the race is dropped (its instance
    // goes, so it reports lost) while the winner is still drawing.
    device.set_device_lost_callback(move |_, _| {
        if SHARED.with(|s| s.borrow().as_ref().is_some_and(|d| d.id == id)) {
            forget_shared_device();
        }
    });
    let fault = Fault::default();
    #[cfg(not(target_arch = "wasm32"))]
    device.on_uncaptured_error({
        let fault = fault.clone();
        std::sync::Arc::new(move |e: wgpu::Error| {
            if let Ok(mut f) = fault.lock() {
                f.get_or_insert_with(|| e.to_string());
            }
        })
    });
    let d = SharedDevice { id, instance, adapter, device, queue, fault, kept: Default::default() };
    Ok(SHARED.with(|s| s.borrow_mut().get_or_insert(d).clone()))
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

/// Forgets the shared device and what is kept with it.
pub fn forget_shared_device() {
    // Dropped after the borrow ends: a device that goes may call its lost callback.
    let gone = SHARED.with(|s| s.borrow_mut().take());
    drop(gone);
}

fn build_core(device: &wgpu::Device, format: wgpu::TextureFormat) -> Core {
    let vis = wgpu::ShaderStages::VERTEX_FRAGMENT;
    let ro_storage = wgpu::BindingType::Buffer {
        ty: wgpu::BufferBindingType::Storage { read_only: true },
        has_dynamic_offset: false,
        min_binding_size: None,
    };
    let dyn_uniform = wgpu::BindingType::Buffer {
        ty: wgpu::BufferBindingType::Uniform,
        has_dynamic_offset: true,
        min_binding_size: None,
    };
    let globals_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("globals"),
        entries: &[
            wgpu::BindGroupLayoutEntry { binding: 0, visibility: vis, ty: dyn_uniform, count: None },
            wgpu::BindGroupLayoutEntry { binding: 1, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 2, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 3, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 4, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry { binding: 5, visibility: vis, ty: ro_storage, count: None },
            wgpu::BindGroupLayoutEntry {
                binding: 6,
                visibility: vis,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2Array,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 7, visibility: vis, ty: ro_storage, count: None },
        ],
    });
    let tex_entry = |binding| wgpu::BindGroupLayoutEntry {
        binding,
        visibility: vis,
        ty: wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable: true },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
        count: None,
    };
    let comp_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("composite"),
        entries: &[
            tex_entry(0),
            tex_entry(1),
            wgpu::BindGroupLayoutEntry {
                binding: 2,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 3, visibility: vis, ty: dyn_uniform, count: None },
            tex_entry(4),
        ],
    });

    let prim_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("prim"),
        source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("shaders/prim.wgsl")).into()),
    });
    let comp_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("composite"),
        source: wgpu::ShaderSource::Wgsl(ms_render3d::bare!(include_str!("shaders/composite.wgsl")).into()),
    });
    // group(1) of the shape pipeline: the image an image paint samples.
    let image_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("image"),
        entries: &[
            tex_entry(0),
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
        ],
    });
    let prim_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("prim"),
        bind_group_layouts: &[Some(&globals_layout), Some(&image_layout)],
        immediate_size: 0,
    });
    let comp_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("composite"),
        bind_group_layouts: &[Some(&globals_layout), Some(&comp_layout)],
        immediate_size: 0,
    });

    let make = |label: &'static str, layout: &wgpu::PipelineLayout, module: &wgpu::ShaderModule, vs: &'static str, fs: &'static str, target: wgpu::ColorTargetState| {
        Pipe(std::rc::Rc::new(PipeOf { device: device.clone(), label, layout: layout.clone(), module: module.clone(), vs, fs, target, made: Default::default() }))
    };
    let work_target = |b: Option<wgpu::BlendState>| wgpu::ColorTargetState {
        format: WORK_FORMAT,
        blend: b,
        write_mask: wgpu::ColorWrites::ALL,
    };

    let prim = [0, 1, 2, 3].map(|i| {
        make("prim", &prim_layout, &prim_mod, "vs_quad", "fs_prim", work_target(Some(blend_state(i))))
    });
    let clip_mask = make(
        "clip-mask", &prim_layout, &prim_mod, "vs_clipmask", "fs_clipmask",
        wgpu::ColorTargetState { format: CLIP_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL },
    );
    let comp = [0, 1, 2, 3].map(|i| {
        make("comp", &comp_pl, &comp_mod, "vs_comp", "fs_comp", work_target(Some(blend_state(i))))
    });
    let comp_advanced = make("comp-adv", &comp_pl, &comp_mod, "vs_comp", "fs_comp_advanced", work_target(None));
    let blur = make("blur", &comp_pl, &comp_mod, "vs_full", "fs_blur", work_target(None));
    let out_target = |f| wgpu::ColorTargetState { format: f, blend: None, write_mask: wgpu::ColorWrites::ALL };
    let blit_surface = make("blit", &comp_pl, &comp_mod, "vs_full", "fs_blit", out_target(format));
    let blit_rgba8 = make("blit-rgba8", &comp_pl, &comp_mod, "vs_full", "fs_blit", out_target(wgpu::TextureFormat::Rgba8Unorm));
    let mut direct_formats = vec![format];
    if format != wgpu::TextureFormat::Rgba8Unorm {
        direct_formats.push(wgpu::TextureFormat::Rgba8Unorm);
    }
    let copy: Vec<_> = std::iter::once(WORK_FORMAT)
        .chain(direct_formats.iter().copied())
        .map(|f| (f, make("copy", &comp_pl, &comp_mod, "vs_full", "fs_copy", out_target(f))))
        .collect();
    let direct: Vec<(wgpu::TextureFormat, [Pipe; 9])> = direct_formats
        .into_iter()
        .filter(|f| matches!(f, wgpu::TextureFormat::Bgra8Unorm | wgpu::TextureFormat::Rgba8Unorm))
        .map(|f| {
            let t = |b: Option<wgpu::BlendState>| wgpu::ColorTargetState { format: f, blend: b, write_mask: wgpu::ColorWrites::ALL };
            let set = [
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(0)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(1)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(2)))),
                make("prim-direct", &prim_layout, &prim_mod, "vs_quad", "fs_prim", t(Some(blend_state(3)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(0)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(1)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(2)))),
                make("comp-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp", t(Some(blend_state(3)))),
                make("comp-adv-direct", &comp_pl, &comp_mod, "vs_comp", "fs_comp_advanced", t(None)),
            ];
            (f, set)
        })
        .collect();

    let image_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("image-trilinear"),
        // Repeat in hardware so tiled images wrap seamlessly across tile
        // edges; clamp, mirror and decal are applied to uv in the shader.
        address_mode_u: wgpu::AddressMode::Repeat,
        address_mode_v: wgpu::AddressMode::Repeat,
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        mipmap_filter: wgpu::MipmapFilterMode::Linear,
        ..Default::default()
    });
    let mip_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("mip"),
        source: wgpu::ShaderSource::Wgsl(MIP_WGSL.into()),
    });
    let mip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("mip"),
        entries: &[
            tex_entry(0),
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
        ],
    });
    let mip_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("mip"),
        bind_group_layouts: &[Some(&mip_layout)],
        immediate_size: 0,
    });
    let mip = make("mip", &mip_pl, &mip_mod, "vs", "fs", out_target(IMAGE_FORMAT));
    let mip_srgb = make("mip-srgb", &mip_pl, &mip_mod, "vs", "fs", out_target(wgpu::TextureFormat::Rgba8UnormSrgb));
    let unpremul = make("unpremul", &mip_pl, &mip_mod, "vs", "fs_unpremul", out_target(IMAGE_FORMAT));
    let normal = make("map3d-normal", &mip_pl, &mip_mod, "vs", "fs_normal", out_target(IMAGE_FORMAT));
    let normal_mip = make("map3d-normal-mip", &mip_pl, &mip_mod, "vs", "fs_normal_mip", out_target(IMAGE_FORMAT));
    let effect_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("effect"),
        entries: &[
            tex_entry(0),
            tex_entry(1),
            tex_entry(2),
            wgpu::BindGroupLayoutEntry {
                binding: 3,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 4,
                visibility: vis,
                ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                count: None,
            },
            wgpu::BindGroupLayoutEntry { binding: 5, visibility: vis, ty: dyn_uniform, count: None },
            tex_entry(6),
        ],
    });
    let direct_formats: Vec<wgpu::TextureFormat> = direct.iter().map(|d| d.0).collect();
    let user_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("user-params"),
        entries: &[wgpu::BindGroupLayoutEntry { binding: 0, visibility: vis, ty: dyn_uniform, count: None }],
    });
    let more_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("user-textures"),
        entries: &[tex_entry(0), tex_entry(1), tex_entry(2)],
    });
    let user_fill_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("user-fill"),
        bind_group_layouts: &[Some(&globals_layout), Some(&image_layout), Some(&user_layout), Some(&more_layout)],
        immediate_size: 0,
    });
    let user_effect_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("user-effect"),
        bind_group_layouts: &[Some(&effect_layout), Some(&user_layout)],
        immediate_size: 0,
    });

    let effects = std::rc::Rc::new(EffectPrograms::new(device, &effect_layout, WORK_FORMAT));
    let sampler_nearest = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("nearest-clamp"),
        ..Default::default()
    });
    let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("linear-clamp"),
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        ..Default::default()
    });
    Core {
        globals_layout,
        comp_layout,
        image_layout,
        effect_layout,
        mip_layout,
        user_layout,
        more_layout,
        user_fill_pl,
        user_effect_pl,
        sampler,
        sampler_nearest,
        image_sampler,
        pipes: Pipelines { effects, prim, clip_mask, mip, mip_srgb, unpremul, normal, normal_mip, comp, comp_advanced, blur, blit_surface, blit_rgba8, copy, direct },
        direct_formats,
    }
}

pub struct Gpu {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    /// None for an offscreen renderer (native export), which draws into a
    /// view it is handed and only reads `config` for its size and format.
    surface: Option<wgpu::Surface<'static>>,
    /// The canvas is not at `config` yet. Configuring wipes it, so that is left to the frame that draws on it.
    stale: bool,
    config: wgpu::SurfaceConfiguration,
    globals_layout: wgpu::BindGroupLayout,
    comp_layout: wgpu::BindGroupLayout,
    pipes: Pipelines,
    sampler: wgpu::Sampler,
    dummy: wgpu::TextureView,
    prim_buf: wgpu::Buffer,
    paint_buf: wgpu::Buffer,
    stop_buf: wgpu::Buffer,
    uniform_buf: wgpu::Buffer,
    globals_bg: wgpu::BindGroup,
    /// Same buffers with a dummy clip atlas, for the pass that writes the atlas.
    globals_noclip: wgpu::BindGroup,
    clip_buf: wgpu::Buffer,
    clip_atlas: ClipAtlas,
    dummy_array: wgpu::TextureView,
    seg_buf: wgpu::Buffer,
    band_buf: wgpu::Buffer,
    pub pool: Pool,
    pub keep: Keep,
    /// Composite bind groups by (source, backdrop, mask) texture ids.
    comp_groups: crate::fxhash::FxHashMap<(u64, u64, u64), wgpu::BindGroup>,
    comp_groups_gen: (u64, u64),
    pub linear: bool,
    pub dither: bool,
    image_layout: wgpu::BindGroupLayout,
    effect_layout: wgpu::BindGroupLayout,
    sampler_nearest: wgpu::Sampler,
    /// Effect bind groups by (input, blurred, extra, field) texture ids.
    effect_groups: crate::fxhash::FxHashMap<(u64, u64, u64, u64), wgpu::BindGroup>,
    /// Distance-field textures by field id: view, the render they were last used in, texture.
    fields: std::collections::HashMap<u64, (wgpu::TextureView, u64, wgpu::Texture)>,
    renders: u64,
    mip_layout: wgpu::BindGroupLayout,
    image_sampler: wgpu::Sampler,
    images: Vec<Option<GpuImage>>,
    /// The last image generation or program version handed out.
    changes: u64,
    /// Images something other than one kind of map reads: they stay.
    held: std::collections::HashSet<u32>,
    /// Spent images that are read again: the frame lacks them until they are uploaded once more.
    wanted: std::collections::BTreeSet<u32>,
    /// What held images are uploaded from again here, where no host can be asked (`gpu_native.rs`).
    #[cfg(feature = "native")]
    pixels: std::collections::HashMap<u32, Vec<u8>>,
    /// 3D scenes drawn into image textures (by image id), on this device.
    scenes3d: std::collections::HashMap<u32, ms_render3d::Renderer3D>,
    /// Scenes changed since they were last drawn.
    dirty3d: Vec<u32>,
    /// How 3D scenes lie on the blocks of pixels an export averages, for those that do.
    grids3d: std::collections::HashMap<u32, Grid>,
    averager: Averager,
    /// Per scene, the textures it takes from images (and surfaces).
    bindings3d: std::collections::HashMap<u32, Vec<Binding3d>>,
    /// 3D maps by (image, sRGB).
    maps3d: std::collections::HashMap<(u32, TextureKind), Map3d>,
    bc7: Option<crate::bc7::Bc7>,
    /// Bound when a draw run samples no image.
    no_image: wgpu::BindGroup,
    pub adapter_info: String,
    pub last_passes: u32,
    pub last_draws: u32,
    /// `Frame::build_id` of the prims in `prim_buf` (0 = unknown).
    prim_owner: u64,
    /// User (WGSL) programs by id, on this device (user_shader.rs).
    user: Vec<Option<UserProgram>>,
    /// group(2) of a user fill, group(1) of a user effect: its `Params`.
    user_layout: wgpu::BindGroupLayout,
    /// group(3) of a user fill: its textures after the first.
    more_layout: wgpu::BindGroupLayout,
    no_texture: wgpu::TextureView,
    user_fill_pl: wgpu::PipelineLayout,
    user_effect_pl: wgpu::PipelineLayout,
    /// The uniform arena bound as `Params` (rebuilt with the arena).
    user_group: Option<wgpu::BindGroup>,
    /// Output formats of `Pipelines::direct`, in order.
    direct_formats: Vec<wgpu::TextureFormat>,
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub(crate) fault: Fault,
    /// User programs by id, with their kind; those of 3D once they are built.
    shaders: std::collections::HashMap<u32, (u32, std::rc::Rc<Shader>)>,
    programs3d: ms_render3d::Programs3D,
    /// Held once a scene is known to come, for what is compiled before it does.
    shared3d: Option<std::sync::Arc<ms_render3d::Shared3D>>,
    /// What the scenes last drawn went without.
    lacks3d: ms_render3d::Lacking,
    awaits_clusters: bool,
    exact3d: bool,
    /// What they have been drawn with, all of them.
    drawn3d: ms_render3d::Drawn,
    kept: std::rc::Rc<Kept>,
    /// What scenes' user shaders could not do, until the host takes it.
    pub issues3d: Vec<String>,
    /// Declared last so it drops last: the browser loses every device of an instance that goes.
    _instance: wgpu::Instance,
}

/// A user program: its module, and once built its pipelines (an effect: the
/// pass; a fill: the shape pass into the work format, then one per direct
/// output format). Until then its draws are skipped.
struct UserProgram {
    kind: u32,
    /// From `Gpu::changes`: another source under the same id is another program.
    version: u64,
    module: wgpu::ShaderModule,
    pipes: Vec<wgpu::RenderPipeline>,
}

fn storage(device: &wgpu::Device, label: &str, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size: size.max(256),
        usage: usage | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

// On WebGPU a dropped texture or buffer keeps its memory until the browser
// collects its JS object, and a WASM heap gives the collector no reason to run:
// everything replaced or forgotten is destroyed, or VRAM fills until the GPU
// process dies.
impl Drop for Gpu {
    fn drop(&mut self) {
        for b in [&self.prim_buf, &self.paint_buf, &self.stop_buf, &self.uniform_buf, &self.seg_buf, &self.band_buf, &self.clip_buf] {
            b.destroy();
        }
        for t in &self.pool.items {
            t.tex.destroy();
        }
        self.keep.clear();
        for img in self.images.iter().flatten().filter(|i| !i.spent) {
            img.tex.destroy();
        }
        for m in self.maps3d.values() {
            m.tex.destroy();
        }
        for f in self.fields.values() {
            f.2.destroy();
        }
        self.clip_atlas._tex.destroy();
    }
}

impl Gpu {
    pub async fn new(target: wgpu::SurfaceTarget<'static>, width: u32, height: u32) -> Result<Gpu, String> {
        Self::create(Some(target), width, height).await
    }

    /// A renderer with no surface, drawing in RGBA8 into views it is handed.
    #[cfg(feature = "native")]
    pub async fn new_offscreen(width: u32, height: u32) -> Result<Gpu, String> {
        Self::create(None, width, height).await
    }

    async fn create(target: Option<wgpu::SurfaceTarget<'static>>, width: u32, height: u32) -> Result<Gpu, String> {
        let SharedDevice { instance, adapter, device, queue, fault, kept, .. } = shared_device().await?;
        let surface = target.map(|t| instance.create_surface(t).map_err(|e| format!("surface: {e}"))).transpose()?;
        let info = adapter.get_info();

        let format = surface.as_ref().map_or(wgpu::TextureFormat::Rgba8Unorm, |s| surface_format(&s.get_capabilities(&adapter)));
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            color_space: Default::default(),
            width: width.max(1),
            height: height.max(1),
            present_mode: wgpu::PresentMode::Fifo,
            desired_maximum_frame_latency: 2,
            // Premultiplied, so a clear left transparent shows the page behind
            // the canvas (a host's panel around the frame). Every WebGPU canvas
            // supports it, though wgpu's capabilities list only Opaque.
            alpha_mode: wgpu::CompositeAlphaMode::PreMultiplied,
            view_formats: vec![],
        };
        let Core { globals_layout, comp_layout, image_layout, effect_layout, mip_layout, user_layout, more_layout, user_fill_pl, user_effect_pl, sampler, sampler_nearest, image_sampler, pipes, direct_formats } = kept.core(&device, format);
        let dummy = device
            .create_texture_with_data(
                &queue,
                &wgpu::TextureDescriptor {
                    label: Some("dummy"),
                    size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rgba8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                },
                wgpu::util::TextureDataOrder::LayerMajor,
                &[0, 0, 0, 0],
            )
            .create_view(&Default::default());

        let s = wgpu::BufferUsages::STORAGE;
        let prim_buf = storage(&device, "prims", 1 << 20, s);
        let paint_buf = storage(&device, "paints", 1 << 14, s);
        let stop_buf = storage(&device, "stops", 1 << 14, s);
        let uniform_buf = storage(&device, "uniforms", SLOT * 1024, wgpu::BufferUsages::UNIFORM);
        let seg_buf = storage(&device, "segments", 1 << 20, s);
        let band_buf = storage(&device, "bands", 1 << 20, s);
        let clip_buf = storage(&device, "clips", 1 << 14, s);
        let clip_atlas = ClipAtlas::new(&device, 2048, 1);
        let dummy_array = device
            .create_texture(&wgpu::TextureDescriptor {
                label: Some("dummy-clip"),
                size: wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: CLIP_FORMAT,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&wgpu::TextureViewDescriptor {
                dimension: Some(wgpu::TextureViewDimension::D2Array),
                ..Default::default()
            });
        let globals_bg = Self::make_globals(
            &device, &globals_layout, &uniform_buf, &prim_buf, &paint_buf, &stop_buf, &seg_buf, &band_buf,
            &clip_atlas.array_view, &clip_buf,
        );
        let globals_noclip = Self::make_globals(
            &device, &globals_layout, &uniform_buf, &prim_buf, &paint_buf, &stop_buf, &seg_buf, &band_buf,
            &dummy_array, &clip_buf,
        );

        let no_texture = dummy.clone();
        let no_image = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("no-image"),
            layout: &image_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&dummy) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&image_sampler) },
            ],
        });
        Ok(Gpu {
            device,
            queue,
            surface,
            stale: true,
            config,
            globals_layout,
            comp_layout,
            pipes,
            sampler,
            dummy,
            prim_buf,
            paint_buf,
            stop_buf,
            uniform_buf,
            globals_bg,
            globals_noclip,
            clip_buf,
            clip_atlas,
            dummy_array,
            seg_buf,
            band_buf,
            pool: Pool::default(),
            keep: Keep::default(),
            comp_groups: Default::default(),
            comp_groups_gen: (0, 0),
            linear: false,
            dither: true,
            no_image,
            image_layout,
            effect_layout,
            sampler_nearest,
            effect_groups: Default::default(),
            fields: Default::default(),
            renders: 0,
            mip_layout,
            image_sampler,
            images: Vec::new(),
            changes: 0,
            held: Default::default(),
            wanted: Default::default(),
            #[cfg(feature = "native")]
            pixels: Default::default(),
            scenes3d: Default::default(),
            dirty3d: Vec::new(),
            grids3d: Default::default(),
            averager: Averager::default(),
            bindings3d: Default::default(),
            maps3d: Default::default(),
            bc7: None,
            adapter_info: format!("{} ({:?})", info.name, info.backend),
            last_passes: 0,
            prim_owner: 0,
            last_draws: 0,
            user: Vec::new(),
            user_layout,
            more_layout,
            no_texture,
            user_fill_pl,
            user_effect_pl,
            user_group: None,
            direct_formats,
            fault,
            shaders: Default::default(),
            programs3d: Default::default(),
            shared3d: None,
            lacks3d: Default::default(),
            awaits_clusters: false,
            exact3d: !cfg!(target_arch = "wasm32"),
            drawn3d: Default::default(),
            kept,
            issues3d: Vec::new(),
            _instance: instance,
        })
    }

    /// Which of a shader's required features this device lacks.
    fn missing_features(&self, requires: &[&'static str]) -> Vec<&'static str> {
        let has = self.device.features();
        let lacks = |f: &&'static str| !has.contains(if *f == "shader-f16" { wgpu::Features::SHADER_F16 } else { wgpu::Features::SUBGROUP });
        requires.iter().copied().filter(lacks).collect()
    }

    /// Adds user program `id`, if its source is valid (user_shader.rs). Its
    /// draws are skipped until `user_build`.
    pub fn user_add(&mut self, id: u32, kind: u32, source: &str) -> Result<std::rc::Rc<Shader>, Vec<Diagnostic>> {
        self.user_add_checked(id, kind, source, &[])
    }

    /// [`user_add`](Self::user_add) of a source whose check is known: `checked` is what `checked::write` made of it in
    /// this same build. One that can't be read is checked anew.
    pub fn user_add_checked(&mut self, id: u32, kind: u32, source: &str, checked: &[u8]) -> Result<std::rc::Rc<Shader>, Vec<Diagnostic>> {
        let shader = self.kept.shader(kind, source, checked)?;
        if let missing @ [_, ..] = self.missing_features(&shader.compiled.requires).as_slice() {
            return Err(vec![Diagnostic { line: 0, column: 0, length: 0, message: format!("this GPU has no {}", missing.join(" or ")) }]);
        }
        if matches!(kind, KIND_FILL | KIND_EFFECT | KIND_BRUSH) {
            self.user_add_flat(id, kind, &shader.compiled.wgsl);
        }
        self.shaders.insert(id, (kind, shader.clone()));
        Ok(shader)
    }

    fn user_add_flat(&mut self, id: u32, kind: u32, wgsl: &str) {
        let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some(match kind {
                KIND_FILL => "user-fill",
                KIND_BRUSH => "user-brush",
                _ => "user-effect",
            }),
            source: wgpu::ShaderSource::Wgsl(wgsl.into()),
        });
        let i = id as usize;
        if self.user.len() <= i {
            self.user.resize_with(i + 1, || None);
        }
        self.changes += 1;
        self.user[i] = Some(UserProgram { kind, version: self.changes, module, pipes: Vec::new() });
    }

    /// Creates program `id`'s pipelines (after the browser compiled them
    /// asynchronously from the same descriptors, so this hits its cache).
    /// Native: an `Err` is the reason they can't be, and the program stays unbuilt.
    pub fn user_build(&mut self, id: u32) -> Result<(), String> {
        if let Some((kind, shader)) = self.shaders.get(&id).filter(|(kind, _)| !matches!(*kind, KIND_FILL | KIND_EFFECT | KIND_BRUSH)) {
            if self.programs3d.contains_key(&id) {
                return Ok(());
            }
            let program = match shader.three.get() {
                Some(known) => known.clone(),
                None => {
                    let made = scoped(&self.device, || {
                        let p = ms_render3d::Program3D::new(&self.device, shader.compiled.program(*kind));
                        p.build(&self.device);
                        p
                    })?;
                    shader.three.get_or_init(|| std::rc::Rc::new(made)).clone()
                }
            };
            self.programs3d.insert(id, program);
            // Their scenes' words haven't changed, so nothing else would draw them again.
            for scene in self.scenes3d.keys() {
                if !self.dirty3d.contains(scene) {
                    self.dirty3d.push(*scene);
                }
            }
            return Ok(());
        }
        let Some(Some(p)) = self.user.get(id as usize) else { return Ok(()) };
        if !p.pipes.is_empty() {
            return Ok(());
        }
        let make = |layout: &wgpu::PipelineLayout, vs: &str, fs: &str, format: wgpu::TextureFormat, blend: Option<wgpu::BlendState>| {
            self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("user"),
                layout: Some(layout),
                vertex: wgpu::VertexState { module: &p.module, entry_point: Some(vs), compilation_options: Default::default(), buffers: &[] },
                primitive: wgpu::PrimitiveState { cull_mode: None, ..Default::default() },
                depth_stencil: None,
                multisample: wgpu::MultisampleState { count: 1, mask: !0, alpha_to_coverage_enabled: false },
                fragment: Some(wgpu::FragmentState {
                    module: &p.module,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState { format, blend, write_mask: wgpu::ColorWrites::ALL })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let pipes = scoped(&self.device, || match p.kind {
            KIND_FILL => std::iter::once(WORK_FORMAT)
                .chain(self.direct_formats.iter().copied())
                .map(|f| make(&self.user_fill_pl, "ms_vs_quad", "ms_fs_prim", f, Some(blend_state(0))))
                .collect(),
            // The last is the union of what overlaps (`BRUSH_UNION`), only ever into a layer.
            KIND_BRUSH => std::iter::once(WORK_FORMAT)
                .chain(self.direct_formats.iter().copied())
                .map(|f| (f, 0))
                .chain([(WORK_FORMAT, 4)])
                .map(|(f, blend)| make(&self.user_fill_pl, "ms_vs_ribbon", "ms_fs_ribbon", f, Some(blend_state(blend))))
                .collect(),
            KIND_EFFECT => vec![make(&self.user_effect_pl, "ms_vs_effect", "ms_fs_effect", WORK_FORMAT, None)],
            other => unreachable!("user program kind {other}"),
        })?;
        if let Some(Some(p)) = self.user.get_mut(id as usize) {
            p.pipes = pipes;
        }
        Ok(())
    }

    pub fn user_remove(&mut self, id: u32) {
        self.shaders.remove(&id);
        if let Some(gone) = self.programs3d.remove(&id) {
            self.drawn3d.forget(&gone);
        }
        if let Some(p) = self.user.get_mut(id as usize) {
            *p = None;
        }
    }

    /// The output formats of a user program's pipelines, in pipeline order.
    pub fn user_formats(&self, kind: u32) -> Vec<wgpu::TextureFormat> {
        if kind == KIND_FILL || kind == KIND_BRUSH {
            std::iter::once(WORK_FORMAT).chain(self.direct_formats.iter().copied()).chain((kind == KIND_BRUSH).then_some(WORK_FORMAT)).collect()
        } else {
            vec![WORK_FORMAT]
        }
    }

    fn user_pipe(&self, id: u32, kind: u32, k: usize) -> Option<&wgpu::RenderPipeline> {
        let p = self.user.get(id as usize)?.as_ref()?;
        (p.kind == kind).then(|| p.pipes.get(k)).flatten()
    }

    /// What a kept picture knows program `id` by: 0 while its draws are skipped.
    fn program_version(&self, id: u32) -> u64 {
        self.user.get(id as usize).and_then(|p| p.as_ref()).filter(|p| !p.pipes.is_empty()).map_or(0, |p| p.version)
    }

    /// Whether effect `index` (built-in or user) can run this frame.
    fn effect_ready(&self, index: u32) -> bool {
        if index >= USER_EFFECT {
            return self.user_pipe(index - USER_EFFECT, KIND_EFFECT, 0).is_some();
        }
        self.pipes.effects.has(index)
    }

    /// Built-in effect `index`'s pipelines.
    fn effect(&self, index: u32) -> &EffectProgram {
        self.pipes.effects.get(&self.device, index)
    }

    /// Asks the device for them, for a host that compiles them itself.
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn effect_ask(&self, index: u32) {
        self.pipes.effects.make(&self.device, index);
    }

    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn effect_make(&self, index: u32) {
        self.effect(index);
    }

    fn has_prefilter(&self, index: u32) -> bool {
        index < USER_EFFECT && self.effect(index).1.is_some()
    }

    /// A user fill's textures after the first.
    fn more_textures(&self, ids: &[u32]) -> wgpu::BindGroup {
        let views: Vec<wgpu::TextureView> = (0..3)
            .map(|i| {
                let image = ids.get(i).and_then(|id| self.images.get(*id as usize)).and_then(|i| i.as_ref());
                image.map_or_else(|| self.no_texture.clone(), |i| i.tex.create_view(&Default::default()))
            })
            .collect();
        let entries: Vec<_> = views.iter().enumerate().map(|(i, v)| wgpu::BindGroupEntry { binding: i as u32, resource: wgpu::BindingResource::TextureView(v) }).collect();
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("user-textures"), layout: &self.more_layout, entries: &entries })
    }

    fn user_group(&mut self) -> wgpu::BindGroup {
        if let Some(g) = &self.user_group {
            return g.clone();
        }
        let g = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("user-params"),
            layout: &self.user_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &self.uniform_buf, offset: 0, size: wgpu::BufferSize::new(SLOT) }),
            }],
        });
        self.user_group = Some(g.clone());
        g
    }

    #[allow(clippy::too_many_arguments)]
    fn make_globals(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        uniform: &wgpu::Buffer,
        prims: &wgpu::Buffer,
        paints: &wgpu::Buffer,
        stops: &wgpu::Buffer,
        segs: &wgpu::Buffer,
        bands: &wgpu::Buffer,
        clip_atlas: &wgpu::TextureView,
        clips: &wgpu::Buffer,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("globals"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: uniform,
                        offset: 0,
                        size: wgpu::BufferSize::new(SLOT),
                    }),
                },
                wgpu::BindGroupEntry { binding: 1, resource: prims.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: paints.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: stops.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: segs.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: bands.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::TextureView(clip_atlas) },
                wgpu::BindGroupEntry { binding: 7, resource: clips.as_entire_binding() },
            ],
        })
    }

    pub fn resize(&mut self, w: u32, h: u32) {
        self.config.width = w.max(1);
        self.config.height = h.max(1);
        self.stale = true;
    }

    /// What the canvas's next picture is drawn into, at the size asked for last.
    pub fn next_picture(&mut self) -> Result<wgpu::SurfaceTexture, String> {
        let surface = self.surface.as_ref().ok_or("no surface")?;
        if std::mem::take(&mut self.stale) {
            surface.configure(&self.device, &self.config);
        }
        match surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(t) | wgpu::CurrentSurfaceTexture::Suboptimal(t) => Ok(t),
            other => Err(format!("surface texture unavailable: {other:?}")),
        }
    }

    pub fn size(&self) -> (u32, u32) {
        (self.config.width, self.config.height)
    }

    /// Grows a buffer (recreating it) when `need` bytes do not fit.
    fn grow(&mut self, which: u8, need: u64) -> bool {
        let (buf, label, usage) = match which {
            0 => (&mut self.prim_buf, "prims", wgpu::BufferUsages::STORAGE),
            1 => (&mut self.paint_buf, "paints", wgpu::BufferUsages::STORAGE),
            2 => (&mut self.stop_buf, "stops", wgpu::BufferUsages::STORAGE),
            3 => (&mut self.uniform_buf, "uniforms", wgpu::BufferUsages::UNIFORM),
            6 => (&mut self.clip_buf, "clips", wgpu::BufferUsages::STORAGE),
            4 => (&mut self.seg_buf, "segments", wgpu::BufferUsages::STORAGE),
            _ => (&mut self.band_buf, "bands", wgpu::BufferUsages::STORAGE),
        };
        if buf.size() >= need {
            return false;
        }
        let size = need.next_power_of_two();
        buf.destroy();
        *buf = storage(&self.device, label, size, usage);
        true
    }

    pub fn upload_paints(&mut self, paints: &[GpuPaint], stops: &[GpuStop]) {
        let a = self.grow(1, std::mem::size_of_val(paints) as u64);
        let b = self.grow(2, std::mem::size_of_val(stops) as u64);
        self.queue.write_buffer(&self.paint_buf, 0, bytemuck::cast_slice(paints));
        self.queue.write_buffer(&self.stop_buf, 0, bytemuck::cast_slice(stops));
        if a || b {
            self.rebuild_globals();
        }
    }

    /// Uploads the frame's distance fields not yet on the GPU (R16Float, as
    /// the engine's half-float image) and drops those unused for a while.
    fn upload_fields(&mut self, frame: &Frame) {
        self.renders += 1;
        let now = self.renders;
        for f in &frame.fields {
            if let Some(e) = self.fields.get_mut(&f.id) {
                e.1 = now;
                continue;
            }
            let size = wgpu::Extent3d { width: f.w, height: f.h, depth_or_array_layers: 1 };
            let tex = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("distance-field"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::R16Float,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            self.queue.write_texture(
                wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
                bytemuck::cast_slice(&f.texels),
                wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(f.w * 2), rows_per_image: Some(f.h) },
                size,
            );
            self.fields.insert(f.id, (tex.create_view(&Default::default()), now, tex));
        }
        let before = self.fields.len();
        self.fields.retain(|_, e| {
            let keep = now - e.1 < 120;
            if !keep {
                e.2.destroy();
            }
            keep
        });
        if self.fields.len() != before {
            self.effect_groups.clear();
        }
    }

    fn rebuild_globals(&mut self) {
        self.comp_groups.clear();
        self.effect_groups.clear();
        self.user_group = None;
        let make = |clip: &wgpu::TextureView| {
            Self::make_globals(
                &self.device,
                &self.globals_layout,
                &self.uniform_buf,
                &self.prim_buf,
                &self.paint_buf,
                &self.stop_buf,
                &self.seg_buf,
                &self.band_buf,
                clip,
                &self.clip_buf,
            )
        };
        self.globals_bg = make(&self.clip_atlas.array_view);
        self.globals_noclip = make(&self.dummy_array);
    }

    fn upload_geometry(&mut self, geom: &mut GeomCache) {
        let sbytes = (geom.segs.len().max(1) * 16) as u64;
        let bbytes = (geom.bands.len().max(1) * 4) as u64;
        let grew = self.grow(4, sbytes) | self.grow(5, bbytes);
        let full = geom.reset || grew;
        let (s0, b0) = if full { (0, 0) } else { (geom.uploaded_segs, geom.uploaded_bands) };
        if geom.segs.len() > s0 {
            self.queue.write_buffer(&self.seg_buf, (s0 * 16) as u64, bytemuck::cast_slice(&geom.segs[s0..]));
        }
        if geom.bands.len() > b0 {
            self.queue.write_buffer(&self.band_buf, (b0 * 4) as u64, bytemuck::cast_slice(&geom.bands[b0..]));
        }
        geom.uploaded_segs = geom.segs.len();
        geom.uploaded_bands = geom.bands.len();
        geom.reset = false;
        if grew {
            self.rebuild_globals();
        }
    }

    /// Uploads (or replaces) image `id` from a browser image source with a
    /// GPU copy (no readback). Video frames reuse their texture when the size
    /// is unchanged; `mipmaps` builds a mip chain for minified sampling.
    #[cfg(target_arch = "wasm32")]
    pub fn upload_image(&mut self, id: u32, source: wgpu::ExternalImageSource, w: u32, h: u32, mipmaps: bool) {
        let mips = if mipmaps { 32 - w.max(h).max(1).leading_zeros() } else { 1 };
        self.ensure_image(id, w, h, mips);
        self.upload_external(id, source, w, h);
    }

    /// A 3D scene as image `id`, `w`×`h` px: drawn by `ms-render3d` straight
    /// into the image texture on this device before the next frame's 2D
    /// passes, and only again when the scene changes.
    pub fn set_scene3d(&mut self, id: u32, w: u32, h: u32, scene: ms_render3d::Scene) {
        self.ensure_image(id, w, h, 1);
        if let Some(ghosts) = scene.motion.as_ref().and_then(|m| m.ghosts) {
            self.drop_scene3d(ghosts);
            self.ensure_image(ghosts, w, h, 1);
        }
        self.unbind3d(id, &scene.dropped_textures);
        let shared = self.shared3d.get_or_insert_with(|| self.kept.three(&self.device, &self.queue));
        let renderer = self.scenes3d.entry(id).or_insert_with(|| ms_render3d::Renderer3D::with_shared(shared, IMAGE_FORMAT));
        renderer.set_scene(scene);
        if !self.dirty3d.contains(&id) {
            self.dirty3d.push(id);
        }
    }

    /// What the scenes on this device share: their pipelines, and what is known to be drawn before it is.
    pub fn shared3d(&mut self) -> &ms_render3d::Shared3D {
        self.shared3d.get_or_insert_with(|| self.kept.three(&self.device, &self.queue))
    }

    /// Takes in what is going to be drawn in 3D (`Shared3D::prepare`).
    pub fn prepare_looks(&mut self, words: &[u32]) -> Result<(), String> {
        self.shared3d();
        self.known3d().map_or(Ok(()), |s| s.prepare(words, &self.programs3d))
    }

    /// What this surface's scenes have been drawn with, in words (`Shared3D::write_drawn`).
    pub fn drawn3d(&self, shaders: &[u32]) -> Vec<u32> {
        self.known3d().map_or_else(Vec::new, |s| s.write_drawn(&self.drawn3d, &self.programs3d, shaders))
    }

    /// Has what `drawn3d` wrote compiled.
    pub fn prepare_drawn3d(&mut self, words: &[u32], shaders: &[u32]) {
        self.shared3d();
        if let Some(s) = self.known3d() {
            s.prepare_drawn(words, &self.programs3d, shaders);
        }
    }

    /// How many pipelines there are for 3D: the device's, and those of this canvas's own shaders.
    pub fn compiled3d(&self) -> usize {
        self.known3d().map_or(0, |s| s.compiled()) + self.programs3d.values().map(|p| p.compiled()).sum::<usize>()
    }

    /// The same, if there has been any 3D.
    pub fn known3d(&self) -> Option<&ms_render3d::Shared3D> {
        self.shared3d.as_deref()
    }

    /// What scene `id` draws as this subframe; a change redraws it.
    pub fn scene3d_sample(&mut self, id: u32, sample: ms_render3d::Sample3D) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.sample != sample
        {
            r.sample = sample;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    /// Marks a material over scene `id`, or nothing; a change redraws it.
    pub fn scene3d_mark(&mut self, id: u32, mark: Option<ms_render3d::Mark3D>) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.mark != mark
        {
            r.mark = mark;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    pub fn scene3d_outline(&mut self, id: u32, outlines: Vec<ms_render3d::Outline3D>) {
        if let Some(r) = self.scenes3d.get_mut(&id)
            && r.outlines != outlines
        {
            r.outlines = outlines;
            if !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
    }

    /// Asks which material of scene `id` is at a point of its image, across and down from 0 to 1, or nearest to it at most `reach` pixels
    /// off. `hosted` as for `draw_scenes3d`: there is no answer yet while `lacking3d` isn't 0.
    pub fn scene3d_at(&mut self, id: u32, u: f32, v: f32, reach: u32, hosted: bool) -> Option<ms_render3d::Picked> {
        self.refresh_maps3d();
        let Some(Some(img)) = self.images.get(id as usize) else { return None };
        let (shared, renderer) = (self.shared3d.as_ref()?, self.scenes3d.get_mut(&id)?);
        shared.leave_to_host(hosted);
        let picked = renderer.pick(u * img.w as f32, v * img.h as f32, reach, img.w, img.h, &self.programs3d);
        let lacks = shared.lacked();
        if lacks.is_empty() {
            return Some(picked);
        }
        picked.buffer.destroy();
        self.lacks3d.add(lacks);
        None
    }

    /// The format the canvas (or a native target) is configured with.
    pub fn output_format(&self) -> wgpu::TextureFormat {
        self.config.format
    }

    pub fn scenes3d(&self) -> impl Iterator<Item = &ms_render3d::Renderer3D> {
        self.scenes3d.values()
    }

    /// How many times image `id`'s content has changed (0 when it has none).
    pub fn image_generation(&self, id: u32) -> u64 {
        self.images.get(id as usize).and_then(|i| i.as_ref()).map_or(0, |i| i.generation)
    }

    pub fn scene3d_skipped(&self, id: u32) -> Vec<String> {
        self.scenes3d.get(&id).map(|r| r.scene().skipped.iter().map(|s| s.to_string()).collect()).unwrap_or_default()
    }

    /// Scene `scene`'s texture `tex` is image `image` (an uploaded image or a
    /// surface), converted to a 3D map on the GPU.
    pub fn scene3d_bind(&mut self, scene: u32, tex: u32, image: u32, kind: u32) {
        let kind = TextureKind::of(kind);
        let list = self.bindings3d.entry(scene).or_default();
        // The host binds again every frame; the same binding keeps its map and draws nothing new.
        if list.iter().any(|b| b.tex == tex && b.image == image && b.kind == kind) {
            return;
        }
        list.retain(|b| b.tex != tex);
        list.push(Binding3d { tex, image, kind, seen: 0 });
    }

    /// Scene `scene`'s texture `tex` from straight RGBA8 rows (a data texture).
    pub fn scene3d_pixels(&mut self, scene: u32, tex: u32, rgba: &[u8], w: u32, h: u32, kind: u32) {
        if let Some(r) = self.scenes3d.get_mut(&scene) {
            r.upload_texture(tex, rgba, w, h, TextureKind::of(kind));
            if !self.dirty3d.contains(&scene) {
                self.dirty3d.push(scene);
            }
        }
    }

    /// Panorama `id` of scene `scene`: rows of linear RGBA half floats.
    pub fn scene3d_env(&mut self, scene: u32, id: u32, half: &[u8], w: u32, h: u32) {
        if let Some(r) = self.scenes3d.get_mut(&scene) {
            r.upload_environment(id, half, w, h);
            if !self.dirty3d.contains(&scene) {
                self.dirty3d.push(scene);
            }
        }
    }

    /// The shared device's adapter (natively its PCI vendor picks the export's encoder).
    pub fn adapter(&self) -> Option<wgpu::AdapterInfo> {
        SHARED.with(|s| s.borrow().as_ref().map(|d| d.adapter.get_info()))
    }

    /// Brings every bound map up to date with its image and rebinds the
    /// scenes whose maps changed (they redraw).
    pub fn refresh_maps3d(&mut self) {
        if self.bindings3d.is_empty() {
            return;
        }
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("maps3d") });
        let mut built = false;
        let scenes: Vec<u32> = self.bindings3d.keys().copied().collect();
        for scene in scenes {
            let n = self.bindings3d[&scene].len();
            for k in 0..n {
                let (image, kind, tex, seen) = {
                    let b = &self.bindings3d[&scene][k];
                    (b.image, b.kind, b.tex, b.seen)
                };
                let Some(Some(img)) = self.images.get(image as usize) else { continue };
                let (generation, spent) = (img.generation, img.spent);
                if generation == 0 {
                    continue;
                }
                let fresh = matches!(self.maps3d.get(&(image, kind)), Some(m) if m.generation == generation);
                if !fresh {
                    if spent && !self.hold(image) {
                        continue;
                    }
                    let old = self.maps3d.remove(&(image, kind)).map(|m| m.tex);
                    let mut tex = self.build_map3d(&mut enc, image, kind, old);
                    // A surface and a video's frame, which have no smaller levels, come anew too often to compress.
                    let still = self.images[image as usize].as_ref().is_some_and(|i| i.mips > 1);
                    if still && kind == TextureKind::Color && crate::bc7::compresses(&self.device, self.adapter(), tex.width(), tex.height()) {
                        let packed = self.bc7.get_or_insert_with(|| crate::bc7::Bc7::new(&self.device)).encode(&self.device, &mut enc, &tex);
                        // Submitted at once, so that many pictures are never all there whole.
                        let next = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("maps3d") });
                        self.queue.submit([std::mem::replace(&mut enc, next).finish()]);
                        std::mem::replace(&mut tex, packed).destroy();
                    }
                    self.maps3d.insert((image, kind), Map3d { tex, generation });
                    built = true;
                }
                if seen != generation {
                    let map = &self.maps3d[&(image, kind)].tex;
                    let view = map.create_view(&wgpu::TextureViewDescriptor {
                        format: Some(if map.format() == IMAGE_FORMAT { map_format(kind) } else { map.format() }),
                        ..Default::default()
                    });
                    if let Some(r) = self.scenes3d.get_mut(&scene) {
                        r.set_texture_view(tex, view);
                    }
                    self.bindings3d.get_mut(&scene).unwrap()[k].seen = generation;
                    if !self.dirty3d.contains(&scene) {
                        self.dirty3d.push(scene);
                    }
                }
            }
        }
        if built {
            self.queue.submit([enc.finish()]);
            self.spend();
        }
    }

    /// Takes the still pictures that are maps now off the GPU, where nothing else reads them: their maps are all that is drawn.
    fn spend(&mut self) {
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
    fn hold(&mut self, id: u32) -> bool {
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

    /// Image `image` as a straight-alpha map with a full mip chain, each level
    /// from the one above: a colour's through an sRGB view, so the average is
    /// taken in linear light, a normal map's with what the average loses.
    /// `old` is the map this replaces: a surface redrawn every frame rebuilds
    /// its map every frame, into the same texture while the size holds.
    fn build_map3d(&self, enc: &mut wgpu::CommandEncoder, image: u32, kind: TextureKind, old: Option<wgpu::Texture>) -> wgpu::Texture {
        let img = self.images[image as usize].as_ref().unwrap();
        let (w, h) = (img.w.max(1), img.h.max(1));
        let mips = 32 - w.max(h).leading_zeros();
        let tex = match old {
            Some(t) if t.width() == w && t.height() == h && t.mip_level_count() == mips && t.format() == IMAGE_FORMAT => t,
            old => {
                if let Some(t) = old {
                    t.destroy();
                }
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("map3d"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: mips,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: IMAGE_FORMAT,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[wgpu::TextureFormat::Rgba8UnormSrgb],
                })
            }
        };
        let format = map_format(kind);
        let level = |t: &wgpu::Texture, l: u32, f: wgpu::TextureFormat| {
            t.create_view(&wgpu::TextureViewDescriptor {
                format: Some(f),
                base_mip_level: l,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let src0 = level(&img.tex, 0, IMAGE_FORMAT);
        let mut step = |src: &wgpu::TextureView, dst: &wgpu::TextureView, pipe: &wgpu::RenderPipeline| {
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("map3d"),
                layout: &self.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                ],
            });
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("map3d"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: dst,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipe);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        };
        let (first, pipe) = match kind {
            TextureKind::Data => (&self.pipes.unpremul, &self.pipes.mip),
            TextureKind::Color => (&self.pipes.unpremul, &self.pipes.mip_srgb),
            TextureKind::Normal => (&self.pipes.normal, &self.pipes.normal_mip),
        };
        step(&src0, &level(&tex, 0, IMAGE_FORMAT), first);
        for l in 1..mips {
            step(&level(&tex, l - 1, format), &level(&tex, l, format), pipe);
        }
        tex
    }

    /// Whether a 3D scene has changed since it was drawn.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn waiting3d(&self) -> bool {
        !self.dirty3d.is_empty()
    }

    /// Where each 3D scene lies in `frame`, `n` by `n` pixels of which are averaged into one. One that lies otherwise than it was
    /// drawn for is drawn again.
    pub fn place_scenes3d(&mut self, n: u32, paints: &[GpuPaint], frame: &Frame) {
        if n < 2 && self.grids3d.is_empty() {
            return;
        }
        for &id in self.scenes3d.keys() {
            let size = self.images.get(id as usize).and_then(|i| i.as_ref()).map(|i| [i.w, i.h]);
            let grid = size.filter(|_| n > 1).and_then(|size| Grid::of(n, id, size, paints, frame));
            let was = match grid {
                Some(grid) => self.grids3d.insert(id, grid),
                None => self.grids3d.remove(&id),
            };
            if was != grid && !self.dirty3d.contains(&id) {
                self.dirty3d.push(id);
            }
        }
        if n < 2 {
            self.averager.free();
        }
    }

    /// Draws the 3D scenes that changed into their images. `hosted`: one that lacks a pipeline is left for when the host has compiled it
    /// (`Shared3D::ask`), and the answer is false; else the pipeline is made here.
    pub fn draw_scenes3d(&mut self, hosted: bool) -> bool {
        if self.dirty3d.is_empty() {
            return true;
        }
        let Some(shared) = self.shared3d.clone() else { return true };
        shared.leave_to_host(hosted);
        // Other surfaces share it.
        shared.exact.set(self.exact3d);
        self.lacks3d = Default::default();
        self.awaits_clusters = false;
        self.drawn3d.next_frame();
        shared.note_in(&mut self.drawn3d);
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("scenes3d") });
        let drawn = std::mem::take(&mut self.dirty3d);
        for &id in &drawn {
            let (Some(Some(img)), Some(renderer)) = (self.images.get(id as usize), self.scenes3d.get_mut(&id)) else {
                continue;
            };
            let view = img.tex.create_view(&Default::default());
            let ghosts = renderer.scene().motion.as_ref().and_then(|m| m.ghosts);
            let apart = ghosts.and_then(|g| self.images.get(g as usize)?.as_ref()).map(|g| g.tex.create_view(&Default::default()));
            renderer.render_apart(&mut enc, &view, apart.as_ref(), img.w, img.h, &self.programs3d);
            if let Some(&grid) = self.grids3d.get(&id) {
                let under = renderer.scene().settings.under.map_or([0.0; 4], |c| c.to_array());
                self.averager.record(&self.device, &mut enc, &view, [img.w, img.h], grid, under);
                if let Some(ghosts) = &apart {
                    self.averager.record(&self.device, &mut enc, ghosts, [img.w, img.h], grid, [0.0; 4]);
                }
            }
            let shapes = renderer.shape_errors.drain(..).map(|(def, e)| format!("geometry {id} {def}: {e}"));
            for issue in renderer.issues.drain(..).chain(shapes) {
                if !self.issues3d.contains(&issue) {
                    self.issues3d.push(issue);
                }
            }
            let lacks = shared.lacked();
            let awaits = renderer.awaits_clusters();
            if awaits || !lacks.is_empty() {
                self.dirty3d.push(id);
                self.lacks3d.add(lacks);
                self.awaits_clusters |= awaits;
            }
            self.touch_image(id);
            ghosts.into_iter().for_each(|g| self.touch_image(g));
        }
        shared.note_in(&mut self.drawn3d);
        self.queue.submit([enc.finish()]);
        self.averager.submitted();
        for id in drawn {
            if let Some(renderer) = self.scenes3d.get_mut(&id) {
                renderer.submitted();
            }
        }
        self.lacks3d.is_empty() && !self.awaits_clusters
    }

    /// Whether what is drawn from now on is an export's, whose frames hang on nothing but their time.
    pub fn set_exact3d(&mut self, exact: bool) {
        if std::mem::replace(&mut self.exact3d, exact) != exact {
            let asks = self.scenes3d.iter().filter(|(id, r)| r.asks_for_clusters() && !self.dirty3d.contains(id)).map(|(id, _)| *id);
            let asks: Vec<u32> = asks.collect();
            self.dirty3d.extend(asks);
        }
    }

    /// A mesh the host is to make the clusters of, for `put_clusters3d`.
    pub fn wanted_clusters3d(&mut self) -> Option<ms_render3d::WantedClusters> {
        self.scenes3d.values_mut().find_map(|r| r.wanted_clusters())
    }

    /// Whether the last frame isn't one to show until clusters are made.
    pub fn awaits_clusters3d(&self) -> bool {
        self.awaits_clusters
    }

    /// Clusters that came with a file, by their mesh's key, or that they are gone with it.
    pub fn keep_clusters3d(&mut self, key: u64, list: Option<std::rc::Rc<ms_render3d::KeptClusters>>) {
        let mut kept = self.shared3d().kept_clusters.borrow_mut();
        match list {
            Some(list) => drop(kept.insert(key, list)),
            None => drop(kept.remove(&key)),
        }
    }

    /// See `Renderer3D::put_clusters`.
    pub fn put_clusters3d(&mut self, key: u64, mut list: Option<(usize, &mut dyn FnMut(std::ops::Range<usize>) -> Vec<u32>)>) {
        for (id, r) in &mut self.scenes3d {
            if r.put_clusters(key, list.as_mut().map(|(n, part)| (*n, &mut **part as _))) && !self.dirty3d.contains(id) {
                self.dirty3d.push(*id);
            }
        }
    }

    /// What checking shader `id` found, for `user_add_checked`; nothing where there is no such shader.
    pub fn user_checked(&self, id: u32) -> Vec<u8> {
        self.shaders.get(&id).map_or_else(Vec::new, |(_, shader)| checked::write(&shader.compiled))
    }

    /// How many pipelines the scenes last drawn still wait for.
    pub fn lacking3d(&mut self) -> usize {
        self.shared3d.as_ref().map_or(0, |s| self.lacks3d.left(s))
    }

    /// Image `id`'s pixels changed.
    fn touch_image(&mut self, id: u32) {
        self.changes += 1;
        if let Some(Some(img)) = self.images.get_mut(id as usize) {
            img.generation = self.changes;
        }
    }

    /// Image `id`'s texture and bind group, (re)made when its size or mip
    /// count changes.
    fn ensure_image(&mut self, id: u32, w: u32, h: u32, mips: u32) {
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
    fn build_mips(&mut self, id: u32) {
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

    /// Image `id` is no longer a 3D scene: its renderer and bindings go, or
    /// it would go on drawing the scene into whatever the id holds now.
    pub fn drop_scene3d(&mut self, id: u32) {
        self.scenes3d.remove(&id);
        self.grids3d.remove(&id);
        self.dirty3d.retain(|&d| d != id);
        if self.bindings3d.remove(&id).is_some() {
            self.sweep_maps3d();
        }
    }

    /// Scene `scene` will not draw with `textures` again.
    fn unbind3d(&mut self, scene: u32, textures: &[u32]) {
        if textures.is_empty() {
            return;
        }
        if let Some(list) = self.bindings3d.get_mut(&scene) {
            list.retain(|b| !textures.contains(&b.tex));
        }
        self.sweep_maps3d();
    }

    /// Lets go of the maps no scene binds.
    fn sweep_maps3d(&mut self) {
        let bindings = &self.bindings3d;
        self.maps3d.retain(|&(image, kind), m| {
            let bound = bindings.values().flatten().any(|b| b.image == image && b.kind == kind);
            if !bound {
                m.tex.destroy();
            }
            bound
        });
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

    /// Packs the frame's clip regions into the clip atlas, uploads the clip
    /// table and returns, per atlas layer, the clips drawn into it.
    fn upload_clips(&mut self, frame: &Frame) -> Vec<Vec<u32>> {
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

    /// Records and submits one frame. `out` is the final colour view (canvas or
    /// readback texture) and `rgba8` selects the matching blit pipeline. With
    /// `defs` (`Scene::def_words`), what stays as it was is kept between
    /// frames (`keep.rs`); without, everything is drawn.
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        frame: &Frame,
        geom: &mut GeomCache,
        out: &wgpu::TextureView,
        rgba8: bool,
        clear: [f32; 4],
        extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>,
        defs: Option<&crate::fxhash::FxHashMap<(u32, u32), u64>>,
    ) {
        self.hold_images(frame);
        self.refresh_maps3d();
        self.draw_scenes3d(false);
        let (w, h) = self.size();
        self.render_sized(frame, geom, out, w, h, rgba8, clear, extra, defs);
    }

    fn plan_keep(&mut self, frame: &Frame, epoch: u64, canvas: &Canvas, defs: &crate::fxhash::FxHashMap<(u32, u32), u64>) -> Option<Plan> {
        // An encoded or dithered canvas is drawn in the work format first; only one drawn as it is shown is kept.
        if self.direct_set(canvas.format).is_none() {
            self.keep.clear();
            return None;
        }
        let mut keep = std::mem::take(&mut self.keep);
        let sources = Sources { defs, image: &|id| self.image_generation(id), program: &|id| self.program_version(id), epoch };
        let plan = keep.plan(&self.device, frame, &sources, canvas, WORK_FORMAT);
        self.keep = keep;
        plan
    }

    /// The pipelines that draw the canvas straight into its output, unless what is shown has to be encoded or dithered.
    fn direct_set(&self, format: wgpu::TextureFormat) -> Option<usize> {
        if self.linear || self.dither {
            return None;
        }
        self.pipes.direct.iter().position(|(f, _)| *f == format)
    }

    /// A 2D subtree's frame into image `id` (a `Tex.surface` source), whose
    /// 3D maps then rebuild.
    pub fn render_surface(&mut self, frame: &Frame, geom: &mut GeomCache, id: u32) {
        let Some(Some(img)) = self.images.get(id as usize) else { return };
        let (w, h) = (img.w, img.h);
        let view = img.tex.create_view(&Default::default());
        self.hold_images(frame);
        self.render_sized(frame, geom, &view, w, h, true, [0.0; 4], None, None);
        self.touch_image(id);
    }

    /// Image `id` sized `w`×`h`, for a surface to render into.
    pub fn ensure_surface(&mut self, id: u32, w: u32, h: u32) {
        self.ensure_image(id, w, h, 1);
    }

    /// Writes the frame's prims, skipping what the buffer already holds: all
    /// of them when this frame was uploaded last, else the ranges the builder
    /// placed exactly as in the build uploaded last.
    fn upload_prims(&mut self, frame: &Frame, grew: bool) {
        let owner = std::mem::replace(&mut self.prim_owner, frame.build_id);
        if frame.prims.is_empty() || (!grew && owner == frame.build_id) {
            return;
        }
        let bytes: &[u8] = bytemuck::cast_slice(&frame.prims);
        let size = std::mem::size_of::<crate::frame::Prim>();
        if grew || frame.prev_build_id == 0 || owner != frame.prev_build_id || frame.clean.is_empty() {
            self.queue.write_buffer(&self.prim_buf, 0, bytes);
            return;
        }
        // Gaps between clean ranges; short clean ranges are rewritten rather
        // than split the write.
        let mut from = 0usize;
        for r in &frame.clean {
            let (a, b) = (r[0] as usize, r[1] as usize);
            if b - a < 64 {
                continue;
            }
            if a > from {
                self.queue.write_buffer(&self.prim_buf, (from * size) as u64, &bytes[from * size..a * size]);
            }
            from = b;
        }
        if from < frame.prims.len() {
            self.queue.write_buffer(&self.prim_buf, (from * size) as u64, &bytes[from * size..]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_sized(
        &mut self,
        frame: &Frame,
        geom: &mut GeomCache,
        out: &wgpu::TextureView,
        w: u32,
        h: u32,
        rgba8: bool,
        clear: [f32; 4],
        extra: Option<Box<dyn FnOnce(&mut wgpu::CommandEncoder)>>,
        defs: Option<&crate::fxhash::FxHashMap<(u32, u32), u64>>,
    ) {
        let format = if rgba8 { wgpu::TextureFormat::Rgba8Unorm } else { self.config.format };
        let plan = defs.and_then(|defs| self.plan_keep(frame, geom.epoch, &Canvas { size: [w, h], format, clear }, defs));
        self.upload_fields(frame);
        let pbytes = (frame.prims.len().max(1) * std::mem::size_of::<crate::frame::Prim>()) as u64;
        // First guess at uniform slots; `run` may need more (see the retry).
        let slots = 16 + frame.layers.len() as u64 * 16;
        let grew_prims = self.grow(0, pbytes);
        let grew = grew_prims | self.grow(3, slots * SLOT);
        if grew {
            self.rebuild_globals();
        }
        self.upload_prims(frame, grew_prims);
        self.upload_geometry(geom);
        let clip_pages = self.upload_clips(frame);

        let flags = [self.linear as u32, self.dither as u32, 0, 0];
        let (mut enc, uniforms, passes, draws) = loop {
            let enc = self.device.create_command_encoder(&Default::default());
            let mut ex = Exec {
                gpu: &mut *self,
                enc,
                pass: None,
                ready: Vec::new(),
                comp_cache: Vec::new(),
                cur_vp: 0,
                uniforms: Uniforms::default(),
                flags,
                passes: 0,
                draws: 0,
                cur_pipe: usize::MAX,
                cur_image: u32::MAX - 1,
                direct: None,
                plan: plan.as_ref(),
            };
            ex.clip_masks(frame, &clip_pages);
            ex.run(frame, w, h, clear, out, format);
            let Exec { enc, uniforms, passes, draws, .. } = ex;
            // Backdrop replays make the slot count data-dependent: if the arena
            // outgrew the buffer, grow it and record the frame again.
            if uniforms.bytes.len() as u64 > self.uniform_buf.size() {
                drop(enc);
                self.grow(3, uniforms.bytes.len() as u64 * 2);
                self.rebuild_globals();
                self.pool.end_frame();
                continue;
            }
            break (enc, uniforms, passes, draws);
        };
        if let Some(f) = extra {
            f(&mut enc);
        }
        self.queue.write_buffer(&self.uniform_buf, 0, &uniforms.bytes);
        self.queue.submit([enc.finish()]);
        self.pool.end_frame();
        if defs.is_some() {
            self.keep.submitted(plan);
        }
        self.last_passes = passes;
        self.last_draws = draws;
    }
}

// ── clip atlas ───────────────────────────────────────────────────────────────

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct ClipGpu {
    region: [f32; 4],
    /// atlas texel x, y, layer
    atlas: [f32; 4],
    /// clip prim, parent (index + 1)
    link: [u32; 4],
}

/// R8 coverage masks of the frame's clips, one array layer per atlas page.
struct ClipAtlas {
    dim: u32,
    layers: u32,
    array_view: wgpu::TextureView,
    layer_views: Vec<wgpu::TextureView>,
    _tex: wgpu::Texture,
}

impl ClipAtlas {
    fn new(device: &wgpu::Device, dim: u32, layers: u32) -> ClipAtlas {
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

// ── executor ─────────────────────────────────────────────────────────────────
//
// The render graph. Layers are grouped by nesting level (a layer with no
// layers inside is level 0; one that composites level-k layers is k+1). Each
// level is drawn in a handful of passes regardless of how many layers it has:
//
//   1. backdrop passes  — for advanced blends, re-render the region of the
//                         parent's ops under the layer (no framebuffer read)
//   2. content passes   — every layer of the level, shelf-packed into atlas pages
//   3. filter passes    — one pass per blur step for all filtered layers
//
// then the canvas target gets its own backdrops and a single pass that draws
// everything else, composites included.

/// A rectangle inside a single-sample working texture (an atlas page).
#[derive(Clone, Copy, Debug)]
struct Region {
    tex: usize,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

/// A finished layer waiting to be composited.
#[derive(Clone, Copy)]
struct Ready {
    src: Region,
    /// Device px a texel of `src` is wide: above 1 for a blur kept at the size it ran at.
    scale: f32,
    shadow: Option<(Region, f32, f32, [f32; 4])>,
    /// Backdrop for an advanced blend and the device origin it starts at.
    backdrop: Option<(Region, [f32; 2])>,
}

struct Exec<'g> {
    gpu: &'g mut Gpu,
    enc: wgpu::CommandEncoder,
    pass: Option<wgpu::RenderPass<'static>>,
    ready: Vec<Option<Ready>>,
    /// Composite uniform slot + bind group per layer, made on first use.
    comp_cache: Vec<Option<(u32, wgpu::BindGroup, usize)>>,
    cur_vp: u32,
    uniforms: Uniforms,
    flags: [u32; 4],
    passes: u32,
    draws: u32,
    cur_pipe: usize,
    /// Image bound at group(1) for shape draws (`u32::MAX - 1` = unknown).
    cur_image: u32,
    /// Set while the canvas pass draws straight into the output: which
    /// `Pipelines::direct` set to use.
    direct: Option<usize>,
    /// Which targets start from a kept picture, and the layers then left to draw.
    plan: Option<&'g Plan>,
}

/// A target's ops bucketed by the grid cells their bounds touch, for
/// replaying just the ops under a rect.
struct OpGrid {
    origin: [i32; 2],
    cols: i32,
    rows: i32,
    /// Per cell, its range of `items`.
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl OpGrid {
    const CELL: i32 = 128;
    const MAX_CELLS: i32 = 64;

    fn new(bounds: &[[f32; 4]]) -> OpGrid {
        let mut ext = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        for b in bounds {
            if b[0] < b[2] && b[1] < b[3] {
                ext = [ext[0].min(b[0].floor() as i32), ext[1].min(b[1].floor() as i32), ext[2].max(b[2].ceil() as i32), ext[3].max(b[3].ceil() as i32)];
            }
        }
        if ext[0] >= ext[2] {
            ext = [0, 0, 1, 1];
        }
        let cols = ((ext[2] - ext[0] + Self::CELL - 1) / Self::CELL).clamp(1, Self::MAX_CELLS);
        let rows = ((ext[3] - ext[1] + Self::CELL - 1) / Self::CELL).clamp(1, Self::MAX_CELLS);
        let mut g = OpGrid { origin: [ext[0], ext[1]], cols, rows, starts: vec![0; (cols * rows + 1) as usize], items: Vec::new() };
        // Two passes: count per cell, then fill.
        for b in bounds {
            if let Some((c0, r0, c1, r1)) = g.cells(*b) {
                for r in r0..=r1 {
                    for c in c0..=c1 {
                        g.starts[(r * cols + c + 1) as usize] += 1;
                    }
                }
            }
        }
        for i in 1..g.starts.len() {
            g.starts[i] += g.starts[i - 1];
        }
        g.items = vec![0; *g.starts.last().unwrap() as usize];
        let mut fill = g.starts.clone();
        for (k, b) in bounds.iter().enumerate() {
            if let Some((c0, r0, c1, r1)) = g.cells(*b) {
                for r in r0..=r1 {
                    for c in c0..=c1 {
                        let cell = (r * cols + c) as usize;
                        g.items[fill[cell] as usize] = k as u32;
                        fill[cell] += 1;
                    }
                }
            }
        }
        g
    }

    /// Cells (inclusive column/row range) a rect touches; cells past the edge
    /// clamp to the border ones (the grid spans the ops' extent, but a capped
    /// cell count makes border cells cover the rest).
    fn cells(&self, b: [f32; 4]) -> Option<(i32, i32, i32, i32)> {
        if !(b[0] < b[2] && b[1] < b[3]) {
            return None;
        }
        let c = |v: f32, o: i32, n: i32| ((v.floor() as i64 - o as i64).div_euclid(Self::CELL as i64)).clamp(0, n as i64 - 1) as i32;
        Some((c(b[0], self.origin[0], self.cols), c(b[1], self.origin[1], self.rows), c(b[2], self.origin[0], self.cols), c(b[3], self.origin[1], self.rows)))
    }

    /// Sorted, deduplicated indices below `prefix` of ops whose cells touch `r`.
    fn query(&self, r: [i32; 4], prefix: u32, out: &mut Vec<u32>) {
        out.clear();
        let Some((c0, r0, c1, r1)) = self.cells([r[0] as f32, r[1] as f32, r[2] as f32, r[3] as f32]) else { return };
        for row in r0..=r1 {
            for col in c0..=c1 {
                let cell = (row * self.cols + col) as usize;
                out.extend(self.items[self.starts[cell] as usize..self.starts[cell + 1] as usize].iter().copied().filter(|&k| k < prefix));
            }
        }
        out.sort_unstable();
        out.dedup();
    }
}

const PIPE_PRIM: usize = 0;
const PIPE_COMP: usize = 8;
const PIPE_COMP_ADV: usize = 12;

/// Gap kept transparent around every packed region, so bilinear samples at a
/// region's edge (offset drop shadows) never pick up a neighbour.
const GUTTER: u32 = 2;
const PAGE: u32 = 2048;

/// Shelf packing. Returns, per item, (page index, x, y) and the page sizes.
fn pack(sizes: &[[u32; 2]], max_dim: u32) -> (Vec<(usize, u32, u32)>, Vec<[u32; 2]>) {
    let mut order: Vec<usize> = (0..sizes.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(sizes[i][1]));
    let mut out = vec![(0usize, 0u32, 0u32); sizes.len()];
    let mut pages: Vec<[u32; 2]> = Vec::new();
    let limit = PAGE.min(max_dim);
    let mut shelf_page: Option<usize> = None;
    let (mut x, mut y, mut shelf) = (0u32, 0u32, 0u32);
    for i in order {
        let w = sizes[i][0] + GUTTER * 2;
        let h = sizes[i][1] + GUTTER * 2;
        if w > limit || h > limit {
            // Too big to share: a page of its own.
            pages.push([w.min(max_dim), h.min(max_dim)]);
            out[i] = (pages.len() - 1, GUTTER, GUTTER);
            continue;
        }
        if shelf_page.is_some() && x + w > limit {
            x = 0;
            y += shelf;
            shelf = 0;
        }
        if shelf_page.is_none() || y + h > limit {
            pages.push([0, 0]);
            shelf_page = Some(pages.len() - 1);
            (x, y, shelf) = (0, 0, 0);
        }
        let p = shelf_page.unwrap();
        out[i] = (p, x + GUTTER, y + GUTTER);
        x += w;
        shelf = shelf.max(h);
        pages[p][0] = pages[p][0].max(x);
        pages[p][1] = pages[p][1].max(y + shelf);
    }
    (out, pages)
}

impl Exec<'_> {
    fn tex_size(&self, tex: usize) -> [f32; 2] {
        [self.gpu.pool.items[tex].w as f32, self.gpu.pool.items[tex].h as f32]
    }

    fn end_pass(&mut self) {
        self.pass = None;
        self.cur_pipe = usize::MAX;
    }

    /// Opens a pass drawing into `tex` (a page or the canvas target).
    fn begin_pass(&mut self, tex: usize, clear: wgpu::Color) {
        let pool = &self.gpu.pool;
        let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("draw"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &pool.items[tex].view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(clear), store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        self.pass = Some(pass.forget_lifetime());
        self.passes += 1;
        self.cur_image = u32::MAX - 1;
    }

    /// Renders every clip region's mask (its shape times its ancestors') into
    /// the clip atlas, one pass per layer, before anything samples it.
    fn clip_masks(&mut self, frame: &Frame, pages: &[Vec<u32>]) {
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

    /// Points the open pass at `r`, drawing device area starting at `origin`.
    fn begin_region(&mut self, r: Region, origin: [f32; 2]) {
        let vp = self.uniforms.push(&ViewportU {
            size: [r.w as f32, r.h as f32],
            origin,
            offset: [r.x as f32, r.y as f32],
            _pad: [0.0; 2],
            flags: self.flags,
        });
        self.cur_vp = vp;
        let pass = self.pass.as_mut().unwrap();
        pass.set_viewport(r.x as f32, r.y as f32, r.w as f32, r.h as f32, 0.0, 1.0);
        pass.set_scissor_rect(r.x, r.y, r.w, r.h);
        pass.set_bind_group(0, &self.gpu.globals_bg, &[vp]);
    }

    fn set_pipe(&mut self, id: usize) {
        if self.cur_pipe == id {
            return;
        }
        self.cur_pipe = id;
        let p = &self.gpu.pipes;
        if let Some(d) = self.direct {
            let set = &p.direct[d].1;
            let pipe = match id {
                0..=3 => &set[id],
                PIPE_COMP..PIPE_COMP_ADV => &set[4 + id - PIPE_COMP],
                _ => &set[8],
            };
            self.pass.as_mut().unwrap().set_pipeline(pipe);
            return;
        }
        let pipe = match id {
            0..=3 => &p.prim[id],
            PIPE_COMP..PIPE_COMP_ADV => &p.comp[id - PIPE_COMP],
            _ => &p.comp_advanced,
        };
        self.pass.as_mut().unwrap().set_pipeline(pipe);
    }

    fn comp_bind_group(&self, src: &wgpu::TextureView, back: &wgpu::TextureView) -> wgpu::BindGroup {
        self.comp_bind_group3(src, back, &self.gpu.dummy)
    }

    /// Bind group for pool textures (`usize::MAX` = none), cached across
    /// frames: atlas pages persist, so a handful of groups serve every layer.
    fn comp_group(&mut self, src: usize, back: usize, mask: usize) -> wgpu::BindGroup {
        let generation = (self.gpu.pool.generation, 0);
        if self.gpu.comp_groups_gen != generation {
            self.gpu.comp_groups.clear();
            self.gpu.comp_groups_gen = generation;
        }
        let id = |i: usize| if i == usize::MAX { 0 } else { self.gpu.pool.items[i].id };
        let key = (id(src), id(back), id(mask));
        if let Some(g) = self.gpu.comp_groups.get(&key) {
            return g.clone();
        }
        let view = |i: usize| if i == usize::MAX { &self.gpu.dummy } else { &self.gpu.pool.items[i].view };
        let g = self.comp_bind_group3(view(src), view(back), view(mask));
        self.gpu.comp_groups.insert(key, g.clone());
        g
    }

    fn comp_bind_group3(&self, src: &wgpu::TextureView, back: &wgpu::TextureView, mask: &wgpu::TextureView) -> wgpu::BindGroup {
        self.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("comp"),
            layout: &self.gpu.comp_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(back) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler) },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.gpu.uniform_buf,
                        offset: 0,
                        size: wgpu::BufferSize::new(SLOT),
                    }),
                },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(mask) },
            ],
        })
    }

    fn alloc_pages(&mut self, pages: &[[u32; 2]]) -> Vec<usize> {
        let dev = self.gpu.device.clone();
        pages.iter().map(|p| self.gpu.pool.acquire(&dev, p[0].max(1), p[1].max(1), TexClass::Single)).collect()
    }

    fn run(&mut self, frame: &Frame, w: u32, h: u32, clear: [f32; 4], out: &wgpu::TextureView, format: wgpu::TextureFormat) {
        let c = wgpu::Color { r: clear[0] as f64, g: clear[1] as f64, b: clear[2] as f64, a: clear[3] as f64 };
        let bg = if self.flags[0] == 1 {
            let lin = |v: f64| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
            wgpu::Color { r: lin(c.r) * c.a, g: lin(c.g) * c.a, b: lin(c.b) * c.a, a: c.a }
        } else {
            wgpu::Color { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a }
        };
        let n = frame.layers.len();
        self.ready = vec![None; n];
        self.comp_cache = (0..n).map(|_| None).collect();

        // Nesting level of every layer.
        let mut level = vec![u32::MAX; n];
        fn level_of(frame: &Frame, l: usize, memo: &mut [u32]) -> u32 {
            if memo[l] != u32::MAX {
                return memo[l];
            }
            let layer = &frame.layers[l];
            // A backdrop layer replays its parent's ops before it, so whatever
            // those composite must be finished first.
            let ops = if layer.backdrop {
                &frame.targets[layer.parent as usize].ops[..layer.prefix as usize]
            } else {
                &frame.targets[layer.target as usize].ops[..]
            };
            let mut lv = 0;
            for op in ops {
                if let Op::Composite(c) = *op {
                    lv = lv.max(level_of(frame, c as usize, memo) + 1);
                    if let Some((m, _)) = frame.layers[c as usize].mask {
                        lv = lv.max(level_of(frame, m as usize, memo) + 1);
                    }
                }
            }
            memo[l] = lv;
            lv
        }
        for l in 0..n {
            level_of(frame, l, &mut level);
        }
        let max_level = level.iter().copied().max().map(|m| m as i64).unwrap_or(-1);

        for k in 0..=max_level {
            let layers: Vec<u32> = (0..n as u32).filter(|&l| level[l as usize] as i64 == k && self.live(l)).collect();
            let targets: Vec<usize> = layers.iter().map(|&l| frame.layers[l as usize].target as usize).collect();
            self.backdrops(frame, &targets, wgpu::Color::TRANSPARENT);
            self.contents(frame, &layers, bg);
            self.effects(frame, &layers);
            self.filters(frame, &layers);
        }

        // The canvas: its backdrops, then one pass.
        self.backdrops(frame, &[0], bg);
        // Nothing reads the canvas target (backdrops replay its ops into their
        // own regions), so it only needs the working texture for what the
        // blit does: linear → sRGB encode and dither. Without either, draw
        // straight into the output in its 8-bit format; that
        // saves a full-size half-float target and a full-screen pass.
        if let Some(d) = self.gpu.direct_set(format) {
            self.direct = Some(d);
            self.bring_up(frame, 0, bg);
            let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("canvas-direct"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(bg), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            self.pass = Some(pass.forget_lifetime());
            self.passes += 1;
            self.cur_image = u32::MAX - 1;
            self.cur_pipe = usize::MAX;
            self.draw_target(frame, 0, Region { tex: usize::MAX, x: 0, y: 0, w, h }, [0, 0]);
            self.end_pass();
            self.direct = None;
            return;
        }
        let dev = self.gpu.device.clone();
        let main = self.gpu.pool.acquire(&dev, w, h, TexClass::Single);
        self.begin_pass(main, bg);
        self.begin_region(Region { tex: main, x: 0, y: 0, w, h }, [0.0, 0.0]);
        let main_vp = self.cur_vp;
        self.replay(frame, 0, 0..frame.targets[0].ops.len(), None);
        self.end_pass();

        // Final blit: working texture → canvas/readback, sRGB encode + dither.
        let blit_u = self.uniforms.push(&CompU::default());
        let bgp = self.comp_bind_group(&self.gpu.pool.items[main].view, &self.gpu.dummy);
        {
            let mut pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("blit"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::BLACK), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(if format == wgpu::TextureFormat::Rgba8Unorm { &self.gpu.pipes.blit_rgba8 } else { &self.gpu.pipes.blit_surface });
            pass.set_bind_group(0, &self.gpu.globals_bg, &[main_vp]);
            pass.set_bind_group(1, &bgp, &[blit_u]);
            pass.draw(0..3, 0..1);
        }
        self.passes += 1;
        // Every page goes back to the pool at end of frame (Pool::end_frame).
    }

    fn live(&self, l: u32) -> bool {
        self.plan.is_none_or(|p| p.live[l as usize])
    }

    /// Draws the picture target `t` is planned to start from, if it is not up to date.
    fn bring_up(&mut self, frame: &Frame, t: usize, clear: wgpu::Color) {
        let Some(plan) = self.plan.and_then(|p| p.targets[t]) else { return };
        let Some((i, to)) = plan.build else { return };
        let pictures = &self.gpu.keep.pictures;
        let pic = &pictures[i];
        let (w, h) = (pic.tex.width(), pic.tex.height());
        if let Some((b, _)) = plan.base {
            self.enc.copy_texture_to_texture(pictures[b].tex.as_image_copy(), pic.tex.as_image_copy(), pic.tex.size());
        }
        let load = if plan.base.is_some() { wgpu::LoadOp::Load } else { wgpu::LoadOp::Clear(clear) };
        let origin = [pic.rect[0] as f32, pic.rect[1] as f32];
        let pass = self.enc.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("keep"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &pic.view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        self.pass = Some(pass.forget_lifetime());
        self.passes += 1;
        self.cur_image = u32::MAX - 1;
        self.cur_pipe = usize::MAX;
        self.begin_region(Region { tex: usize::MAX, x: 0, y: 0, w, h }, origin);
        self.draw_between(frame, t, plan.base.map_or(Cut::default(), |b| b.1), to);
        self.end_pass();
    }

    /// All of target `t` into `region` of the open pass: its kept picture first, if it has one.
    fn draw_target(&mut self, frame: &Frame, t: usize, region: Region, origin: [i32; 2]) {
        self.begin_region(region, origin.map(|v| v as f32));
        let mut from = Cut::default();
        if let Some(plan) = self.plan.and_then(|p| p.targets[t]) {
            let (i, cut) = plan.start();
            from = cut;
            self.copy_picture(i, region, origin);
        }
        self.draw_between(frame, t, from, Cut { op: frame.targets[t].ops.len(), prim: 0 });
    }

    fn copy_picture(&mut self, i: usize, region: Region, origin: [i32; 2]) {
        let pic = &self.gpu.keep.pictures[i];
        let shift = [origin[0] - pic.rect[0] - region.x as i32, origin[1] - pic.rect[1] - region.y as i32];
        let off = self.uniforms.push(&CompU { back: [shift[0] as f32, shift[1] as f32, 0.0, 0.0], ..Default::default() });
        let group = self.comp_bind_group(&pic.view, &self.gpu.dummy);
        let format = pic.tex.format();
        let pipe = self.gpu.pipes.copy.iter().find(|(f, _)| *f == format).map(|(_, p)| p).expect("a copy pipeline per kept format");
        let pass = self.pass.as_mut().unwrap();
        pass.set_pipeline(pipe);
        pass.set_bind_group(1, &group, &[off]);
        pass.draw(0..3, 0..1);
        self.draws += 1;
        self.cur_pipe = usize::MAX;
        self.cur_image = u32::MAX - 1;
    }

    /// Target `t`'s ops from one cut to another.
    fn draw_between(&mut self, frame: &Frame, t: usize, from: Cut, to: Cut) {
        for (k, op) in frame.targets[t].ops.iter().enumerate().take(to.op + 1).skip(from.op) {
            match *op {
                Op::Prims { start, count, image, blend } => {
                    let a = if k == from.op { from.prim } else { 0 };
                    let b = if k == to.op { to.prim } else { count };
                    if a < b {
                        self.draw_op(frame, Op::Prims { start: start + a, count: b - a, image, blend });
                    }
                }
                op if k < to.op => self.draw_op(frame, op),
                _ => {}
            }
        }
    }

    /// Backdrops for every advanced composite in `targets`. Jobs whose region
    /// overlaps an earlier advanced composite in the same target wait for a
    /// later wave, because their replay draws that composite.
    fn backdrops(&mut self, frame: &Frame, targets: &[usize], clear: wgpu::Color) {
        struct Job {
            target: usize,
            layer: u32,
            wave: u32,
        }
        let mut jobs: Vec<Job> = Vec::new();
        for &t in targets {
            let first = jobs.len();
            for op in &frame.targets[t].ops {
                let Op::Composite(l) = *op else { continue };
                if !self.live(l) {
                    continue;
                }
                let layer = &frame.layers[l as usize];
                if hardware_blend(layer.blend).is_some() {
                    continue;
                }
                let r = layer.rect;
                let wave = jobs[first..]
                    .iter()
                    .filter(|j| {
                        let o = frame.layers[j.layer as usize].rect;
                        o[0] < r[2] && o[2] > r[0] && o[1] < r[3] && o[3] > r[1]
                    })
                    .map(|j| j.wave + 1)
                    .max()
                    .unwrap_or(0);
                jobs.push(Job { target: t, layer: l, wave });
            }
        }
        if jobs.is_empty() {
            return;
        }
        // Each job replays the ops under its rect. Many jobs over a long op
        // list (a board full of blended cards) would rescan it per job, so
        // index the ops by grid cell once per target.
        let mut grids: Vec<(usize, OpGrid)> = Vec::new();
        for &t in targets {
            if jobs.iter().filter(|j| j.target == t).count() >= 8 && !grids.iter().any(|g| g.0 == t) {
                grids.push((t, OpGrid::new(&frame.targets[t].bounds)));
            }
        }
        let mut list: Vec<u32> = Vec::new();
        let max_wave = jobs.iter().map(|j| j.wave).max().unwrap();
        for wave in 0..=max_wave {
            let these: Vec<&Job> = jobs.iter().filter(|j| j.wave == wave).collect();
            let sizes: Vec<[u32; 2]> = these
                .iter()
                .map(|j| {
                    let r = frame.layers[j.layer as usize].rect;
                    [(r[2] - r[0]).max(1) as u32, (r[3] - r[1]).max(1) as u32]
                })
                .collect();
            let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
            let texs = self.alloc_pages(&pages);
            for (p, &tex) in texs.iter().enumerate() {
                self.begin_pass(tex, clear);
                for (i, j) in these.iter().enumerate() {
                    if place[i].0 != p {
                        continue;
                    }
                    let layer = frame.layers[j.layer as usize];
                    let r = layer.rect;
                    let region = Region { tex, x: place[i].1, y: place[i].2, w: sizes[i][0], h: sizes[i][1] };
                    let origin = [r[0] as f32, r[1] as f32];
                    self.begin_region(region, origin);
                    if let Some((_, grid)) = grids.iter().find(|g| g.0 == j.target) {
                        grid.query(r, layer.prefix, &mut list);
                        self.replay_ops(frame, j.target, &list, Some(r));
                    } else {
                        self.replay(frame, j.target, 0..layer.prefix as usize, Some(r));
                    }
                    if let Some(rd) = self.ready[j.layer as usize].as_mut() {
                        rd.backdrop = Some((region, origin));
                    }
                }
                self.end_pass();
            }
        }
    }

    /// Draws the content of every layer in `layers` into shared atlas pages.
    /// Backdrop layers over the canvas start from its clear colour.
    fn contents(&mut self, frame: &Frame, layers: &[u32], bg: wgpu::Color) {
        let (canvas, rest): (Vec<u32>, Vec<u32>) =
            layers.iter().copied().partition(|&l| frame.layers[l as usize].backdrop && frame.layers[l as usize].parent == 0);
        self.contents_with(frame, &rest, wgpu::Color::TRANSPARENT);
        self.contents_with(frame, &canvas, bg);
    }

    fn contents_with(&mut self, frame: &Frame, layers: &[u32], clear: wgpu::Color) {
        if layers.is_empty() {
            return;
        }
        let sizes: Vec<[u32; 2]> = layers
            .iter()
            .map(|&l| {
                let r = frame.layers[l as usize].rect;
                [(r[2] - r[0]).max(1) as u32, (r[3] - r[1]).max(1) as u32]
            })
            .collect();
        for &l in layers {
            self.bring_up(frame, frame.layers[l as usize].target as usize, wgpu::Color::TRANSPARENT);
        }
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        for (p, &tex) in texs.iter().enumerate() {
            self.begin_pass(tex, clear);
            for (i, &l) in layers.iter().enumerate() {
                if place[i].0 != p {
                    continue;
                }
                let layer = frame.layers[l as usize];
                let region = Region { tex, x: place[i].1, y: place[i].2, w: sizes[i][0], h: sizes[i][1] };
                if layer.backdrop {
                    self.begin_region(region, [layer.rect[0] as f32, layer.rect[1] as f32]);
                    self.replay(frame, layer.parent as usize, 0..layer.prefix as usize, Some(layer.rect));
                } else {
                    self.draw_target(frame, layer.target as usize, region, [layer.rect[0], layer.rect[1]]);
                }
                // Keep a backdrop that was attached before the content existed.
                let backdrop = self.ready[l as usize].and_then(|r| r.backdrop);
                self.ready[l as usize] = Some(Ready { src: region, scale: 1.0, shadow: None, backdrop });
            }
            self.end_pass();
        }
    }

    /// Node effect chains for a level. Step j of every layer runs together:
    /// prefilter passes, then the blur that feeds `blurred()`, then the
    /// effect passes, each batched into shared pages (one pass per page).
    fn effects(&mut self, frame: &Frame, layers: &[u32]) {
        let max_len = layers.iter().map(|&l| frame.layers[l as usize].effects.1).max().unwrap_or(0);
        for step in 0..max_len {
            // (layer, effect index into frame.effects, current input region)
            let mut items: Vec<(u32, usize, Region)> = Vec::new();
            for &l in layers {
                let layer = &frame.layers[l as usize];
                if step >= layer.effects.1 {
                    continue;
                }
                let Some(r) = self.ready[l as usize] else { continue };
                let e = (layer.effects.0 + step) as usize;
                // A user effect still compiling is skipped (the layer passes through).
                if self.gpu.effect_ready(frame.effects[e].index) {
                    items.push((l, e, r.src));
                }
            }
            if items.is_empty() {
                continue;
            }
            // Prefilters, then blurs (of the prefiltered image, else the input).
            let mut feed: Vec<Option<Region>> = vec![None; items.len()];
            let pre: Vec<usize> = (0..items.len()).filter(|&k| self.gpu.has_prefilter(frame.effects[items[k].1].index)).collect();
            if !pre.is_empty() {
                let outs = self.effect_batch(frame, &items, &pre, &vec![None; items.len()], true);
                for (k, r) in pre.iter().zip(outs) {
                    feed[*k] = Some(r);
                }
            }
            let mut blurs: Vec<Blur> = Vec::new();
            let mut of: Vec<usize> = Vec::new();
            for (k, &(l, e, src)) in items.iter().enumerate() {
                let [along, across, angle] = frame.effects[e].blur;
                if along > 0.0 || across > 0.0 {
                    of.push(k);
                    blurs.push(Blur::new(feed[k].unwrap_or(src), along, across, angle, frame.layers[l as usize].backdrop));
                }
            }
            self.blur(&mut blurs);
            let mut blurred: Vec<Option<(Region, f32)>> = vec![None; items.len()];
            for (&k, b) in of.iter().zip(&blurs) {
                blurred[k] = Some((b.cur, (1u32 << b.steps) as f32));
            }
            // A plain blur that ends a chain is drawn from the blurred picture as it is; one over a backdrop has edges to hold to.
            let (done, all): (Vec<usize>, Vec<usize>) = (0..items.len()).partition(|&k| {
                let layer = &frame.layers[items[k].0 as usize];
                blurred[k].is_some() && step + 1 == layer.effects.1 && !layer.backdrop && is_plain_blur(&frame.effects[items[k].1])
            });
            for k in done {
                if let (Some(rd), Some((r, scale))) = (self.ready[items[k].0 as usize].as_mut(), blurred[k]) {
                    (rd.src, rd.scale) = (r, scale);
                }
            }
            let outs = self.effect_batch(frame, &items, &all, &blurred, false);
            for (&k, r) in all.iter().zip(outs) {
                if let Some(rd) = self.ready[items[k].0 as usize].as_mut() {
                    rd.src = r;
                }
            }
        }
    }

    /// Runs every blur at once: each halving, then the pass along, then the one across, packed into shared pages.
    fn blur(&mut self, blurs: &mut [Blur]) {
        for step in 0..blurs.iter().map(|b| b.steps).max().unwrap_or(0) {
            self.blur_batch(blurs, |b| (b.steps > step).then_some(BlurStep::Halve));
        }
        self.blur_batch(blurs, |b| b.taps(b.along, [b.dir[0], b.dir[1]]));
        self.blur_batch(blurs, |b| b.taps(b.across, [-b.dir[1], b.dir[0]]));
    }

    fn effect_group(&mut self, src: usize, blur: usize, aux: Option<&wgpu::TextureView>, aux_id: u64, field: u64) -> wgpu::BindGroup {
        let id = |i: usize| if i == usize::MAX { 0 } else { self.gpu.pool.items[i].id };
        let key = (id(src), id(blur), aux_id, field);
        if let Some(g) = self.gpu.effect_groups.get(&key) {
            return g.clone();
        }
        let view = |i: usize| if i == usize::MAX { &self.gpu.dummy } else { &self.gpu.pool.items[i].view };
        let g = self.gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("effect"),
            layout: &self.gpu.effect_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(view(src)) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(view(blur)) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(aux.unwrap_or(&self.gpu.dummy)) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&self.gpu.sampler_nearest) },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.gpu.uniform_buf,
                        offset: 0,
                        size: wgpu::BufferSize::new(SLOT),
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: wgpu::BindingResource::TextureView(self.gpu.fields.get(&field).map(|f| &f.0).unwrap_or(&self.gpu.dummy)),
                },
            ],
        });
        self.gpu.effect_groups.insert(key, g.clone());
        g
    }

    /// One effect (or prefilter) pass for the selected items, outputs packed
    /// into fresh pages at the input's size.
    fn effect_batch(
        &mut self,
        frame: &Frame,
        items: &[(u32, usize, Region)],
        sel: &[usize],
        blurred: &[Option<(Region, f32)>],
        prefilter: bool,
    ) -> Vec<Region> {
        let sizes: Vec<[u32; 2]> = sel.iter().map(|&k| [items[k].2.w, items[k].2.h]).collect();
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        let mut outs = vec![Region { tex: 0, x: 0, y: 0, w: 0, h: 0 }; sel.len()];
        for (p, &tex) in texs.iter().enumerate() {
            let mut pass = self
                .enc
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some(if prefilter { "effect-prefilter" } else { "effect" }),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &self.gpu.pool.items[tex].view,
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
            for (j, &k) in sel.iter().enumerate() {
                if place[j].0 != p {
                    continue;
                }
                let (l, e, src) = items[k];
                let layer = frame.layers[l as usize];
                let eff = &frame.effects[e];
                let dst = Region { tex, x: place[j].1, y: place[j].2, w: sizes[j][0], h: sizes[j][1] };
                let origin = [layer.rect[0] as f32, layer.rect[1] as f32];
                let sp = self.tex_size(src.tex);
                let mut u = EffectU {
                    src_rect: [src.x as f32, src.y as f32, src.w as f32, src.h as f32],
                    src_origin: origin,
                    src_page: sp,
                    dst_off: [dst.x as f32, dst.y as f32],
                    dst_origin: origin,
                    blur_scale: 1.0,
                    clip: if !prefilter && eff.flags & 1 == 1 { 1.0 } else { 0.0 },
                    box_: layer.effect_box,
                    node: [
                        [layer.node_frame[0], layer.node_frame[1], layer.node_frame[2], layer.node_frame[3]],
                        [layer.node_frame[4], layer.node_frame[5], layer.node_frame[6], layer.node_frame[7]],
                    ],
                    scale: eff.scale,
                    time: eff.time,
                    ..Default::default()
                };
                let mut blur_tex = usize::MAX;
                if let Some((b, f)) = blurred[k] {
                    u.blur_rect = [b.x as f32, b.y as f32, b.w as f32, b.h as f32];
                    u.blur_page = self.tex_size(b.tex);
                    u.blur_scale = f;
                    blur_tex = b.tex;
                }
                // A user effect's params are its blend (+1, 0 = replace), then
                // its `Params` bytes, bound at group(1).
                let user = eff.index >= USER_EFFECT;
                let own = if user { eff.params.len().min(1) } else { eff.params.len() };
                // The packer refuses more (`MAX_PARAMS`, web/src/effects/_pack.ts).
                debug_assert!(own <= crate::effects::PARAMS, "effect packed {own} params");
                for (i, v) in eff.params[..own].iter().take(crate::effects::PARAMS).enumerate() {
                    u.p[i / 4][i % 4] = *v;
                }
                let user_off = user.then(|| self.uniforms.push_bytes(bytemuck::cast_slice(&padded(&eff.params[own..]))));
                let aux = self.gpu.images.get(eff.aux as usize).and_then(|i| i.as_ref());
                if let Some(a) = aux {
                    u.aux_size = [a.w as f32, a.h as f32];
                }
                let aux_view = aux.map(|a| a.tex.create_view(&Default::default()));
                let aux_id = if aux.is_some() { 1u64 << 63 | eff.aux as u64 } else { 0 };
                let mut field_id = 0;
                if let Some(f) = frame.fields.get(eff.field as usize) {
                    u.field = [eff.field_origin[0], eff.field_origin[1], f.texel, f.max_distance];
                    u.field_size = [f.w as f32, f.h as f32];
                    field_id = f.id;
                }
                let off = self.uniforms.push(&u);
                let bg = self.effect_group(src.tex, blur_tex, aux_view.as_ref(), aux_id, field_id);
                if let Some(off) = user_off {
                    let ug = self.gpu.user_group();
                    pass.set_bind_group(1, &ug, &[off]);
                    pass.set_pipeline(self.gpu.user_pipe(eff.index - USER_EFFECT, KIND_EFFECT, 0).unwrap());
                } else {
                    let (main, pre) = self.gpu.effect(eff.index);
                    pass.set_pipeline(if prefilter { pre.as_ref().unwrap() } else { main });
                }
                pass.set_viewport(dst.x as f32, dst.y as f32, dst.w as f32, dst.h as f32, 0.0, 1.0);
                pass.set_scissor_rect(dst.x, dst.y, dst.w, dst.h);
                pass.set_bind_group(0, &bg, &[off]);
                pass.draw(0..3, 0..1);
                self.draws += 1;
                outs[j] = dst;
            }
        }
        outs
    }

    /// Blur and drop-shadow filters for a level.
    fn filters(&mut self, frame: &Frame, layers: &[u32]) {
        let mut of: Vec<u32> = Vec::new();
        let mut blurs: Vec<Blur> = Vec::new();
        for &l in layers {
            let sigma = match frame.layers[l as usize].filter {
                DevFilter::None => continue,
                DevFilter::Blur { sigma } | DevFilter::DropShadow { sigma, .. } | DevFilter::Shadow { sigma, .. } => sigma,
            };
            let Some(r) = self.ready[l as usize] else { continue };
            of.push(l);
            blurs.push(Blur::new(r.src, sigma, sigma, 0.0, false));
        }
        self.blur(&mut blurs);
        for (l, c) in of.into_iter().zip(blurs) {
            let l = l as usize;
            let Some(r) = self.ready[l].as_mut() else { continue };
            match frame.layers[l].filter {
                DevFilter::Blur { .. } => r.src = c.cur,
                DevFilter::DropShadow { dx, dy, color, .. } | DevFilter::Shadow { dx, dy, color, .. } => {
                    r.shadow = Some((c.cur, dx, dy, color))
                }
                DevFilter::None => {}
            }
        }
    }

    /// One step of the blurs `step` gives one, packed into fresh pages; each one's region is replaced by its output.
    /// Taps past a region read transparent, or mirrored its own edge folded back.
    fn blur_batch(&mut self, blurs: &mut [Blur], step: impl Fn(&Blur) -> Option<BlurStep>) {
        let sel: Vec<(usize, BlurStep)> = blurs.iter().enumerate().filter_map(|(i, b)| step(b).map(|s| (i, s))).collect();
        if sel.is_empty() {
            return;
        }
        let sizes: Vec<[u32; 2]> = sel
            .iter()
            .map(|&(i, s)| {
                let r = &blurs[i].cur;
                if matches!(s, BlurStep::Halve) { [r.w.div_ceil(2).max(1), r.h.div_ceil(2).max(1)] } else { [r.w, r.h] }
            })
            .collect();
        let (place, pages) = pack(&sizes, self.gpu.device.limits().max_texture_dimension_2d);
        let texs = self.alloc_pages(&pages);
        for (p, &tex) in texs.iter().enumerate() {
            let mut pass = self
                .enc
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("blur"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &self.gpu.pool.items[tex].view,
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
            pass.set_pipeline(&self.gpu.pipes.blur);
            for (k, &(i, step)) in sel.iter().enumerate() {
                if place[k].0 != p {
                    continue;
                }
                let src = blurs[i].cur;
                let (downsample, mut sigma, mut dir) = match step {
                    BlurStep::Halve => (true, 0.0, [0.0; 2]),
                    BlurStep::Taps { sigma, dir } => (false, sigma, dir),
                };
                // Past 32 taps a side, space the taps out (bilinear fills in
                // between) instead of truncating the kernel.
                let stride = ((3.0 * sigma) / 32.0).ceil().max(1.0);
                dir = [dir[0] * stride, dir[1] * stride];
                sigma /= stride;
                let dst = Region { tex, x: place[k].1, y: place[k].2, w: sizes[k][0], h: sizes[k][1] };
                let st = self.tex_size(src.tex);
                let radius = if downsample { 0.0 } else { (3.0 * sigma).ceil().min(32.0) };
                let u = self.uniforms.push(&CompU {
                    dst: [if downsample { 2.0 } else { 1.0 }, 0.0, src.w as f32, src.h as f32],
                    uv: [dir[0], dir[1], sigma.max(1e-3), radius],
                    tint: [st[0], st[1], 0.0, 0.0],
                    params: [blurs[i].mirror as u32 as f32, 0.0, 0.0, 0.0],
                    back: [dst.x as f32, dst.y as f32, src.x as f32, src.y as f32],
                    mask: [0.0; 4],
                });
                let bg = self.comp_group(src.tex, usize::MAX, usize::MAX);
                pass.set_viewport(dst.x as f32, dst.y as f32, dst.w as f32, dst.h as f32, 0.0, 1.0);
                pass.set_scissor_rect(dst.x, dst.y, dst.w, dst.h);
                pass.set_bind_group(0, &self.gpu.globals_bg, &[self.cur_vp]);
                pass.set_bind_group(1, &bg, &[u]);
                pass.draw(0..3, 0..1);
                self.draws += 1;
                blurs[i].cur = dst;
            }
        }
    }

    /// Replays `range` of a target's ops into the current region. With `cull`,
    /// ops whose bounds miss it are skipped.
    fn replay(&mut self, frame: &Frame, tidx: usize, range: std::ops::Range<usize>, cull: Option<[i32; 4]>) {
        for k in range {
            self.replay_op(frame, tidx, k, cull);
        }
    }

    /// `replay` over a sorted subset of the target's ops.
    fn replay_ops(&mut self, frame: &Frame, tidx: usize, list: &[u32], cull: Option<[i32; 4]>) {
        for &k in list {
            self.replay_op(frame, tidx, k as usize, cull);
        }
    }

    fn replay_op(&mut self, frame: &Frame, tidx: usize, k: usize, cull: Option<[i32; 4]>) {
        let ops = &frame.targets[tidx];
        if let Some(c) = cull {
            let b = ops.bounds[k];
            if b[0] >= c[2] as f32 || b[2] <= c[0] as f32 || b[1] >= c[3] as f32 || b[3] <= c[1] as f32 {
                return;
            }
        }
        self.draw_op(frame, ops.ops[k]);
    }

    fn draw_op(&mut self, frame: &Frame, op: Op) {
        match op {
            Op::Prims { start, count, image, .. } if image != NONE && image & USER_FILL != 0 => {
                self.user_fill(frame, image & !USER_FILL, start, count);
            }
            Op::Prims { start, count, image, blend } => {
                self.set_pipe(PIPE_PRIM + blend as usize);
                if self.cur_image != image {
                    let group = self
                        .gpu
                        .images
                        .get(image as usize)
                        .and_then(|i| i.as_ref())
                        .map(|i| &i.group)
                        .unwrap_or(&self.gpu.no_image);
                    self.pass.as_mut().unwrap().set_bind_group(1, group, &[]);
                    self.cur_image = image;
                }
                self.pass.as_mut().unwrap().draw(0..6, start..start + count);
                self.draws += 1;
            }
            Op::Composite(l) => self.draw_layer(frame, l),
        }
    }

    /// Prims painted by user fill or brush `paint`: its own pipeline, textures and
    /// `Params`. Skipped while the program compiles (or if it failed).
    fn user_fill(&mut self, frame: &Frame, paint: u32, start: u32, count: u32) {
        let Some(Some(up)) = frame.user_paints.get(paint as usize) else { return };
        let kind = if up.brush.is_some() { KIND_BRUSH } else { KIND_FILL };
        let k = match up.brush {
            Some(flags) if flags & BRUSH_UNION != 0 => 1 + self.gpu.direct_formats.len(),
            _ => self.direct.map(|d| d + 1).unwrap_or(0),
        };
        if self.gpu.user_pipe(up.program, kind, k).is_none() {
            return;
        }
        let off = self.uniforms.push_bytes(bytemuck::cast_slice(&padded(&up.params)));
        let ug = self.gpu.user_group();
        let more = self.gpu.more_textures(&up.more);
        let image = self.gpu.images.get(up.texture as usize).and_then(|i| i.as_ref()).map(|i| i.group.clone());
        let pass = self.pass.as_mut().unwrap();
        pass.set_pipeline(self.gpu.user_pipe(up.program, kind, k).unwrap());
        pass.set_bind_group(1, image.as_ref().unwrap_or(&self.gpu.no_image), &[]);
        pass.set_bind_group(2, &ug, &[off]);
        pass.set_bind_group(3, &more, &[]);
        if up.brush.is_some() {
            // A ribbon's quads are its vertices: one draw each, of its own length.
            for i in start..start + count {
                pass.draw(0..6 * frame.prims[i as usize].ext[1].saturating_sub(1), i..i + 1);
                self.draws += 1;
            }
        } else {
            pass.draw(0..6, start..start + count);
            self.draws += 1;
        }
        self.cur_pipe = usize::MAX;
        self.cur_image = u32::MAX - 1;
    }

    fn draw_layer(&mut self, frame: &Frame, l: u32) {
        let layer = frame.layers[l as usize];
        let Some(r) = self.ready[l as usize] else { return };
        let rect = [layer.rect[0] as f32, layer.rect[1] as f32, layer.rect[2] as f32, layer.rect[3] as f32];
        if let Some((b, dx, dy, color)) = r.shadow {
            let dst = [rect[0] + dx, rect[1] + dy, rect[2] + dx, rect[3] + dy];
            self.composite(b, dst, layer.opacity, 0, Some(color), None, None, layer.clip, None, 1.0);
        }
        if matches!(layer.filter, DevFilter::Shadow { .. }) {
            return;
        }
        let mask = layer.mask.and_then(|(ml, mode)| self.ready[ml as usize].map(|m| (m.src, mode)));
        self.composite(r.src, rect, layer.opacity, layer.blend, None, r.backdrop, mask, layer.clip, Some(l), r.scale);
    }

    /// Draws region `src`, a texel of it `scale` px wide, over device rect `dst` in the open pass. Advanced
    /// blends read `backdrop`, which holds exactly what the target contains
    /// under `dst` at this point.
    #[allow(clippy::too_many_arguments)]
    fn composite(
        &mut self,
        src: Region,
        dst: [f32; 4],
        opacity: f32,
        blend: u8,
        tint: Option<[f32; 4]>,
        backdrop: Option<(Region, [f32; 2])>,
        mask: Option<(Region, u8)>,
        clip: u32,
        cache: Option<u32>,
        scale: f32,
    ) {
        let pipe = match (hardware_blend(blend), backdrop) {
            (Some(hw), _) => PIPE_COMP + hw,
            (None, Some(_)) => PIPE_COMP_ADV,
            (None, None) => return,
        };
        let cached = cache.and_then(|l| self.comp_cache[l as usize].as_ref().map(|(o, b, _)| (*o, b.clone())));
        let (off, bg) = match cached {
            Some(c) => c,
            None => {
                let ts = self.tex_size(src.tex);
                // A picture at a fraction of its size may hold a part of a texel more than `dst`.
                let span = if scale == 1.0 { [src.w as f32, src.h as f32] } else { [(dst[2] - dst[0]) / scale, (dst[3] - dst[1]) / scale] };
                let uv = [
                    src.x as f32 / ts[0],
                    src.y as f32 / ts[1],
                    (src.x as f32 + span[0]) / ts[0],
                    (src.y as f32 + span[1]) / ts[1],
                ];
                // Texel of the backdrop = device position − back.xy.
                // back.xy: texel of the backdrop = device − back.xy; back.z: clip.
                let back = backdrop
                    .map(|(r, o)| [o[0] - r.x as f32, o[1] - r.y as f32, clip as f32, 0.0])
                    .unwrap_or([0.0, 0.0, clip as f32, 0.0]);
                // A mask region has the layer's rect, so it maps with the same corners.
                let mask_uv = mask
                    .map(|(r, _)| {
                        let ms = self.tex_size(r.tex);
                        [r.x as f32 / ms[0], r.y as f32 / ms[1], (r.x + r.w) as f32 / ms[0], (r.y + r.h) as f32 / ms[1]]
                    })
                    .unwrap_or([0.0; 4]);
                let off = self.uniforms.push(&CompU {
                    dst,
                    uv,
                    tint: tint.unwrap_or([0.0; 4]),
                    params: [opacity, blend as f32, tint.is_some() as u32 as f32, mask.map(|m| m.1 as f32).unwrap_or(0.0)],
                    back,
                    mask: mask_uv,
                });
                let bg = self.comp_group(
                    src.tex,
                    backdrop.map(|(r, _)| r.tex).unwrap_or(usize::MAX),
                    mask.map(|(r, _)| r.tex).unwrap_or(usize::MAX),
                );
                if let Some(l) = cache {
                    self.comp_cache[l as usize] = Some((off, bg.clone(), src.tex));
                }
                (off, bg)
            }
        };
        self.set_pipe(pipe);
        self.cur_image = u32::MAX - 1;
        let pass = self.pass.as_mut().unwrap();
        pass.set_bind_group(1, &bg, &[off]);
        pass.draw(0..6, 0..1);
        self.draws += 1;
    }
}

/// A blur of `cur`, sigma `along` its direction and `across` it, at a size halved `steps` times. All in px of that size.
struct Blur {
    cur: Region,
    along: f32,
    across: f32,
    dir: [f32; 2],
    steps: u32,
    mirror: bool,
}

#[derive(Clone, Copy)]
enum BlurStep {
    Halve,
    Taps { sigma: f32, dir: [f32; 2] },
}

impl Blur {
    /// Sigmas in px of `src`. Large ones run at reduced resolution; bilinear sampling scales back up.
    fn new(src: Region, along: f32, across: f32, angle: f32, mirror: bool) -> Blur {
        let least = along.min(across);
        let mut steps = 0u32;
        while least / (1u32 << steps) as f32 > 4.0 && steps < 3 {
            steps += 1;
        }
        let (f, (sin, cos)) = ((1u32 << steps) as f32, angle.sin_cos());
        Blur { cur: src, along: along / f, across: across / f, dir: [cos, sin], steps, mirror }
    }

    fn taps(&self, sigma: f32, dir: [f32; 2]) -> Option<BlurStep> {
        (sigma > 0.0).then_some(BlurStep::Taps { sigma, dir })
    }
}

fn is_plain_blur(e: &DevEffect) -> bool {
    e.flags & 1 == 0 && crate::effects::EFFECTS.get(e.index as usize).is_some_and(|(name, _)| *name == "blur")
}

/// A `Params` block: at least 16 bytes, so a binding is never empty.
fn padded(params: &[f32]) -> Vec<f32> {
    let mut v = params.to_vec();
    v.resize(v.len().max(4).div_ceil(4) * 4, 0.0);
    v.truncate((SLOT / 4) as usize);
    v
}
