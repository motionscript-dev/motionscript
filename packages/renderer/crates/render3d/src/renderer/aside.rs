//! The scene's GPU programs, and the scene drawn into their grids: some of its objects by themselves (`Gpu.scene`), before the
//! frame, each time in a submission of its own.

use super::*;
use crate::gather;
use crate::programs::{KIND_SCENE, With};
use crate::scene::{EnvSource, GpuProgramDesc, ResourceDesc, ResourceRef, SceneUse, ShaderUse, TextureUse};
use foldhash::HashSet;

/// Which programs a script reads.
fn read_by(s: &ShaderUse) -> impl Iterator<Item = u32> {
    let grids = s.textures.iter().filter_map(|t| if let TextureUse::Gpu { at, .. } = t { Some(at.program) } else { None });
    grids.chain(s.buffers.iter().flatten().map(|at| at.program))
}

/// Which programs a draw reads: what it is made of, its vertices and its copies.
fn reads(d: &Draw) -> impl Iterator<Item = u32> {
    let scripts = d.materials.iter().flat_map(|m| m.surface.iter().map(|s| &s.shader).chain(&m.lighting).chain(&m.masks));
    let vertices = if let GeometryDesc::Gpu { vertices, indices, .. } = &d.geometry { [Some(*vertices), *indices] } else { [None; 2] };
    let copies = d.particles.as_ref().map_or([None; 2], |p| [p.from, p.indirect]);
    let refs = vertices.into_iter().chain(copies).chain([d.indirect]).flatten().map(|at: ResourceRef| at.program);
    scripts.flat_map(read_by).chain(refs)
}

/// The programs in the order they run: those that draw the scene, and what reads them, after all others, so that what they draw
/// has what it is made of.
fn in_turn(all: &[GpuProgramDesc]) -> (Vec<&GpuProgramDesc>, Vec<&GpuProgramDesc>) {
    let mut late = HashSet::default();
    all.iter().partition(|p| {
        let inputs = p.textures.iter().filter_map(|t| if let TextureUse::Gpu { at, .. } = t { Some(at.program) } else { None }).chain(p.buffers.iter().flatten().map(|at| at.program));
        let waits = p.passes.iter().any(|pass| pass.scene.is_some()) || inputs.into_iter().any(|slot| late.contains(&slot));
        if waits {
            late.insert(p.slot);
        }
        !waits
    })
}

impl Renderer3D {
    /// The scene's GPU programs, brought to this frame's time.
    pub(super) fn run_programs(&mut self, scene: &Scene, programs: &Programs3D, (width, height): (u32, u32)) {
        let as_large = |r: &ResourceDesc| matches!(r, ResourceDesc::Grid { size: [0, 0, _], .. });
        let mut sized = Vec::new();
        if scene.programs.iter().flat_map(|p| &p.resources).any(as_large) {
            sized = scene.programs.clone();
            for r in sized.iter_mut().flat_map(|p| &mut p.resources).filter(|r| as_large(r)) {
                let ResourceDesc::Grid { size, .. } = r else { continue };
                *size = [width, height, 1];
            }
        }
        self.gpu.begin();
        self.gpu.take_surfaces(&self.device, &self.queue, scene);
        let (first, late) = in_turn(if sized.is_empty() { &scene.programs } else { &sized });
        for desc in &first {
            self.with_programs(programs, |gpu, with| {
                if gpu.ensure(with, desc) {
                    gpu.run(with, desc, None);
                }
            });
        }
        let mut sizes = HashSet::default();
        let mut there: HashSet<u32> = first.iter().map(|p| p.slot).collect();
        for desc in late {
            if self.with_programs(programs, |gpu, with| gpu.ensure(with, desc)) {
                if desc.passes.iter().any(|p| p.kind == KIND_SCENE) {
                    for part in desc.passes.chunk_by(|a, b| a.kind != KIND_SCENE && b.kind != KIND_SCENE) {
                        match &part[0].scene {
                            Some(of) => {
                                let Some((view, size)) = self.gpu.drawn_into(desc.slot, &part[0]) else { continue };
                                self.draw_aside(scene, of, &there, &view, size, (width, height), programs);
                                sizes.insert(size);
                            }
                            None => self.with_programs(programs, |gpu, with| gpu.run(with, desc, Some(part))),
                        }
                    }
                } else {
                    self.with_programs(programs, |gpu, with| gpu.run(with, desc, None));
                }
            }
            there.insert(desc.slot);
        }
        self.gpu.end();
        self.issues.append(&mut self.gpu.issues);
        self.asides.retain(|t| {
            let kept = sizes.contains(&t.size());
            if !kept {
                t.destroy();
            }
            kept
        });
    }

