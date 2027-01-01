//! Effects, and the fills, effects and brushes a document brings as shaders.

use super::*;

/// A user program: its module, and once built its pipelines (an effect: the
/// pass; a fill: the shape pass into the work format, then one per direct
/// output format). Until then its draws are skipped.
pub(super) struct UserProgram {
    kind: u32,
    /// From `Gpu::changes`: another source under the same id is another program.
    version: u64,
    module: wgpu::ShaderModule,
    /// The hash of its source.
    told: u64,
    pipes: Vec<wgpu::RenderPipeline>,
}

impl Gpu {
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
        self.user[i] = Some(UserProgram { kind, version: self.changes, module, told: kept::hash(wgsl), pipes: Vec::new() });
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
            kept::draws(&self.device, p.told, wgpu::RenderPipelineDescriptor {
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

    pub(super) fn user_pipe(&self, id: u32, kind: u32, k: usize) -> Option<&wgpu::RenderPipeline> {
        let p = self.user.get(id as usize)?.as_ref()?;
        (p.kind == kind).then(|| p.pipes.get(k)).flatten()
    }

    /// What a kept picture knows program `id` by: 0 while its draws are skipped.
    pub(super) fn program_version(&self, id: u32) -> u64 {
        self.user.get(id as usize).and_then(|p| p.as_ref()).filter(|p| !p.pipes.is_empty()).map_or(0, |p| p.version)
    }

    /// Whether effect `index` (built-in or user) can run this frame.
    pub(super) fn effect_ready(&self, index: u32) -> bool {
        if index >= USER_EFFECT {
            return self.user_pipe(index - USER_EFFECT, KIND_EFFECT, 0).is_some();
        }
        self.pipes.effects.has(index)
    }

    /// Built-in effect `index`'s pipelines.
    pub(super) fn effect(&self, index: u32) -> &EffectProgram {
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

    pub(super) fn has_prefilter(&self, index: u32) -> bool {
        index < USER_EFFECT && self.effect(index).1.is_some()
    }

    /// A user fill's textures after the first.
    pub(super) fn more_textures(&self, ids: &[u32]) -> wgpu::BindGroup {
        let views: Vec<wgpu::TextureView> = (0..3)
            .map(|i| {
                let image = ids.get(i).and_then(|id| self.images.get(*id as usize)).and_then(|i| i.as_ref());
                image.map_or_else(|| self.no_texture.clone(), |i| i.tex.create_view(&Default::default()))
            })
            .collect();
        let entries: Vec<_> = views.iter().enumerate().map(|(i, v)| wgpu::BindGroupEntry { binding: i as u32, resource: wgpu::BindingResource::TextureView(v) }).collect();
        self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: Some("user-textures"), layout: &self.more_layout, entries: &entries })
    }

    pub(super) fn user_group(&mut self) -> wgpu::BindGroup {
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

    /// What checking shader `id` found, for `user_add_checked`; nothing where there is no such shader.
    pub fn user_checked(&self, id: u32) -> Vec<u8> {
        self.shaders.get(&id).map_or_else(Vec::new, |(_, shader)| checked::write(&shader.compiled))
    }
}
