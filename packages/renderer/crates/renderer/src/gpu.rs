//! The GPU side of a canvas: what it uploads, and how a frame is drawn (`exec`
//! has the render graph, the others what it needs). Everything is single-sample:
//! shapes, paths and clips all carry analytic coverage, so there is no MSAA and
//! no stencil.

use ms_render3d::{TextureKind, kept};
use wgpu::util::DeviceExt;

#[cfg(feature = "native")]
mod native;

use crate::average3d::{Averager, Grid};
use crate::checked;
use crate::effect_programs::{EffectProgram, EffectPrograms};
use crate::frame::{hardware_blend, DevEffect, DevFilter, Frame, Op};
use crate::paths::GeomCache;
use crate::keep::{Canvas, Cut, Keep, Plan, Sources};
use crate::scene::{GpuPaint, GpuStop, BRUSH_UNION, NONE, USER_FILL};
use crate::user_shader::{self, Compiled, Diagnostic, KIND_BRUSH, KIND_EFFECT, KIND_FILL};

mod pool;
mod uniforms;
mod pipelines;
mod device;
mod programs;
mod images;
mod scenes3d;
mod clips;
mod grid;
mod filters;
mod exec;

use pool::{TexClass, Pool};
use uniforms::{ViewportU, CompU, EffectU, Uniforms};
use pipelines::{Pipelines, blend_state, Core, build_core};
use device::{SharedDevice, Kept, surface_format, raised_limits, wanted_features, scoped};
use programs::UserProgram;
use images::{MIP_WGSL, GpuImage};
use scenes3d::{Map3d, Binding3d};
use clips::ClipAtlas;
use grid::{OpGrid, pack};
use filters::padded;
use exec::{Region, Exec, GUTTER, PAGE};

/// An effect index at or above this is user program `index - USER_EFFECT`.
pub const USER_EFFECT: u32 = 0x4000_0000;

pub const WORK_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const CLIP_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::R8Unorm;
/// Uniform slot size (dynamic offsets must be 256-aligned; effects need
/// room for 64 parameters).
const SLOT: u64 = 512;
/// Images and video frames: 8-bit, premultiplied, sRGB-encoded values.
pub(crate) const IMAGE_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

/// An author's shader. What takes long, looking at it and compiling what 3D draws with it, every surface on its device has from the first.
pub struct Shader {
    pub compiled: Compiled,
    three: std::cell::OnceCell<std::rc::Rc<ms_render3d::Program3D>>,
}

/// The first GPU error no scope caught, until a frame's caller takes it (native: in a browser the page's
/// `uncapturederror` listener reports it). wgpu's own handler would end the host process.
pub(crate) type Fault = std::sync::Arc<std::sync::Mutex<Option<String>>>;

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

async fn shared_device() -> Result<SharedDevice, String> {
    if let Some(d) = SHARED.with(|s| s.borrow().clone()) {
        return Ok(d);
    }
    #[cfg(feature = "native")]
    let (instance, adapter) = native::adapter().await?;
    #[cfg(not(feature = "native"))]
    let (instance, adapter) = {
        let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
        desc.backends = wgpu::Backends::BROWSER_WEBGPU;
        let instance = wgpu::Instance::new(desc);
        let adapter = instance.request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() }).await;
        (instance, adapter.map_err(|e| format!("adapter: {e}"))?)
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

/// Forgets the shared device and what is kept with it.
pub fn forget_shared_device() {
    // Dropped after the borrow ends: a device that goes may call its lost callback.
    let gone = SHARED.with(|s| s.borrow_mut().take());
    drop(gone);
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
    /// What held images are uploaded from again here, where no host can be asked (`gpu/native.rs`).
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
    /// What they have been drawn with, all of them.
    drawn3d: ms_render3d::Drawn,
    kept: std::rc::Rc<Kept>,
    /// What scenes' user shaders could not do, until the host takes it.
    pub issues3d: Vec<String>,
    /// Declared last so it drops last: the browser loses every device of an instance that goes.
    _instance: wgpu::Instance,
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
            drawn3d: Default::default(),
            kept,
            issues3d: Vec::new(),
            _instance: instance,
        })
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

    /// The format the canvas (or a native target) is configured with.
    pub fn output_format(&self) -> wgpu::TextureFormat {
        self.config.format
    }

    /// The shared device's adapter (natively its PCI vendor picks the export's encoder).
    pub fn adapter(&self) -> Option<wgpu::AdapterInfo> {
        SHARED.with(|s| s.borrow().as_ref().map(|d| d.adapter.get_info()))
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
