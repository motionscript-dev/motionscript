//! The renderer's side of user shaders: their bind groups and pipelines, the sky's map, the targets they read, post.

use std::collections::hash_map::Entry;

use super::*;
use crate::programs::*;
use crate::scene::{ResourceRef, ShaderUse, TextureUse};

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

/// What a material is drawn with by its authors: one program with all their scripts in it, and what each is given.
pub(super) struct Scripts<'a> {
    pub program: Rc<Program3D>,
    pub uses: Vec<&'a ShaderUse>,
}

impl<'a> Scripts<'a> {
    /// None for a material that is all the renderer's; an error where the program of what it is made of isn't there, without which
    /// nothing is drawn. What else isn't there the renderer does by itself. `lights`: the scripts of what may light it.
    pub fn of(device: &wgpu::Device, m: &'a MaterialDesc, lines: bool, programs: &Programs3D, lights: &'a Uses) -> Result<Option<Scripts<'a>>, ()> {
        let mut found: Vec<(&'a ShaderUse, Rc<Program3D>)> = Vec::new();
        let mut lit = m.lit(lines);
        let mut asks = lit || !lines && matches!(m.kind, MaterialKind::Toon | MaterialKind::Shadow);
        if let Some(surface) = &m.surface {
            let program = programs.get(&surface.shader.program).ok_or(())?;
            lit = program.uses(IS_LIT);
            asks = program.uses(IS_LIT | READS_LIGHTS);
            found.push((&surface.shader, program.clone()));
        }
        if let Some(shader) = m.lighting.as_ref().filter(|_| lit)
            && let Some(program) = programs.get(&shader.program)
        {
            found.push((shader, program.clone()));
        }
        if lit {
            found.extend(m.masks.iter().filter_map(|shader| Some((shader, programs.get(&shader.program)?.clone()))));
        }
        if asks {
            found.extend(lights.0.iter().map(|(shader, program)| (shader, program.clone())));
        }
        let (uses, mut all): (Vec<_>, std::collections::VecDeque<_>) = found.into_iter().unzip();
        Ok(all.pop_front().map(|first| Scripts { program: first.with(device, all.into()), uses }))
    }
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
    /// How its uvs lie on it comes too (`charts::Lay`).
    pub laid: bool,
    /// How curved and how thick it is comes too, and what it was before it moved (`within::Within`).
    pub within: bool,
    /// Its copies are a set's (`copies.rs`), not the frame's.
    pub copies: bool,
    /// Its vertices come by its clusters (`clusters.rs`), from no vertex buffer.
    pub clustered: bool,
}

impl VertexShape {
    /// Of its clusters, where `is` so. It has no vertex buffers then, whose strides would be another pipeline's.
    pub(super) fn by_clusters(self, is: bool) -> VertexShape {
        VertexShape { clustered: is, laid: self.laid && !is, within: self.within && !is, ..self }
    }
}

pub(super) const MESH_SHAPE: VertexShape = VertexShape { shared_instance: false, gpu: None, laid: false, within: false, copies: false, clustered: false };

/// What a program keeps a pipeline under.
pub(super) fn key_of(key: impl Hash) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    h.finish()
}

impl Shared3D {
    pub(super) fn make_user_pipeline(&self, program: &Program3D, key: PipeKey) -> Recipe {
        self.make_pipeline(key, &self.user_layout(if key.into.hit() { &self.hit_frame_layout } else { &self.frame_layout }, program, key.slots()), Some(program))
    }

    pub(super) fn make_user_shadow(&self, program: &Program3D, shape: VertexShape) -> Recipe {
        let (layout, entry) = if shape.clustered { (self.clustered_layout(Some(program), OWN_SLOTS), "ms_vs_shadow_clusters") } else { (self.user_pipe_layout(program, OWN_SLOTS), "ms_vs_shadow") };
        let layouts = vertex_layouts(shape);
        let told = Switches::place(shape).told("ms_");
        let told = told.each_ref().map(|(name, v)| (name.as_str(), *v));
        let module = program.module(&told, &[entry]);
        Recipe {
            label: "user-shadow",
            layout,
            module,
            entry: entry.into(),
            buffers: if shape.clustered { Vec::new() } else { layouts.to_vec() },
            primitive: Default::default(),
            depth_stencil: Some(pipelines::shadow_depth()),
            samples: 1,
            fragment: None,
        }
    }

