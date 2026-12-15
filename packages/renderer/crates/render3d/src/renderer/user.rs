//! The renderer's side of user shaders: their bind groups and pipelines, the sky's map, the targets they read, post.

use super::*;
use crate::passes::begin;
use crate::programs::*;
use crate::scene::{AirDesc, PostDesc, ResourceRef, ShaderUse, TextureUse};

/// `ms_Engine` (`surface_api.part.txt`).
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(super) struct EngineU {
    pub shadow_vp: [[f32; 4]; 4],
    pub model: [[f32; 4]; 4],
    pub inv_model: [[f32; 4]; 4],
    pub time: f32,
    pub soft: f32,
    pub first_instance: u32,
    pub steps: u32,
    pub size: [f32; 4],
}

pub(super) const ENGINE_SIZE: u64 = std::mem::size_of::<EngineU>() as u64;

/// One use of a user shader in a frame.
pub(super) struct UserDraw {
    pub program: Rc<Program3D>,
    pub group: wgpu::BindGroup,
    pub params: u32,
    pub engine: u32,
}

/// A mesh whose buffers a GPU program fills.
pub(super) struct GpuMesh {
    pub vertices: wgpu::Buffer,
    pub indices: Option<wgpu::Buffer>,
    pub indirect: Option<wgpu::Buffer>,
    /// Its vertices are a geometry's, moved: they keep that geometry's colours.
    pub colored: bool,
}

/// How a pipeline's vertices come in, beside the renderer's own buffers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct VertexShape {
    /// One instance's data serves every copy (particles).
    pub shared_instance: bool,
    /// A GPU program's buffer: stride, and where position, normal and uv lie.
    pub gpu: Option<(u32, u32, u32, u32)>,
}

pub(super) const MESH_SHAPE: VertexShape = VertexShape { shared_instance: false, gpu: None };

/// An equirectangular sky and its blurred levels.
pub(super) struct SkyTarget {
    pub view: wgpu::TextureView,
    pub levels: Vec<wgpu::TextureView>,
    pub texture: wgpu::Texture,
}

/// What the post chain knows of the frame it runs over.
pub(super) struct PostFrame<'a> {
    pub width: u32,
    pub height: u32,
    pub proj: Mat4,
    pub ortho: bool,
    /// The distance a depth of field that names none keeps sharp.
    pub focus: f32,
    pub air: Option<&'a AirDesc>,
    pub shadow: &'a wgpu::TextureView,
    pub sky: &'a wgpu::TextureView,
}

/// Which object each pixel shows.
pub(super) struct IdTarget {
    pub w: u32,
    pub h: u32,
    pub view: wgpu::TextureView,
    pub depth: wgpu::TextureView,
    pub textures: [wgpu::Texture; 2],
}

/// A panorama the host uploaded.
pub(super) enum EnvMap {
    /// As it came, with mips still to fill.
    Source(wgpu::Texture),
    Filtered(SkyTarget),
}

impl EnvMap {
    pub(super) fn destroy(&self) {
        match self {
            EnvMap::Source(t) => t.destroy(),
            EnvMap::Filtered(s) => s.texture.destroy(),
        }
    }
}

const SKY_SIZE: (u32, u32) = (512, 256);
const SKY_LEVELS: u32 = 6;

/// HDR images a frame passes through: an optional MSAA target and single-sample textures.
pub(super) struct HdrTarget {
    pub w: u32,
    pub h: u32,
    pub msaa: wgpu::TextureView,
    pub views: Vec<wgpu::TextureView>,
    pub textures: Vec<wgpu::Texture>,
}

/// A frame's uniforms for user shaders, staged.
pub(super) struct UserUniforms {
    pub data: Vec<u8>,
}

impl UserUniforms {
    pub fn push(&mut self, bytes: &[u8], size: u64) -> u32 {
        let at = self.data.len();
        self.data.extend_from_slice(&bytes[..bytes.len().min(size as usize)]);
        self.data.resize(at + (size.div_ceil(UNIFORM_STRIDE) * UNIFORM_STRIDE) as usize, 0);
        at as u32
    }
}

pub(super) fn engine_bytes(e: &EngineU) -> &[u8] {
    bytemuck::bytes_of(e)
}

