//! A render pipeline as it is told to the GPU, for any thread to make: what one takes is nearly all its compiler's time.

use std::sync::{Arc, Mutex, OnceLock};

use crate::kept;

/// A module of the materials', written and made where it is first needed.
pub(crate) struct Module {
    label: &'static str,
    write: Mutex<Option<Writes>>,
    wgsl: OnceLock<String>,
    made: OnceLock<wgpu::ShaderModule>,
}

type Writes = Box<dyn FnOnce() -> String + Send>;

impl Module {
    #[cfg_attr(target_arch = "wasm32", expect(clippy::arc_with_non_send_sync, reason = "a page has one thread, and its modules stay there"))]
    pub fn of(label: &'static str, write: impl FnOnce() -> String + Send + 'static) -> Arc<Module> {
        Arc::new(Module { label, write: Mutex::new(Some(Box::new(write))), wgsl: OnceLock::new(), made: OnceLock::new() })
    }

    fn wgsl(&self) -> &str {
        self.wgsl.get_or_init(|| self.write.lock().unwrap().take().map_or_else(String::new, |write| write()))
    }

    /// One there is, called `label`.
    pub fn made(label: &'static str, made: &wgpu::ShaderModule) -> Arc<Module> {
        let module = Module::of(label, String::new);
        let _ = module.made.set(made.clone());
        module
    }

    pub fn told(&self) -> (&str, &str) {
        (self.label, self.wgsl())
    }

    pub fn get(&self, device: &wgpu::Device) -> &wgpu::ShaderModule {
        self.made.get_or_init(|| crate::programs::module_of(device, self.label, self.wgsl().into()))
    }
}

pub(crate) struct Fragment {
    pub module: Arc<Module>,
    pub entry: String,
    pub targets: Vec<Option<wgpu::ColorTargetState>>,
    pub constants: Vec<(&'static str, f64)>,
}

pub(crate) struct Recipe {
    pub label: &'static str,
    pub layout: wgpu::PipelineLayout,
    pub module: Arc<Module>,
    pub entry: String,
    pub buffers: Vec<Option<wgpu::VertexBufferLayout<'static>>>,
    pub primitive: wgpu::PrimitiveState,
    pub depth_stencil: Option<wgpu::DepthStencilState>,
    pub samples: u32,
    pub fragment: Option<Fragment>,
}

/// A compute pipeline, as the one that draws.
pub(crate) struct Working {
    pub layout: wgpu::PipelineLayout,
    pub module: Arc<Module>,
    pub entry: &'static str,
    pub constants: Vec<(&'static str, f64)>,
}

pub(crate) enum Making {
    Draws(Recipe),
    Works(Working),
}

#[derive(Clone)]
pub(crate) enum Pipeline {
    Draws(wgpu::RenderPipeline),
    Works(wgpu::ComputePipeline),
}

impl Pipeline {
    pub fn draws(self) -> Option<wgpu::RenderPipeline> {
        match self {
            Pipeline::Draws(p) => Some(p),
            Pipeline::Works(_) => None,
        }
    }
}

impl Working {
    /// Its bind groups are as `groups` lays them out.
    pub fn of(device: &wgpu::Device, groups: &[Option<&wgpu::BindGroupLayout>], module: &Arc<Module>, entry: &'static str, constants: &[(&'static str, f64)]) -> Making {
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(entry), bind_group_layouts: groups, immediate_size: 0 });
        Making::Works(Working { layout, module: module.clone(), entry, constants: constants.to_vec() })
    }

    fn make(&self, device: &wgpu::Device) -> wgpu::ComputePipeline {
        kept::works(device, self.module.told(), wgpu::ComputePipelineDescriptor {
            label: Some(self.entry),
            layout: Some(&self.layout),
            module: self.module.get(device),
            entry_point: Some(self.entry),
            compilation_options: wgpu::PipelineCompilationOptions { constants: &self.constants, ..Default::default() },
            cache: None,
        })
    }
}

impl Making {
    /// Only natively can a refusal be waited for: a page hears of it from the compile it asks for, or else as an error of its device.
    /// The renderer's own are known to be right.
    pub fn made(&self, device: &wgpu::Device, authored: bool) -> Result<Pipeline, String> {
        Ok(match self {
            Making::Draws(r) if authored => Pipeline::Draws(checked(device, || r.make(device))?),
            Making::Draws(r) => Pipeline::Draws(r.make(device)),
            Making::Works(w) => Pipeline::Works(w.make(device)),
        })
    }
}