    fn with_programs<T>(&mut self, programs: &Programs3D, run: impl FnOnce(&mut GpuPrograms, &With) -> T) -> T {
        let mut gpu = std::mem::take(&mut self.gpu);
        let (textures, shared) = (&self.textures, &self.shared);
        let out = run(&mut gpu, &With {
            device: &self.device,
            queue: &self.queue,
            programs,
            maps: &|id| textures.get(&id).cloned(),
            sampler: &|key| shared.sampler(key),
            white: &shared.white,
            mips: &|t, e| Renderer3D::fill_mips(shared, t, &mut Recorder::new(e, None)),
        });
        self.gpu = gpu;
        out
    }

    /// Draws what `of` says of `scene` into `target`, as the picture (`frame`) has it before its tone curve and all that is laid over
    /// it: linear, premultiplied, nothing where nothing is. `there`: the programs that have run; what reads another is left out.
    #[allow(clippy::too_many_arguments)]
    fn draw_aside(&mut self, scene: &Scene, of: &SceneUse, there: &HashSet<u32>, target: &wgpu::TextureView, (width, height): (u32, u32), frame: (u32, u32), programs: &Programs3D) {
        let known = |s: &ShaderUse| read_by(s).all(|p| there.contains(&p));
        let mut scene = Scene {
            draws: scene.draws.clone(),
            lights: scene.lights.clone(),
            camera: scene.camera.clone(),
            shot: scene.shot.clone(),
            settings: Settings {
                fog: 0,
                air: None,
                indirect: None,
                ground: None,
                env_background: false,
                post: Vec::new(),
                environments: scene.settings.environments.iter().filter(|e| if let EnvSource::Shader(s) = &e.source { known(s) } else { true }).cloned().collect(),
                ..scene.settings.clone()
            },
            ..Default::default()
        };
        if let Some(ops) = &of.ops {
            gather::part(&mut scene.draws, Some(&ops.iter().copied().collect()));
        }
        let ops: Option<HashSet<u32>> = of.ops.as_ref().map(|ops| ops.iter().copied().collect());
        for d in &mut scene.draws {
            d.unseen = ops.as_ref().is_some_and(|ops| !ops.contains(&d.made.0));
            if let Some(m) = of.material.as_ref().filter(|_| !d.unseen && (d.kind == DrawKind::Mesh || matches!(d.geometry, GeometryDesc::Line { .. }))) {
                (d.materials, d.parts) = (vec![m.clone()], Vec::new());
            }
            if !reads(d).all(|p| there.contains(&p)) {
                (d.unseen, d.cast_shadow) = (true, Casts::No);
            }
        }
        let lit = scene.draws.iter().filter(|d| !d.unseen).flat_map(|d| &d.materials).any(|m| m.surface.is_some() || matches!(m.kind, MaterialKind::Lit | MaterialKind::Toon | MaterialKind::Shadow));
        if !lit {
            scene.lights.clear();
            scene.settings.shadows = false;
        }
        for l in &mut scene.lights {
            (l.script, l.shade) = (l.script.take().filter(known), l.shade.take().filter(known));
        }

        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("r3d-aside") });
        let encoder = &mut Recorder::new(&mut enc, None);
        let (mut placed, extent) = self.place(&scene, programs);
        let shape = frame.0 as f32 / frame.1 as f32;
        let shot = scene.shot.as_ref().map_or((scene.camera.as_ref(), shape), |(camera, shape)| (Some(camera), *shape));
        let shot = Eye::of(shot.0, extent.span, shot.1);
        let studio = if lit { lights::studio(&scene) } else { Vec::new() };
        lights::keep_written(&mut scene.lights, programs);
        // The picture says what is too many.
        lights::keep_listed(&mut scene.lights, &mut Vec::new());
        let lamps = lamps::split(&mut scene.lights, scene.settings.shadows, studio.len(), &mut Vec::new());
        scene.draws.iter_mut().flat_map(|d| &mut d.materials).for_each(|m| m.gather_masks(programs, true));
        self.let_out(&mut scene, programs, &mut placed, studio.len());
        let bodies = self.bodies(&scene, programs, &mut placed, &shot);
        let eye = Eye::new(&scene, &self.sample, extent.span, frame.0, frame.1);
        let written = Written::new(&scene.lights, programs);
        let filter = self.shadow_filter(&scene.settings);
        let mut lighting = Lighting::new(&scene, &lamps, &written, &studio, &self.sample, &shadows::Stage { bodies: &bodies, shot: &shot, all: scene.shot.is_some(), deepest: f32::INFINITY, size: scene.settings.shadow_map_size, filter });
        let maps = lighting.layers.len();
        if maps > 0 {
            self.fit_shadow_maps(&scene, &mut lighting, filter);
        }
        let around = if lit { self.surroundings(encoder, &scene.settings.environments, programs) } else { None };
        let mut stats = Stats::default();
        let mut draws = self.collect(encoder, &scene, programs, &placed, &eye, Canvas::new(frame, (width, height)), &lighting, &written.uses, false, &mut stats);
        self.sort_particles(encoder, &scene, programs, eye.world);
        let users = self.user_draws(&mut draws);
        let lamps_at = lighting.lay(&lamps, &mut self.stacks.staged, exposed(&scene.settings));
        self.upload(&draws, &lighting.layers);
        self.map_groups_of(&draws);
        let mut uniform = FrameU::new(&scene.settings, &eye, &lighting, around.as_ref(), width, height);
        uniform.env_turn[1][3] = lamps_at;
        uniform.places = [-1.0; 4];
        // A grid of a size of its own holds the whole picture, whose pixels are larger or smaller there.
        let [x, y] = [width as f32 / frame.0 as f32, height as f32 / frame.1 as f32].map(|share| scene.settings.pixel * share);
        uniform.pixel = [x, y, 1.0 / x, 1.0 / y];
        self.cull(&mut draws, &placed, &Views { eye: &eye, picture: eye.proj * eye.view, shown: f32::INFINITY, wide: None, mirror: None, maps: &lighting.layers, size: scene.settings.shadow_map_size, lowest: f32::NEG_INFINITY, deepest: f32::INFINITY, height });
        self.queue.write_buffer(&self.frame_buf, 0, bytemuck::bytes_of(&uniform));
        around.iter().for_each(|a| a.light(encoder, &self.frame_buf));
        let sky = around.map_or_else(|| self.shared.white.clone(), |a| a.view);
        let sh = self.shared.clone();
        let shadow = self.shadow_maps.as_ref().filter(|_| maps > 0).map_or_else(|| sh.no_shadow.clone(), |m| m.view.clone());
        let standins = self.frame_group_for(&self.frame_buf, &sh.no_shadow, &sh.no_layers, &sh.far, &sky, &sh.no_layers);
        let mut f = Frame { draws: &draws, users: &users, cuts: Default::default(), standins, shadows: scene.settings.shadows, areas: scene.lights.iter().any(|l| l.kind == LightKind::Area), many: !lamps.is_empty(), first: false };
        self.clusters.aside = true;
        f.cuts = self.cut_clusters(&f, &Plan::default(), None, &placed, &[(View::Picture, &uniform, height)], &lighting.layers);
        self.clusters.aside = false;
        if maps > 0 {
            self.draw_shadow_maps(encoder, &f, &lighting.layers, lighting.count, &mut stats);
        }
        let group = self.frame_group_for(&self.frame_buf, &shadow, &sh.no_layers, &sh.far, &sky, &sh.no_layers);
        // The picture's own target, which nothing is in yet, or one of that size.
        let own = ((width, height) != frame).then(|| {
            let at = self.asides.iter().position(|t| t.size() == (width, height));
            let aside = at.map(|i| self.asides.swap_remove(i));
            std::mem::replace(&mut self.target, aside)
        });
        self.ensure_scene_target(width, height, false, false);
        self.draw_apart(encoder, &f, &group, target);
        if let Some(own) = own {
            self.asides.extend(std::mem::replace(&mut self.target, own));
        }
        self.stacks.staged.clear();
        self.queue.submit([enc.finish()]);
    }
}