    pub(super) fn user_pipe_layout(&self, program: &Program3D, slots: u16) -> wgpu::PipelineLayout {
        self.user_layout(&self.frame_layout, program, slots)
    }

    fn user_layout(&self, frame: &wgpu::BindGroupLayout, program: &Program3D, slots: u16) -> wgpu::PipelineLayout {
        self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("user-3d"),
            bind_group_layouts: &[Some(frame), Some(&self.draw_layout), Some(&self.some_maps(slots)), Some(&program.layout)],
            immediate_size: 0,
        })
    }
}

/// A frame's uniforms for user shaders, staged.
#[derive(Default)]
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

/// An author's shader that draws a whole picture, and all it binds but the frame.
pub(super) struct Laid {
    pipeline: wgpu::RenderPipeline,
    group: wgpu::BindGroup,
    at: [u32; 2],
}

pub(super) fn engine_bytes(e: &EngineU) -> &[u8] {
    bytemuck::bytes_of(e)
}

/// Whether any script of `scene`, whose materials have their masks, sends rays.
pub(super) fn sends_rays(scene: &Scene, programs: &Programs3D) -> bool {
    let sends = |s: &ShaderUse| programs.get(&s.program).is_some_and(|p| p.uses(TRACES));
    // A host's programs outlive a scene, but few send any.
    programs.values().any(|p| p.uses(TRACES))
        && (scene.lights.iter().flat_map(|l| l.script.iter().chain(&l.shade)).any(sends)
            || scene.settings.air.iter().any(|a| sends(&a.shader))
            || scene.settings.post.iter().any(|p| matches!(p, PostDesc::Shader(s) if sends(s)))
            || scene.draws.iter().flat_map(|d| &d.materials).any(|m| m.surface.iter().map(|s| &s.shader).chain(&m.lighting).chain(&m.masks).any(sends)))
}

/// Whether something is there, and not only lit, by what shadows fall on it: fog over it hides none of them.
pub(super) fn covers_by_shade(scene: &Scene, programs: &Programs3D) -> bool {
    let asks = |s: &ShaderUse| programs.get(&s.program).is_some_and(|p| p.uses(READS_LIGHTS));
    scene.draws.iter().flat_map(|d| &d.materials).any(|m| m.kind == MaterialKind::Shadow || (m.transparent && m.surface.as_ref().is_some_and(|s| asks(&s.shader))))
}