impl Recipe {
    /// One that draws `entry` over the whole of a target.
    pub fn over_all(label: &'static str, layout: wgpu::PipelineLayout, module: Arc<Module>, [vs, entry]: [&str; 2], formats: &[wgpu::TextureFormat], blend: Option<wgpu::BlendState>) -> Recipe {
        Recipe {
            label,
            layout,
            module: module.clone(),
            entry: vs.into(),
            buffers: Vec::new(),
            primitive: Default::default(),
            depth_stencil: None,
            samples: 1,
            fragment: Some(Fragment { module, entry: entry.into(), targets: formats.iter().map(|&format| Some(wgpu::ColorTargetState { format, blend, write_mask: wgpu::ColorWrites::ALL })).collect(), constants: Vec::new() }),
        }
    }

    pub fn make(&self, device: &wgpu::Device) -> wgpu::RenderPipeline {
        kept::draws(device, (self.module.told(), self.fragment.as_ref().map(|f| f.module.told())), wgpu::RenderPipelineDescriptor {
            label: Some(self.label),
            layout: Some(&self.layout),
            vertex: wgpu::VertexState { module: self.module.get(device), entry_point: Some(&self.entry), compilation_options: Default::default(), buffers: &self.buffers },
            primitive: self.primitive,
            depth_stencil: self.depth_stencil.clone(),
            multisample: wgpu::MultisampleState { count: self.samples, ..Default::default() },
            fragment: self.fragment.as_ref().map(|f| wgpu::FragmentState {
                module: f.module.get(device),
                entry_point: Some(&f.entry),
                compilation_options: wgpu::PipelineCompilationOptions { constants: &f.constants, ..Default::default() },
                targets: &f.targets,
            }),
            multiview_mask: None,
            cache: None,
        })
    }
}

/// What `make` makes, or why the GPU refuses it.
pub(crate) fn checked(device: &wgpu::Device, make: impl FnOnce() -> wgpu::RenderPipeline) -> Result<wgpu::RenderPipeline, String> {
    if cfg!(target_arch = "wasm32") {
        return Ok(make());
    }
    // They are of the thread they are pushed on.
    let internal = device.push_error_scope(wgpu::ErrorFilter::Internal);
    let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let made = make();
    let (invalid, internal) = (now(validation.pop()).flatten(), now(internal.pop()).flatten());
    invalid.or(internal).map_or(Ok(made), |e| Err(e.to_string()))
}

/// `make` of each of `all`, in their order, begun one after the other by as many threads as there are, but for some left to others.
pub(crate) fn at_once<T: Threaded, R: Threaded>(all: &[T], make: impl Fn(&T) -> R + Threaded) -> Vec<R> {
    #[cfg(target_arch = "wasm32")]
    return all.iter().map(make).collect();
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let threads = std::thread::available_parallelism().map_or(1, |n| (n.get() * 3 / 4).max(1)).min(all.len());
        if threads < 2 {
            return all.iter().map(make).collect();
        }
        let next = AtomicUsize::new(0);
        let one = || {
            let mut made = Vec::new();
            while let Some((i, it)) = Some(next.fetch_add(1, Ordering::Relaxed)).and_then(|i| Some((i, all.get(i)?))) {
                made.push((i, make(it)));
            }
            made
        };
        let mut made: Vec<(usize, R)> = std::thread::scope(|s| {
            let all: Vec<_> = (0..threads).map(|_| s.spawn(one)).collect();
            all.into_iter().flat_map(|t| t.join().unwrap()).collect()
        });
        made.sort_by_key(|m| m.0);
        made.into_iter().map(|m| m.1).collect()
    }
}

/// What several threads may have: in a page, which has one, anything.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) trait Threaded: Send + Sync {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Send + Sync> Threaded for T {}
#[cfg(target_arch = "wasm32")]
pub(crate) trait Threaded {}
#[cfg(target_arch = "wasm32")]
impl<T> Threaded for T {}

/// Natively what these wait for is there at once.
pub(crate) fn now<T>(future: impl Future<Output = T>) -> Option<T> {
    match std::pin::pin!(future).poll(&mut std::task::Context::from_waker(std::task::Waker::noop())) {
        std::task::Poll::Ready(v) => Some(v),
        std::task::Poll::Pending => None,
    }
}