impl Renderer3D {
    /// Everything `shader` binds, as a bind group on its program; `None` when something it reads isn't there.
    pub(super) fn user_group(&self, program: &Program3D, shader: &ShaderUse, uniforms: &wgpu::Buffer, engine_size: u64, order: &wgpu::Buffer) -> Option<wgpu::BindGroup> {
        enum Slot {
            View(wgpu::TextureView),
            Sampler(wgpu::Sampler),
            Buffer(wgpu::Buffer),
        }
        let mut slots: Vec<(u32, Slot)> = Vec::new();
        // Textures come first among the declared inputs, then buffers (`web/src/r3d/programs.ts`).
        let textures = shader.textures.len();
        for b in &program.source.bindings {
            let i = b.input as usize;
            let slot = match b.kind {
                BindingKind::Texture { three_d, .. } => {
                    let view = match shader.textures.get(i)? {
                        TextureUse::Map(m) => self.textures.get(&m.texture).cloned(),
                        TextureUse::Gpu { at, .. } => match self.gpu.bound(*at) {
                            Some(Bound::Texture(v)) => Some(v),
                            _ => None,
                        },
                        TextureUse::None => None,
                    };
                    match view {
                        Some(v) => Slot::View(v),
                        // A picture still loading reads white; a volume that isn't there has nothing to stand in.
                        None if !three_d => Slot::View(self.shared.white.clone()),
                        None => return None,
                    }
                }
                BindingKind::Sampler { filtering } => {
                    let key = match shader.textures.get(i)? {
                        TextureUse::Map(m) => sampler_key(m),
                        TextureUse::Gpu { sampler, .. } => *sampler,
                        TextureUse::None => 0,
                    };
                    Slot::Sampler(self.shared.sampler(if filtering { key } else { key | 48 }))
                }
                BindingKind::Buffer => Slot::Buffer(shader.buffers.get(i.checked_sub(textures)?).copied().flatten().and_then(|at| self.gpu.buffer(at))?.0),
                _ => return None,
            };
            slots.push((b.binding, slot));
        }
        let uniform = |size: u64| wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: uniforms, offset: 0, size: wgpu::BufferSize::new(size) });
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: uniform(program.source.params_size.max(16) as u64) },
            wgpu::BindGroupEntry { binding: 1, resource: uniform(engine_size) },
        ];
        if matches!(program.source.kind, KIND_SURFACE | KIND_VOLUME | KIND_POST | KIND_AIR) {
            entries.push(wgpu::BindGroupEntry { binding: 30, resource: order.as_entire_binding() });
        }
        for (binding, slot) in &slots {
            entries.push(wgpu::BindGroupEntry {
                binding: *binding,
                resource: match slot {
                    Slot::View(v) => wgpu::BindingResource::TextureView(v),
                    Slot::Sampler(s) => wgpu::BindingResource::Sampler(s),
                    Slot::Buffer(b) => b.as_entire_binding(),
                },
            });
        }
        Some(self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("user-3d"), layout: &program.layout, entries: &entries }))
    }

    /// A frame group: its uniforms, and the images its passes read.
    pub(super) fn frame_group_for(&self, buf: &wgpu::Buffer, shadow: &wgpu::TextureView, trans: &wgpu::TextureView, depth: &wgpu::TextureView, mirror: &wgpu::TextureView, sky: &wgpu::TextureView) -> wgpu::BindGroup {
        let sh = &self.shared;
        let view = |binding, v| wgpu::BindGroupEntry { binding, resource: wgpu::BindingResource::TextureView(v) };
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("r3d-frame"),
            layout: &sh.frame_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: buf.as_entire_binding() },
                view(1, &sh.dfg_view),
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&sh.sampler) },
                view(3, shadow),
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&sh.shadow_sampler) },
                view(5, trans),
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&sh.mip_sampler) },
                view(7, depth),
                view(8, mirror),
                view(9, sky),
                wgpu::BindGroupEntry { binding: 10, resource: wgpu::BindingResource::Sampler(&sh.sky_sampler) },
            ],
        })
    }

    /// The pipeline drawing `key` with `program`, into `format`.
    pub(super) fn user_pipeline(&self, program: &Program3D, key: PipeKey, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (key, format).hash(&mut h);
        program
            .pipelines
            .borrow_mut()
            .entry(h.finish())
            .or_insert_with(|| {
                let layout = self.user_pipe_layout(program);
                self.shared.make_pipeline_with(key, format, &layout, &program.module, "ms_vs_main", "ms_fs_main", "ms_REFLECTIONS")
            })
            .clone()
    }

    pub(super) fn user_shadow_pipeline(&self, program: &Program3D, cull: u8, cw: bool, shape: VertexShape) -> wgpu::RenderPipeline {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        ("shadow", cull, cw, shape).hash(&mut h);
        program
            .pipelines
            .borrow_mut()
            .entry(h.finish())
            .or_insert_with(|| {
                let layout = self.user_pipe_layout(program);
                let layouts = vertex_layouts(shape);
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("user-shadow"),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module: &program.module, entry_point: Some("ms_vs_shadow"), compilation_options: Default::default(), buffers: &layouts },
                    primitive: wgpu::PrimitiveState {
                        front_face: if cw { wgpu::FrontFace::Cw } else { wgpu::FrontFace::Ccw },
                        cull_mode: match cull {
                            1 => Some(wgpu::Face::Back),
                            2 => Some(wgpu::Face::Front),
                            _ => None,
                        },
                        ..Default::default()
                    },
                    depth_stencil: Some(wgpu::DepthStencilState {
                        format: DEPTH_FORMAT,
                        depth_write_enabled: Some(true),
                        depth_compare: Some(wgpu::CompareFunction::LessEqual),
                        stencil: Default::default(),
                        bias: Default::default(),
                    }),
                    multisample: Default::default(),
                    fragment: None,
                    multiview_mask: None,
                    cache: None,
                })
            })
            .clone()
    }

    fn user_pipe_layout(&self, program: &Program3D) -> wgpu::PipelineLayout {
        let sh = &self.shared;
        self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("user-3d"),
            bind_group_layouts: &[Some(&sh.frame_layout), Some(&sh.draw_layout), Some(&sh.map_layout), Some(&program.layout)],
            immediate_size: 0,
        })
    }

    /// A fullscreen pipeline of a post pass or a sky.
    fn full_pipeline(&self, program: &Program3D, entry: &'static str, sky: bool) -> wgpu::RenderPipeline {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        ("full", entry).hash(&mut h);
        program
            .pipelines
            .borrow_mut()
            .entry(h.finish())
            .or_insert_with(|| {
                let layout = if sky {
                    self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("user-sky"), bind_group_layouts: &[Some(&program.layout)], immediate_size: 0 })
                } else {
                    self.user_pipe_layout(program)
                };
                self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some(entry),
                    layout: Some(&layout),
                    vertex: wgpu::VertexState { module: &program.module, entry_point: Some("ms_vs_full"), compilation_options: Default::default(), buffers: &[] },
                    primitive: Default::default(),
                    depth_stencil: None,
                    multisample: Default::default(),
                    fragment: Some(wgpu::FragmentState {
                        module: &program.module,
                        entry_point: Some(entry),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState { format: HDR_FORMAT, blend: None, write_mask: wgpu::ColorWrites::ALL })],
                    }),
                    multiview_mask: None,
                    cache: None,
                })
            })
            .clone()
    }

    fn small_uniforms(&self, parts: &[(&[u8], u64)]) -> (wgpu::Buffer, Vec<u32>) {
        let mut u = UserUniforms { data: Vec::new() };
        let offsets = parts.iter().map(|(b, size)| u.push(b, *size)).collect();
        let buf = buffer(&self.device, "user-full", u.data.len() as u64, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
        self.queue.write_buffer(&buf, 0, &u.data);
        (buf, offsets)
    }

    fn sky_target(&self, w: u32, h: u32) -> SkyTarget {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-sky"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: SKY_LEVELS,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let levels = (0..SKY_LEVELS)
            .map(|l| texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: l, mip_level_count: Some(1), ..Default::default() }))
            .collect();
        SkyTarget { view: texture.create_view(&Default::default()), levels, texture }
    }

    /// A panorama from the host: rows of linear RGBA half floats, top first.
    pub fn upload_environment(&mut self, id: u32, half: &[u8], w: u32, h: u32) {
        let (w, h) = (w.max(1), h.max(1));
        if half.len() < (w * h * 8) as usize || w.max(h) > self.device.limits().max_texture_dimension_2d {
            return;
        }
        let size = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-panorama"),
            size,
            mip_level_count: w.max(h).ilog2() + 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: HDR_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        self.queue.write_texture(
            texture.as_image_copy(),
            &half[..(w * h * 8) as usize],
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 8), rows_per_image: None },
            size,
        );
        // A scene shows one at a time.
        self.env_maps.drain().for_each(|(_, old)| old.destroy());
        self.env_maps.insert(id, EnvMap::Source(texture));
    }

    /// Panorama `id` as a sky's map, filtered the first time a frame asks for it.
    pub(super) fn env_map(&mut self, enc: &mut wgpu::CommandEncoder, id: u32) -> Option<wgpu::TextureView> {
        if let Some(EnvMap::Source(source)) = self.env_maps.get(&id) {
            let source = source.clone();
            Self::fill_mips(&self.shared, &source, enc);
            let view = source.create_view(&Default::default());
            let w = source.width().clamp(512, 4096);
            let target = self.sky_target(w, w / 2);
            let sh = &self.shared;
            sh.passes.draw(&self.queue, enc, "fs_copy", &target.levels[0], &view, &sh.white, &sh.sky_sampler, [0.0; 4], [0.0; 4]);
            let texels = (source.width() * source.height()) as f32;
            for l in 1..SKY_LEVELS as usize {
                // A sharper level is larger and its lobe narrower: fewer samples do.
                let samples = [16.0, 32.0, 64.0, 128.0, 256.0][(l - 1).min(4)];
                sh.passes.draw(&self.queue, enc, "fs_prefilter", &target.levels[l], &view, &sh.white, &sh.sky_sampler, [Self::level_roughness(l), samples, texels, 0.0], [0.0; 4]);
            }
            self.env_maps.insert(id, EnvMap::Filtered(target));
        }
        match self.env_maps.get(&id) {
            Some(EnvMap::Filtered(s)) => Some(s.view.clone()),
            _ => None,
        }
    }

    fn level_roughness(l: usize) -> f32 {
        l as f32 / (SKY_LEVELS - 1) as f32
    }

    /// Draws the sky shader into its map and filters its levels. `None` while it can't be drawn.
    pub(super) fn draw_sky(&mut self, enc: &mut wgpu::CommandEncoder, shader: &ShaderUse, programs: &Programs3D) -> Option<wgpu::TextureView> {
        let program = programs.get(&shader.program).cloned()?;
        if self.sky.is_none() {
            self.sky = Some(self.sky_target(SKY_SIZE.0, SKY_SIZE.1));
        }
        let engine: [f32; 8] = [shader.time, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let params: &[u8] = bytemuck::cast_slice(&shader.params);
        let (buf, at) = self.small_uniforms(&[(params, program.source.params_size.max(16) as u64), (bytemuck::cast_slice(&engine), 32)]);
        let group = self.user_group(&program, shader, &buf, 32, &self.no_order)?;
        let pipeline = self.full_pipeline(&program, "ms_fs_sky", true);
        let sky = self.sky.as_ref().unwrap();
        {
            let mut pass = begin(enc, "r3d-sky", &sky.levels[0]);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[at[0], at[1]]);
            pass.draw(0..3, 0..1);
        }
        for l in 1..SKY_LEVELS as usize {
            self.shared.passes.draw(&self.queue, enc, "fs_prefilter", &sky.levels[l], &sky.levels[0], &self.shared.white, &self.shared.sky_sampler, [Self::level_roughness(l), 96.0, 0.0, 0.0], [0.0; 4]);
        }
        Some(sky.view.clone())
    }

    pub(super) fn sky_levels() -> f32 {
        SKY_LEVELS as f32
    }

    pub(super) fn ensure_hdr(target: &mut Option<HdrTarget>, device: &wgpu::Device, w: u32, h: u32, count: usize) {
        if matches!(target, Some(t) if t.w == w && t.h == h && t.views.len() == count) {
            return;
        }
        if let Some(old) = target.take() {
            old.textures.iter().for_each(wgpu::Texture::destroy);
        }
        let tex = |samples, usage| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some("r3d-hdr"),
                size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: samples,
                dimension: wgpu::TextureDimension::D2,
                format: HDR_FORMAT,
                usage,
                view_formats: &[],
            })
        };
        let msaa = tex(SAMPLE_COUNT, wgpu::TextureUsages::RENDER_ATTACHMENT);
        let mut textures: Vec<wgpu::Texture> = (0..count).map(|_| tex(1, wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING)).collect();
        let views = textures.iter().map(|t| t.create_view(&Default::default())).collect();
        let msaa_view = msaa.create_view(&Default::default());
        textures.push(msaa);
        *target = Some(HdrTarget { w, h, msaa: msaa_view, views, textures });
    }

    pub(super) fn ensure_depth_copy(&mut self, w: u32, h: u32) {
        if matches!(&self.depth_copy, Some((dw, dh, ..)) if *dw == w && *dh == h) {
            return;
        }
        if let Some((.., t)) = self.depth_copy.take() {
            t.destroy();
        }
        let t = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("r3d-depth-copy"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::R32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        self.depth_copy = Some((w, h, t.create_view(&Default::default()), t));
    }

    /// Runs the post chain and volumetric fog over `hdr`'s first image, then tone maps into `target`.
    pub(super) fn run_post(&mut self, enc: &mut wgpu::CommandEncoder, target: &wgpu::TextureView, f: &PostFrame, post: &[PostDesc], programs: &Programs3D) {
        let PostFrame { width, height, air, shadow, sky, .. } = *f;
        let lens = [f.proj.x_axis.x, f.proj.y_axis.y, if f.ortho { 1.0 } else { 0.0 }, FAR];
        let size = [width as f32, height as f32, 0.0, 0.0];
        let hdr = self.hdr.take().unwrap();
        let depth = self.depth_copy.as_ref().map(|d| d.2.clone()).unwrap_or_else(|| self.shared.far.clone());
        let mut cur = 0;
        let full = |this: &Self, enc: &mut wgpu::CommandEncoder, shader: &ShaderUse, steps: u32, reach: f32, cur: &mut usize| {
            let Some(program) = programs.get(&shader.program).cloned() else { return };
            let engine = EngineU {
                shadow_vp: mat(Mat4::IDENTITY),
                model: mat(Mat4::IDENTITY),
                inv_model: mat(Mat4::IDENTITY),
                time: shader.time,
                soft: 0.0,
                first_instance: 0,
                steps,
                size: [reach, 0.0, 0.0, 0.0],
            };
            let (buf, at) = this.small_uniforms(&[(bytemuck::cast_slice(&shader.params), program.source.params_size.max(16) as u64), (engine_bytes(&engine), ENGINE_SIZE)]);
            let Some(group) = this.user_group(&program, shader, &buf, ENGINE_SIZE, &this.no_order) else { return };
            let frame = this.frame_group_for(&this.frame_buf, shadow, &hdr.views[*cur], &depth, &this.shared.clear, sky);
            let pipeline = this.full_pipeline(&program, "ms_fs_post", false);
            let mut pass = begin(enc, "r3d-post", &hdr.views[1 - *cur]);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &frame, &[]);
            pass.set_bind_group(1, &this.draw_group, &[0]);
            pass.set_bind_group(2, &this.user_map_groups[&NO_MAPS], &[]);
            pass.set_bind_group(3, &group, &[at[0], at[1]]);
            pass.draw(0..3, 0..1);
            drop(pass);
            *cur = 1 - *cur;
        };
        // Creases belong to the surfaces, so they darken before the air is laid over them.
        for p in post {
            let PostDesc::Ssao { radius, intensity } = p else { continue };
            let u = [lens, size, [*radius, *intensity, 0.0, 0.0], [0.0; 4]];
            let passes = &self.shared.passes;
            passes.post(&self.queue, enc, "fs_ssao", &hdr.views[2], HDR_FORMAT, None, &self.shared.white, &depth, u);
            passes.post(&self.queue, enc, "fs_ssao_blur", &hdr.views[cur], HDR_FORMAT, Self::blend_state(4), &hdr.views[2], &depth, u);
        }
        if let Some(air) = air {
            full(self, enc, &air.shader, air.steps, air.reach, &mut cur);
        }
        for p in post {
            match p {
                PostDesc::Shader(shader) => full(self, enc, shader, 0, 0.0, &mut cur),
                PostDesc::Bloom { threshold, strength, radius } => {
                    let (a, b) = (hdr.views[cur].clone(), hdr.views[1 - cur].clone());
                    self.bloom(enc, &a, &b, width, height, *threshold, *strength, *radius);
                    cur = 1 - cur;
                }
                // A sampled frame draws its depth of field through the lens (`sample.rs`).
                PostDesc::Dof { .. } if self.sample.active => {}
                PostDesc::Dof { focus, aperture, max_blur } => {
                    let u = [lens, size, [if focus.is_nan() { f.focus } else { *focus }, *aperture, max_blur.max(0.0) * height as f32, 0.0], [0.0; 4]];
                    self.shared.passes.post(&self.queue, enc, "fs_dof", &hdr.views[1 - cur], HDR_FORMAT, None, &hdr.views[cur], &depth, u);
                    cur = 1 - cur;
                }
                // Already drawn, drawn over the finished picture, or shaded with the surfaces.
                PostDesc::Ssao { .. } | PostDesc::Outline { .. } | PostDesc::Ssr { .. } => {}
            }
        }
        let frame = self.frame_group_for(&self.post_frame_buf, shadow, &hdr.views[cur], &depth, &self.shared.clear, &sky);
        let pipeline = self.shared.passes.tonemap_pipeline(&self.shared.frame_layout, self.format);
        {
            let mut pass = begin(enc, "r3d-tonemap", target);
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &frame, &[]);
            pass.draw(0..3, 0..1);
        }
        self.hdr = Some(hdr);
    }

    /// Draws which object each pixel shows, then a line where they change.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_outline(&mut self, enc: &mut wgpu::CommandEncoder, target: &wgpu::TextureView, width: u32, height: u32, frame: &wgpu::BindGroup, items: &[&Item], meshes: &[GpuMesh], users: &[Option<UserDraw>], color: Vec4, thickness: f32) {
        if thickness <= 0.0 || color.w <= 0.0 {
            return;
        }
        // Twice the picture's size, so the line's edge is smooth.
        let k = if width.max(height) * 2 <= self.device.limits().max_texture_dimension_2d { 2 } else { 1 };
        let (w, h) = (width * k, height * k);
        if !matches!(&self.ids, Some(t) if t.w == w && t.h == h) {
            if let Some(old) = self.ids.take() {
                old.textures.iter().for_each(wgpu::Texture::destroy);
            }
            let make = |format, usage| {
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-ids"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | usage,
                    view_formats: &[],
                })
            };
            let ids = make(wgpu::TextureFormat::R32Float, wgpu::TextureUsages::TEXTURE_BINDING);
            let depth = make(DEPTH_FORMAT, wgpu::TextureUsages::empty());
            self.ids = Some(IdTarget { w, h, view: ids.create_view(&Default::default()), depth: depth.create_view(&Default::default()), textures: [ids, depth] });
        }
        let ids = self.ids.as_ref().unwrap();
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("r3d-ids"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &ids.view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &ids.depth,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(0.0), store: wgpu::StoreOp::Discard }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_bind_group(0, frame, &[]);
            for it in items {
                match it.user {
                    Some(u) => {
                        let Some(d) = &users[u] else { continue };
                        let pipeline = {
                            let mut hash = std::collections::hash_map::DefaultHasher::new();
                            ("ids", it.pipe).hash(&mut hash);
                            d.program
                                .pipelines
                                .borrow_mut()
                                .entry(hash.finish())
                                .or_insert_with(|| self.shared.make_id_pipeline(it.pipe, &self.user_pipe_layout(&d.program), &d.program.module, "ms_vs_main", "ms_fs_id"))
                                .clone()
                        };
                        pass.set_pipeline(&pipeline);
                        pass.set_bind_group(3, &d.group, &[d.params, d.engine]);
                        pass.set_bind_group(2, &self.user_map_groups[&it.maps], &[]);
                    }
                    None => {
                        pass.set_pipeline(&self.shared.id_pipeline(it.pipe));
                        pass.set_bind_group(2, &self.map_groups[&it.maps], &[]);
                    }
                }
                pass.set_bind_group(1, &self.draw_group, &[(it.uniform as u64 * DRAW_STRIDE) as u32]);
                let g = &self.geoms[&it.geom];
                let mesh = it.mesh.map(|m| &meshes[m]);
                pass.set_vertex_buffer(0, mesh.map_or(&g.vbuf, |m| &m.vertices).slice(..));
                pass.set_vertex_buffer(1, if mesh.is_some_and(|m| !m.colored) { self.shared.white_color.slice(..) } else { g.cbuf.slice(..) });
                pass.set_vertex_buffer(2, self.inst_buf.slice(..));
                draw_geometry(&mut pass, g, mesh, it.range, it.first_instance, it.instances, it.indirect.as_ref());
            }
        }
        let u = [[0.0; 4], [width as f32, height as f32, 0.0, 0.0], [thickness * 0.5 * k as f32, k as f32, 0.0, 0.0], color.to_array()];
        let over = wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING;
        self.shared.passes.post(&self.queue, enc, "fs_outline", target, self.format, Some(over), &self.shared.white, &ids.view, u);
    }

    #[allow(clippy::too_many_arguments)]
    fn bloom(&mut self, enc: &mut wgpu::CommandEncoder, src: &wgpu::TextureView, out: &wgpu::TextureView, width: u32, height: u32, threshold: f32, strength: f32, radius: f32) {
        // Six halvings, as far as the image allows.
        let mut sizes = Vec::new();
        let (mut w, mut h) = (width, height);
        for _ in 0..6 {
            w = (w / 2).max(1);
            h = (h / 2).max(1);
            sizes.push((w, h));
            if w < 8 || h < 8 {
                break;
            }
        }
        let fits = self.bloom.as_ref().is_some_and(|b| b.len() == sizes.len() && b.iter().zip(&sizes).all(|(t, s)| (t.0.width(), t.0.height()) == *s));
        if !fits {
            for (t, _, u, _) in self.bloom.take().into_iter().flatten() {
                t.destroy();
                u.destroy();
            }
            let make = |(w, h): (u32, u32)| {
                let t = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("r3d-bloom"),
                    size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: HDR_FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                });
                let v = t.create_view(&Default::default());
                (t, v)
            };
            self.bloom = Some(
                sizes
                    .iter()
                    .map(|s| {
                        let (a, av) = make(*s);
                        let (b, bv) = make(*s);
                        (a, av, b, bv)
                    })
                    .collect(),
            );
        }
        let levels = self.bloom.as_ref().unwrap();
        let p = &self.shared.passes;
        let texel = |w: u32, h: u32| [1.0 / w as f32, 1.0 / h as f32, 0.0, 0.0];
        let a = [threshold.max(0.0), strength.max(0.0), radius.clamp(0.0, 1.0), 0.0];
        p.draw(&self.queue, enc, "fs_bloom_bright", &levels[0].1, src, &self.shared.white, &p.linear, a, texel(width, height));
        for i in 1..levels.len() {
            let (w, h) = sizes[i - 1];
            p.draw(&self.queue, enc, "fs_bloom_down", &levels[i].1, &levels[i - 1].1, &self.shared.white, &p.linear, a, texel(w, h));
        }
        // Up again: each level blended with the one under it, into its second texture.
        let last = levels.len() - 1;
        for i in (0..last).rev() {
            let below = if i + 1 == last { &levels[last].1 } else { &levels[i + 1].3 };
            let (w, h) = sizes[i + 1];
            p.draw(&self.queue, enc, "fs_bloom_up", &levels[i].3, below, &levels[i].1, &p.linear, a, texel(w, h));
        }
        let glow = if last == 0 { &levels[0].1 } else { &levels[0].3 };
        p.draw(&self.queue, enc, "fs_bloom_add", out, glow, src, &p.linear, a, texel(width, height));
    }

    /// Orders what the scene's sorted particles draw, back to front, into each one's own buffer.
    pub(super) fn sort_particles(&mut self, enc: &mut wgpu::CommandEncoder, scene: &Scene, programs: &Programs3D, cam_world: Mat4) {
        let mut live = Vec::new();
        for d in &scene.draws {
            let Some(p) = &d.particles else { continue };
            let Some(from) = p.from.filter(|_| p.sort && p.count > 1) else { continue };
            // Its program isn't built yet: nothing is drawn with it either.
            let Some((elements, count, stride)) = self.gpu.buffer(from) else { continue };
            let Some((position, _)) = self.gpu.member(programs, from, "position") else {
                self.issues.push("sorted particles need `from` to name a buffer whose elements have a `position: vec3f`".into());
                continue;
            };
            let count = count.min(p.count);
            let size = count.max(2).next_power_of_two() as u64 * 8;
            if self.orders.get(&d.order).is_none_or(|b| b.size() != size) {
                if let Some(old) = self.orders.remove(&d.order) {
                    old.destroy();
                }
                self.orders.insert(d.order, buffer(&self.device, "r3d-order", size, wgpu::BufferUsages::STORAGE));
            }
            live.push(d.order);
            let forward = -cam_world.z_axis.truncate().normalize_or_zero();
            let n = Mat3::from_mat4(d.world).transpose() * forward;
            let w = forward.dot(d.world.w_axis.truncate() - cam_world.w_axis.truncate());
            self.shared.passes.sort(&self.queue, enc, &elements, &self.orders[&d.order], count, stride, position, [n.x, n.y, n.z, w]);
        }
        self.orders.retain(|k, b| {
            let keep = live.contains(k);
            if !keep {
                b.destroy();
            }
            keep
        });
    }

    /// A filled mip chain for a generated texture.
    pub(super) fn fill_mips(shared: &Shared3D, texture: &wgpu::Texture, enc: &mut wgpu::CommandEncoder) {
        let view = |l: u32| texture.create_view(&wgpu::TextureViewDescriptor { base_mip_level: l, mip_level_count: Some(1), ..Default::default() });
        for l in 1..texture.mip_level_count() {
            let group = shared.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("r3d-mip"),
                layout: &shared.mip_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view(l - 1)) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&shared.sampler) },
                ],
            });
            let target = view(l);
            let mut pass = begin(enc, "r3d-mip", &target);
            pass.set_pipeline(&shared.mip_pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    /// The buffers of a mesh a GPU program fills, and where its vertices' parts lie.
    pub(super) fn gpu_mesh(&self, programs: &Programs3D, vertices: ResourceRef, indices: Option<ResourceRef>, indirect: Option<ResourceRef>) -> Option<(GpuMesh, VertexShape, u32)> {
        let (vbuf, count, stride) = self.gpu.buffer(vertices)?;
        let position = self.gpu.member(programs, vertices, "position")?.0;
        let normal = self.gpu.member(programs, vertices, "normal").map_or(position, |m| m.0);
        let uv = self.gpu.member(programs, vertices, "uv").map_or(position, |m| m.0);
        let ibuf = match indices {
            Some(i) => Some(self.gpu.buffer(i)?),
            None => None,
        };
        let n = ibuf.as_ref().map_or(count, |(_, n, _)| *n);
        let mesh = GpuMesh { vertices: vbuf, indices: ibuf.map(|b| b.0), indirect: indirect.and_then(|i| self.gpu.buffer(i)).map(|b| b.0), colored: false };
        Some((mesh, VertexShape { shared_instance: false, gpu: Some((stride, position, normal, uv)) }, n))
    }
}