impl Renderer3D {
    /// Everything the scripts of `program` bind, `uses` them in its order with where the parameters of all but the first lie; `None`
    /// when something one reads isn't there.
    pub(super) fn user_group(&self, program: &Program3D, uses: &[(&ShaderUse, u32)], uniforms: &wgpu::Buffer, engine_size: u64, order: &wgpu::Buffer) -> Option<wgpu::BindGroup> {
        enum Slot {
            View(wgpu::TextureView),
            Sampler(wgpu::Sampler),
            Buffer(wgpu::Buffer),
        }
        let mut slots: Vec<(u32, Slot)> = Vec::new();
        let own = program.source.bindings.iter().map(|b| (uses[0].0, b));
        let theirs = program.parts.iter().zip(&uses[1..]).flat_map(|(part, (shader, _))| part.bindings.iter().map(move |b| (*shader, b)));
        for (shader, b) in own.chain(theirs) {
            // Textures come first among the declared inputs, then buffers (`web/src/r3d/programs.ts`).
            let textures = shader.textures.len();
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
        let uniform_at = |offset: u64, size: u64| wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: uniforms, offset, size: wgpu::BufferSize::new(size) });
        let uniform = |size: u64| uniform_at(0, size);
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: uniform(program.source.given()) },
            wgpu::BindGroupEntry { binding: 1, resource: uniform(engine_size) },
        ];
        entries.extend(program.parts.iter().zip(&uses[1..]).map(|(part, (_, at))| wgpu::BindGroupEntry { binding: part.params, resource: uniform_at(*at as u64, part.size) }));
        if matches!(program.source.kind, KIND_SURFACE | KIND_VOLUME | KIND_POST | KIND_AIR | KIND_LIGHTING | KIND_LIGHT | KIND_MASK) {
            entries.push(wgpu::BindGroupEntry { binding: 30, resource: order.as_entire_binding() });
        }
        if program.uses(TRACES) {
            entries.push(wgpu::BindGroupEntry { binding: RAYS_AT, resource: self.sent_through.as_ref().unwrap_or(&self.no_world).as_entire_binding() });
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
    pub(super) fn frame_group_for(&self, buf: &wgpu::Buffer, shadow: &wgpu::TextureView, layers: &wgpu::TextureView, depth: &wgpu::TextureView, sky: &wgpu::TextureView, wide: &wgpu::TextureView) -> wgpu::BindGroup {
        self.frame_group_of(buf, shadow, layers, depth, sky, wide, None)
    }

    /// The same with what rays met: the world they go through, and their hits.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn frame_group_of(&self, buf: &wgpu::Buffer, shadow: &wgpu::TextureView, layers: &wgpu::TextureView, depth: &wgpu::TextureView, sky: &wgpu::TextureView, wide: &wgpu::TextureView, rays: Option<[&wgpu::Buffer; 2]>) -> wgpu::BindGroup {
        let sh = &self.shared;
        let view = |binding, v| wgpu::BindGroupEntry { binding, resource: wgpu::BindingResource::TextureView(v) };
        let mut entries = vec![
            wgpu::BindGroupEntry { binding: 0, resource: buf.as_entire_binding() },
            view(1, &sh.dfg_view),
            wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&sh.sampler) },
            view(3, shadow),
            wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::Sampler(&sh.shadow_sampler) },
            view(5, layers),
            wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&sh.mip_sampler) },
            view(7, depth),
            view(8, sky),
            wgpu::BindGroupEntry { binding: 9, resource: wgpu::BindingResource::Sampler(&sh.sky_sampler) },
            view(10, wide),
            wgpu::BindGroupEntry { binding: 11, resource: wgpu::BindingResource::Sampler(&sh.depth_sampler) },
        ];
        entries.extend(rays.iter().flatten().zip(12..).map(|(b, binding)| wgpu::BindGroupEntry { binding, resource: b.as_entire_binding() }));
        let layout = if rays.is_some() { &sh.hit_frame_layout } else { &sh.frame_layout };
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("r3d-frame"), layout, entries: &entries })
    }

}

impl Shared3D {
    /// A fullscreen pipeline of a sky, or of a post pass, with `PipeKey.many`.
    pub(super) fn make_full(&self, program: &Program3D, entry: &str, post: Option<bool>) -> Recipe {
        let sky = post.is_none();
        let told = Switches { many: post == Some(true), ..Switches::all() }.told("ms_");
        let told = told.each_ref().map(|(name, v)| (name.as_str(), *v));
        // A sky's module is without the meshes'.
        let module = program.module(if sky { &[] } else { &told }, &["ms_vs_full", entry]);
        let layout = if sky {
            self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("user-sky"), bind_group_layouts: &[Some(&program.layout)], immediate_size: 0 })
        } else {
            self.user_pipe_layout(program, OWN_SLOTS)
        };
        Recipe::over_all("user-full", layout, module, ["ms_vs_full", entry], &[HDR_FORMAT], None)
    }
}

impl Renderer3D {

    /// Uploads the frame's user uniforms and makes each use's bind group, then drops the draws of any shader whose inputs
    /// aren't there.
    pub(super) fn user_draws(&mut self, draws: &mut Draws) -> Vec<Option<UserDraw>> {
        let bytes = (draws.staged.data.len() as u64).max(UNIFORM_STRIDE);
        if bytes > self.user_cap {
            self.user_cap = bytes.next_power_of_two();
            let grown = buffer(&self.device, "r3d-user", self.user_cap, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            std::mem::replace(&mut self.user_buf, grown).destroy();
            self.bare_groups.clear();
        }
        self.bare_groups.retain(|_, (program, _)| program.strong_count() > 0);
        if !draws.staged.data.is_empty() {
            self.queue.write_buffer(&self.user_buf, 0, &draws.staged.data);
        }
        // Of many draws of one program most bind the same.
        type Uses<'a> = [(&'a ShaderUse, u32)];
        let mut made: HashMap<*const Program3D, Vec<(&Uses, wgpu::BindGroup)>> = HashMap::default();
        let mut bare = std::mem::take(&mut self.bare_groups);
        let users: Vec<Option<UserDraw>> = draws
            .pending
            .iter()
            .map(|p| {
                if p.sorted.is_none() && p.program.is_bare() {
                    let (_, group) = match bare.entry(Rc::as_ptr(&p.program)) {
                        Entry::Occupied(kept) => kept.into_mut(),
                        Entry::Vacant(free) => free.insert((Rc::downgrade(&p.program), self.user_group(&p.program, &p.uses, &self.user_buf, ENGINE_SIZE, &self.no_order)?)),
                    };
                    return Some(UserDraw { program: p.program.clone(), group: group.clone(), params: p.uses[0].1, engine: p.engine });
                }
                let order = p.sorted.and_then(|o| self.orders.get(&o)).unwrap_or(&self.no_order);
                let alike = made.entry(Rc::as_ptr(&p.program)).or_default();
                let same = |uses: &Uses| uses.iter().zip(&p.uses).enumerate().all(|(i, ((a, at), (b, bt)))| a.textures == b.textures && a.buffers == b.buffers && (i == 0 || at == bt));
                let group = match alike.iter().rev().take(8).find(|(s, _)| p.sorted.is_none() && same(s)) {
                    Some((_, group)) => group.clone(),
                    None => {
                        let group = self.user_group(&p.program, &p.uses, &self.user_buf, ENGINE_SIZE, order)?;
                        if p.sorted.is_none() {
                            alike.push((&p.uses, group.clone()));
                        }
                        group
                    }
                };
                Some(UserDraw { program: p.program.clone(), group, params: p.uses[0].1, engine: p.engine })
            })
            .collect();
        self.bare_groups = bare;
        for list in [&mut draws.opaque, &mut draws.readers, &mut draws.transparent] {
            list.retain_mut(|it| {
                let there = it.user.is_none_or(|u| users[u].is_some());
                if !there && !it.own {
                    // Without what lights it, it is lit as the renderer lights it.
                    it.user = None;
                }
                there || !it.own
            });
        }
        users
    }

    /// The uniforms of a shader that runs over a whole target, with `lights` in it: the buffer, where its parameters and `engine` lie,
    /// and where each script's do.
    pub(super) fn full_uniforms<'a>(&self, program: &Program3D, shader: &'a ShaderUse, lights: &'a Uses, engine: &[u8]) -> (wgpu::Buffer, [u32; 2], Vec<(&'a ShaderUse, u32)>) {
        let mut u = UserUniforms::default();
        let params = u.push(bytemuck::cast_slice(&shader.params), program.source.given());
        let at = u.push(engine, engine.len() as u64);
        let theirs = program.parts.iter().zip(&lights.0).map(|(part, (s, _))| (s, u.push(bytemuck::cast_slice(&s.params), part.size)));
        let mut uses: Vec<(&ShaderUse, u32)> = std::iter::once((shader, 0)).chain(theirs).collect();
        let slice = self.scratch.push(&u.data);
        uses[1..].iter_mut().for_each(|(_, at)| *at += slice.offset);
        (slice.buffer, [slice.offset + params, slice.offset + at], uses)
    }

    /// `shader` over a whole picture, in so many steps that far. `stage` is told whether it goes by the grid of `many` lamps.
    pub(super) fn laid(&self, programs: &Programs3D, shader: &ShaderUse, stage: fn(bool) -> Stage, (steps, reach): (u32, f32), many: bool, lights: &Uses) -> Option<Laid> {
        let program = programs.get(&shader.program)?;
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
        let lit = program.uses(READS_LIGHTS);
        let program = &if lit { program.with(&self.device, lights.0.iter().map(|l| l.1.clone()).collect()) } else { program.clone() };
        let (buf, at, uses) = self.full_uniforms(program, shader, lights, engine_bytes(&engine));
        let group = self.user_group(program, &uses, &buf, ENGINE_SIZE, &self.no_order)?;
        Some(Laid { pipeline: self.user_pipe(program, stage(many && lit))?, group, at })
    }

    /// Draws it, with what it reads of the `frame`.
    pub(super) fn lay(&self, pass: &mut wgpu::RenderPass, laid: &Laid, frame: &wgpu::BindGroup) {
        pass.set_pipeline(&laid.pipeline);
        pass.set_bind_group(0, frame, &[]);
        pass.set_bind_group(1, &self.draw_group, &[0]);
        pass.set_bind_group(2, &self.user_map_group(NO_MAPS, OWN_SLOTS), &[]);
        pass.set_bind_group(3, &laid.group, &laid.at);
        pass.draw(0..3, 0..1);
    }

    /// Orders what the scene's sorted particles draw, back to front, into each one's own buffer.
    pub(super) fn sort_particles(&mut self, enc: &mut Recorder, scene: &Scene, programs: &Programs3D, cam_world: Mat4) {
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
            self.shared.passes.sort(&self.scratch, enc, &elements, &self.orders[&d.order], count, stride, position, [n.x, n.y, n.z, w]);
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
    pub(super) fn fill_mips(shared: &Shared3D, texture: &wgpu::Texture, enc: &mut Recorder) {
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
            let mut pass = enc.over("r3d-mip", &target, false);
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
        Some((mesh, VertexShape { shared_instance: false, gpu: Some((stride, position, normal, uv)), laid: false, within: false, copies: false, clustered: false }, n))
    }
}