pub(super) fn vertex_layouts(shape: VertexShape) -> [Option<wgpu::VertexBufferLayout<'static>>; 3] {
    const GEOM: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x2];
    const COLOR: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![3 => Float32x3];
    const INST: [wgpu::VertexAttribute; 8] = wgpu::vertex_attr_array![
        4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4,
        8 => Float32x4, 9 => Float32x4, 10 => Float32x4, 11 => Float32x4
    ];
    let vertices = match shape.gpu {
        None => wgpu::VertexBufferLayout { array_stride: 32, step_mode: wgpu::VertexStepMode::Vertex, attributes: &GEOM },
        Some((stride, position, normal, uv)) => {
            // A handful of shapes per scene at most, kept for the process.
            let attributes: &'static [wgpu::VertexAttribute] = Box::leak(Box::new([
                wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x3, offset: position as u64, shader_location: 0 },
                wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x3, offset: normal as u64, shader_location: 1 },
                wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x2, offset: uv as u64, shader_location: 2 },
            ]));
            wgpu::VertexBufferLayout { array_stride: stride as u64, step_mode: wgpu::VertexStepMode::Vertex, attributes }
        }
    };
    [
        Some(vertices),
        Some(wgpu::VertexBufferLayout { array_stride: if shape.gpu.is_some() { 0 } else { 12 }, step_mode: wgpu::VertexStepMode::Vertex, attributes: &COLOR }),
        Some(wgpu::VertexBufferLayout {
            array_stride: if shape.shared_instance { 0 } else { std::mem::size_of::<InstanceU>() as u64 },
            step_mode: wgpu::VertexStepMode::Instance,
            attributes: &INST,
        }),
    ]
}