pub(super) fn vertex_layouts(shape: VertexShape) -> [Option<wgpu::VertexBufferLayout<'static>>; 5] {
    const GEOM: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x2];
    const COLOR: [wgpu::VertexAttribute; 1] = wgpu::vertex_attr_array![3 => Float32x4];
    const INST: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4, 11 => Float32x4];
    // The stage declares all of an instance's, so what a copy hasn't is given its place again.
    const COPY: [wgpu::VertexAttribute; 5] = {
        const fn at(offset: u64, shader_location: u32) -> wgpu::VertexAttribute {
            wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x4, offset, shader_location }
        }
        [at(0, 4), at(16, 5), at(32, 6), at(0, 7), at(0, 11)]
    };
    const LAY: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![12 => Float32x4, 13 => Snorm16x4];
    const WITHIN: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![14 => Float32x4, 15 => Float32x3];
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
        Some(wgpu::VertexBufferLayout { array_stride: if shape.gpu.is_some() { 0 } else { 16 }, step_mode: wgpu::VertexStepMode::Vertex, attributes: &COLOR }),
        Some(wgpu::VertexBufferLayout {
            array_stride: if shape.copies { copies::COPY_SIZE } else if shape.shared_instance { 0 } else { std::mem::size_of::<InstanceU>() as u64 },
            step_mode: wgpu::VertexStepMode::Instance,
            attributes: if shape.copies { &COPY } else { &INST },
        }),
        Some(wgpu::VertexBufferLayout {
            array_stride: if shape.laid { std::mem::size_of::<charts::Lay>() as u64 } else { 0 },
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &LAY,
        }),
        Some(wgpu::VertexBufferLayout {
            array_stride: if shape.within { std::mem::size_of::<Within>() as u64 } else { 0 },
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &WITHIN,
        }),
    ]
}
